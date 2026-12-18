'use strict';
// Reeve, new design ("The orb is the page"). One page, two modes: day (Sand and ink) and night (Midnight neon).
// All figures come from the Mac mini's API behind the PIN. Nothing private is in this file.
(() => {
  const API = String(window.REEVE_API || '').replace(/\/$/, '');
  const TOKEN_KEY = 'reeve.token', MODE_KEY = 'reeve.mode';
  const CHAT_URL = 'https://claude.ai/messages';
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const plain = (s) => String(s ?? '').replace(/\*\*|`|_/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').trim();
  const token = () => localStorage.getItem(TOKEN_KEY);

  async function api(path, opts = {}) {
    const headers = { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(token() ? { Authorization: `Bearer ${token()}` } : {}) };
    const res = await fetch(API + path, { ...opts, headers, cache: 'no-store', credentials: 'omit' });
    let body = null; try { body = await res.json(); } catch {}
    if (res.status === 401 && !path.startsWith('/api/unlock')) { localStorage.removeItem(TOKEN_KEY); showLock(); throw new Error('unauthorized'); }
    return { status: res.status, body };
  }

  // ---------- day and night: sunrise and sunset in Frisco, TX (worked out here, no lookup) ----------
  const LAT = 33.15, LNG = -96.82, RAD = Math.PI / 180;
  function sunEvents(now) {
    const jd = now / 864e5 + 2440587.5, n0 = Math.round(jd - 2451545.0 + LNG / 360), out = [];
    for (const n of [n0 - 1, n0, n0 + 1]) {
      const js = n - LNG / 360, M = ((357.5291 + 0.98560028 * js) % 360 + 360) % 360;
      const C = 1.9148 * Math.sin(M * RAD) + 0.02 * Math.sin(2 * M * RAD) + 0.0003 * Math.sin(3 * M * RAD);
      const lam = ((M + C + 180 + 102.9372) % 360) * RAD;
      const transit = 2451545.0 + js + 0.0053 * Math.sin(M * RAD) - 0.0069 * Math.sin(2 * lam);
      const dec = Math.asin(Math.sin(lam) * Math.sin(23.44 * RAD));
      const w = Math.acos((Math.sin(-0.83 * RAD) - Math.sin(LAT * RAD) * Math.sin(dec)) / (Math.cos(LAT * RAD) * Math.cos(dec))) / RAD;
      const ms = (j) => (j - 2440587.5) * 864e5;
      out.push({ t: ms(transit - w / 360), day: true }, { t: ms(transit + w / 360), day: false });
    }
    return out.sort((a, b) => a.t - b.t);
  }
  function applyMode() {
    const now = Date.now(), ev = sunEvents(now);
    const last = ev.filter((e) => e.t <= now).pop(), next = ev.find((e) => e.t > now);
    const natural = last && last.day ? 'day' : 'night';
    let saved = null; try { saved = JSON.parse(localStorage.getItem(MODE_KEY) || 'null'); } catch {}
    if (saved && !(saved.until > now)) { saved = null; localStorage.removeItem(MODE_KEY); }
    const mode = saved ? saved.mode : natural;
    root.dataset.mode = mode;
    const at = new Date(next.t).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit' });
    // The button names what pressing it does, not the mode you are in.
    const b = $('mode-btn'); b.textContent = mode === 'day' ? 'Switch to night' : 'Switch to day';
    b.setAttribute('aria-label', `Switch to ${mode === 'day' ? 'night' : 'day'} mode until ${next.day ? 'sunrise' : 'sunset'} in Frisco at ${at}`);
    b.title = `${next.day ? 'Sunrise' : 'Sunset'} in Frisco at ${at} CT. Tap to flip until then.`;
    return { mode, natural, next };
  }
  $('mode-btn').addEventListener('click', () => {
    const { mode, natural, next } = applyMode(), want = mode === 'day' ? 'night' : 'day';
    if (want === natural) localStorage.removeItem(MODE_KEY); else localStorage.setItem(MODE_KEY, JSON.stringify({ mode: want, until: next.t }));
    applyMode(); paintAll();
  });

  // ---------- lock (PIN) ----------
  let pin = '', busy = false;
  const dots = () => [...$('dots').children].forEach((d, i) => d.classList.toggle('on', i < pin.length));
  const msg = (t) => { $('lock-msg').textContent = t; };
  const keys = (on) => $('keypad').setAttribute('aria-disabled', on ? 'false' : 'true');
  const wait = (ms) => { const m = Math.ceil(ms / 60000); return m >= 120 ? `${Math.round(m / 60)} hours` : m > 1 ? `${m} minutes` : 'a minute'; };
  function lockState(s) {
    if (s.hard) { keys(false); msg('Locked after too many wrong tries. Reset it on the Mac mini.'); return; }
    if (s.locked && s.lockedUntil > Date.now()) { keys(false); msg(`Too many wrong tries. Try again in ${wait(s.lockedUntil - Date.now())}.`); return; }
    keys(true);
  }
  async function showLock() {
    stopTimers(); $('page').hidden = true; $('lock').hidden = false; pin = ''; dots(); msg('');
    try {
      const { body } = await api('/api/status');
      if (!body.setUp) { keys(false); msg('Reeve is not set up yet. Open the setup page on the Mac mini.'); return; }
      lockState(body);
    } catch { keys(false); msg("Can't reach Reeve right now. The Mac mini may be offline."); }
  }
  async function submitPin() {
    if (busy) return; busy = true; keys(false);
    try {
      const { status, body } = await api('/api/unlock', { method: 'POST', body: JSON.stringify({ method: 'pin', values: [pin] }) });
      pin = ''; dots();
      if (status === 200 && body.token) { localStorage.setItem(TOKEN_KEY, body.token); msg(''); await enter(); return; }
      if (body && body.error === 'locked') lockState(body); else { keys(true); msg("That PIN didn't match."); }
    } catch { keys(true); msg("Can't reach Reeve right now."); }
    finally { busy = false; }
  }
  function press(k) {
    if (busy || $('keypad').getAttribute('aria-disabled') === 'true') return;
    if (k === 'del') { pin = pin.slice(0, -1); dots(); return; }
    if (!/^\d$/.test(k) || pin.length >= 6) return;
    pin += k; dots(); msg('');
    if (pin.length === 6) setTimeout(submitPin, 120);
  }
  $('keypad').addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (b) press(b.dataset.k); });
  document.addEventListener('keydown', (e) => { if ($('lock').hidden) return; if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('del'); });
  $('lock-btn').addEventListener('click', async () => { try { await api('/api/lock', { method: 'POST', body: '{}' }); } catch {} localStorage.removeItem(TOKEN_KEY); showLock(); });

  // ---------- data ----------
  let data = null, fin = null, hist = null, hist1m = null, sys = null, targets = null, sel = 'home', moneyView = 'chart';
  const usd = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Math.abs(n) < 1 ? 5 : 2 });
  const usd0 = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  const pct = (n) => `${n < 0 ? '−' : '+'}${Math.abs(n).toFixed(Math.abs(n) < 10 ? 1 : 0)}%`;
  const isOpen = (r) => !/^(closed|done)$/i.test(plain(r.status));
  const isParked = (r) => /^(backlog|deferred)$/i.test(plain(r.status));
  const mine = (r) => /^wes\b/i.test(plain(r.owner));
  const iso = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  function due(r) {
    const d = plain(r.due);
    if (/^asap$/i.test(d)) return { rank: 0, label: 'ASAP', date: iso(new Date()) };
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      const days = Math.round((new Date(d + 'T12:00') - new Date(iso(new Date()) + 'T12:00')) / 864e5);
      return { rank: days <= 0 ? 0.5 : days, date: d, label: days < 0 ? `${-days} day${days === -1 ? '' : 's'} overdue` : days === 0 ? 'due today' : days === 1 ? 'due tomorrow' : `due in ${days} days` };
    }
    return { rank: 9999, label: '' };
  }
  const openLoops = () => (data ? data.loops.filter((r) => isOpen(r) && !isParked(r)) : []);
  const sorted = () => openLoops().slice().sort((a, b) => due(a).rank - due(b).rank || (mine(b) - mine(a)));
  // Briefing: "**Label:** text" paragraphs become cards; bullets under "**Needs you**" are counted.
  function briefParts() {
    const md = data ? String(data.briefing || '') : '', cards = [], needs = [];
    let inNeeds = false;
    for (const raw of md.split('\n')) {
      const l = raw.trim();
      const head = /^\*\*([^*]+)\*\*\s*$/.exec(l);
      if (head) { inNeeds = /needs you/i.test(head[1]); continue; }
      if (/^#/.test(l)) { inNeeds = false; continue; }
      const b = /^[-*]\s+(.*)$/.exec(l);
      if (b) { if (inNeeds) needs.push(plain(b[1])); continue; }
      const m = /^\*\*([^*:]+):\*\*\s*(.+)$/.exec(l);
      if (m) cards.push({ label: plain(m[1]), text: plain(m[2]) });
    }
    return { cards, needs };
  }
  const todayEvents = () => (data ? data.next.filter((e) => e.date === iso(new Date())) : []);

  // ---------- painting ----------
  function setSel(s) { sel = s; root.dataset.sel = s; paintAll(); }
  document.querySelector('.stage').addEventListener('click', (e) => { const b = e.target.closest('[data-sel]'); if (b) setSel(b.dataset.sel === sel && sel !== 'home' ? 'home' : b.dataset.sel); });

  function paintTiles() {
    const bp = briefParts(), open = openLoops();
    $('tile-brief').textContent = data ? (bp.needs.length ? `${bp.needs.length} for you` : `${bp.cards.length} notes`) : '—';
    $('tile-loops').textContent = data ? `${open.length} open` : '—';
    $('tile-money').textContent = fin && fin.state === 'ok' && fin.est && fin.est.changePct != null ? pct(fin.est.changePct) : '—';
    const ok = sys && Object.values(sys.services).every(Boolean), homeOpen = open.filter((r) => /^home/i.test(plain(r.domain))).length;
    $('tile-house').textContent = !sys ? '—' : !ok ? 'Check' : homeOpen ? `${homeOpen} open` : 'All set';
  }
  function line() {
    const h = new Date().getHours(), part = h < 5 ? 'night' : h < 12 ? 'morning' : h < 17 ? 'afternoon' : h < 22 ? 'evening' : 'night';
    const hello = part === 'night' ? 'Still up, Wes.' : `Good ${part}, Wes.`;
    if (sel === 'money') {
      if (!fin || fin.state !== 'ok') return 'No holdings on file yet. Ask Claude for a Robinhood read.';
      if (!fin.est || fin.est.changePct == null) return 'Live prices are not available right now.';
      const live = fin.positions.filter((p) => p.live && p.live.changePct != null).sort((a, b) => b.live.changePct - a.live.changePct);
      const up = fin.est.changePct >= 0, lead = up ? live[0] : live[live.length - 1];
      return `You are ${up ? 'up' : 'down'} ${Math.abs(fin.est.changePct).toFixed(1)}% today.${lead ? ` ${lead.symbol} is ${up ? 'leading' : 'the weakest'}.` : ''}`;
    }
    if (sel === 'brief') { const n = briefParts().needs.length; return n ? `${n} thing${n === 1 ? ' needs' : 's need'} you in today's briefing.` : 'Nothing in the briefing needs you right now.'; }
    if (sel === 'loops') { const o = openLoops(), m = o.filter(mine).length; return `${o.length} loop${o.length === 1 ? ' is' : 's are'} open. ${m} ${m === 1 ? 'is' : 'are'} yours to close.`; }
    if (sel === 'house') { if (!sys) return 'Checking on the Mac mini.'; const bad = Object.entries({ 'Reeve core': sys.services.core, 'the voice engine': sys.services.voice, 'the speech service': sys.services.speech, 'the remote link': sys.services.remote }).filter(([, v]) => !v).map(([k]) => k); return bad.length ? `Something needs a look: ${bad.join(', ')}.` : 'The Mac mini is running and every Reeve service is up.'; }
    if (!data) return hello;
    const first = todayEvents()[0], top = sorted().filter(mine)[0], urgent = openLoops().filter((r) => mine(r) && due(r).rank <= 1).length;
    if (first) return `${hello} ${first.title} is at ${fmtTime(first.time)}${urgent ? `, and ${urgent} thing${urgent === 1 ? ' is' : 's are'} due` : ''}.`;
    if (urgent) return `${hello} ${urgent} thing${urgent === 1 ? ' is' : 's are'} due or overdue. First: ${clip(plain(top.item), 60)}.`;
    return `${hello} Nothing is due today.`;
  }
  const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
  const fmtTime = (t) => { if (t === 'all day') return 'all day'; const [h, m] = t.split(':').map(Number); return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`; };

  function paintToday() {
    const box = $('tl'); box.textContent = '';
    const now = new Date(), START = 7, END = 22, pos = (h) => Math.max(0, Math.min(100, (100 * (h - START)) / (END - START)));
    $('today-now').textContent = `Now ${now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
    box.appendChild(el('div', 'track'));
    for (const [h, t] of [[9, '9 AM'], [12, '12'], [15, '3 PM'], [18, '6 PM'], [21, '9']]) { const x = el('span', 'hr', t); x.style.left = pos(h) + '%'; box.appendChild(x); }
    const evs = todayEvents().filter((e) => e.time !== 'all day'), dues = openLoops().filter((r) => due(r).date === iso(now));
    evs.slice(0, 2).forEach((e, i) => {
      const [h, m] = e.time.split(':').map(Number), at = h + m / 60, bar = el('div', 'ev'); bar.style.left = pos(at) + '%'; bar.style.width = (100 / (END - START)) + '%'; box.appendChild(bar);
      if (i) return; const lab = el('div', 'lab' + (pos(at) > 60 ? ' r' : ''), `${fmtTime(e.time).replace(' ', ' ')} ${e.title}`); lab.style.left = (pos(at) > 60 ? pos(at) + 100 / (END - START) : pos(at)) + '%'; box.appendChild(lab);
    });
    if (dues.length) { const d = el('div', 'dot'); d.style.left = '98%'; d.title = dues.map((r) => plain(r.item)).join('; '); box.appendChild(d); if (!evs.length) { const lab = el('div', 'lab r', `Due today: ${clip(plain(dues[0].item), 34)}`); lab.style.left = '100%'; box.appendChild(lab); } }
    if (!evs.length && !dues.length) box.appendChild(el('div', 'none', data ? 'Nothing on the calendar and nothing due today.' : ''));
    const nowH = now.getHours() + now.getMinutes() / 60; if (nowH >= START && nowH <= END) { const n = el('div', 'now'); n.style.left = pos(nowH) + '%'; box.appendChild(n); }
  }
  function paintWeek() {
    const box = $('week'); box.textContent = '';
    const now = new Date(), mon = new Date(now); mon.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    let note = '';
    for (let i = 0; i < 7; i++) {
      const d = new Date(mon); d.setDate(mon.getDate() + i); const key = iso(d);
      const cell = el('div', key === iso(now) ? 'on' : ''); cell.appendChild(el('small', '', 'MTWTFSS'[i])); cell.appendChild(el('b', '', String(d.getDate())));
      const marks = el('em');
      const ev = data ? data.next.filter((e) => e.date === key) : [], du = openLoops().filter((r) => due(r).date === key);
      if (ev.length) marks.appendChild(el('i')); if (du.length) marks.appendChild(el('i', 'due'));
      if (!note && key >= iso(now) && du.length) note = `${clip(plain(du[0].item), 26)} due ${d.toLocaleDateString('en-US', { weekday: 'long' })}`;
      cell.title = [...ev.map((e) => e.title), ...du.map((r) => `Due: ${plain(r.item)}`)].join('; ');
      cell.appendChild(marks); box.appendChild(cell);
    }
    $('week-note').textContent = note || (data ? 'Nothing due this week' : '');
  }
  const NS = 'http://www.w3.org/2000/svg';
  function pointsFor(pts, W, H, padY) {
    const vals = pts.map((p) => p.v), lo = Math.min(...vals), hi = Math.max(...vals), span = hi - lo || 1;
    return pts.map((p, i) => `${((i / (pts.length - 1)) * W).toFixed(1)},${(H - padY - ((p.v - lo) / span) * (H - 2 * padY)).toFixed(1)}`);
  }
  function paintPortfolio() {
    const svg = $('port-svg'); svg.textContent = '';
    if (!hist1m || !hist1m.points || hist1m.points.length < 2) { $('port-pct').textContent = fin && fin.state !== 'ok' ? 'No read yet' : '—'; return; }
    $('port-pct').textContent = hist1m.changePct != null ? pct(hist1m.changePct) : '—';
    const p = pointsFor(hist1m.points, 240, 60, 6);
    const area = document.createElementNS(NS, 'polygon'); area.setAttribute('points', `${p.join(' ')} 240,60 0,60`); svg.appendChild(area);
    const ln = document.createElementNS(NS, 'polyline'); ln.setAttribute('points', p.join(' ')); svg.appendChild(ln);
  }

  function cell(cls, kids) { const c = el('div', 'cell' + (cls ? ' ' + cls : '')); kids.forEach((k) => k && c.appendChild(k)); return c; }
  function paintBand() {
    const band = $('band'), home = sel === 'home';
    $('cards').hidden = !home; band.hidden = home; if (home) return;
    band.textContent = '';
    if (sel === 'brief') {
      const bp = briefParts(), g = el('div', 'grid g3');
      const items = bp.cards.slice(0, 3);
      if (!items.length) g.appendChild(cell('', [el('b', '', 'No briefing yet'), el('p', '', 'Ask Claude for a fresh one.')]));
      items.forEach((c) => g.appendChild(cell('', [el('b', '', clip(c.label, 40)), el('p', '', c.text)])));
      band.appendChild(g);
      if (bp.needs.length) band.appendChild(el('p', 'note', `Needs you: ${bp.needs.map((n) => clip(n, 90)).join(' · ')}`));
    }
    if (sel === 'loops') {
      const g = el('div', 'grid g4'), rows = sorted().slice(0, 4);
      if (!rows.length) g.appendChild(cell('', [el('b', '', 'No open loops')]));
      rows.forEach((r, i) => { const d = due(r); g.appendChild(cell(i === 0 ? 'dark' : '', [el('b', '', clip(plain(r.item), 60)), el('p', '', [mine(r) ? 'Yours to close' : `With ${plain(r.owner).replace(/\bCoS\b/g, 'Reeve')}`, d.label].filter(Boolean).join(', '))])); });
      band.appendChild(g);
      const more = openLoops().length - rows.length; if (more > 0) band.appendChild(el('p', 'note', `${more} more in the classic view.`));
    }
    if (sel === 'house') {
      const g = el('div', 'grid g4'), s = sys ? sys.services : null, on = (v) => (v ? 'Up' : 'Down');
      const homeLoops = openLoops().filter((r) => /^home/i.test(plain(r.domain)));
      g.appendChild(cell('dark', [el('span', '', 'Mac mini'), el('span', 'num', sys ? `${sys.cpu}% busy` : '—'), el('p', '', sys ? `Memory ${sys.ram}%, disk ${sys.disk}%` : '')]));
      g.appendChild(cell('', [el('span', '', 'Reeve services'), el('span', 'num', s ? (Object.values(s).every(Boolean) ? 'All up' : 'Check') : '—'), el('p', '', s ? `Voice ${on(s.voice)}, speech ${on(s.speech)}, remote link ${on(s.remote)}` : '')]));
      g.appendChild(cell('', [el('span', '', 'Home to-dos'), el('span', 'num', data ? `${homeLoops.length} open` : '—'), el('p', '', homeLoops[0] ? clip(plain(homeLoops[0].item), 70) : 'Nothing open for the house.')]));
      g.appendChild(cell('', [el('span', '', 'Lights, locks, thermostat'), el('span', 'num', 'Ask Claude'), el('p', '', 'No home controls are wired into this page yet.')]));
      band.appendChild(g);
    }
    if (sel === 'money') paintMoney(band);
  }
  function paintMoney(band) {
    if (!fin || fin.state !== 'ok') { band.appendChild(cell('', [el('b', '', fin && fin.state === 'lapsed' ? 'The Robinhood sign-in lapsed' : 'No read yet'), el('p', '', 'Ask Claude for a Robinhood read.')])); return; }
    const e = fin.est, wrap = el('div', 'money'), lead = el('div', 'lead'), val = el('div', 'val');
    val.appendChild(el('b', '', e ? usd0(e.portfolio) : fin.summary.value));
    val.appendChild(el('span', 'pillt', e && e.changePct != null ? `${pct(e.changePct)} today` : 'from last read'));
    lead.appendChild(val);
    const btns = el('div', 'btns');
    [['chart', 'Portfolio'], ['targets', 'Vs. top target']].forEach(([k, t]) => { const b = el('button', '', t); b.type = 'button'; b.setAttribute('aria-pressed', String(moneyView === k)); b.addEventListener('click', () => { moneyView = k; if (k === 'targets') loadTargets(); paintBand(); }); btns.appendChild(b); });
    const rf = el('button', '', 'Refresh'); rf.type = 'button'; rf.addEventListener('click', async () => { rf.disabled = true; rf.textContent = 'Refreshing…'; await loadFinance(true); if (moneyView === 'targets') await loadTargets(true); }); btns.appendChild(rf);
    lead.appendChild(btns); wrap.appendChild(lead);
    if (moneyView === 'chart') {
      const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 360 100'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', 'Estimated portfolio value today');
      if (hist && hist.points && hist.points.length > 1) { const ln = document.createElementNS(NS, 'polyline'); ln.setAttribute('points', pointsFor(hist.points, 360, 100, 10).join(' ')); svg.appendChild(ln); }
      wrap.appendChild(svg);
      const chips = el('div', 'chips');
      fin.positions.forEach((p) => { const c = el('div'); c.appendChild(el('b', '', p.symbol)); const v = p.live && p.live.changePct != null ? pct(p.live.changePct) : p.today || '—'; c.appendChild(el('span', '', v)); chips.appendChild(c); });
      wrap.appendChild(chips);
    } else {
      const tg = el('div', 'tg');
      if (!targets || targets.state !== 'ok') tg.appendChild(el('div', '', 'Loading targets…'));
      else {
        const top = el('div'); top.appendChild(el('b', '', 'At top targets')); top.appendChild(el('span', '', `${usd0(targets.atTarget)} (${targets.multiple ? targets.multiple.toFixed(2) : '—'}×)`)); tg.appendChild(top);
        targets.rows.forEach((r) => { const c = el('div'); c.appendChild(el('b', '', r.symbol)); c.appendChild(el('span', '', r.high && r.price ? `${(r.high / r.price).toFixed(2)}×` : 'held')); tg.appendChild(c); });
      }
      wrap.appendChild(tg);
    }
    band.appendChild(wrap);
    const secs = new Date(fin.checked).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit', second: '2-digit' });
    band.appendChild(el('p', 'note', moneyView === 'targets'
      ? `The top target is the most optimistic analyst on each stock, not a forecast. Targets gathered ${targets && targets.fetched ? targets.fetched : 'earlier'}.`
      : `Estimate from live prices, updated ${secs} CT. Share counts from the Robinhood read of ${fin.updated}.`));
  }
  function paintAll() {
    root.dataset.sel = sel;
    paintTiles(); $('line').textContent = line(); paintToday(); paintWeek(); paintPortfolio(); paintBand();
    $('stamp').textContent = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
  }

  // ---------- loading ----------
  const get = async (p) => { const { status, body } = await api(p); return status === 200 ? body : null; };
  async function loadData() { try { data = (await get('/api/data')) || data; } catch {} paintAll(); }
  async function loadSystem() { try { sys = (await get('/api/system')) || sys; } catch {} paintTiles(); if (sel === 'house') paintBand(); }
  async function loadWeather() { try { const w = await get('/api/weather'); if (w) $('weather').textContent = w.temp == null ? `${w.place}: ${w.label}` : `${w.place} ${w.temp}°F ${w.label}`; } catch {} }
  let finSeq = 0;
  async function loadFinance(fresh) {
    const my = ++finSeq;
    try {
      const f = await get('/api/finance' + (fresh ? '?fresh=1' : '')); if (my !== finSeq || !f) return;
      fin = f; if (f.state === 'ok' && (sel === 'money' || !hist)) { const h = await get('/api/finance/history?range=1d'); if (h) hist = h; }
    } catch {}
    paintTiles(); $('line').textContent = line(); if (sel === 'money') paintBand();
  }
  async function loadMonth() { try { hist1m = (await get('/api/finance/history?range=1m')) || hist1m; } catch {} paintPortfolio(); }
  async function loadTargets(fresh) { try { targets = (await get('/api/finance/targets' + (fresh ? '?fresh=1' : ''))) || targets; } catch {} if (sel === 'money') paintBand(); }

  let timers = [];
  function stopTimers() { timers.forEach(clearInterval); timers = []; }
  async function enter() {
    $('lock').hidden = true; $('page').hidden = false; applyMode(); paintAll();
    await Promise.all([loadData(), loadFinance(), loadSystem(), loadWeather(), loadMonth()]);
    stopTimers();
    const vis = (fn) => () => { if (!document.hidden) fn(); };
    timers = [setInterval(vis(() => loadFinance()), 5000), setInterval(vis(loadData), 60000), setInterval(vis(loadSystem), 30000), setInterval(vis(loadWeather), 15 * 60000),
      setInterval(vis(loadMonth), 10 * 60000), setInterval(() => { applyMode(); paintToday(); $('line').textContent = line(); }, 60000)];
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('page').hidden) { loadData(); loadFinance(); applyMode(); } });

  // ---------- ask box: copies what was typed and opens Claude chat (nothing runs on the Mac) ----------
  $('ask-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('ask'), text = input.value.trim(), btn = e.target.querySelector('button');
    if (text) { input.select(); let ok = false; try { ok = document.execCommand('copy'); } catch {} if (navigator.clipboard && !ok) navigator.clipboard.writeText(text).catch(() => {}); btn.textContent = 'Copied. Paste it in Claude.'; setTimeout(() => { btn.textContent = 'Open Claude chat'; }, 4000); }
    window.open(CHAT_URL, '_blank', 'noopener');
  });

  applyMode();
  if (token()) enter().catch(() => showLock()); else showLock();
})();
