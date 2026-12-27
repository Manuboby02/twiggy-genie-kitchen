import { spawn } from 'node:child_process';
import { once } from 'node:events';
export async function startSandbox(env = {}) {
  const child = spawn(process.execPath, ['src/server.js'], {
    env: {
      ...process.env,
      DB_PATH: ':memory:',
      PORT: '0',
      HOST: '127.0.0.1',
      LLM_API_KEY: '',
      LLM_MODEL: '',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let timer;
  try {
    const port = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error('Server startup timed out.')), 20000);
      child.stdout.on('data', (d) => {
        const m = d.toString().match(/ready on port (\d+)/);
        if (m) resolve(m[1]);
      });
      child.stderr.on('data', (d) => process.stderr.write(d));
      child.once('error', reject);
      child.once('exit', (code) => reject(Error('Server exited ' + code)));
    });
    return {
      url: 'http://127.0.0.1:' + port,
      close: async () => {
        const exited = once(child, 'exit');
        child.kill();
        await exited;
      },
    };
  } catch (e) {
    child.kill();
    throw e;
  } finally {
    clearTimeout(timer);
  }
}
export async function request(base, path, body, token, method) {
  const res = await fetch(base + path, {
    method: method ?? (body ? 'POST' : 'GET'),
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw Error(res.status + ' ' + JSON.stringify(data));
  return data;
}
export async function turn(base, token, message) {
  const r = await fetch(base + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify({ message }),
  });
  if (!r.ok) throw Error(await r.text());
  const events = (await r.text())
    .split('\n\n')
    .filter((l) => l.startsWith('data: '))
    .map((l) => JSON.parse(l.slice(6)));
  return {
    reply: events.findLast((e) => e.type === 'reply'),
    calls: events.filter((e) => e.type === 'tool_start').map((e) => e.name),
    events,
  };
}
