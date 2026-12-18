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
  // Lock screen: Reeve's spoken welcome, then unlock by PIN or by voice (the phrase is checked on the Mac mini).
  let voiceOk = false, wake = null, greeted = false, greetBusy = false, lockTap = false, auto = false, playCtx = null;
  const micError = (e) => e && e.name === 'NotAllowedError' ? 'Microphone access is blocked for this page. Allow it in the browser, or use your PIN.' : e && e.name === 'NoAudioError' ? "The microphone didn't start. Tap the mic again." : "Couldn't use the microphone.";
  const speakOn = () => localStorage.getItem('reeve.speak') !== 'off';
  function ensureCtx() { try { const C = window.AudioContext || window.webkitAudioContext; if (!playCtx && C) playCtx = new C(); if (playCtx && playCtx.state !== 'running') playCtx.resume().catch(() => {}); } catch {} return playCtx; }
  async function audioAllowed() { const c = ensureCtx(); if (!c) return false; if (c.state !== 'running') { try { await Promise.race([c.resume(), new Promise((r) => setTimeout(r, 800))]); } catch {} } return c.state === 'running'; }
  function playBuffer(buf) { return new Promise((done) => { const src = playCtx.createBufferSource(); src.buffer = buf; src.connect(playCtx.destination); src.onended = done; src.start(); }); }
  function stopWake() { if (wake) { try { wake.stop(); } catch {} wake = null; } }
  async function playGreeting() {
    if (greeted || $('lock').hidden) return; greeted = true; greetBusy = true;
    try {
      const r = await fetch(API + '/api/greeting', { cache: 'no-store', credentials: 'omit' });
      const text = decodeURIComponent(r.headers.get('X-Greeting') || ''); if (text && !$('lock').hidden) $('lock-sub').textContent = text;
      if (!r.ok || !/audio/.test(r.headers.get('Content-Type') || '') || !speakOn() || !playCtx || playCtx.state !== 'running') return;
      const buf = await new Promise(async (ok, no) => playCtx.decodeAudioData(await r.arrayBuffer(), ok, no)); if ($('lock').hidden) return;
      if (wake) wake.pause(); await playBuffer(buf);
    } catch {} finally { greetBusy = false; if (wake && !$('lock').hidden) { setTimeout(() => wake && wake.resume(), 250); if (voiceOk) msg('Listening for your phrase.'); } }
  }
  async function startWake() {
    if (wake || !voiceOk) return null;
    try { wake = await ReeveRecorder.listen({ endSilenceMs: 1200, maxSegMs: 20000, onSegment: lockSegment }); if (greetBusy) wake.pause(); return null; } catch (e) { wake = null; return e; }
  }
  async function lockSegment(audio) {
    if (busy || !voiceOk || $('lock').hidden) return;
    if (wake) wake.pause(); msg('Checking your voice.'); auto = true; await submit('voice', [audio]); auto = false;
    if (!$('lock').hidden && wake && voiceOk) wake.resume();
  }
  function armLockTap() {
    if (lockTap || $('lock').hidden) return; lockTap = true; if (!$('lock-msg').textContent) msg('Tap anywhere to begin.');
    const go = async () => { document.removeEventListener('pointerdown', go, true); lockTap = false; ensureCtx(); const err = await startWake(); if (err && err.name === 'NoAudioError') return armLockTap(); if (err) { voiceOk = false; msg(micError(err)); } else msg(''); playGreeting(); };
    document.addEventListener('pointerdown', go, true);
  }
  async function showLock() {
    stopTimers(); closeSheet(true); $('page').hidden = true; $('lock').hidden = false; pin = ''; dots(); msg('');
    try {
      const { body } = await api('/api/status');
      if (!body.setUp) { keys(false); msg('Reeve is not set up yet. Open the setup page on the Mac mini.'); return; }
      const canVoice = !!(body.voice && window.ReeveRecorder && ReeveRecorder.supported());
      $('voice-btn').hidden = !canVoice; $('voice-spacer').hidden = canVoice;
      if (!greeted) $('lock-sub').textContent = canVoice ? 'Say your phrase or enter your PIN' : 'Enter your PIN';
      lockState(body);
      if (!body.locked && body.voiceLockedUntil) msg(`Voice is paused for ${wait(body.voiceLockedUntil - Date.now())}. Use your PIN.`);
      voiceOk = canVoice && !body.hard && !body.locked && !body.voiceLockedUntil;
      const audioOk = await audioAllowed(); if (audioOk) playGreeting();
      let err = null; if (voiceOk) err = await startWake();
      if (err && err.name !== 'NoAudioError') { voiceOk = false; msg(micError(err)); }
      else if (wake && !greetBusy) msg('Listening for your phrase.');
      if (!audioOk || (voiceOk && !wake)) armLockTap();
    } catch { keys(false); msg("Can't reach Reeve right now. The Mac mini may be offline."); }
  }
  async function submit(method, values) {
    if (busy) return; busy = true; keys(false);
    try {
      const { status, body } = await api('/api/unlock', { method: 'POST', body: JSON.stringify({ method, values }) });
      if (status === 200 && body.token) { localStorage.setItem(TOKEN_KEY, body.token); pin = ''; dots(); msg(''); stopWake(); await enter(); return; }
      if (auto && body && (body.error === 'no_speech' || (body.error === 'wrong' && body.phrase === false))) { msg('Listening for your phrase.'); keys(true); return; }
      const d = $('dots'); d.classList.remove('shake'); void d.offsetWidth; d.classList.add('shake'); pin = ''; dots();
      if (body && body.error === 'voice_locked') { voiceOk = false; if (wake) wake.pause(); keys(true); msg(`Voice is paused for ${wait(body.voiceLockedUntil - Date.now())}. Use your PIN.`); }
      else if (body && body.error === 'locked') { voiceOk = false; stopWake(); lockState(body); }
      else if (body && body.error === 'no_speech') { keys(true); msg("I didn't catch that. Try again."); }
      else if (body && body.error === 'voice_offline') { keys(true); msg('Voice check is offline. Use your PIN.'); }
      else { keys(true); msg(method === 'pin' ? "That PIN didn't match." : body && body.voiceRemaining === 1 ? "That didn't match. One more voice try, then use your PIN." : "That didn't match. Try again or use your PIN."); }
    } catch { keys(true); msg("Can't reach Reeve right now."); }
    finally { busy = false; }
  }
  async function voiceUnlock() {
    const b = $('voice-btn'); if (b.classList.contains('on')) return; ensureCtx(); if (wake) wake.pause();
    b.classList.add('on'); msg('Starting the microphone.');
    try {
      const out = await ReeveRecorder.record({ onReady: () => msg('Speak now.') }); b.classList.remove('on');
      if (!out.heard) { msg("I didn't hear anything. Try again."); return; }
      msg('Checking your voice.'); await submit('voice', [out.audio]);
    } catch (e) { b.classList.remove('on'); msg(micError(e)); }
    finally { if (wake && voiceOk && !$('lock').hidden) wake.resume(); }
  }
  function press(k) {
    if (busy || $('keypad').getAttribute('aria-disabled') === 'true') return;
    if (k === 'voice') { voiceUnlock(); return; }
    if (k === 'del') { pin = pin.slice(0, -1); dots(); return; }
    if (!/^\d$/.test(k) || pin.length >= 6) return;
    pin += k; dots(); msg('');
    if (pin.length === 6) setTimeout(() => submit('pin', [pin]), 120);
  }
  $('keypad').addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (b) press(b.dataset.k); });
  document.addEventListener('keydown', (e) => { if ($('lock').hidden) { if (e.key === 'Escape') closeSheet(); return; } if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('del'); });
  $('lock-btn').addEventListener('click', async () => { try { await api('/api/lock', { method: 'POST', body: '{}' }); } catch {} localStorage.removeItem(TOKEN_KEY); greeted = true; showLock(); });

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
  // ---------- the orb: "Constellation". Points and links are fixed; only the state changes (idle, listen, think). ----------
  const ORB = {"d":[[0.576,0.954,0.031,0.61,0.0,0.0,1,1],[0.403,0.941,0.034,0.69,0.37,0.02,0,0],[0.515,0.928,0.026,0.47,0.74,0.06,1,0],[0.62,0.915,0.035,0.74,1.11,0.05,1,1],[0.281,0.903,0.03,0.58,1.48,0.0,0,0],[0.706,0.89,0.027,0.5,1.85,0.04,1,0],[0.432,0.877,0.038,0.83,2.22,0.15,0,1],[0.37,0.864,0.024,0.4,2.59,0.14,0,0],[0.779,0.851,0.034,0.7,2.96,0.02,1,0],[0.212,0.839,0.034,0.71,3.33,0.03,0,1],[0.638,0.826,0.023,0.36,3.7,0.21,1,0],[0.601,0.813,0.04,0.88,4.07,0.26,1,0],[0.198,0.8,0.026,0.46,4.44,0.07,0,1],[0.851,0.788,0.029,0.54,4.81,0.01,1,0],[0.288,0.775,0.04,0.87,5.18,0.22,0,0],[0.451,0.762,0.02,0.29,5.55,0.38,0,1],[0.796,0.749,0.038,0.82,5.92,0.14,1,0],[0.106,0.736,0.031,0.62,0.29,0.0,0,0],[0.785,0.724,0.023,0.37,0.66,0.19,1,1],[0.481,0.711,0.043,0.96,1.03,0.49,0,0],[0.234,0.698,0.022,0.34,1.4,0.25,0,0],[0.917,0.685,0.033,0.66,1.77,0.01,1,1],[0.15,0.673,0.038,0.82,2.14,0.14,0,0],[0.595,0.66,0.019,0.25,2.51,0.54,1,0],[0.717,0.647,0.042,0.93,2.88,0.39,1,1],[0.081,0.634,0.027,0.5,3.25,0.04,0,0],[0.903,0.621,0.026,0.45,3.62,0.08,1,0],[0.327,0.609,0.043,0.96,3.99,0.5,0,1],[0.348,0.596,0.019,0.25,4.36,0.55,0,0],[0.9,0.583,0.037,0.79,4.73,0.1,1,0],[0.06,0.57,0.034,0.71,5.1,0.03,0,1],[0.747,0.558,0.02,0.28,5.47,0.4,1,0],[0.578,0.545,0.044,0.99,5.84,0.72,1,0],[0.137,0.532,0.023,0.37,0.21,0.19,0,1],[0.958,0.519,0.03,0.58,0.58,0.0,1,0],[0.188,0.506,0.041,0.9,0.95,0.29,0,0],[0.502,0.494,0.018,0.22,1.32,0.89,1,1],[0.809,0.481,0.041,0.9,1.69,0.29,1,0],[0.043,0.468,0.03,0.57,2.06,0.0,0,0],[0.865,0.455,0.023,0.38,2.43,0.18,1,1],[0.418,0.443,0.044,0.99,2.8,0.7,0,0],[0.258,0.43,0.02,0.28,3.17,0.41,0,0],[0.936,0.417,0.034,0.71,3.54,0.03,1,1],[0.1,0.404,0.037,0.78,3.91,0.09,0,0],[0.655,0.391,0.019,0.25,4.28,0.53,1,0],[0.667,0.379,0.043,0.96,4.65,0.5,1,1],[0.102,0.366,0.026,0.45,5.02,0.08,0,0],[0.917,0.353,0.027,0.5,5.39,0.04,1,0],[0.282,0.34,0.042,0.93,5.76,0.37,0,1],[0.41,0.328,0.019,0.26,0.13,0.52,0,0],[0.843,0.315,0.038,0.82,0.5,0.14,1,0],[0.088,0.302,0.032,0.65,0.87,0.01,0,1],[0.765,0.289,0.022,0.35,1.24,0.24,1,0],[0.515,0.276,0.042,0.95,1.61,0.46,1,0],[0.223,0.264,0.023,0.37,1.98,0.19,0,1],[0.886,0.251,0.032,0.63,2.35,0.0,1,0],[0.208,0.238,0.038,0.81,2.72,0.13,0,0],[0.551,0.225,0.021,0.3,3.09,0.35,1,1],[0.704,0.213,0.039,0.86,3.46,0.21,1,0],[0.16,0.2,0.029,0.54,3.83,0.01,0,0],[0.793,0.187,0.026,0.47,4.2,0.06,1,1],[0.4,0.174,0.04,0.87,4.57,0.23,0,0],[0.371,0.161,0.023,0.37,4.94,0.19,0,0],[0.773,0.149,0.034,0.71,5.31,0.03,1,1],[0.235,0.136,0.034,0.69,5.68,0.02,0,0],[0.624,0.123,0.024,0.41,0.05,0.12,1,0],[0.561,0.11,0.038,0.81,0.42,0.13,1,1],[0.313,0.098,0.028,0.51,0.79,0.03,0,0],[0.695,0.085,0.03,0.58,1.16,0.0,1,0],[0.396,0.072,0.035,0.72,1.53,0.04,0,1],[0.49,0.059,0.027,0.5,1.9,0.04,0,0],[0.556,0.046,0.032,0.65,2.27,0.01,1,0]],"l":[[57.6,95.4,62.0,91.5,0.0],[57.6,95.4,60.1,81.3,0.07],[40.3,94.1,43.2,87.7,0.14],[40.3,94.1,28.1,90.3,0.21],[62.0,91.5,60.1,81.3,0.28],[28.1,90.3,21.2,83.9,0.35],[28.1,90.3,28.8,77.5,0.42],[43.2,87.7,28.1,90.3,0.49],[77.9,85.1,79.6,74.9,0.56],[77.9,85.1,62.0,91.5,0.63],[21.2,83.9,28.8,77.5,0.7],[79.6,74.9,71.7,64.7,0.77],[10.6,73.6,15.0,67.3,0.84],[10.6,73.6,21.2,83.9,0.91],[48.1,71.1,60.1,81.3,0.98],[48.1,71.1,43.2,87.7,1.05],[91.7,68.5,90.0,58.3,1.12],[91.7,68.5,79.6,74.9,1.19],[15.0,67.3,6.0,57.0,1.26],[71.7,64.7,57.8,54.5,1.33],[32.7,60.9,28.8,77.5,1.4],[32.7,60.9,18.8,50.6,1.47],[90.0,58.3,95.8,51.9,1.54],[6.0,57.0,4.3,46.8,1.61],[57.8,54.5,66.7,37.9,1.68],[95.8,51.9,93.6,41.7,1.75],[18.8,50.6,10.0,40.4,1.82],[18.8,50.6,6.0,57.0,1.89],[80.9,48.1,90.0,58.3,1.96],[80.9,48.1,93.6,41.7,2.03],[4.3,46.8,10.0,40.4,2.1],[41.8,44.2,28.2,34.0,2.17],[41.8,44.2,57.8,54.5,2.24],[93.6,41.7,84.3,31.5,2.31],[10.0,40.4,8.8,30.2,2.38],[66.7,37.9,70.4,21.3,2.45],[66.7,37.9,80.9,48.1,2.52],[28.2,34.0,20.8,23.8,2.59],[84.3,31.5,88.6,25.1,0.06],[8.8,30.2,20.8,23.8,0.13],[51.5,27.6,40.0,17.4,0.2],[51.5,27.6,56.1,11.0,0.27],[88.6,25.1,77.3,14.9,0.34],[20.8,23.8,23.5,13.6,0.41],[70.4,21.3,77.3,14.9,0.48],[70.4,21.3,69.5,8.5,0.55],[40.0,17.4,39.6,7.2,0.62],[77.3,14.9,69.5,8.5,0.69],[23.5,13.6,40.0,17.4,0.76],[56.1,11.0,55.6,4.6,0.83],[56.1,11.0,69.5,8.5,0.9],[39.6,7.2,55.6,4.6,0.97],[55.6,4.6,69.5,8.5,1.04]]};
  function buildOrb(box) {
    const soft = el('span', 'soft'); box.appendChild(soft);
    for (const [x, y, w, op, dl, dw, cb, tw] of ORB.d) {
      const d = el('span', 'd ' + (cb ? 'cb' : 'ca') + (tw ? ' tw' : '')), st = d.style;
      st.left = `calc(var(--s) * ${x})`; st.top = `calc(var(--s) * ${y})`; st.width = st.height = `calc(var(--s) * ${w})`; st.margin = `calc(var(--s) * ${-w / 2})`;
      st.setProperty('--op', op); st.setProperty('--dl', dl + 's'); st.setProperty('--dw', dw + 's'); box.appendChild(d);
    }
    const NS = 'http://www.w3.org/2000/svg', svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 100 100'); svg.setAttribute('aria-hidden', 'true');
    for (const [x1, y1, x2, y2, dl] of ORB.l) { const ln = document.createElementNS(NS, 'line'); ln.setAttribute('class', 'ln'); ln.setAttribute('x1', x1); ln.setAttribute('y1', y1); ln.setAttribute('x2', x2); ln.setAttribute('y2', y2); ln.style.setProperty('--dl', dl + 's'); svg.appendChild(ln); }
    box.appendChild(svg);
  }
  document.querySelectorAll('.orb.o3').forEach(buildOrb);
  let orbState = 'idle', orbTimer = 0;
  function setOrb(st) {
    orbState = st; const o = $('orb'); o.classList.remove('idle', 'listen', 'think'); o.classList.add(st);
    o.setAttribute('aria-label', 'Reeve is ' + (st === 'listen' ? 'listening' : st === 'think' ? 'thinking' : 'ready'));
    $('mic-btn').setAttribute('aria-pressed', String(st === 'listen'));
  }
  // Tapping an area: the orb thinks for a moment, then rests in that area's color.
  function setSel(s) { sel = s; root.dataset.sel = s; paintAll(); clearTimeout(orbTimer); setOrb('think'); orbTimer = setTimeout(() => setOrb('idle'), 1800); }
  document.querySelector('.stage').addEventListener('click', (e) => { const b = e.target.closest('[data-sel]'); if (b) setSel(b.dataset.sel === sel && sel !== 'home' ? 'home' : b.dataset.sel); });
  // The mic button only changes how the orb looks. This page does not record or send audio.
  $('mic-btn').addEventListener('click', () => { clearTimeout(orbTimer); setOrb(orbState === 'listen' ? 'idle' : 'listen'); });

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
      const acts = el('div', 'acts');
      acts.appendChild(tapBtn('Read the full briefing', () => openDoc('ops/briefing.md', 'Briefing'), 'dark'));
      (data && data.emailActions || []).forEach((a) => acts.appendChild(tapBtn(clip(a.label, 70), (b) => handOff(b, a.command))));
      if (data && (data.emailActions || []).length) band.appendChild(el('h3', '', 'Email actions (copies the request, then opens Claude)'));
      band.appendChild(acts);
      const quick = el('div', 'acts'); QUICK.forEach(([label, cmd]) => quick.appendChild(tapBtn(label, (b) => handOff(b, cmd))));
      band.appendChild(el('h3', '', 'Quick commands')); band.appendChild(quick);
    }
    if (sel === 'loops') {
      const g = el('div', 'grid g4'), rows = sorted().slice(0, 4);
      if (!rows.length) g.appendChild(cell('', [el('b', '', 'No open loops')]));
      rows.forEach((r, i) => { const d = due(r); g.appendChild(cell(i === 0 ? 'dark' : '', [el('b', '', clip(plain(r.item), 60)), el('p', '', [mine(r) ? 'Yours to close' : `With ${plain(r.owner).replace(/\bCoS\b/g, 'Reeve')}`, d.label].filter(Boolean).join(', '))])); });
      band.appendChild(g);
      const acts = el('div', 'acts');
      acts.appendChild(tapBtn(`All ${openLoops().length} open loops`, () => openList('loops'), 'dark'));
      [['Live feed', 'feed'], ['Domains', 'domains'], ['Decisions', 'decisions'], ['Recently closed', 'closed']].forEach(([t, k]) => acts.appendChild(tapBtn(t, () => openList(k))));
      band.appendChild(acts);
    }
    if (sel === 'house') {
      const g = el('div', 'grid g4'), s = sys ? sys.services : null, on = (v) => (v ? 'Up' : 'Down');
      const homeLoops = openLoops().filter((r) => /^home/i.test(plain(r.domain)));
      g.appendChild(cell('dark', [el('span', '', 'Mac mini'), el('span', 'num', sys ? `${sys.cpu}% busy` : '—'), el('p', '', sys ? `Memory ${sys.ram}%, disk ${sys.disk}%` : '')]));
      g.appendChild(cell('', [el('span', '', 'Reeve services'), el('span', 'num', s ? (Object.values(s).every(Boolean) ? 'All up' : 'Check') : '—'), el('p', '', s ? `Voice ${on(s.voice)}, speech ${on(s.speech)}, remote link ${on(s.remote)}` : '')]));
      g.appendChild(cell('', [el('span', '', 'Home to-dos'), el('span', 'num', data ? `${homeLoops.length} open` : '—'), el('p', '', homeLoops[0] ? clip(plain(homeLoops[0].item), 70) : 'Nothing open for the house.')]));
      g.appendChild(cell('', [el('span', '', 'Lights, locks, thermostat'), el('span', 'num', 'Ask Claude'), el('p', '', 'No home controls are wired into this page yet.')]));
      band.appendChild(g);
      const acts = el('div', 'acts'); acts.appendChild(tapBtn('System monitor', () => openList('system'), 'dark')); acts.appendChild(tapBtn('Voice training', () => openList('train')));
      band.appendChild(acts);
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
      fin.positions.forEach((p) => { const c = el('button'); c.type = 'button'; c.setAttribute('aria-label', `${p.symbol} details`); c.appendChild(el('b', '', p.symbol)); const v = p.live && p.live.changePct != null ? pct(p.live.changePct) : p.today || '—'; c.appendChild(el('span', '', v)); c.addEventListener('click', () => openStock(p.symbol)); chips.appendChild(c); });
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
    if (moneyView === 'chart') {
      const acts = el('div', 'acts');
      RANGES.forEach(([k, t]) => { const b = tapBtn(t, () => { finRange = k; loadRange(); }, finRange === k ? 'dark' : ''); b.setAttribute('aria-pressed', String(finRange === k)); acts.appendChild(b); });
      acts.appendChild(tapBtn('All positions and details', () => openList('positions')));
      band.appendChild(acts);
    }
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
  async function loadSystem() { try { sys = (await get('/api/system')) || sys; } catch {} paintTiles(); if (sel === 'house') paintBand(); if (sheetKind === 'system') openList('system', true); }
  async function loadWeather() { try { const w = await get('/api/weather'); if (w) $('weather').textContent = w.temp == null ? `${w.place}: ${w.label}` : `${w.place} ${w.temp}°F ${w.label}`; } catch {} }
  let finSeq = 0;
  async function loadFinance(fresh) {
    const my = ++finSeq;
    try {
      const f = await get('/api/finance' + (fresh ? '?fresh=1' : '')); if (my !== finSeq || !f) return;
      fin = f; if (f.state === 'ok' && (sel === 'money' || !hist)) { const h = await get('/api/finance/history?range=' + finRange); if (h && h.range === finRange) hist = h; }
      if (sheetKind === 'stock') loadStock(); if (sheetKind === 'positions') openList('positions', true);
    } catch {}
    paintTiles(); $('line').textContent = line(); if (sel === 'money') paintBand();
  }
  async function loadMonth() { try { hist1m = (await get('/api/finance/history?range=1m')) || hist1m; } catch {} paintPortfolio(); }
  async function loadTargets(fresh) { try { targets = (await get('/api/finance/targets' + (fresh ? '?fresh=1' : ''))) || targets; } catch {} if (sel === 'money') paintBand(); }

  let timers = [];
  function stopTimers() { timers.forEach(clearInterval); timers = []; }
  async function enter() {
    stopWake(); $('lock').hidden = true; $('page').hidden = false; applyMode(); paintAll();
    await Promise.all([loadData(), loadFinance(), loadSystem(), loadWeather(), loadMonth()]);
    stopTimers();
    const vis = (fn) => () => { if (!document.hidden) fn(); };
    timers = [setInterval(vis(() => loadFinance()), 5000), setInterval(vis(loadData), 60000), setInterval(vis(loadSystem), 30000), setInterval(vis(loadWeather), 15 * 60000),
      setInterval(vis(loadMonth), 10 * 60000), setInterval(() => { applyMode(); paintToday(); $('line').textContent = line(); }, 60000)];
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('page').hidden) { loadData(); loadFinance(); applyMode(); } });

  // ---------- pieces carried over from the classic page (Dec 18, 2026), in this design ----------
  // Everything here reads through routes that were already open behind the PIN. Email actions and quick commands
  // copy the request and open Claude chat; nothing runs on the Mac from this page.
  const QUICK = [
    ['Executive briefing', "Give me my briefing for right now: what needs me, what's due, and what you're handling."],
    ["What's next?", 'What is the single most important thing I should do next, and why?'],
    ['Find exhaust shops', 'Find two or three well-reviewed exhaust and catalytic converter shops near Frisco, TX that can do a back-pressure test. Include phone numbers.'],
    ['Add an open loop', 'I want to add an open loop. Ask me what it is.'],
    ['Clean up loops', 'Review my open loops and tell me which are stale or can be closed.'],
  ];
  const RANGES = [['1d', '1D'], ['1w', '1W'], ['1m', '1M'], ['3m', '3M'], ['1y', '1Y']];
  const AREAS = { career: 'Career', academic: 'Academic', health: 'Health', home: 'Home', vehicle: 'Vehicle', chief: 'Reeve', other: 'Other' };
  const areaKey = (d) => { const t = plain(d).toLowerCase(); return t.startsWith('chief') ? 'chief' : (Object.keys(AREAS).find((k) => t.startsWith(k)) || 'other'); };
  const who = (r) => plain(r.owner).replace(/\bCoS\b/g, 'Reeve');
  let finRange = '1d', sheetKind = null, sheetArg = null, stockSym = null, stockRange = '1d', stockSeq = 0, loopFilter = 'all', trainBusy = false, backTo = null;
  function tapBtn(text, fn, cls) { const b = el('button', cls || '', text); b.type = 'button'; b.addEventListener('click', () => fn(b)); return b; }
  function handOff(button, text) {
    const t = document.createElement('textarea'); t.value = `From my Reeve dashboard: ${text}`; t.className = 'sr'; document.body.appendChild(t); t.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch {} t.remove(); if (navigator.clipboard && !ok) navigator.clipboard.writeText(t.value).catch(() => {});
    const was = button.textContent; button.disabled = true; button.textContent = 'Copied. Paste it in Claude.'; setTimeout(() => { button.textContent = was; button.disabled = false; }, 4000);
    window.open(CHAT_URL, '_blank', 'noopener');
  }
  async function loadRange() { try { const h = await get('/api/finance/history?range=' + finRange); if (h && h.range === finRange) hist = h; } catch {} if (sel === 'money') paintBand(); }

  // markdown for records (escapes first, same rules as the classic page)
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function inline(t) {
    return esc(t).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*\w])_([^_]+)_(?=[^\w]|$)/g, '$1<em>$2</em>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*(?!\*)/g, '$1<em>$2</em>').replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }
  function markdown(src) {
    const lines = String(src || '').replace(/\r/g, '').split('\n'); let html = '', i = 0;
    const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    while (i < lines.length) {
      const line = lines[i]; if (!line.trim()) { i++; continue; } let m;
      if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) { const n = Math.min(m[1].length, 3); html += `<h${n}>${inline(m[2])}</h${n}>`; i++; continue; }
      if (/^\s*(---|\*\*\*)\s*$/.test(line)) { html += '<hr>'; i++; continue; }
      if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
        const head = cells(line); i += 2; let t = '<div class="tbl"><table><thead><tr>' + head.map((h) => `<th>${inline(h)}</th>`).join('') + '</tr></thead><tbody>';
        while (i < lines.length && lines[i].trim().startsWith('|')) { t += '<tr>' + cells(lines[i]).map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>'; i++; }
        html += t + '</tbody></table></div>'; continue;
      }
      if (/^\s*>/.test(line)) { const q = []; while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i++; } html += `<blockquote>${markdown(q.join('\n'))}</blockquote>`; continue; }
      if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
        const ordered = /^\s*\d+\./.test(line), items = [];
        while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, '')); i++; }
        html += `<${ordered ? 'ol' : 'ul'}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`; continue;
      }
      const para = []; while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*([-*]|\d+\.)\s+|\s*>|\s*\|)/.test(lines[i])) { para.push(lines[i].trim()); i++; }
      html += `<p>${inline(para.join(' '))}</p>`;
    }
    return html;
  }

  // one sheet for every detail view
  function openSheet(kind, title, arg, back) {
    sheetKind = kind; sheetArg = arg ?? null; backTo = back || null; $('sheet-title').textContent = title; $('sheet-back').hidden = !backTo;
    const body = $('sheet-body'); body.textContent = ''; body.className = 'sheet-body'; $('sheet').hidden = false; body.scrollTop = 0; return body;
  }
  function closeSheet(force) { if (trainBusy && !force) return; sheetKind = null; stockSym = null; stockSeq++; $('sheet').hidden = true; }
  $('sheet-close').addEventListener('click', () => closeSheet());
  $('sheet-back').addEventListener('click', () => { if (backTo) openList(backTo); });
  $('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) closeSheet(); });
  const row = (main, tag, sub, hot) => { const li = el('li'); li.appendChild(el('b', '', main)); li.appendChild(tag ? el('span', 'tag' + (hot ? ' hot' : ''), tag) : el('span')); if (sub) li.appendChild(el('small', '', sub)); return li; };
  const stat = (k, v, n) => { const d = el('div'); d.appendChild(el('dt', '', k)); d.appendChild(el('dd', '', v)); if (n) d.appendChild(el('small', '', n)); return d; };
  const loopRow = (r) => { const d = due(r); return row(plain(r.item), d.label || plain(r.status), [plain(r.next_action), `${AREAS[areaKey(r.domain)]} · ${who(r)} · ${plain(r.status)}`].filter(Boolean).join(' | '), d.rank <= 1); };

  function openList(kind, keepScroll) {
    const top = keepScroll && sheetKind === kind ? $('sheet-body').scrollTop : 0;
    const TITLES = { loops: 'Open loops', feed: 'Live feed', domains: 'Domains', decisions: 'Decisions', closed: 'Recently closed', records: 'Records', memory: 'Memory', system: 'System monitor', positions: 'Positions', train: 'Voice training' };
    const body = openSheet(kind, TITLES[kind]); const all = data ? data.loops.filter(isOpen) : [];
    if (kind === 'loops') {
      const keys = ['career', 'academic', 'health', 'home', 'vehicle', 'chief', 'other'].filter((k) => all.some((r) => areaKey(r.domain) === k));
      if (loopFilter !== 'all' && !keys.includes(loopFilter)) loopFilter = 'all';
      const f = el('div', 'filters'); [['all', `All · ${all.length}`], ...keys.map((k) => [k, `${AREAS[k]} · ${all.filter((r) => areaKey(r.domain) === k).length}`])].forEach(([k, t]) => { const b = tapBtn(t, () => { loopFilter = k; openList('loops'); }); b.setAttribute('aria-pressed', String(loopFilter === k)); f.appendChild(b); });
      body.appendChild(f);
      keys.filter((k) => loopFilter === 'all' || loopFilter === k).forEach((k) => { body.appendChild(el('h3', '', AREAS[k])); const ul = el('ul', 'rows'); all.filter((r) => areaKey(r.domain) === k).sort((a, b) => due(a).rank - due(b).rank).forEach((r) => ul.appendChild(loopRow(r))); body.appendChild(ul); });
      if (!all.length) body.appendChild(el('p', 'note', 'No open loops.'));
    }
    if (kind === 'feed') {
      const hot = all.filter((r) => due(r).rank <= 1), needs = all.filter((r) => mine(r) && /^open$/i.test(plain(r.status)) && due(r).rank > 1).sort((a, b) => due(a).rank - due(b).rank), reeve = all.filter((r) => !mine(r) && !isParked(r) && due(r).rank > 1);
      const ul = el('ul', 'rows');
      [...hot.map((r) => [r, due(r).label, true]), ...needs.map((r) => [r, 'Needs you', false]), ...reeve.map((r) => [r, 'Reeve', false])].slice(0, 12).forEach(([r, tag, h]) => ul.appendChild(row(plain(r.item), tag, AREAS[areaKey(r.domain)], h)));
      body.appendChild(ul); if (!ul.children.length) body.appendChild(el('p', 'note', 'All clear.'));
      body.appendChild(el('p', 'note', 'Urgent first, then what needs you, then what Reeve is handling.'));
    }
    if (kind === 'domains') {
      const ul = el('ul', 'rows');
      ['career', 'academic', 'health', 'home', 'vehicle', 'chief'].forEach((k) => {
        const rows = all.filter((r) => areaKey(r.domain) === k), hot = rows.some((r) => due(r).rank <= 1), m = rows.filter((r) => mine(r) && /^open$/i.test(plain(r.status))).length;
        const status = !rows.length ? 'Clear' : hot ? 'Attention' : m ? `${m} need${m === 1 ? 's' : ''} you` : 'On track';
        const li = el('li', 'tap'), b = tapBtn('', () => { loopFilter = rows.length ? k : 'all'; openSheet('loops', 'Open loops', null, 'domains'); openListInto(); }); b.textContent = '';
        b.appendChild(el('b', '', AREAS[k])); b.appendChild(el('span', 'tag' + (hot ? ' hot' : ''), `${rows.length} open`)); b.appendChild(el('small', '', status)); li.appendChild(b); ul.appendChild(li);
      });
      body.appendChild(ul);
    }
    if (kind === 'decisions') { const ul = el('ul', 'rows'); (data ? data.decisions.slice().reverse() : []).forEach((d) => ul.appendChild(row(plain(d.decision), d.date, plain(d.why)))); body.appendChild(ul); if (!ul.children.length) body.appendChild(el('p', 'note', 'None yet.')); }
    if (kind === 'closed') { const ul = el('ul', 'rows'); (data ? data.closed.slice().reverse() : []).forEach((c) => { const m = /^([0-9-]+)\s*·\s*(.*)$/.exec(c); ul.appendChild(m ? row(plain(m[2]), m[1]) : row(plain(c))); }); body.appendChild(ul); if (!ul.children.length) body.appendChild(el('p', 'note', 'None yet.')); }
    if (kind === 'records') {
      const ul = el('ul', 'rows');
      (data ? data.docs : []).forEach((d) => { const li = el('li', 'tap'), b = tapBtn('', () => openDoc(d.path, plain(d.title), 'records')); b.textContent = ''; b.appendChild(el('b', '', plain(d.title))); b.appendChild(el('span', 'tag', new Date(d.updated).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }))); b.appendChild(el('small', '', `${d.area ? d.area[0].toUpperCase() + d.area.slice(1) + ' · ' : ''}${d.path}`)); li.appendChild(b); ul.appendChild(li); });
      body.appendChild(ul); if (!ul.children.length) body.appendChild(el('p', 'note', 'No records yet.'));
    }
    if (kind === 'memory') {
      const dl = el('dl', 'stats'), docs = data ? data.docs : [], dec = data ? data.decisions : [];
      [['Records', docs.length], ['Decisions', dec.length], ['Open loops', all.length], ['Closed', data ? data.closed.length : 0]].forEach(([k, v]) => dl.appendChild(stat(k, String(v)))); body.appendChild(dl);
      const n = Math.min(40, docs.length + dec.length + all.length), svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 300 100'); svg.setAttribute('class', 'memsvg'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', `${n} points, one for each thing Reeve remembers, up to forty`);
      let seed = 7; const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280), pts = Array.from({ length: n }, () => [8 + rnd() * 284, 8 + rnd() * 84]);
      pts.forEach((pt, i) => { const q = pts[(i * 7 + 3) % n]; if (q && q !== pt && Math.hypot(pt[0] - q[0], pt[1] - q[1]) < 120) { const l = document.createElementNS(NS, 'line'); l.setAttribute('x1', pt[0]); l.setAttribute('y1', pt[1]); l.setAttribute('x2', q[0]); l.setAttribute('y2', q[1]); svg.appendChild(l); } });
      pts.forEach((pt, i) => { const c = document.createElementNS(NS, 'circle'); c.setAttribute('cx', pt[0]); c.setAttribute('cy', pt[1]); c.setAttribute('r', i % 6 === 0 ? 2.6 : 1.7); c.setAttribute('class', i % 2 ? 'cb' : 'ca'); svg.appendChild(c); });
      body.appendChild(svg);
      const newest = docs.slice().sort((a, b) => b.updated - a.updated).slice(0, 4); if (newest.length) { body.appendChild(el('h3', '', 'Most recently updated records')); const ul = el('ul', 'rows'); newest.forEach((d) => ul.appendChild(row(plain(d.title), new Date(d.updated).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })))); body.appendChild(ul); }
      if (data && data.lastReviewed) body.appendChild(el('p', 'note', `Open loops last reviewed ${data.lastReviewed}.`));
    }
    if (kind === 'system') {
      if (!sys) body.appendChild(el('p', 'note', 'Checking on the Mac mini.'));
      else {
        [['Processor', sys.cpu], ['Memory', sys.ram], ['Disk', sys.disk]].forEach(([k, v]) => { const m = el('div', 'meter'), t = el('span'); t.appendChild(el('b', '', k)); t.appendChild(el('b', '', v == null ? 'No reading' : `${v}%`)); m.appendChild(t); const i = el('i'), u = el('u'); u.style.width = `${Math.max(0, Math.min(100, v || 0))}%`; i.appendChild(u); m.appendChild(i); body.appendChild(m); });
        body.appendChild(el('h3', '', 'Services')); const ul = el('ul', 'rows'), sv = sys.services;
        [['Reeve core', sv.core], ['Voice engine (Whisper)', sv.voice], ['Speech (Kokoro)', sv.speech], ['Claude Code on the Mac mini', sv.chat], ['Remote link', sv.remote]].forEach(([k, ok]) => ul.appendChild(row(k, ok ? 'Up' : 'Down', '', !ok))); body.appendChild(ul);
        body.appendChild(el('p', 'note', `Mac mini up for ${sys.uptimeH >= 48 ? Math.round(sys.uptimeH / 24) + ' days' : sys.uptimeH + ' hours'}. Checked every 30 seconds.`));
      }
    }
    if (kind === 'positions') paintPositions(body);
    if (kind === 'train') paintTrainer(body);
    if (top) $('sheet-body').scrollTop = top;
  }
  function openListInto() { const back = backTo; openList('loops'); backTo = back; $('sheet-back').hidden = !back; }
  async function openDoc(path, title, back) {
    const body = openSheet('doc', title || path, path, back); body.appendChild(el('p', 'note', 'Opening.'));
    try { const d = await get('/api/doc?path=' + encodeURIComponent(path)); if (sheetKind !== 'doc' || sheetArg !== path) return; body.textContent = ''; if (!d) { body.appendChild(el('p', 'note', 'That record could not be opened.')); return; } body.classList.add('md'); body.innerHTML = markdown(d.markdown); body.scrollTop = 0; } catch {}
  }

  // finance depth
  const clock = (t) => { const d = new Date(t), today = d.toDateString() === new Date().toDateString(); return d.toLocaleString('en-US', { timeZone: 'America/Chicago', ...(today ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' }) + ' CT'; };
  const secsCT = (t) => new Date(t).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit', second: '2-digit' }) + ' CT';
  const MARKET = { open: 'Market open', pre: 'Pre-market', after: 'After hours', overnight: 'Overnight session', closed: 'Market closed' };
  const signed = (n) => (n < 0 ? '−' : '+') + usd(Math.abs(n));
  const bigNum = (n) => (n == null ? null : n >= 1e12 ? `${(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : Math.round(n).toLocaleString('en-US'));
  function sessionLabel(q) {
    if (q.session === 'always') return `24/7 · ${clock(q.time)}`; if (q.session === 'overnight') return 'overnight';
    const current = { open: 'regular', pre: 'pre', after: 'after' }[q.market] === q.session, name = { regular: current ? 'regular' : 'regular close', pre: 'pre-market', after: 'after-hours' }[q.session];
    return `${current || q.session === 'regular' ? '' : 'last '}${name} · ${clock(q.time)}`;
  }
  function chartSvg(points, label) {
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 360 120'); svg.setAttribute('preserveAspectRatio', 'none'); svg.setAttribute('class', 'bigchart'); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', label);
    if (points && points.length > 1) { const pts = pointsFor(points, 360, 120, 10), pg = document.createElementNS(NS, 'polygon'), ln = document.createElementNS(NS, 'polyline'); pg.setAttribute('points', pts.join(' ') + ' 360,120 0,120'); ln.setAttribute('points', pts.join(' ')); svg.appendChild(pg); svg.appendChild(ln); }
    return svg;
  }
  function paintPositions(body) {
    if (!fin || fin.state !== 'ok') { body.appendChild(el('p', 'note', 'No read yet. Ask Claude for a Robinhood read.')); return; }
    const e = fin.est, s = fin.summary, dl = el('dl', 'stats'), stock = fin.positions.find((p) => p.live && !p.coin);
    dl.appendChild(stat('Portfolio value', e ? usd(e.portfolio) : s.value, e ? 'estimate, live prices' : 'from last read'));
    dl.appendChild(stat('Today', e ? `${signed(e.change)}${e.changePct != null ? ` (${pct(e.changePct)})` : ''}` : s.today, e ? 'estimate, live prices' : 'from last read'));
    if (e) dl.appendChild(stat('Holdings', usd(e.holdings), 'estimate, live prices'));
    dl.appendChild(stat('Buying power', s.cash || 'Not in the read', 'from last read')); body.appendChild(dl);
    body.appendChild(el('h3', '', 'Positions (tap one for details)')); const ul = el('ul', 'rows');
    fin.positions.forEach((p) => { const li = el('li', 'tap'), b = tapBtn('', () => openStock(p.symbol, 'positions')); b.textContent = ''; const ch = p.live && p.live.changePct != null ? pct(p.live.changePct) : p.today || '';
      b.appendChild(el('b', '', `${p.symbol} · ${p.value != null ? usd(p.value) : 'no live value'}`)); b.appendChild(el('span', 'tag', ch || 'no change shown'));
      b.appendChild(el('small', '', `${p.shares} ${p.coin ? 'coin' : 'share'}${String(p.shares).trim() === '1' ? '' : 's'} at ${p.live ? usd(p.live.price) : p.price} · ${p.live ? sessionLabel(p.live) : 'no live price, last read'}${p.change != null ? ` · ${signed(p.change)} today` : ''}`)); li.appendChild(b); ul.appendChild(li); });
    body.appendChild(ul);
    body.appendChild(el('p', 'note', `Prices updated ${secsCT(fin.checked)}${stock ? ` · ${MARKET[stock.live.market] || ''}` : ''}. Share counts from the Robinhood read of ${fin.updated}.`));
    body.appendChild(el('p', 'note', `Estimates: shares from the last read times live prices${e && e.cashIncluded ? ', plus cash from that read' : ''}. Change is from the previous close.${fin.missing ? ` ${fin.missing} without a live price use the last-read value.` : ''} Prices: Yahoo Finance (unofficial), may be delayed.`));
  }
  function openStock(sym, back) { stockSym = sym; stockRange = '1d'; openSheet('stock', sym, sym, back || null).appendChild(el('p', 'note', 'Loading.')); loadStock(); }
  async function loadStock() {
    if (sheetKind !== 'stock' || !stockSym) return; const my = ++stockSeq, sym = stockSym, range = stockRange;
    let d = null; try { d = await get(`/api/finance/stock?symbol=${encodeURIComponent(sym)}&range=${range}`); } catch {}
    if (my !== stockSeq || sheetKind !== 'stock' || stockSym !== sym) return;
    const body = $('sheet-body'), top = body.scrollTop; if (!d) { if (!body.querySelector('.price')) { body.textContent = ''; body.appendChild(el('p', 'note', 'Details are unavailable right now.')); } return; }
    body.textContent = ''; const p = d.position, q = p.live, st = d.stats, money = (n) => (Number.isFinite(n) ? usd(n) : null);
    $('sheet-title').textContent = `${d.symbol}${d.exchange ? ` · ${d.exchange}` : ''}`;
    body.appendChild(el('p', '', d.name || d.symbol)); body.appendChild(el('p', 'price', q ? usd(q.price) : p.price));
    const ch = q && q.prev ? q.price - q.prev : null; if (ch != null) body.appendChild(el('p', ch < 0 ? 'down' : 'up', `${signed(ch)}${q.changePct != null ? ` (${pct(q.changePct)})` : ''} today`));
    body.appendChild(el('p', 'note', `${q ? `Price: ${sessionLabel(q)}` : 'No live price. Showing the last read.'} · ${q ? 'Prices updated' : 'Last tried'} ${secsCT(d.checked)}`));
    body.appendChild(chartSvg(d.chart && d.chart.points, `${d.symbol} price, ${range}`));
    const f = el('div', 'filters'); RANGES.forEach(([k, t]) => { const b = tapBtn(t, () => { stockRange = k; loadStock(); }); b.setAttribute('aria-pressed', String(range === k)); f.appendChild(b); }); body.appendChild(f);
    if (d.chart && d.chart.changePct != null) body.appendChild(el('p', 'note', `${pct(d.chart.changePct)} over this range.${!d.coin && range === '1d' ? ' Includes pre-market and after-hours. The feed has no overnight chart.' : ''}`));
    body.appendChild(el('h3', '', 'Your position')); const a = el('dl', 'stats');
    [[d.coin ? 'Coins' : 'Shares', p.shares, 'from last read'], ['Value', money(p.value), 'estimate'], ["Today's change", p.change != null ? signed(p.change) : null, 'estimate'], ['Share of portfolio', d.weight != null ? `${d.weight.toFixed(1)}%` : null, 'estimate']].forEach(([k, v, n]) => { if (v != null && v !== '') a.appendChild(stat(k, String(v), n)); }); body.appendChild(a);
    if (st) { body.appendChild(el('h3', '', 'Stats')); const b = el('dl', 'stats');
      [['Open', money(st.open)], ['High today', money(st.high)], ['Low today', money(st.low)], [d.coin ? 'Price a day ago' : 'Previous close', money(st.prev)], ['Volume', bigNum(st.volume)], ['Average volume', bigNum(st.avgVolume), '3 months'], ['52-week high', money(st.high52)], ['52-week low', money(st.low52)], ['Market cap', st.marketCap ? `$${bigNum(st.marketCap)}` : null, st.sharesDate ? `estimate, shares as of ${st.sharesDate}` : 'estimate']].forEach(([k, v, n]) => { if (v != null && v !== '') b.appendChild(stat(k, String(v), n)); }); body.appendChild(b); }
    body.appendChild(el('p', 'note', `${d.coin ? '' : "The feed doesn't offer P/E or dividend yield. "}Your average cost isn't in the last read. Prices: Yahoo Finance (unofficial), may be delayed.`));
    body.scrollTop = top;
  }

  // voice training (same two routes the classic page uses, both behind the PIN)
  function paintTrainer(body) {
    body.classList.add('train'); const dev = /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Macintosh/.test(navigator.userAgent) ? 'Mac' : 'device';
    body.appendChild(el('p', '', `Say your phrase a few times so Reeve learns how you sound through your ${dev}'s microphone. Three to five samples is plenty.`));
    const can = window.ReeveRecorder && ReeveRecorder.supported(), lab = el('label', '', 'Microphone'), pick = el('select'); pick.id = 't-mic'; lab.setAttribute('for', 't-mic'); body.appendChild(lab); body.appendChild(pick); if (window.ReeveMicPicker) ReeveMicPicker(pick);
    const m = el('p', 'lock-msg', can ? '' : "This browser can't record audio."); m.setAttribute('role', 'status'); body.appendChild(m);
    const meter = el('div', 'meter'), mi = el('i'), mu = el('u'); mu.style.width = '0%'; mi.appendChild(mu); meter.appendChild(mi); body.appendChild(meter);
    const btns = el('div', 'btns'), say = (t) => { m.textContent = t; };
    const run = async (path, done) => {
      if (trainBusy || !can) return; trainBusy = true; btns.querySelectorAll('button').forEach((b) => (b.disabled = true));
      try {
        say('Starting the microphone.'); let mic = 'microphone';
        const out = await ReeveRecorder.record({ onDevice: (n) => { mic = n; }, onReady: () => say(`Speak now (${mic}).`), onLevel: (r) => { mu.style.width = Math.min(100, r * 600) + '%'; } });
        mu.style.width = '0%'; if (window.ReeveMicPicker) ReeveMicPicker(pick);
        if (!out.heard) { say("I didn't hear anything. Try again."); return; }
        say('Checking.'); const { status, body: b } = await api(path, { method: 'POST', body: JSON.stringify({ audio: out.audio }) });
        if (status !== 200) { say((b && b.message) || 'That did not work. Try again.'); return; } done(b);
      } catch (e) { if (!e || e.message !== 'unauthorized') say(micError(e)); }
      finally { trainBusy = false; btns.querySelectorAll('button').forEach((b) => (b.disabled = false)); }
    };
    btns.appendChild(tapBtn('Record a sample', () => run('/api/voice/sample', (b) => say(`Saved. ${b.deviceSamples} ${b.deviceSamples === 1 ? 'sample' : 'samples'} from your ${b.device}${b.deviceSamples < 3 ? '. A couple more helps.' : '. Try "Test my voice".'}`))));
    btns.appendChild(tapBtn('Test my voice', () => run('/api/voice/test', (b) => say(`${b.pass ? 'Pass' : 'No match'}: ${!b.words ? `the words didn't match ("${b.heard}")` : `voice similarity ${b.score}, needs ${b.threshold}`}.`))));
    body.appendChild(btns);
    body.appendChild(el('h3', '', 'Spoken welcome')); const tg = el('div', 'btns'), paint = (b) => { b.textContent = speakOn() ? 'On. Tap to turn off' : 'Off. Tap to turn on'; };
    const t = tapBtn('', (b) => { localStorage.setItem('reeve.speak', speakOn() ? 'off' : 'on'); paint(b); }); paint(t); tg.appendChild(t); body.appendChild(tg);
    body.appendChild(el('p', 'note', 'When on, Reeve says its welcome on the lock screen. Voice unlock listens there for your phrase; your PIN always works.'));
  }

  // the row of extra views under the page
  function paintMore() {
    const nav = $('more'); nav.textContent = '';
    [['Live feed', 'feed'], ['Open loops', 'loops'], ['Domains', 'domains'], ['Records', 'records'], ['Decisions', 'decisions'], ['Recently closed', 'closed'], ['Memory', 'memory'], ['System', 'system'], ['Voice training', 'train']]
      .forEach(([t, k]) => nav.appendChild(tapBtn(t, () => openList(k), 'chip')));
  }
  paintMore();

  // ---------- ask box: copies what was typed and opens Claude chat (nothing runs on the Mac) ----------
  $('ask-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('ask'), text = input.value.trim(), btn = e.target.querySelector('button[type="submit"]');
    if (text) { input.select(); let ok = false; try { ok = document.execCommand('copy'); } catch {} if (navigator.clipboard && !ok) navigator.clipboard.writeText(text).catch(() => {}); btn.textContent = 'Copied. Paste it in Claude.'; setTimeout(() => { btn.textContent = 'Open Claude chat'; }, 4000); }
    window.open(CHAT_URL, '_blank', 'noopener');
  });

  applyMode();
  if (token()) enter().catch(() => showLock()); else showLock();
})();
