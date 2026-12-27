const $ = (s) => document.querySelector(s);
const all = (s) => [...document.querySelectorAll(s)];
const shapes = {
  spark: 'M12 2l2.2 6.8L21 11l-6.8 2.3L12 20l-2.2-6.7L3 11l6.8-2.2z',
  store: 'M3 10l2-6h14l2 6M4 10v10h16V10M3 10q2 5 5 0 4 5 8 0 3 5 5 0M9 20v-6h5v6',
  receipt: 'M5 3l2 1 2-1 3 1 3-1 2 1 2-1v18l-3-1-4 1-4-1-3 1zM8 8h8M8 12h8M8 16h5',
  pin: 'M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1116 0z M15 10a3 3 0 11-6 0 3 3 0 016 0z',
  chevron: 'M6 9l6 6 6-6',
  user: 'M16 8a4 4 0 11-8 0 4 4 0 018 0zM4 21a8 8 0 0116 0',
  arrow: 'M5 12h14m-6-6l6 6-6 6',
  chat: 'M21 12a8 8 0 01-8 8H9l-6 2 2-6A8 8 0 113 9',
  volume: 'M3 9h4l5-4v14l-5-4H3zM16 8q4 4 0 8m3-11q7 7 0 14',
  mic: 'M9 6a3 3 0 016 0v6a3 3 0 01-6 0zM5 11v1a7 7 0 0014 0v-1M12 19v3m-4 0h8',
  send: 'M12 19V5m-6 6l6-6 6 6',
  sliders:
    'M3 7h5m4 0h9M3 17h10m4 0h4M12 7a2 2 0 11-4 0 2 2 0 014 0zM17 17a2 2 0 11-4 0 2 2 0 014 0z',
  pencil: 'M4 16l11-11 4 4L8 20l-5 1zM13 7l4 4',
  shield: 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8 12l3 3 5-6',
  bag: 'M5 8h14l1 13H4zM9 9V6a3 3 0 116 0v3',
};
const icon = (name) =>
  '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24"><path d="' + shapes[name] + '"/></svg>';
all('[data-icon]').forEach((e) => {
  e.outerHTML = icon(e.dataset.icon);
});
const money = (n) => '₹' + Number(n).toLocaleString('en-IN');
const esc = (s) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
let profile,
  cart,
  currentPage = 'genie',
  directory = [],
  busy = false,
  speaking = false,
  stream;
const dialog = $('#dialog'),
  content = $('#dialogContent'),
  messages = $('#messages');
function toast(s) {
  $('#toast').textContent = s;
  $('#toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($('#toast').hidden = true), 4800);
}
async function api(path, method = 'GET', body) {
  const r = await fetch('/api/' + path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json();
  if (!r.ok) throw Object.assign(Error(data.error || 'Request failed'), { status: r.status });
  return data;
}
const call = (name, args = {}) => api('tools/' + name, 'POST', args);
function modal(title, html) {
  $('#dialogTitle').textContent = title;
  content.innerHTML = html;
  if (!dialog.open) dialog.showModal();
}
$('#close').onclick = () => dialog.close();
const dietLabels = {
  veg: 'Vegetarian',
  jain: 'Jain',
  eggetarian: 'Eggetarian',
  nonveg: 'Non-vegetarian',
};
const friendly = (s) => s.replaceAll('_', ' ');
async function refresh() {
  [profile, cart] = await Promise.all([api('profile'), call('view_cart')]);
  $('#city').textContent = profile.city;
  $('#prefs').innerHTML = [
    ['Diet', dietLabels[profile.diet]],
    ['Allergens', profile.allergens.map(friendly).join(', ') || 'None specified'],
    ['Meal budget', money(profile.budget)],
  ]
    .map(([k, v]) => '<div><dt>' + k + '</dt><dd>' + esc(v) + '</dd></div>')
    .join('');
  $('#count').textContent = cart.quantity + ' item' + (cart.quantity === 1 ? '' : 's');
  $('#cart').innerHTML =
    (cart.quantity
      ? cart.items
          .map(
            (l) =>
              '<div class="cart-line"><div class="row"><strong>' +
              esc(l.name) +
              '</strong><b>' +
              money(l.subtotal) +
              '</b></div><p class="hint">' +
              esc(l.restaurant_name) +
              ' · ' +
              l.eta_minutes +
              ' min</p><div class="row"><span>Qty ' +
              l.quantity +
              '</span><button class="mini" data-remove="' +
              esc(l.id) +
              '">Remove</button></div></div>',
          )
          .join('')
      : '<div class="empty"><div class="bag">' +
        icon('bag') +
        '</div><strong>Your cart is empty</strong><p>Your picks will appear here.</p></div>') +
    '<div class="totals"><span>Total</span><b>' +
    money(cart.total) +
    '</b></div>' +
    (cart.quantity
      ? '<button class="action cart-action" id="preview">Review with Genie</button>'
      : '');
  all('[data-remove]').forEach(
    (b) =>
      (b.onclick = async () => {
        try {
          await call('add_to_cart', {
            dish_id: b.dataset.remove,
            quantity: 0,
            mode: 'set',
            expected_revision: cart.revision,
          });
          await refresh();
        } catch (e) {
          toast(e.message);
        }
      }),
  );
  if ($('#preview')) $('#preview').onclick = () => send('Preview my cart');
}
function prefsForm() {
  const cities = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
  const options = (values, selected) =>
    values
      .map(
        ([v, n]) =>
          '<option value="' + v + '" ' + (v === selected ? 'selected' : '') + '>' + n + '</option>',
      )
      .join('');
  modal(
    'Delivery preferences',
    '<form id="profileForm"><label>City<select name="city">' +
      options(
        cities.map((c) => [c, c]),
        profile.city,
      ) +
      '</select></label><label>Delivery address<input name="address" maxlength="300" required value="' +
      esc(profile.address) +
      '"></label><details><summary>Delivery coordinates</summary><p class="hint">For an exact ETA, enter both coordinates. The city centre is the default.</p><label>Latitude<input type="number" step="any" min="-90" max="90" name="lat" value="' +
      (profile.lat ?? '') +
      '"></label><label>Longitude<input type="number" step="any" min="-180" max="180" name="lng" value="' +
      (profile.lng ?? '') +
      '"></label></details><label>Diet<select name="diet">' +
      options(Object.entries(dietLabels), profile.diet) +
      '</select></label><label>Meal budget (₹)<input name="budget" type="number" min="1" max="100000" value="' +
      profile.budget +
      '" required></label><fieldset><legend>Allergens to avoid</legend>' +
      ['dairy', 'egg', 'gluten', 'peanut', 'shellfish', 'soy', 'tree_nut']
        .map(
          (a) =>
            '<label><input type="checkbox" name="allergens" value="' +
            a +
            '" ' +
            (profile.allergens.includes(a) ? 'checked' : '') +
            '>' +
            friendly(a) +
            '</label>',
        )
        .join('') +
      '</fieldset><p class="hint">Saving preferences starts a fresh cart.</p><p class="form-error"></p><button class="action">Save preferences</button></form>',
  );
  $('#profileForm').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target),
      p = {
        city: f.get('city'),
        diet: f.get('diet'),
        allergens: f.getAll('allergens'),
        budget: Number(f.get('budget')),
        address: f.get('address'),
      };
    for (const k of ['lat', 'lng']) if (f.get(k) !== '') p[k] = Number(f.get(k));
    try {
      await api('profile', 'PUT', p);
      await refresh();
      dialog.close();
      await page(currentPage);
      toast('Preferences saved.');
    } catch (err) {
      $('.form-error').textContent = err.message;
    }
  };
}
$('#edit').onclick = $('#location').onclick = () => profile && prefsForm();
function authForm(signup = false) {
  if (profile.member) {
    modal(
      'Your account',
      '<p>You’re signed in. Your preferences and orders are saved to this account.</p><div class="dialog-actions"><button class="action" id="logout">Sign out</button></div>',
    );
    $('#logout').onclick = async () => {
      await api('logout', 'POST', {});
      location.reload();
    };
    return;
  }
  modal(
    signup ? 'Create an account' : 'Welcome back',
    '<form id="authForm"><label>Email<input type="email" name="email" autocomplete="email" required></label><label>Password<input type="password" name="password" minlength="10" maxlength="128" autocomplete="' +
      (signup ? 'new-password' : 'current-password') +
      '" required></label><p class="hint">Accounts have their own cart and order history.</p><p class="form-error"></p><div class="dialog-actions"><button class="action">' +
      (signup ? 'Create account' : 'Sign in') +
      '</button><button type="button" class="mini" id="authToggle">' +
      (signup ? 'Sign in instead' : 'Create account') +
      '</button></div></form>',
  );
  $('#authToggle').onclick = () => authForm(!signup);
  $('#authForm').onsubmit = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(new FormData(e.target));
    if (signup) {
      const { member, ...p } = profile;
      body.profile = p;
    }
    try {
      await api(signup ? 'signup' : 'login', 'POST', body);
      location.reload();
    } catch (err) {
      $('.form-error').textContent = err.message;
    }
  };
}
$('#account').onclick = () => profile && authForm();
function addMessage(text, mine = false) {
  const box = document.createElement('div');
  box.className = 'message' + (mine ? ' mine' : '');
  box.innerHTML = mine
    ? '<p></p>'
    : '<span class="botmark">✳</span><div><small>GENIE</small><p></p></div>';
  box.querySelector('p').textContent = text;
  messages.append(box);
  messages.scrollTop = messages.scrollHeight;
  return box;
}
function track(order, box) {
  stream?.close();
  const label = document.createElement('p');
  label.className = 'order-status';
  box.append(label);
  stream = new EventSource('/api/orders/' + encodeURIComponent(order.order_id) + '/events');
  stream.onmessage = (e) => {
    const o = JSON.parse(e.data);
    label.textContent = '● ' + friendly(o.status.toLowerCase());
    if (currentPage === 'orders') loadOrders();
    if (['CANCELLED', 'DELIVERED'].includes(o.status)) stream.close();
  };
}
async function send(text) {
  if (busy || !text.trim()) return;
  await page('genie');
  busy = true;
  $('#send').disabled = true;
  $('#prompt').value = '';
  all('.choice').forEach((b) => b.remove());
  addMessage(text, true);
  const trace = document.createElement('details');
  trace.className = 'trace';
  trace.innerHTML = '<summary>Finding your options…</summary><pre></pre>';
  messages.append(trace);
  const calls = [];
  let answerBox;
  function consume(e) {
    if (e.type === 'tool_start') calls.push({ name: e.name, args: e.args });
    if (e.type === 'tool_end') {
      const c = calls.findLast((c) => c.name === e.name && c.ms === undefined);
      if (c) Object.assign(c, { ms: e.ms, ok: e.ok });
    }
    if (e.type.startsWith('tool_')) {
      trace.querySelector('summary').textContent =
        calls.length + ' tool call' + (calls.length === 1 ? '' : 's');
      trace.querySelector('pre').textContent = calls
        .map(
          (c) =>
            (c.ms === undefined ? '…' : c.ok ? '✓' : '×') +
            ' ' +
            c.name +
            ' ' +
            JSON.stringify(c.args) +
            ' ' +
            (c.ms === undefined ? '' : c.ms + ' ms'),
        )
        .join('\n');
    }
    if (e.type === 'delta') {
      if (!answerBox) answerBox = addMessage('');
      answerBox.querySelector('p').textContent += e.text;
    }
    if (e.type === 'reply') {
      if (!calls.length) trace.remove();
      const b = answerBox || addMessage(e.text);
      b.querySelector('p').textContent = e.text;
      if (e.kind === 'preview') {
        for (const t of [e.high_value ? 'Yes, review total' : 'Yes, place order', 'Not yet']) {
          const btn = document.createElement('button');
          btn.className = 'choice';
          btn.disabled = true;
          btn.textContent = t;
          btn.onclick = () => send(t.startsWith('Yes') ? 'Yes' : 'Not yet');
          b.lastChild.append(btn);
        }
      }
      if (e.order) track(e.order, b.lastChild);
      if (speaking && window.speechSynthesis) {
        const u = new SpeechSynthesisUtterance(e.text);
        u.lang = 'en-IN';
        speechSynthesis.speak(u);
      }
    }
    messages.scrollTop = messages.scrollHeight;
  }
  try {
    const r = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text }),
    });
    if (!r.ok) throw Error((await r.json()).error);
    const reader = r.body.getReader(),
      decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let cut;
      while ((cut = buffer.indexOf('\n\n')) !== -1) {
        const line = buffer.slice(0, cut);
        buffer = buffer.slice(cut + 2);
        if (line.startsWith('data: ')) consume(JSON.parse(line.slice(6)));
      }
    }
    await refresh();
  } catch (e) {
    addMessage(e.message);
  } finally {
    busy = false;
    $('#send').disabled = false;
    all('.choice').forEach((button) => { button.disabled = false; });
    $('#prompt').focus();
  }
}
$('#composer').onsubmit = (e) => {
  e.preventDefault();
  send($('#prompt').value);
};
all('[data-prompt]').forEach((b) => (b.onclick = () => send(b.dataset.prompt)));
$('#voiceout').onclick = () => {
  if (!window.speechSynthesis) return toast('Speech playback is unavailable in this browser.');
  speaking = !speaking;
  $('#voiceout').setAttribute('aria-pressed', String(speaking));
  if (!speaking) speechSynthesis.cancel();
};
$('#mic').onclick = () => {
  const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Rec) return toast('Voice input is unavailable in this browser. You can type your request.');
  const rec = new Rec();
  rec.lang = 'en-IN';
  rec.onresult = (e) => {
    $('#prompt').value = e.results[0][0].transcript;
    $('#prompt').focus();
  };
  rec.onerror = () => toast('Voice input stopped. Check microphone access.');
  rec.start();
  toast('Listening…');
};
async function menu(id) {
  const m = await call('get_menu', { restaurant_id: id });
  modal(
    m.restaurant.name,
    m.dishes
      .map(
        (d) =>
          '<div class="cart-line"><div class="row"><strong>' +
          esc(d.name) +
          '</strong><span>' +
          money(d.price) +
          '</span></div><p class="hint">' +
          d.eta_minutes +
          ' min · spice ' +
          d.spice_level +
          '/5 · ' +
          esc(d.veg_type) +
          '</p><p class="hint">Allergens: ' +
          esc(d.allergens.map(friendly).join(', ') || 'none listed') +
          '</p><button class="mini" data-add="' +
          d.id +
          '">Add to cart</button></div>',
      )
      .join('') || 'No matching dishes.',
  );
  all('[data-add]').forEach(
    (b) =>
      (b.onclick = async () => {
        try {
          await call('add_to_cart', { dish_id: b.dataset.add });
          await refresh();
          b.textContent = 'Added · add another';
        } catch (e) {
          toast(e.message);
        }
      }),
  );
}
function renderDirectory() {
  const q = $('#kitchenSearch').value.toLowerCase();
  const items = directory.filter((r) => (r.name + ' ' + r.cuisine).toLowerCase().includes(q));
  $('#directory').innerHTML =
    items
      .map(
        (r) =>
          '<div class="result row"><div><small class="kicker">' +
          esc(r.cuisine.toUpperCase()) +
          '</small><div><strong>' +
          esc(r.name) +
          '</strong></div><p class="hint">★ ' +
          r.rating +
          ' · From ' +
          money(r.from_price) +
          ' · From ' +
          r.eta_minutes +
          ' min</p></div><button class="mini" data-menu="' +
          r.id +
          '">View menu</button></div>',
      )
      .join('') || '<p class="hint">No matching kitchens.</p>';
  all('[data-menu]').forEach(
    (b) => (b.onclick = () => menu(b.dataset.menu).catch((e) => toast(e.message))),
  );
}
$('#kitchenSearch').oninput = renderDirectory;
async function loadOrders() {
  const { orders } = await api('orders');
  $('#orders').innerHTML =
    orders
      .map(
        (o) =>
          '<div class="order"><div class="row"><strong>' +
          esc(o.cart.items[0].restaurant_name) +
          '</strong><b>' +
          money(o.cart.total) +
          '</b></div><p>' +
          esc(o.cart.items.map((l) => l.quantity + ' × ' + l.name).join(', ')) +
          '</p><p class="hint">' +
          esc(new Date(o.created_at).toLocaleString('en-IN')) +
          ' · ' +
          esc(friendly(o.status)) +
          '</p></div>',
      )
      .join('') || '<div class="result">Your first order will appear here.</div>';
}
async function page(name) {
  currentPage = ['kitchens', 'orders'].includes(name) ? name : 'genie';
  all('[data-page]').forEach((b) => b.classList.toggle('active', b.dataset.page === currentPage));
  for (const n of ['genie', 'kitchens', 'orders']) $('#' + n + 'Page').hidden = n !== currentPage;
  if (currentPage === 'kitchens') {
    directory = (await call('search_restaurants')).restaurants;
    renderDirectory();
  }
  if (currentPage === 'orders') await loadOrders();
}
all('[data-page]').forEach(
  (b) => (b.onclick = () => page(b.dataset.page).catch((e) => toast(e.message))),
);
$('.brand').onclick = () => page('genie');
try {
  try {
    await refresh();
  } catch (e) {
    if (e.status !== 401) throw e;
    await api('guest', 'POST', {});
    await refresh();
  }
  const updates = new EventSource('/api/cart/events');
  updates.onmessage = (e) => {
    if (JSON.parse(e.data).revision !== cart.revision) refresh().catch((err) => toast(err.message));
  };
  window.addEventListener('pagehide', () => updates.close(), { once: true });
} catch (e) {
  toast(e.message);
}
