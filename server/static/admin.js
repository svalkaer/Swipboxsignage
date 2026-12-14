// SwipBox Digital Signage admin. Plain JS, no build step.
const main = document.getElementById('main');
let REG = null; // widget registry from the server

// ---------- helpers ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) { if (k in el && k !== 'list') el[k] = v; else el.setAttribute(k, v); }
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('show'), 2500);
}
async function api(path, opts = {}) {
  const init = { method: opts.method || 'GET', headers: {} };
  if (opts.body instanceof FormData) init.body = opts.body;
  else if (opts.body !== undefined) { init.body = JSON.stringify(opts.body); init.headers['Content-Type'] = 'application/json'; }
  const r = await fetch(path, init);
  if (r.status === 401 && path !== '/api/login') { showLogin(); throw new Error('Not logged in'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = typeof j.detail === 'string' ? j.detail : Array.isArray(j.detail) ? j.detail.map(d => `${d.loc.slice(1).join('.')}: ${d.msg}`).join('; ') : r.statusText;
    toast(msg); throw new Error(msg);
  }
  return j;
}
const select = (items, value, onchange, placeholder = '— none —') =>
  h('select', { onchange }, h('option', { value: '' }, placeholder),
    items.map(i => h('option', { value: i.id, selected: String(i.id) === String(value) }, i.name)));

// ---------- login ----------
function showLogin() {
  document.querySelector('header').style.display = 'none';
  const pw = h('input', { type: 'password', placeholder: 'Admin password', autofocus: true });
  const go = async e => {
    e.preventDefault();
    try { await api('/api/login', { method: 'POST', body: { password: pw.value } }); location.reload(); } catch { }
  };
  main.replaceChildren(h('form', { class: 'card login', onsubmit: go }, h('h2', {}, 'SwipBox Digital Signage'), pw, h('button', {}, 'Log in')));
}
document.getElementById('logout').onclick = async () => { await api('/api/logout', { method: 'POST' }); location.reload(); };

// ---------- screens ----------
async function screens() {
  const [list, playlists] = await Promise.all([api('/api/admin/screens'), api('/api/admin/playlists')]);
  const now = Date.now() / 1000;
  const code = h('input', { placeholder: '6-digit code', maxLength: 6, size: 10 });
  const name = h('input', { placeholder: 'Screen name, e.g. Support 1' });
  let newPl = '';
  const pair = async () => {
    await api('/api/admin/screens', { method: 'POST', body: { code: code.value, name: name.value, playlist_id: newPl ? +newPl : null } });
    toast('Screen paired'); screens();
  };
  main.replaceChildren(
    h('h2', {}, 'Screens'),
    h('div', { class: 'card' }, h('h3', {}, 'Pair a new screen'),
      h('p', { class: 'muted' }, 'A new player shows a 6-digit code. Enter it here within 15 minutes.'),
      h('div', { class: 'row' }, code, name, select(playlists, '', e => { newPl = e.target.value; }, '— playlist —'), h('button', { onclick: pair }, 'Pair'))),
    h('div', { class: 'card' }, h('table', {},
      h('tr', {}, h('th', {}, 'Status'), h('th', {}, 'Name'), h('th', {}, 'Playlist'), h('th', {}, 'Last seen'), h('th')),
      list.length ? list.map(s => {
        const online = s.last_seen && now - s.last_seen < 90;
        const nm = h('input', { value: s.name, onchange: () => save() });
        let pl = s.playlist_id ?? '';
        const save = async () => { await api(`/api/admin/screens/${s.id}`, { method: 'PUT', body: { name: nm.value, playlist_id: pl ? +pl : null } }); toast('Saved'); };
        return h('tr', {},
          h('td', {}, h('span', { class: `dot ${online ? 'on' : ''}` }), online ? 'Online' : 'Offline'),
          h('td', {}, nm),
          h('td', {}, select(playlists, pl, e => { pl = e.target.value; save(); })),
          h('td', { class: 'muted' }, s.last_seen ? new Date(s.last_seen * 1000).toLocaleString() : 'never'),
          h('td', {}, h('button', { class: 'danger small', onclick: async () => {
            if (!confirm(`Revoke "${s.name}"? The screen goes back to showing a pairing code.`)) return;
            await api(`/api/admin/screens/${s.id}`, { method: 'DELETE' }); screens();
          } }, 'Revoke')));
      }) : h('tr', {}, h('td', { colSpan: 5, class: 'muted' }, 'No screens yet.')))));
}

// ---------- playlists ----------
async function playlists() {
  const [list, layouts] = await Promise.all([api('/api/admin/playlists'), api('/api/admin/layouts')]);
  const card = p => {
    const name = h('input', { value: p.name });
    const rows = h('div');
    const addRow = (it = { layout_id: layouts[0]?.id, seconds: 30 }) => {
      let lid = it.layout_id;
      const sec = h('input', { type: 'number', min: 5, value: it.seconds });
      const row = h('div', { class: 'row', style: 'margin-bottom:6px' },
        select(layouts, lid, e => { lid = e.target.value; row.lid = lid; }, '— layout —'), sec, h('span', { class: 'muted' }, 'seconds'),
        h('button', { class: 'ghost small', onclick: () => row.remove() }, 'Remove'));
      row.lid = lid; row.sec = sec;
      rows.append(row);
    };
    p.items.forEach(addRow);
    const save = async () => {
      const items = [...rows.children].filter(r => r.lid).map(r => ({ layout_id: +r.lid, seconds: +r.sec.value }));
      const body = { name: name.value, items };
      if (p.id) await api(`/api/admin/playlists/${p.id}`, { method: 'PUT', body });
      else await api('/api/admin/playlists', { method: 'POST', body });
      toast('Playlist saved'); playlists();
    };
    return h('div', { class: 'card' },
      h('div', { class: 'row', style: 'margin-bottom:10px' }, name,
        p.id && h('button', { class: 'danger small', onclick: async () => { if (confirm('Delete playlist?')) { await api(`/api/admin/playlists/${p.id}`, { method: 'DELETE' }); playlists(); } } }, 'Delete')),
      rows,
      h('div', { class: 'row' }, h('button', { class: 'ghost small', onclick: () => addRow() }, '+ Layout'), h('button', { onclick: save }, 'Save')));
  };
  main.replaceChildren(h('div', {}, h('h2', {}, 'Playlists'),
    layouts.length ? null : h('p', { class: 'muted' }, 'Create a layout first.'),
    list.map(card), card({ name: 'New playlist', items: [] })));
}

// ---------- layouts ----------
let currentLayout = null;
async function layouts() {
  REG = REG || await api('/api/admin/widgets');
  const [list, mediaList] = await Promise.all([api('/api/admin/layouts'), api('/api/admin/media')]);
  if (currentLayout && !list.find(l => l.id === currentLayout)) currentLayout = null;
  const sel = list.find(l => l.id === currentLayout);
  main.replaceChildren(h('h2', {}, 'Layouts'), h('div', { class: 'split' },
    h('div', { class: 'list' },
      list.map(l => h('button', { class: l.id === currentLayout ? 'active' : '', onclick: () => { currentLayout = l.id; layouts(); } }, l.name)),
      h('button', { onclick: async () => { const r = await api('/api/admin/layouts', { method: 'POST', body: { name: 'New layout', tiles: [] } }); currentLayout = r.id; layouts(); } }, '+ New layout')),
    sel ? editor(sel, mediaList) : h('p', { class: 'muted' }, 'Pick or create a layout.')));
}

function configField(key, spec, value, set) {
  const v = value ?? spec.default;
  let input;
  if (spec.type === 'bool') input = h('input', { type: 'checkbox', checked: !!v, onchange: e => set(e.target.checked) });
  else if (spec.type === 'select') input = h('select', { onchange: e => set(e.target.value) }, spec.options.map(o => h('option', { value: o, selected: o === v }, o)));
  else if (spec.type === 'text') input = h('textarea', { value: v ?? '', oninput: e => set(e.target.value) });
  else if (spec.type === 'color') input = h('input', { type: 'color', value: v || '#000000', oninput: e => set(e.target.value) });
  else if (spec.type === 'percent') { // null = follow the layout
    const out = h('span', { class: 'muted' }, v == null ? 'layout' : `${v}%`);
    const range = h('input', { type: 'range', min: 0, max: 100, value: v ?? 100, oninput: e => { set(+e.target.value); out.textContent = `${e.target.value}%`; } });
    const reset = e => { set(null); range.value = 100; out.textContent = 'layout'; e.target.dispatchEvent(new Event('change', { bubbles: true })); };
    input = h('div', { class: 'row' }, range, out, h('button', { type: 'button', class: 'ghost small', onclick: reset }, 'Reset'));
  }
  else if (spec.type === 'number') input = h('input', { type: 'number', step: 'any', value: v, oninput: e => set(e.target.value === '' ? null : +e.target.value), style: 'width:auto' });
  else input = h('input', { value: v ?? '', oninput: e => set(e.target.value) });
  return h('label', {}, key.replace(/_/g, ' '), input);
}

function backgroundCard(bg, mediaList) {
  const images = mediaList.filter(m => !/\.(mp4|webm)$/.test(m.name));
  const slider = (k, max, unit) => {
    const out = h('span', { class: 'muted' }, `${bg[k]}${unit}`);
    return h('label', {}, k.replace(/_/g, ' '), h('div', { class: 'row' },
      h('input', { type: 'range', min: 0, max, value: bg[k], oninput: e => { bg[k] = +e.target.value; out.textContent = `${bg[k]}${unit}`; } }), out));
  };
  return h('div', { class: 'card' }, h('h3', {}, 'Background'),
    h('div', { class: 'cfg' },
      h('label', {}, 'image', h('select', { onchange: e => { bg.url = e.target.value; } },
        h('option', { value: '' }, '— none —'), images.map(m => h('option', { value: m.url, selected: m.url === bg.url }, m.name)))),
      h('label', {}, 'fit', h('select', { onchange: e => { bg.fit = e.target.value; } },
        ['cover', 'contain'].map(o => h('option', { value: o, selected: o === bg.fit }, o)))),
      slider('opacity', 100, '%'), slider('blur', 20, 'px'),
      h('label', {}, 'background colour', h('input', { type: 'color', value: bg.color, oninput: e => { bg.color = e.target.value; } })),
      slider('tile_opacity', 100, '%')),
    h('p', { class: 'muted' }, 'Upload images under Media. Opacity fades the image into the background colour; lower tile opacity lets the image show through the tiles.'));
}

function editor(layout, mediaList) {
  const name = h('input', { value: layout.name });
  const tiles = structuredClone(layout.tiles);
  const bg = { url: '', fit: 'cover', opacity: 100, blur: 0, color: '#0e1621', tile_opacity: 100, ...layout.background };
  const box = h('div');
  const frame = h('iframe', { class: 'preview', src: `/player?preview=${layout.id}`, onload: () => push() });
  const G = REG.grid;
  const push = () => frame.contentWindow?.postMessage({ layout: { id: layout.id, tiles, background: bg } }, location.origin);

  const renderTiles = () => { box.replaceChildren(...tiles.map((t, idx) => {
    const spec = REG.widgets[t.widget].schema;
    for (const [k, s] of Object.entries(spec)) if (t.config[k] === undefined) t.config[k] = s.default;
    const num = (k, min, max) => h('label', { class: 'muted' }, `${k} `, h('input', { type: 'number', min, max, value: t[k], oninput: e => { t[k] = +e.target.value; } }));
    return h('div', { class: 'tile-row' },
      h('div', { class: 'row' },
        h('select', { onchange: e => { t.widget = e.target.value; t.config = {}; renderTiles(); } },
          Object.entries(REG.widgets).map(([k, w]) => h('option', { value: k, selected: k === t.widget }, w.label))),
        num('x', 0, G - 1), num('y', 0, G - 1), num('w', 1, G), num('h', 1, G),
        h('button', { class: 'ghost small', onclick: () => { tiles.splice(idx, 1); renderTiles(); } }, 'Remove')),
      h('div', { class: 'cfg' }, Object.entries(spec).map(([k, s]) => configField(k, s, t.config[k], v => { t.config[k] = v; }))));
  })); push(); };
  renderTiles();

  const save = async () => {
    await api(`/api/admin/layouts/${layout.id}`, { method: 'PUT', body: { name: name.value, tiles, background: bg } });
    toast('Layout saved'); frame.src = frame.src;
  };
  const add = () => { tiles.push({ id: Math.random().toString(36).slice(2, 10), widget: 'clock', x: 0, y: 0, w: 4, h: 3, config: {} }); renderTiles(); };
  const del = async () => { if (confirm('Delete layout?')) { await api(`/api/admin/layouts/${layout.id}`, { method: 'DELETE' }); currentLayout = null; layouts(); } };

  return h('div', { oninput: push, onchange: push }, // bubbles up after each field's own handler
    h('div', { class: 'card' },
      h('div', { class: 'row', style: 'margin-bottom:12px' }, name, h('button', { onclick: save }, 'Save'), h('button', { class: 'danger small', onclick: del }, 'Delete')),
      h('p', { class: 'muted' }, `Grid is ${G}×${G} on a 1920×1080 screen. x/y = top-left cell, w/h = size in cells.`),
      box, h('button', { class: 'ghost small', onclick: add }, '+ Tile')),
    backgroundCard(bg, mediaList),
    h('div', { class: 'card' }, h('h3', {}, 'Preview'),
      h('p', { class: 'muted' }, 'Updates live. Weather and RSS data for new tiles appear after Save.'), frame));
}

// ---------- media ----------
async function media() {
  const list = await api('/api/admin/media');
  const file = h('input', { type: 'file', accept: 'image/*,video/mp4,video/webm' });
  const upload = async () => {
    if (!file.files[0]) return;
    const fd = new FormData(); fd.append('file', file.files[0]);
    await api('/api/admin/media', { method: 'POST', body: fd }); toast('Uploaded'); media();
  };
  main.replaceChildren(h('h2', {}, 'Media'),
    h('div', { class: 'card row' }, file, h('button', { onclick: upload }, 'Upload'),
      h('span', { class: 'muted' }, 'Use the URL in an Image / video tile.')),
    h('div', { class: 'media-grid' }, list.map(m => h('div', { class: 'card' },
      /\.(mp4|webm)$/.test(m.name) ? h('video', { src: m.url, muted: true }) : h('img', { src: m.url, alt: '' }),
      h('code', {}, m.url), h('div', { class: 'row', style: 'margin-top:6px' },
        h('span', { class: 'muted' }, `${(m.size / 1048576).toFixed(1)} MB`),
        h('button', { class: 'ghost small', onclick: () => navigator.clipboard?.writeText(m.url).then(() => toast('Copied')) }, 'Copy URL'),
        h('button', { class: 'danger small', onclick: async () => { if (confirm('Delete file?')) { await api(`/api/admin/media/${m.name}`, { method: 'DELETE' }); media(); } } }, 'Delete'))))));
}

// ---------- router ----------
const TABS = { screens, playlists, layouts, media };
function go(tab) {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === tab));
  location.hash = tab;
  TABS[tab]().catch(() => { });
}
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => go(b.dataset.tab));
go(TABS[location.hash.slice(1)] ? location.hash.slice(1) : 'screens');
