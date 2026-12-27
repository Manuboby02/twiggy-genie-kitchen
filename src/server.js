import express from 'express';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  create,
  db,
  profile,
  identify,
  issue,
  revoke,
  checkPassword,
  hashPassword,
  updateProfile,
} from './store.js';
import { profileSchema, Problem, demand } from './catalog.js';
import { invoke, history } from './commerce.js';
import { mcpRequest } from './mcp.js';
import { chat } from './genie.js';

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  if (req.path.startsWith('/api') || req.path === '/mcp') res.set('Cache-Control', 'no-store');
  if (req.headers.origin) {
    let valid = false;
    try {
      const origin = new URL(req.headers.origin);
      valid = process.env.PUBLIC_ORIGIN
        ? origin.origin === process.env.PUBLIC_ORIGIN
        : origin.host === req.get('host');
    } catch {}
    if (!valid) return res.status(403).json({ error: 'Origin is not allowed.' });
  }
  next();
});
app.use(express.json({ limit: '16kb' }));
const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict',
  maxAge: 604800000,
  path: '/',
};
function auth(req, res, next) {
  const bearer = req.get('authorization')?.match(/^Bearer ([\w-]+)$/i)?.[1];
  const cookie =
    req.path === '/mcp' ? null : req.get('cookie')?.match(/(?:^|;\s*)twiggy=([\w-]+)/)?.[1];
  req.token = bearer || cookie;
  req.uid = identify(req.token);
  if (!req.uid)
    return res
      .set('WWW-Authenticate', 'Bearer realm="Twiggy"')
      .status(401)
      .json({ error: 'A valid user token is required.' });
  next();
}
const attempts = new Map();
const resetTimer = setInterval(() => {
  for (const [key, v] of attempts) if (v.until < Date.now()) attempts.delete(key);
}, 60000);
resetTimer.unref();
function limit(req, res, next) {
  const key = req.ip + ' ' + req.path,
    now = Date.now();
  const entry = attempts.get(key);
  if (!entry || entry.until < now) attempts.set(key, { count: 1, until: now + 60000 });
  else if (++entry.count > 90) return res.status(429).json({ error: 'Please retry in a minute.' });
  next();
}
app.get('/healthz', (req, res) => res.json({ status: 'ok' }));
app.post('/api/eval/token', limit, (req, res) =>
  res.json({ token: create(profileSchema.parse(req.body)) }),
);
app.post('/api/guest', limit, (req, res) => {
  const token = create(
    profileSchema.parse({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 }),
  );
  res.cookie('twiggy', token, cookieOptions).status(201).json({ ok: true });
});
const credentials = z.object({
  email: z
    .email()
    .max(200)
    .transform((s) => s.toLowerCase()),
  password: z.string().min(10).max(128),
});
app.post('/api/signup', limit, async (req, res) => {
  const {
    email,
    password,
    profile: p,
  } = credentials.extend({ profile: profileSchema }).strict().parse(req.body);
  const token = create(p, email, await hashPassword(password));
  res.cookie('twiggy', token, cookieOptions).status(201).json({ token });
});
app.post('/api/login', limit, async (req, res) => {
  const { email, password } = credentials.parse(req.body);
  const account = db.prepare('SELECT id,password FROM users WHERE email=?').get(email);
  demand(
    await checkPassword(password, account?.password),
    'LOGIN',
    'Email or password is incorrect.',
    401,
  );
  const token = issue(account.id);
  res.cookie('twiggy', token, cookieOptions).json({ token });
});
app.all('/mcp', auth, (req, res, next) => {
  if (req.method === 'POST') return mcpRequest(req, res).catch(next);
  res.set('Allow', 'POST').status(405).end();
});
app.use('/api', auth);
app.post('/api/logout', (req, res) => {
  revoke(req.token);
  res.clearCookie('twiggy', { path: '/' }).json({ ok: true });
});
app.get('/api/profile', (req, res) =>
  res.json({
    ...profile(req.uid),
    member: Boolean(db.prepare('SELECT email FROM users WHERE id=?').get(req.uid).email),
  }),
);
app.put('/api/profile', (req, res) => {
  const p = profileSchema.parse(req.body);
  updateProfile(req.uid, p);
  res.json(p);
});
app.get('/api/orders', (req, res) => res.json({ orders: history(req.uid) }));
app.post('/api/tools/:name', (req, res) => res.json(invoke(req.uid, req.params.name, req.body)));
const beginStream = (res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
};
const event = (res, data) => {
  if (!res.destroyed) res.write('data: ' + JSON.stringify(data) + '\n\n');
};
app.get('/api/cart/events', (req, res) => {
  beginStream(res);
  const revision = db.prepare('SELECT revision FROM users WHERE id=?');
  let previous;
  const sync = () => {
    const { revision: current } = revision.get(req.uid);
    if (current !== previous) {
      previous = current;
      event(res, { revision: current });
    }
  };
  sync();
  const timer = setInterval(sync, 1000),
    heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
  res.on('close', () => {
    clearInterval(timer);
    clearInterval(heartbeat);
  });
});
app.get('/api/orders/:id/events', (req, res) => {
  const read = () => invoke(req.uid, 'track_order', { order_id: req.params.id });
  const initial = read();
  beginStream(res);
  let previous;
  const send = (o) => {
    if (o.status !== previous) {
      previous = o.status;
      event(res, o);
    }
    if (['CANCELLED', 'DELIVERED'].includes(o.status)) res.end();
  };
  send(initial);
  if (res.writableEnded) return;
  const tick = setInterval(() => send(read()), 1000);
  const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 15000);
  res.on('close', () => {
    clearInterval(tick);
    clearInterval(heartbeat);
  });
});
app.post('/api/chat', limit, async (req, res) => {
  const { message } = z
    .object({ message: z.string().trim().min(1).max(1500) })
    .strict()
    .parse(req.body);
  beginStream(res);
  try {
    const endpoint = 'http://127.0.0.1:' + req.socket.localPort + '/mcp';
    await chat(req.uid, req.token, endpoint, message, (e) => {
      if (e.type === 'reply')
        for (const chunk of e.text.match(/\S+\s*/g) || [])
          event(res, { type: 'delta', text: chunk });
      event(res, e);
    });
  } catch (e) {
    console.error('Chat failed:', e.name, e.message);
    event(res, {
      type: 'reply',
      kind: 'error',
      text: 'Genie couldn’t complete that turn. Check your cart before trying again.',
    });
  }
  res.end();
});
app.use(express.static(fileURLToPath(new URL('../public/', import.meta.url))));
app.use((req, res) => res.status(404).json({ error: 'Route not found.' }));
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err instanceof z.ZodError)
    return res
      .status(400)
      .json({
        code: 'INVALID_INPUT',
        error: err.issues.map((i) => i.path.join('.') + ' ' + i.message).join(', '),
      });
  if (err instanceof Problem)
    return res.status(err.status).json({ code: err.code, error: err.message });
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large')
    return res.status(err.status).json({ error: 'Invalid JSON request.' });
  console.error(err);
  res.status(500).json({ error: 'Unexpected request failure.' });
});
const server = app.listen(Number(process.env.PORT ?? 3000), process.env.HOST || '0.0.0.0', () =>
  console.log('Twiggy ready on port ' + server.address().port),
);
