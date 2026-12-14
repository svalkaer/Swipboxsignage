// SwipBox signage player. One browser window = one screen.
// URL: /player?slot=1   (slot 2 for the second HDMI output on a Pi 5)
// Admin preview: /player?preview=<layout id>  (uses the admin session cookie)
(() => {
  const params = new URLSearchParams(location.search);
  const slot = params.get('slot') || '1';
  const preview = params.get('preview');
  const TOKEN_KEY = `signage.token.${slot}`;
  const CONFIG_KEY = `signage.config.${slot}`;
  const POLL_MS = 30000;
  const DATA_REFRESH_MS = 60000;
  const stage = document.getElementById('stage');
  let grid = 12, cleanups = [], rotateTimer = null, version = null;

  // ---------- helpers ----------
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const store = {
    get: k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage full or blocked */ } },
    del: k => { try { localStorage.removeItem(k); } catch { } },
  };
  const fit = () => { stage.style.transform = `scale(${Math.min(innerWidth / 1920, innerHeight / 1080)})`; };
  addEventListener('resize', fit); fit();

  async function api(path) {
    const headers = {};
    const token = store.get(TOKEN_KEY);
    if (token && !preview) headers.Authorization = `Bearer ${token}`;
    const r = await fetch(path, { headers, cache: 'no-store' });
    if (r.status === 401) { const e = new Error('unauthorized'); e.status = 401; throw e; }
    if (!r.ok) throw new Error(`${r.status}`);
    return r.json();
  }

  // ---------- widget renderers: (box, config, ctx) -> optional cleanup ----------
  const WX = { 0: ['☀️', 'Klart'], 1: ['🌤️', 'Let skyet'], 2: ['⛅', 'Delvis skyet'], 3: ['☁️', 'Overskyet'], 45: ['🌫️', 'Tåge'], 48: ['🌫️', 'Tåge'],
    51: ['🌦️', 'Støvregn'], 53: ['🌦️', 'Støvregn'], 55: ['🌦️', 'Støvregn'], 61: ['🌧️', 'Regn'], 63: ['🌧️', 'Regn'], 65: ['🌧️', 'Kraftig regn'],
    66: ['🌧️', 'Isslag'], 67: ['🌧️', 'Isslag'], 71: ['🌨️', 'Sne'], 73: ['🌨️', 'Sne'], 75: ['❄️', 'Kraftig sne'], 77: ['🌨️', 'Snekorn'],
    80: ['🌦️', 'Byger'], 81: ['🌧️', 'Byger'], 82: ['⛈️', 'Kraftige byger'], 85: ['🌨️', 'Snebyger'], 86: ['🌨️', 'Snebyger'],
    95: ['⛈️', 'Torden'], 96: ['⛈️', 'Torden'], 99: ['⛈️', 'Torden'] };
  const wx = code => WX[code] || ['🌡️', ''];

  const R = {
    clock(box, c) {
      const tick = () => {
        const d = new Date();
        const t = d.toLocaleTimeString(c.locale, { timeZone: c.timezone, hour: '2-digit', minute: '2-digit', ...(c.seconds ? { second: '2-digit' } : {}) });
        const date = c.show_date ? `<div class="clock-date">${esc(d.toLocaleDateString(c.locale, { timeZone: c.timezone, weekday: 'long', day: 'numeric', month: 'long' }))}</div>` : '';
        box.innerHTML = `<div class="clock-time">${esc(t)}</div>${date}`;
      };
      tick();
      const id = setInterval(tick, 1000);
      return () => clearInterval(id);
    },
    weather(box, c, ctx) {
      return ctx.data(d => {
        const days = d.daily.time.slice(1, 4).map((t, i) => {
          const day = new Date(t).toLocaleDateString('da-DK', { weekday: 'short' });
          return `<div class="wx-day">${esc(day)}<b>${wx(d.daily.weather_code[i + 1])[0]}</b>${Math.round(d.daily.temperature_2m_max[i + 1])}° / ${Math.round(d.daily.temperature_2m_min[i + 1])}°</div>`;
        }).join('');
        const [icon, label] = wx(d.current.weather_code);
        box.innerHTML = `<div class="wx-title">${esc(c.title)} · ${esc(label)}</div>
          <div class="wx-now"><span class="wx-icon">${icon}</span><span class="wx-temp">${Math.round(d.current.temperature_2m)}°</span>
          <span class="wx-wind">Vind ${Math.round(d.current.wind_speed_10m)} m/s</span></div><div class="wx-days">${days}</div>`;
      });
    },
    rss(box, c, ctx) {
      return ctx.data(d => {
        const title = d.title ? `<div class="rss-title">${esc(d.title)}</div>` : '';
        if (c.mode === 'ticker') {
          const text = d.items.map(esc).join('   •   ');
          box.innerHTML = `<div class="rss-ticker"><span style="animation-duration:${Math.max(20, text.length / 6)}s">${text}</span></div>`;
        } else {
          box.innerHTML = `${title}<ul class="rss-list">${d.items.map(i => `<li>${esc(i)}</li>`).join('')}</ul>`;
        }
      });
    },
    text(box, c) {
      box.innerHTML = `<div class="text" style="font-size:${Number(c.size) || 48}px;text-align:${esc(c.align)}">${esc(c.text)}</div>`;
    },
    media(box, c) {
      box.parentElement.classList.add('full');
      const fitCss = `object-fit:${c.fit === 'contain' ? 'contain' : 'cover'}`;
      box.innerHTML = /\.(mp4|webm)(\?|$)/i.test(c.url)
        ? `<video src="${esc(c.url)}" style="${fitCss}" autoplay muted loop playsinline></video>`
        : `<img src="${esc(c.url)}" style="${fitCss}" alt="">`;
    },
    webpage(box, c) {
      box.parentElement.classList.add('full');
      const load = () => { box.innerHTML = `<iframe src="${esc(c.url)}" sandbox="allow-scripts allow-same-origin allow-forms" referrerpolicy="no-referrer"></iframe>`; };
      load();
      const mins = Number(c.refresh_minutes) || 0;
      if (mins > 0) { const id = setInterval(load, mins * 60000); return () => clearInterval(id); }
    },
  };

  // ---------- layout rendering ----------
  function clear() {
    cleanups.forEach(f => { try { f(); } catch { } }); cleanups = []; stage.innerHTML = '';
    stage.style.background = ''; stage.style.removeProperty('--tile-alpha');
  }

  function renderBackground(bg = {}) {
    if (bg.color) stage.style.background = bg.color;
    stage.style.setProperty('--tile-alpha', (bg.tile_opacity ?? 100) / 100);
    if (!bg.url) return;
    const img = document.createElement('img');
    img.className = 'bg'; img.alt = ''; img.src = bg.url;
    Object.assign(img.style, {
      objectFit: bg.fit === 'contain' ? 'contain' : 'cover',
      opacity: (bg.opacity ?? 100) / 100,
      filter: bg.blur ? `blur(${bg.blur}px)` : '',
      transform: bg.blur ? 'scale(1.05)' : '', // hide the soft edges blur creates
    });
    stage.appendChild(img);
  }

  // per-tile colours and opacity; an invalid colour is ignored by the browser and the default shows
  function styleBox(el, box, c) {
    if (el.classList.contains('full')) return; // image / web page tiles have no panel
    const alpha = c.opacity == null ? 'var(--tile-alpha, 1)' : Number(c.opacity) / 100;
    if (c.background) box.style.background = `color-mix(in srgb, ${c.background} calc(${alpha} * 100%), transparent)`;
    else if (c.opacity != null) box.style.background = `rgba(22, 33, 46, ${alpha})`;
    if (c.text_color) box.style.color = c.text_color;
  }

  function renderLayout(layout) {
    clear();
    renderBackground(layout.background);
    for (const t of layout.tiles) {
      const el = document.createElement('div');
      el.className = 'tile';
      Object.assign(el.style, { left: `${t.x / grid * 100}%`, top: `${t.y / grid * 100}%`, width: `${t.w / grid * 100}%`, height: `${t.h / grid * 100}%` });
      const box = document.createElement('div');
      box.className = 'box';
      el.appendChild(box);
      stage.appendChild(el);
      const r = R[t.widget];
      if (!r) continue;
      const ctx = {
        // load server-side data, cache it locally, keep showing the last good copy when offline
        data(draw) {
          const key = `signage.data.${layout.id}.${t.id}`;
          const path = preview ? `/api/admin/tile/${layout.id}/${t.id}` : `/api/player/tile/${layout.id}/${t.id}`;
          const cachedData = store.get(key);
          if (cachedData) draw(cachedData); else box.innerHTML = '<div class="msg" style="font-size:28px">Henter data …</div>';
          const load = async () => {
            try { const d = await api(path); store.set(key, d); el.classList.remove('stale'); draw(d); }
            catch { el.classList.add('stale'); }
          };
          load();
          const id = setInterval(load, DATA_REFRESH_MS);
          return () => clearInterval(id);
        },
      };
      try { const c = r(box, t.config || {}, ctx); if (typeof c === 'function') cleanups.push(c); }
      catch (e) { box.textContent = `Widget error: ${e.message}`; }
      styleBox(el, box, t.config || {});
    }
  }

  function play(items) {
    clearTimeout(rotateTimer);
    if (!items.length) { clear(); stage.innerHTML = '<div class="msg">Ingen playlist tildelt denne skærm</div>'; return; }
    let i = 0;
    const next = () => {
      renderLayout(items[i].layout);
      if (items.length > 1) rotateTimer = setTimeout(next, items[i].seconds * 1000);
      i = (i + 1) % items.length;
    };
    next();
  }

  function apply(cfg) {
    if (cfg.version === version) return;
    version = cfg.version;
    grid = cfg.grid || 12;
    play(cfg.items);
  }

  // ---------- pairing ----------
  async function pair() {
    clear();
    let p;
    try { p = await (await fetch('/api/pair', { method: 'POST' })).json(); }
    catch { stage.innerHTML = '<div class="msg">Kan ikke nå signage-serveren …</div>'; setTimeout(pair, 10000); return; }
    stage.innerHTML = `<div class="pair"><div class="hint">Indtast koden i SwipBox Signage admin</div>
      <div class="code">${esc(p.code)}</div><div class="meta">${esc(location.host)} · skærm ${esc(slot)}</div></div>`;
    const started = Date.now();
    const poll = async () => {
      if (Date.now() - started > 14 * 60000) return pair(); // code about to expire: get a new one
      try {
        const r = await fetch(`/api/pair/${encodeURIComponent(p.nonce)}`, { cache: 'no-store' });
        if (r.status === 404) return pair();
        const j = await r.json();
        if (j.token) { store.set(TOKEN_KEY, j.token); return start(); }
      } catch { }
      setTimeout(poll, 3000);
    };
    poll();
  }

  // ---------- main loop ----------
  async function poll() {
    try {
      const cfg = await api('/api/player/config');
      store.set(CONFIG_KEY, cfg);
      apply(cfg);
    } catch (e) {
      if (e.status === 401) { store.del(TOKEN_KEY); store.del(CONFIG_KEY); version = null; return pair(); }
      // network/server down: keep showing what we have
    }
    setTimeout(poll, POLL_MS);
  }

  async function start() {
    if (!store.get(TOKEN_KEY)) return pair();
    const cached = store.get(CONFIG_KEY);
    if (cached) apply(cached);
    poll();
  }

  async function startPreview() {
    // live preview: the admin editor posts its unsaved layout on every change
    let live = false;
    addEventListener('message', e => { if (e.origin === location.origin && e.data?.layout) { live = true; renderLayout(e.data.layout); } });
    try {
      const layout = await api(`/api/admin/layouts/${encodeURIComponent(preview)}`);
      if (!live) renderLayout(layout); // an edit that arrived first wins over the saved copy
    } catch { if (!live) stage.innerHTML = '<div class="msg">Preview kræver login i admin</div>'; }
  }

  if (!preview && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => { });
  preview ? startPreview() : start();
})();
