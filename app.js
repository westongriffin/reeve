'use strict';
(() => {
  const API = String(window.REEVE_API || '').replace(/\/$/, '');
  const TOKEN_KEY = 'reeve.token', SPEAK_KEY = 'reeve.speak';
  // Dashboard chat is off (2026-12-16): the page links to Claude instead. Voice unlock still works. See REEVE_CHAT in server.mjs.
  const CHAT_ON = false;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plain = (s) => String(s ?? '').replace(/\*\*|`/g, '');

  // ---------- markdown (escapes first) ----------
  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*\w])_([^_]+)_(?=[^\w]|$)/g, '$1<em>$2</em>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }
  function markdown(src) {
    const lines = String(src || '').replace(/\r/g, '').split('\n');
    let html = '', i = 0;
    const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) { i++; continue; }
      let m;
      if ((m = /^(#{1,4})\s+(.*)$/.exec(line))) { const n = Math.min(m[1].length, 3); html += `<h${n}>${inline(m[2])}</h${n}>`; i++; continue; }
      if (/^\s*(---|\*\*\*)\s*$/.test(line)) { html += '<hr>'; i++; continue; }
      if (line.trim().startsWith('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
        const head = cells(line); i += 2;
        let t = '<div class="tbl"><table><thead><tr>' + head.map((h) => `<th>${inline(h)}</th>`).join('') + '</tr></thead><tbody>';
        while (i < lines.length && lines[i].trim().startsWith('|')) { t += '<tr>' + cells(lines[i]).map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>'; i++; }
        html += t + '</tbody></table></div>'; continue;
      }
      if (/^\s*>/.test(line)) { const q = []; while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i++; } html += `<blockquote>${markdown(q.join('\n'))}</blockquote>`; continue; }
      if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
        const ordered = /^\s*\d+\./.test(line); const items = [];
        while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, '')); i++; }
        html += `<${ordered ? 'ol' : 'ul'}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`; continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*([-*]|\d+\.)\s+|\s*>|\s*\|)/.test(lines[i])) { para.push(lines[i].trim()); i++; }
      html += `<p>${inline(para.join(' '))}</p>`;
    }
    return html;
  }

  // ---------- api ----------
  const token = () => localStorage.getItem(TOKEN_KEY);
  const authHeaders = (json) => ({ ...(json ? { 'Content-Type': 'application/json' } : {}), ...(token() ? { Authorization: `Bearer ${token()}` } : {}) });
  async function api(path, opts = {}) {
    const res = await fetch(API + path, { ...opts, headers: authHeaders(!!opts.body), cache: 'no-store', credentials: 'omit' });
    let body = null; try { body = await res.json(); } catch {}
    if (res.status === 401 && !path.startsWith('/api/unlock')) { localStorage.removeItem(TOKEN_KEY); showLock(); throw new Error('unauthorized'); }
    return { status: res.status, body };
  }

  const isChrome = /Chrome\//.test(navigator.userAgent) && !/Edg\//.test(navigator.userAgent);
  const micFix = isChrome ? 'In Chrome: click the icon left of the address → Microphone → Allow.'
    : /iPhone|iPad/.test(navigator.userAgent) ? 'In Safari: tap "aA" in the address bar → Website Settings → Microphone → Allow.'
    : 'In Safari: Safari menu → Settings for This Website → Microphone → Allow.';
  const micError = (e) => e && e.name === 'NotAllowedError' ? `Microphone access is blocked. ${micFix}`
    : e && e.name === 'NoAudioError' ? "The microphone didn't start. Tap the mic again."
    : "Couldn't use the microphone.";

  if (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)) document.documentElement.classList.add('ios');

  // ---------- cores ----------
  let lockCore = null, mainCore = null;
  const setCore = (s, label) => {
    if (mainCore) mainCore.setState(s);
    const map = { idle: 'Standing by', listening: 'Listening', thinking: 'Working', speaking: 'Speaking' };
    $('core-state').textContent = label || map[s] || s;
    $('side-state').textContent = label || map[s] || s;
  };

  // ---------- lock screen ----------
  let pin = '', busy = false, lockTimer = null, voiceMode = null;
  function paintDots() { [...$('dots').children].forEach((d, i) => d.classList.toggle('on', i < pin.length)); }
  function setMsg(text, info = false) { const m = $('lock-msg'); m.textContent = text; m.classList.toggle('info', info); }
  function setKeypad(enabled) { $('keypad').setAttribute('aria-disabled', enabled ? 'false' : 'true'); }
  function fmtWait(ms) { const m = Math.ceil(ms / 60000); return m >= 120 ? `${Math.round(m / 60)} hours` : m > 1 ? `${m} minutes` : 'a minute'; }
  function applyLockState(s) {
    clearInterval(lockTimer);
    if (s.hard) { setKeypad(false); setMsg('Locked after too many wrong tries. Reset it on the Mac mini.'); return; }
    if (s.locked && s.lockedUntil > Date.now()) {
      setKeypad(false);
      const tick = () => { const left = s.lockedUntil - Date.now(); if (left <= 0) { clearInterval(lockTimer); setKeypad(true); setMsg(''); return; } setMsg(`Too many wrong tries. Try again in ${fmtWait(left)}.`); };
      tick(); lockTimer = setInterval(tick, 15000); return;
    }
    setKeypad(true);
  }
  async function showLock() {
    if (typeof dropHeld === 'function') dropHeld();
    $('dash').hidden = true; $('reader').hidden = true; $('trainer').hidden = true; closeStock(); $('lock').hidden = false;
    if (!lockCore && window.ReeveCore) lockCore = ReeveCore.mount($('lock-canvas'), { points: 220, platform: false, small: true });
    pin = ''; paintDots(); setMsg('');
    if (!greeted) audioAllowed().then((ok) => { if (ok) playGreeting(); }); // welcome right away, while the mic starts
    try {
      const { body } = await api('/api/status');
      if (!body.setUp) { setKeypad(false); setMsg('Reeve is not set up yet. Open the setup page on the Mac mini.'); return; }
      voiceMode = body.voice && window.ReeveRecorder && ReeveRecorder.supported() ? 'print' : (body.phrase && ('webkitSpeechRecognition' in window || 'SpeechRecognition' in window)) ? 'text' : null;
      $('voice-btn').hidden = !voiceMode; $('voice-spacer').hidden = !!voiceMode;
      if (!greetText) $('lock-sub').textContent = voiceMode ? 'Say your phrase or enter your PIN' : 'Enter your PIN';
      applyLockState(body);
      if (!body.locked && body.voiceLockedUntil) setMsg(`Voice is paused for ${fmtWait(body.voiceLockedUntil - Date.now())}. Use your PIN.`, true);
      lockVoiceOk = voiceMode === 'print' && !body.hard && !body.voiceLockedUntil;
      startLockFlow();
    } catch { setKeypad(false); setMsg("Can't reach Reeve right now. The Mac mini may be offline."); }
  }

  // ---------- lock screen: greet in Fable's voice, then listen for the phrase (Wes, 2026-12-12) ----------
  // Browsers allow sound and audio processing only after a tap unless the site is allowed to autoplay,
  // so: try right away (the mic permission pop-up appears on load); if audio is blocked, the first tap anywhere starts it.
  let greeted = false, lockVoiceOk = false, lockTapArmed = false, greetingPlaying = false, greetText = '';
  const greetFetch = () => fetch(API + '/api/greeting', { cache: 'no-store', credentials: 'omit' });
  let greetPrefetch = token() ? null : greetFetch(); // start downloading the welcome the moment the page opens
  async function playGreeting() {
    if (greeted || $('lock').hidden) return; greeted = true; greetingPlaying = true;
    try {
      const r = await (greetPrefetch || greetFetch()); greetPrefetch = null;
      const text = decodeURIComponent(r.headers.get('X-Greeting') || '');
      if (text) { greetText = text; $('lock-sub').textContent = text; }
      if (!r.ok || !/audio/.test(r.headers.get('Content-Type') || '') || !speakOn) return;
      const ctx = ensurePlayCtx(); const buf = await new Promise(async (res, rej) => ctx.decodeAudioData(await r.arrayBuffer(), res, rej));
      if ($('lock').hidden) return;
      if (wake) wake.pause();
      if (lockCore) lockCore.setState('speaking');
      await new Promise((res) => { const src = ctx.createBufferSource(); src.buffer = buf; src.connect(ctx.destination); src.onended = res; currentSrc = src; src.start(); });
    } catch {} finally {
      greetingPlaying = false;
      if (lockCore) lockCore.setState('idle');
      if (wake && $('lock').hidden === false) { setTimeout(() => wake && wake.resume(), 250); if (lockVoiceOk) setMsg('Listening for your phrase…', true); }
    }
  }
  // Resuming audio is asynchronous: give the browser a moment before deciding it's blocked.
  async function audioAllowed() {
    const ctx = ensurePlayCtx(); if (!ctx) return false;
    if (ctx.state !== 'running') { try { await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 800))]); } catch {} }
    return ctx.state === 'running';
  }
  async function startLockFlow() {
    if ($('lock').hidden) return;
    const audioOk = await audioAllowed();
    if (audioOk) playGreeting(); // no-op if it already started
    let err = null;
    if (lockVoiceOk && !wake) err = await startWake({ fromLock: true });
    // The mic permission pop-up can interrupt audio the first time; once it's answered, a retry usually works.
    if (!wake && err && err.name === 'NoAudioError' && audioOk) err = await startWake({ fromLock: true });
    if (err && err.name !== 'NoAudioError') { lockVoiceOk = false; setMsg(micError(err)); }
    if (wake && greetingPlaying) wake.pause(); // don't listen to Reeve's own welcome
    else if (wake && lockVoiceOk && !$('lock').hidden) setMsg('Listening for your phrase…', true);
    if (!audioOk || (lockVoiceOk && !wake)) armLockTap();
  }
  function armLockTap() {
    if (lockTapArmed || $('lock').hidden) return; lockTapArmed = true;
    if (!$('lock-msg').textContent) setMsg('Tap anywhere to begin', true);
    const go = () => {
      document.removeEventListener('pointerdown', go, true); lockTapArmed = false;
      ensurePlayCtx();
      (async () => {
        let err = null;
        if (lockVoiceOk && !wake) err = await startWake({ fromLock: true });
        if (!wake && err && err.name === 'NoAudioError') return armLockTap(); // e.g. the permission pop-up interrupted: one more tap
        if (err) { lockVoiceOk = false; setMsg(micError(err)); } else setMsg('');
        playGreeting();
      })();
    };
    document.addEventListener('pointerdown', go, true);
  }
  async function lockSegment(audio) {
    if (busy || !lockVoiceOk || $('lock').hidden) return;
    if (wake) wake.pause();
    if (lockCore) lockCore.setState('thinking'); setMsg('Checking your voice…', true);
    autoAttempt = true;
    await submit('voice', [audio]);
    autoAttempt = false;
    if (!$('lock').hidden && wake) { wake.resume(); if (lockCore) lockCore.setState('idle'); }
  }
  let autoAttempt = false;
  async function submit(method, values) {
    if (busy) return; busy = true; setKeypad(false);
    try {
      const { status, body } = await api('/api/unlock', { method: 'POST', body: JSON.stringify({ method, values }) });
      if (status === 200 && body.token) { localStorage.setItem(TOKEN_KEY, body.token); setMsg(''); await enter(); return; }
      if (autoAttempt && body && (body.error === 'no_speech' || (body.error === 'wrong' && body.phrase === false))) { setMsg('Listening for your phrase…', true); setKeypad(true); return; }
      $('dots').classList.remove('shake'); void $('dots').offsetWidth; $('dots').classList.add('shake');
      pin = ''; paintDots();
      if (body && body.error === 'voice_locked') { lockVoiceOk = false; if (wake) wake.pause(); setKeypad(true); setMsg(`Voice is paused for ${fmtWait(body.voiceLockedUntil - Date.now())}. Use your PIN.`); }
      else if (body && body.error === 'locked') applyLockState(body);
      else if (body && body.error === 'no_speech') { setKeypad(true); setMsg("I didn't catch that. Try again."); }
      else if (body && body.error === 'voice_offline') { setKeypad(true); setMsg('Voice check is offline. Use your PIN.'); }
      else { setKeypad(true); setMsg(method === 'pin' ? "That PIN didn't match." : body && body.voiceRemaining === 1 ? "That didn't match. One more voice try, then use your PIN." : "That didn't match. Try again or use your PIN."); }
    } catch { setKeypad(true); setMsg("Can't reach Reeve right now."); }
    finally { busy = false; if (lockCore) lockCore.setState('idle'); }
  }
  function press(k) {
    if (busy || $('keypad').getAttribute('aria-disabled') === 'true') return;
    if (k === 'del') { pin = pin.slice(0, -1); paintDots(); return; }
    if (k === 'voice') { listenUnlock(); return; }
    if (!/^\d$/.test(k) || pin.length >= 6) return;
    pin += k; paintDots(); setMsg('');
    if (pin.length === 6) setTimeout(() => submit('pin', [pin]), 120);
  }
  async function listenUnlock() {
    if (voiceMode === 'text') return listenText();
    const btn = $('voice-btn');
    btn.classList.add('listening'); setMsg('Starting the microphone…', true);
    if (lockCore) lockCore.setState('listening');
    try {
      const out = await ReeveRecorder.record({ onReady: () => setMsg('Speak now.', true), onLevel: (r) => lockCore && lockCore.setLevel(r * 8) });
      btn.classList.remove('listening');
      if (!out.heard) { setMsg("I didn't hear anything. Try again."); if (lockCore) lockCore.setState('idle'); return; }
      setMsg('Checking your voice…', true); if (lockCore) lockCore.setState('thinking');
      await submit('voice', [out.audio]);
    } catch (e) { btn.classList.remove('listening'); if (lockCore) lockCore.setState('idle'); setMsg(micError(e)); }
  }
  function listenText() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition; if (!SR) return;
    const rec = new SR(); rec.lang = 'en-US'; rec.maxAlternatives = 5;
    const btn = $('voice-btn'); btn.classList.add('listening'); setMsg('Listening…', true);
    rec.onresult = (e) => { btn.classList.remove('listening'); setMsg('Checking…', true); submit('phrase', [...e.results[0]].map((a) => a.transcript)); };
    rec.onerror = () => { btn.classList.remove('listening'); setMsg("I didn't catch that. Try again."); };
    rec.onend = () => btn.classList.remove('listening');
    try { rec.start(); } catch {}
  }
  $('keypad').addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (b) press(b.dataset.k); });
  document.addEventListener('keydown', (e) => {
    if (!$('lock').hidden) { if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('del'); return; }
    if (e.key === 'Escape') { closeStock(); $('reader').hidden = true; if (!tBusy) $('trainer').hidden = true; }
  });

  // ---------- dashboard data ----------
  const AREAS = { career: 'Career', academic: 'Academic', health: 'Health', home: 'Home', vehicle: 'Vehicle', chief: 'Reeve' };
  const ICONS = {
    career: '<path d="M4 8h16v11H4zM9 8V5h6v3M4 13h16"/>',
    academic: '<path d="M3 9l9-4 9 4-9 4zM7 11v5c3 2 7 2 10 0v-5"/>',
    health: '<path d="M12 20s-7-4.5-7-10a4 4 0 0 1 7-2.5A4 4 0 0 1 19 10c0 5.5-7 10-7 10z"/>',
    home: '<path d="M4 11l8-6 8 6v9H4zM10 20v-5h4v5"/>',
    vehicle: '<path d="M3 15l2-5h10l4 3h2v4H3zM7 17a1.5 1.5 0 1 0 0 .1M17 17a1.5 1.5 0 1 0 0 .1"/>',
    chief: '<circle cx="12" cy="12" r="3"/><circle cx="12" cy="12" r="8"/>',
    other: '<circle cx="12" cy="12" r="7"/>',
  };
  const areaKey = (d) => { const s = plain(d).toLowerCase(); return s.startsWith('chief') ? 'chief' : (Object.keys(AREAS).find((k) => s.startsWith(k)) || 'other'); };
  const av = (k) => k;
  const todayISO = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  function dueInfo(due) {
    const d = plain(due).trim();
    if (/^asap$/i.test(d)) return { label: 'ASAP', hot: true, rank: 0, days: 0 };
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      const days = Math.round((new Date(d + 'T12:00') - new Date(todayISO() + 'T12:00')) / 864e5);
      const label = days < 0 ? `${-days}d overdue` : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : new Date(d + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      return { label, hot: days <= 1, soon: days <= 7, rank: days <= 0 ? 0.5 : days, days, date: d };
    }
    if (!d || d === '—' || /^tbd$/i.test(d)) return { label: '', hot: false, rank: 9999 };
    return { label: d, hot: false, rank: 5000 };
  }
  const isOpen = (r) => !/^(closed|done)$/i.test(plain(r.status));
  const needsWes = (r) => /^wes\b/i.test(plain(r.owner)) && /^open$/i.test(plain(r.status));
  const isParked = (r) => /^(backlog|deferred)$/i.test(plain(r.status));
  let data = null, filter = 'all', query = '';

  function itemHTML(r, showArea = true) {
    const k = areaKey(r.domain), d = dueInfo(r.due);
    return `<li class="item" data-a="${av(k)}"><span class="t">${inline(r.item)}</span>${d.label ? `<span class="due ${d.hot ? 'hot' : ''}">${esc(d.label)}</span>` : '<span></span>'}
      ${r.next_action ? `<span class="next">${inline(r.next_action)}</span>` : ''}
      <span class="meta">${showArea ? `<span class="tag" data-t="${k}">${esc(AREAS[k] || 'Other')}</span>` : ''}<span class="status">${esc(plain(r.status))}</span><span class="due">${esc(plain(r.owner).replace(/\bCoS\b/g, 'Reeve'))}</span></span></li>`;
  }
  const matches = (r) => !query || (plain(r.item) + ' ' + plain(r.next_action) + ' ' + plain(r.domain)).toLowerCase().includes(query);

  function renderActions() {
    const fill = (id, rows, empty, build) => {
      const ul = $(id); ul.textContent = '';
      if (!rows.length) { const li = document.createElement('li'); li.textContent = empty; ul.appendChild(li); return; }
      rows.forEach((r) => { const li = document.createElement('li'); build(li, r); ul.appendChild(li); });
    };
    const text = (li, main, sub) => { const d = document.createElement('div'); d.textContent = main; if (sub) { const s = document.createElement('small'); s.textContent = sub; d.appendChild(s); } li.appendChild(d); };
    fill('mail-actions', data.emailActions || [], 'Nothing waiting on you.', (li, a) => {
      const b = document.createElement('button'); b.textContent = a.label; b.className = 'act-full';
      b.addEventListener('click', () => { if (!CHAT_ON) return handOff(b, a.command); if (chatLive) return; b.disabled = true; send(`${a.command} When that is done, remove the matching line from ops/email-actions.md.`); });
      li.appendChild(b);
    });
    fill('next-up', data.next || [], 'Nothing in the next two weeks.', (li, e) => {
      const when = new Date(`${e.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
      text(li, e.title, `${when}${e.time === 'all day' ? '' : ', ' + e.time}`);
    });
  }
  function render() {
    renderActions();
    const open = data.loops.filter(isOpen);
    const needs = open.filter(needsWes).sort((a, b) => dueInfo(a.due).rank - dueInfo(b.due).rank);
    const reeve = open.filter((r) => !/^wes\b/i.test(plain(r.owner)) && !isParked(r));

    // domains
    const order = ['career', 'academic', 'health', 'home', 'vehicle', 'chief'];
    $('domains').innerHTML = order.map((k) => {
      const rows = open.filter((r) => areaKey(r.domain) === k);
      const hot = rows.some((r) => dueInfo(r.due).hot);
      const mine = rows.filter(needsWes).length;
      const status = !rows.length ? 'Clear' : hot ? 'Attention' : mine ? `${mine} need${mine === 1 ? 's' : ''} you` : 'On track';
      return `<li data-area="${k}" data-a="${av(k)}"><span class="d-ico"><svg viewBox="0 0 24 24">${ICONS[k]}</svg></span><span class="d-txt"><b>${AREAS[k]}</b><small>${status}</small></span><span class="d-n">${rows.length}</span></li>`;
    }).join('');

    // feed: urgent first, then needs-you, then reeve
    const feed = [
      ...open.filter((r) => dueInfo(r.due).hot).map((r) => ({ r, tag: 'asap', label: dueInfo(r.due).label })),
      ...needs.filter((r) => !dueInfo(r.due).hot).map((r) => ({ r, tag: 'you', label: 'Needs you' })),
      ...reeve.map((r) => ({ r, tag: 'reeve', label: 'Reeve' })),
    ].filter((x) => matches(x.r)).slice(0, 7);
    $('feed').innerHTML = feed.map(({ r, tag, label }) => { const k = areaKey(r.domain); return `<li data-a="${av(k)}"><span class="f-ico"><svg viewBox="0 0 24 24">${ICONS[k]}</svg></span><span class="f-txt"><b>${inline(r.item)}</b><small>${esc(AREAS[k] || 'Other')}</small></span><span class="tag ${tag}">${esc(label)}</span></li>`; }).join('') || '<li class="empty">All clear.</li>';

    // briefing
    $('briefing').innerHTML = data.briefing ? markdown(data.briefing.replace(/^#\s+.*\n/, '')) : '<p class="empty">No briefing yet.</p>';

    // timeline: dated + ASAP items
    const tl = open.map((r) => ({ r, d: dueInfo(r.due) })).filter((x) => x.d.rank < 5000).sort((a, b) => a.d.rank - b.d.rank).slice(0, 7);
    $('timeline').innerHTML = tl.map(({ r, d }) => { const k = areaKey(r.domain); return `<li data-a="${av(k)}"><span class="tl-when">${esc(d.date ? new Date(d.date + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : 'ASAP')}</span><span class="tl-dot"></span><span class="tl-what">${inline(r.item)}</span><span class="tl-st ${d.hot ? 'hot' : ''}">${esc(d.label)}</span></li>`; }).join('') || '<li class="empty">Nothing dated yet.</li>';
    $('timeline-note').textContent = `${tl.length} dated`;

    // loops
    const present = order.concat('other').filter((k) => open.some((r) => areaKey(r.domain) === k));
    if (filter !== 'all' && !present.includes(filter)) filter = 'all';
    $('chips').innerHTML = [['all', 'All', open.length], ...present.map((k) => [k, AREAS[k] || 'Other', open.filter((r) => areaKey(r.domain) === k).length])]
      .map(([k, l, n]) => `<button class="chip" role="tab" data-f="${k}" aria-selected="${filter === k}">${esc(l)} · ${n}</button>`).join('');
    $('loops').innerHTML = present.filter((k) => filter === 'all' || filter === k).map((k) => {
      const rows = open.filter((r) => areaKey(r.domain) === k && matches(r)).sort((a, b) => dueInfo(a.due).rank - dueInfo(b.due).rank);
      return rows.length ? `<div class="loop-group" data-a="${av(k)}"><h4>${esc(AREAS[k] || 'Other')}</h4><ul class="items">${rows.map((r) => itemHTML(r, false)).join('')}</ul></div>` : '';
    }).join('') || '<p class="empty">No open loops match.</p>';

    // records, decisions, closed
    const docs = data.docs.filter((d) => !query || plain(d.title).toLowerCase().includes(query));
    $('docs').innerHTML = docs.map((d) => `<li><button data-doc="${esc(d.path)}"><span class="dt">${esc(plain(d.title))}</span><span class="dd">${esc(new Date(d.updated).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}</span></button></li>`).join('') || '<li class="empty">No records match.</li>';
    $('decisions').innerHTML = data.decisions.slice().reverse().slice(0, 8).map((d) => `<li><span class="when">${esc(d.date)}</span>${inline(d.decision)}</li>`).join('') || '<li class="empty">None yet.</li>';
    $('closed').innerHTML = data.closed.slice().reverse().slice(0, 6).map((c) => { const m = /^([0-9-]+)\s*·\s*(.*)$/.exec(c); return m ? `<li><span class="when">${esc(m[1])}</span>${inline(m[2])}</li>` : `<li>${inline(c)}</li>`; }).join('') || '<li class="empty">None yet.</li>';

    // memory stats + nav badges
    $('mem-stats').innerHTML = [['Records', data.docs.length], ['Decisions', data.decisions.length], ['Open', open.length]].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    $('nav-loops').textContent = open.length || ''; $('nav-records').textContent = data.docs.length || '';
    $('foot').textContent = `Live from the Mac mini · data updated ${new Date(data.generatedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
    drawConstellation();
  }

  // ---------- memory constellation ----------
  function drawConstellation() {
    const c = $('constellation'); if (!c || !data) return;
    const r = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    c.width = r.width * dpr; c.height = r.height * dpr;
    const x = c.getContext('2d'); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, r.width, r.height);
    const n = Math.min(40, data.docs.length + data.decisions.length + data.loops.length);
    let seed = 7; const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280);
    const pts = Array.from({ length: n }, () => [10 + rnd() * (r.width - 20), 10 + rnd() * (r.height - 20)]);
    x.strokeStyle = 'rgba(53,211,255,.25)'; x.lineWidth = 1;
    pts.forEach((p, i) => { const q = pts[(i * 7 + 3) % n]; if (q && Math.hypot(p[0] - q[0], p[1] - q[1]) < r.width / 2.5) { x.beginPath(); x.moveTo(p[0], p[1]); x.lineTo(q[0], q[1]); x.stroke(); } });
    pts.forEach((p, i) => { x.fillStyle = i % 6 === 0 ? 'rgba(255,255,255,.95)' : 'rgba(127,227,255,.8)'; x.shadowColor = '#35d3ff'; x.shadowBlur = 8; x.beginPath(); x.arc(p[0], p[1], i % 6 === 0 ? 2.2 : 1.4, 0, Math.PI * 2); x.fill(); });
    x.shadowBlur = 0;
  }

  // ---------- system + weather ----------
  function ring(label, v) {
    const C = 2 * Math.PI * 34, pct = v == null ? 0 : v;
    return `<div class="ring"><svg viewBox="0 0 84 84"><circle class="bgc" cx="42" cy="42" r="34"/><circle class="fg" cx="42" cy="42" r="34" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - pct / 100)}"/></svg><span><span>${v == null ? '—' : v + '%'}<small>${label}</small></span></span></div>`;
  }
  async function loadSystem() {
    try {
      const { status, body } = await api('/api/system'); if (status !== 200) return;
      $('rings').innerHTML = ring('CPU', body.cpu) + ring('RAM', body.ram) + ring('DISK', body.disk);
      const s = body.services;
      const svc = [['Reeve core', s.core], ['Voice engine', s.voice], ['Claude Code', s.chat], ['Remote link', s.remote]];
      $('services').innerHTML = svc.map(([n, ok]) => `<li class="${ok ? 'ok' : 'bad'}">${n}</li>`).join('');
      const allOk = svc.every(([, ok]) => ok);
      $('status-pill').classList.toggle('warn', !allOk); $('status-word').textContent = allOk ? 'Optimal' : 'Degraded';
      chatAvailable = s.chat;
    } catch {}
  }
  async function loadWeather() {
    try { const { status, body } = await api('/api/weather'); if (status === 200 && body) { $('w-place').textContent = body.place; $('w-temp').textContent = body.temp == null ? body.label : `${body.temp}°F ${body.label}`; } } catch {}
  }

  // ---------- finance ----------
  const usd = (n) => n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: Math.abs(n) < 1 ? 5 : 2 });
  const dir = (s) => (/^\s*[-\u2212]/.test(s) ? 'down' : /[1-9]/.test(s) ? 'up' : '');
  const clock = (t) => { const d = new Date(t), today = d.toDateString() === new Date().toDateString(); return d.toLocaleString('en-US', { timeZone: 'America/Chicago', ...(today ? {} : { month: 'short', day: 'numeric' }), hour: 'numeric', minute: '2-digit' }) + ' CT'; };
  const MARKET = { open: 'Market open', pre: 'Pre-market', after: 'After hours', overnight: 'Overnight session', closed: 'Market closed' };
  const cents = (n) => (n >= 0.01 ? n.toLocaleString('en-US', { style: 'currency', currency: 'USD' }) : usd(n)); // tiny coin moves keep their decimals
  const signed = (n) => (n < 0 ? '-' : '+') + cents(Math.abs(n)), pctOf = (n) => `${n < 0 ? '-' : '+'}${Math.abs(n).toFixed(2)}%`;
  const moved = (n, p) => `${signed(n)}${p != null ? ` (${pctOf(p)})` : ''}`;
  const secs = (t) => new Date(t).toLocaleTimeString('en-US', { timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit', second: '2-digit' }) + ' CT';
  // Which session a price is from. "last" = that session is over and the feed has nothing newer.
  function sessionLabel(q) {
    if (q.session === 'always') return `24/7 · ${clock(q.time)}`;
    if (q.session === 'overnight') return 'overnight';
    const current = { open: 'regular', pre: 'pre', after: 'after' }[q.market] === q.session;
    const name = { regular: current ? 'regular' : 'regular close', pre: 'pre-market', after: 'after-hours' }[q.session];
    return `${current || q.session === 'regular' ? '' : 'last '}${name} · ${clock(q.time)}`;
  }

  // Line chart (SVG). Drag or hover to read a point.
  const RANGE_NAMES = { '1d': ['1D', 'today'], '1w': ['1W', 'past week'], '1m': ['1M', 'past month'], '3m': ['3M', 'past 3 months'], '1y': ['1Y', 'past year'] };
  function drawChart(el, d, onRange, note) {
    const pts = d.points || [], tabs = Object.entries(RANGE_NAMES).map(([k, [n]]) => `<button type="button" data-range="${k}" aria-pressed="${k === d.range}">${n}</button>`).join('');
    if (pts.length < 2) el.innerHTML = `<p class="empty">No chart available right now.</p><div class="fin-ranges">${tabs}</div>`;
    else {
      const W = 1000, H = 220, vals = pts.map((p) => p.v).concat(d.base > 0 ? [d.base] : []), lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo || hi * 0.01 || 1) * 0.06;
      const x = (i) => (i / (pts.length - 1)) * W, y = (v) => H - ((v - lo + pad) / (hi - lo + 2 * pad)) * H;
      const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(p.v).toFixed(1)}`).join(''), c = d.change < 0 ? 'down' : 'up';
      const read = (p) => `${usd(p.v)} · ${p.live ? 'now' : d.range === '1d' || d.range === '1w' ? clock(p.t) : new Date(p.t).toLocaleDateString('en-US', { timeZone: 'America/New_York', month: 'short', day: 'numeric', year: 'numeric' })}`;
      const rest = d.change != null ? `<span class="${c}">${esc(moved(d.change, d.changePct))}</span> ${RANGE_NAMES[d.range][1]}` : '';
      el.innerHTML = `<p class="fin-read">${rest}</p><svg class="${c}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(d.label)}, ${RANGE_NAMES[d.range][1]}">
        ${d.base > 0 ? `<line class="base" x1="0" x2="${W}" y1="${y(d.base)}" y2="${y(d.base)}"/>` : ''}<path d="${line}"/><line class="cursor" x1="0" x2="0" y1="0" y2="${H}" visibility="hidden"/></svg>
        <div class="fin-ranges">${tabs}</div>${note ? `<p class="fin-note">${note}</p>` : ''}`;
      const svg = el.querySelector('svg'), cur = el.querySelector('.cursor'), out = el.querySelector('.fin-read');
      const at = (e) => { const r = svg.getBoundingClientRect(), i = Math.max(0, Math.min(pts.length - 1, Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1)))); cur.setAttribute('x1', x(i)); cur.setAttribute('x2', x(i)); cur.setAttribute('visibility', 'visible'); out.textContent = read(pts[i]); el.dataset.reading = '1'; };
      const off = () => { cur.setAttribute('visibility', 'hidden'); out.innerHTML = rest; delete el.dataset.reading; };
      svg.addEventListener('pointerdown', at); svg.addEventListener('pointermove', at); svg.addEventListener('pointerleave', off); svg.addEventListener('pointercancel', off); svg.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') off(); });
    }
    el.hidden = false;
    el.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => onRange(b.dataset.range)));
  }

  const FEED_NOTE = 'Yahoo Finance (unofficial), may be delayed';
  function renderFinance(f) {
    $('fin-updated').textContent = f.updated ? `Share counts from the Robinhood read of ${f.updated}` : '';
    const note = '<p class="fin-note">Share counts update when Wes asks Claude in chat.</p>', top = $('finance-top');
    if (f.state !== 'ok') {
      top.innerHTML = ''; $('fin-chart').hidden = true; $('fin-checked').textContent = '';
      $('finance').innerHTML = `<p class="empty">${f.state === 'lapsed' ? esc(f.status) : 'No read yet. Ask Claude for a Robinhood read.'}</p>${note}`; return;
    }
    const tile = (k, v, c, from) => `<div><dt>${k}</dt><dd class="${c}">${esc(v || '—')}</dd><small>${from}</small></div>`;
    const s = f.summary, e = f.est, any = f.positions.some((p) => p.live), stock = f.positions.find((p) => p.live && !p.coin);
    const LIVE = 'estimate, live prices', READ = 'from last read';
    const today = e ? moved(e.change, e.changePct) : s.today;
    $('fin-checked').textContent = any ? `Updated ${secs(f.checked)} · live prices${stock ? ` · ${MARKET[stock.live.market]}` : ''}` : `No live prices. Last tried ${secs(f.checked)}.`;
    $('fin-checked').classList.toggle('bad', !any);
    top.innerHTML = `<dl class="fin-sum">${tile('Portfolio value', e ? usd(e.portfolio) : s.value, '', e ? LIVE : READ)}${tile('Today', today, dir(today), e ? LIVE : READ)}${e ? tile('Holdings', usd(e.holdings), '', LIVE) : ''}${tile('Buying power', s.cash, '', READ)}</dl>`;
    const rows = f.positions.map((p) => {
      const pct = p.live ? (p.live.changePct != null ? pctOf(p.live.changePct) : '') : p.today;
      return `<li><button type="button" data-stock="${esc(p.symbol)}" aria-label="${esc(p.symbol)} details"><span><b>${esc(p.symbol)}</b><small>${esc(p.shares)} ${p.coin ? 'coin' : 'share'}${p.shares.trim() === '1' ? '' : 's'}</small></span>
        <span><b>${esc(p.live ? usd(p.live.price) : p.price)}</b><small>${p.live ? esc(sessionLabel(p.live)) : 'no live price, last read'}</small></span>
        <span><b>${p.value != null ? esc(usd(p.value)) : '—'}</b><small class="${dir(pct)}">${esc(pct)}${p.change != null ? ` · ${esc(signed(p.change))}` : ''}</small></span></button></li>`;
    }).join('');
    const quiet = stock && stock.live.market === 'overnight' ? f.positions.filter((p) => p.live && !p.coin && p.live.session !== 'overnight').map((p) => p.symbol) : [];
    const how = e ? `<p class="fin-note">Estimates: shares from the last read × live prices${e.cashIncluded ? ', plus cash from that read' : ', cash not included'}. Change is from the previous close.${f.missing ? ` ${f.missing} without a live price ${f.missing === 1 ? 'uses its' : 'use their'} last-read value.` : ''}</p>` : '';
    $('finance').innerHTML = `<ul class="fin-list">${rows}</ul>${quiet.length ? `<p class="fin-note">No overnight price in the feed for ${esc(quiet.join(', '))}. Showing the last price it has.</p>` : ''}${how}<p class="fin-note">${any ? `Prices: ${FEED_NOTE}.` : 'Live price unavailable. Showing the last read.'} Tap a position for details.</p>${note}`;
  }
  let finRange = '1d', stockOpen = null, stockRange = '1d', histSeq = 0, stockSeq = 0;
  async function loadFinChart(range = finRange) {
    finRange = range; const my = ++histSeq, el = $('fin-chart');
    try {
      const { status, body: d } = await api('/api/finance/history?range=' + range);
      if (my !== histSeq || status !== 200 || el.dataset.reading) return;
      d.label = 'Estimated portfolio value';
      const gaps = [d.flat && d.flat.length ? `${d.flat.join(', ')} had no price at the start, so it is held at its first price.` : '', d.none && d.none.length ? `No history for ${d.none.join(', ')}; held at its latest value.` : ''].filter(Boolean).join(' ');
      drawChart(el, d, loadFinChart, `Estimate: today's share counts × past prices. Past trades and deposits aren't reflected.${range === '1d' ? ' The feed has no overnight chart, only the current overnight price.' : ''} ${esc(gaps)}`);
    } catch {}
  }
  const big = (n) => (n == null ? null : n >= 1e12 ? `${(n / 1e12).toFixed(2)}T` : n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : Math.round(n).toLocaleString('en-US'));
  async function loadStock(range = stockRange) {
    if (!stockOpen) return; stockRange = range; const my = ++stockSeq, sym = stockOpen, el = $('stock-chart');
    try {
      const { status, body: d } = await api(`/api/finance/stock?symbol=${encodeURIComponent(sym)}&range=${range}`);
      if (my !== stockSeq || stockOpen !== sym) return; if (status !== 200) throw 0;
      const p = d.position, q = p.live, st = d.stats, price = (n) => (Number.isFinite(n) ? usd(n) : null);
      $('stock-title').textContent = `${d.symbol}${d.exchange ? ` · ${d.exchange}` : ''}`;
      const ch = q && q.prev ? q.price - q.prev : null;
      $('stock-top').innerHTML = `<h2>${esc(d.name || d.symbol)}</h2><p class="stock-price">${esc(q ? usd(q.price) : p.price)}</p>${ch != null ? `<p class="${ch < 0 ? 'down' : 'up'}">${esc(moved(ch, q.changePct))} today</p>` : ''}
        <p class="fin-note">${q ? `Price: ${esc(sessionLabel(q))}` : 'No live price. Showing the last read.'} · ${q ? 'Prices updated' : 'Last tried'}: ${secs(d.checked)}</p>`;
      const C = d.chart; C.label = `${d.symbol} price`;
      if (!el.dataset.reading) drawChart(el, C, loadStock, !d.coin && range === '1d' ? 'Includes pre-market and after-hours. The feed has no overnight chart.' : '');
      const grid = (rows) => `<dl class="fin-sum">${rows.filter(([, v]) => v != null && v !== '').map(([k, v, c, n]) => `<div><dt>${k}</dt><dd class="${c || ''}">${esc(v)}</dd>${n ? `<small>${esc(n)}</small>` : ''}</div>`).join('')}</dl>`;
      $('stock-info').innerHTML = `<h3>Your position</h3>${grid([[d.coin ? 'Coins' : 'Shares', p.shares, '', 'from last read'], ['Value', price(p.value), '', 'estimate'], ["Today's change", p.change != null ? signed(p.change) : null, dir(p.change != null ? signed(p.change) : ''), 'estimate'], ['Share of portfolio', d.weight != null ? `${d.weight.toFixed(1)}%` : null, '', 'estimate']])}
        ${st ? `<h3>Stats</h3>${grid([['Open', price(st.open)], ['High today', price(st.high)], ['Low today', price(st.low)], [d.coin ? 'Price a day ago' : 'Previous close', price(st.prev)], [d.coin || (q && q.market === 'open') ? null : 'Last regular price', d.coin || (q && q.market === 'open') ? null : price(st.close)], ['Volume', big(st.volume)], ['Average volume', big(st.avgVolume), '', '3 months'], ['52-week high', price(st.high52)], ['52-week low', price(st.low52)], ['Market cap', st.marketCap ? `$${big(st.marketCap)}` : null, '', st.sharesDate ? `estimate, shares as of ${st.sharesDate}` : '']])}` : ''}
        <p class="fin-note">${d.coin ? '' : "The feed doesn't offer P/E or dividend yield. "}Your average cost isn't in the last read. Prices: ${FEED_NOTE}.</p>`;
    } catch { if (my === stockSeq && !$('stock-top').children.length) $('stock-top').innerHTML = '<p class="empty">Details are unavailable right now.</p>'; }
  }
  function openStock(sym) { stockOpen = sym; stockRange = '1d'; $('stock-title').textContent = sym; ['stock-top', 'stock-chart', 'stock-info'].forEach((i) => ($(i).innerHTML = '')); $('stock').hidden = false; $('stock-close').focus(); loadStock(); }
  function closeStock() { const s = stockOpen; stockOpen = null; stockSeq++; $('stock').hidden = true; delete $('stock-chart').dataset.reading; if (s) { const b = [...document.querySelectorAll('[data-stock]')].find((x) => x.dataset.stock === s); if (b) b.focus(); } }
  $('finance').addEventListener('click', (e) => { const b = e.target.closest('[data-stock]'); if (b) openStock(b.dataset.stock); });
  $('stock-close').addEventListener('click', closeStock); $('stock').addEventListener('click', (e) => { if (e.target === $('stock')) closeStock(); });
  // ---------- second tab: value today vs value at the highest analyst target ----------
  let finTab = 'main', tgtSeq = 0;
  const day = (s) => new Date(s + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  function renderTargets(d) {
    const el = $('fin-targets');
    if (d.state !== 'ok') { el.innerHTML = `<p class="empty">${d.state === 'lapsed' ? 'The Robinhood sign-in lapsed.' : 'No read yet. Ask Claude for a Robinhood read.'}</p>`; return; }
    const max = Math.max(...d.rows.map((r) => Math.max(r.value || 0, r.target || 0)), 1);
    const bar = (v, cls, label) => `<span class="tgt-bar"><svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect class="${cls}" x="0" y="1" height="8" rx="1.5" width="${v == null ? 0 : Math.max(0.6, (100 * v) / max).toFixed(2)}"><title>${esc(label)}</title></rect></svg><b>${v == null ? '—' : esc(usd(v))}</b></span>`;
    const rows = d.rows.map((r) => {
      const src = [r.firm, r.date].filter(Boolean).join(', ');
      const note = r.why === 'crypto' ? 'No analyst targets for crypto. Held at today’s value.' : r.why ? 'No analyst target on file. Held at today’s value.'
        : `Top target ${usd(r.high)}${src ? ` (${src})` : ''} vs ${usd(r.price)} now, ${(r.high / r.price).toFixed(2)}×${r.note ? `. ${r.note}` : ''}`;
      return `<li><span class="tgt-name"><b>${esc(r.symbol)}</b><small>${esc(note)}</small></span><span class="tgt-bars">${bar(r.value, 'now', `${r.symbol} today`)}${bar(r.target, 'top', `${r.symbol} at top target`)}</span></li>`;
    }).join('');
    const tile = (k, v, n) => `<div><dt>${k}</dt><dd>${esc(v)}</dd><small>${n}</small></div>`;
    el.innerHTML = `<p class="fin-checked${d.live ? '' : ' bad'}">${d.live ? `Updated ${secs(d.checked)} · live prices` : `No live prices. Last tried ${secs(d.checked)}.`}</p>
      <dl class="fin-sum">${tile('Value today', usd(d.today), 'estimate, live prices')}${tile('Value at top targets', usd(d.atTarget), 'if every stock hit its highest target')}${tile('Multiple', d.multiple ? `${d.multiple.toFixed(2)}×` : '—', 'top targets ÷ today')}</dl>
      <p class="tgt-legend"><span><i class="now"></i>Value today</span><span><i class="top"></i>Value at top analyst target</span></p>
      <ul class="tgt-list">${rows}</ul>
      <p class="fin-note">The top target is the single most optimistic analyst on each stock. It is not a forecast, and most targets look about 12 months ahead.</p>
      <p class="fin-note">Targets ${d.fetched ? `last gathered ${esc(d.fetched)}` : 'not gathered yet'}${d.source ? ` (${esc(d.source)})` : ''}. They change only when the targets file is updated: ask Claude for fresh ones. Share counts from the Robinhood read of ${esc(d.updated)}.</p>`;
  }
  async function loadTargets(fresh = false) {
    const my = ++tgtSeq;
    try { const { status, body } = await api('/api/finance/targets' + (fresh ? '?fresh=1' : '')); if (status !== 200 || !body) throw 0; if (my === tgtSeq) renderTargets(body); return true; }
    catch { if (!$('fin-targets').children.length) $('fin-targets').innerHTML = '<p class="empty">Targets are unavailable right now.</p>'; return false; }
  }
  function showFinTab(t) {
    finTab = t; const m = t === 'main';
    $('fin-main').hidden = !m; $('fin-targets').hidden = m; $('fin-refresh').hidden = !m; $('tgt-refresh').hidden = m;
    $('fin-tab-a').setAttribute('aria-selected', String(m)); $('fin-tab-b').setAttribute('aria-selected', String(!m));
    if (m) loadFinance();
    if (!m) { if (!$('fin-targets').children.length) $('fin-targets').innerHTML = '<p class="empty">Loading targets…</p>'; loadTargets(); }
  }
  document.querySelector('.fin-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-fintab]'); if (b) showFinTab(b.dataset.fintab); });
  $('tgt-refresh').addEventListener('click', async () => {
    const b = $('tgt-refresh'); if (b.disabled) return;
    b.disabled = true; b.textContent = 'Refreshing…';
    const ok = await loadTargets(true);
    b.textContent = ok ? 'Refreshed' : "Couldn't refresh";
    setTimeout(() => { b.textContent = 'Refresh prices and targets'; b.disabled = false; }, ok ? 1500 : 3000);
  });
  let finTick = 0;
  let finSeq = 0; // only the newest request may draw, so a slow automatic refresh can't overwrite a manual one
  // Prices and totals refresh every 5 s. The graph is redrawn every 30 s (and on the button), an open stock every 5 s.
  async function loadFinance(fresh = false, charts = true) {
    const my = ++finSeq;
    try {
      const { status, body } = await api('/api/finance' + (fresh ? '?fresh=1' : '')); if (status !== 200 || !body) throw 0;
      if (my === finSeq) { renderFinance(body); if (body.state === 'ok') await Promise.all([charts ? loadFinChart() : null, loadStock()]); }
      return body.state !== 'ok' || body.positions.some((p) => p.live);
    } catch { if (!$('finance').children.length) $('finance').innerHTML = '<p class="empty">Finance is unavailable right now.</p>'; return false; }
  }
  $('fin-refresh').addEventListener('click', async () => {
    const b = $('fin-refresh'); if (b.disabled) return;
    b.disabled = true; b.textContent = 'Refreshing…';
    const ok = await loadFinance(true);
    b.textContent = ok ? 'Refreshed' : "Couldn't refresh"; $('fin-checked').classList.add('flash');
    setTimeout(() => { b.textContent = 'Refresh prices'; b.disabled = false; $('fin-checked').classList.remove('flash'); }, ok ? 1500 : 3000);
  });

  // ---------- clock + waveform ----------
  function tickClock() {
    const d = new Date();
    $('clock-time').textContent = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    $('clock-date').textContent = d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  }
  const wave = $('side-wave'); wave.innerHTML = '<i></i>'.repeat(26);
  let waveLevel = 0;
  setInterval(() => { [...wave.children].forEach((b, i) => { const base = convState === 'idle' ? 3 : 6; b.style.height = Math.max(3, base + Math.abs(Math.sin(Date.now() / 300 + i)) * (4 + waveLevel * 40)) + 'px'; }); }, 120);

  // ---------- conversation ----------
  let convState = 'idle', chatAvailable = true, speakOn = localStorage.getItem(SPEAK_KEY) !== 'off';
  const convo = $('convo');
  function addMsg(role, html, cls = '') {
    const el = document.createElement('div');
    el.className = `msg ${role} ${cls}`;
    el.innerHTML = `<span class="who">${role === 'user' ? 'Wes' : 'Reeve'}</span>${html}`;
    convo.prepend(el); convo.scrollTop = 0;
    return el;
  }
  async function loadHistory() {
    try {
      const { status, body } = await api('/api/chat/history'); if (status !== 200) return;
      convo.innerHTML = '';
      body.messages.slice(-6).forEach((m) => addMsg(m.role === 'user' ? 'user' : 'reeve', markdown(m.text)));
      chatAvailable = body.available;
    } catch {}
  }
  function pickVoice() {
    const vs = speechSynthesis.getVoices();
    return vs.find((v) => /Daniel/.test(v.name) && /en-GB/.test(v.lang)) || vs.find((v) => /en-GB/.test(v.lang)) || vs.find((v) => /^en/.test(v.lang)) || null;
  }
  // ---------- Reeve's voice: Fable (local Kokoro on the Mac mini), played via Web Audio ----------
  // The AudioContext is created/resumed on the first tap or key press: iPhone only plays audio started by a gesture.
  let playCtx = null, currentSrc = null, speakToken = 0;
  function ensurePlayCtx() {
    try { if (!playCtx) playCtx = new (window.AudioContext || window.webkitAudioContext)(); if (playCtx.state !== 'running') playCtx.resume().catch(() => {}); } catch {}
    return playCtx;
  }
  ['pointerdown', 'keydown', 'touchend'].forEach((ev) => document.addEventListener(ev, ensurePlayCtx, { capture: true, passive: true }));
  const cleanForSpeech = (t) => String(t).replace(/```[\s\S]*?```/g, ' ').replace(/[*_`#>|]/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/https?:\/\/\S+/g, 'the link').replace(/\s*\n+\s*/g, '. ').replace(/\.\s*\./g, '.').trim().slice(0, 1500);
  function chunksFor(text) {
    const parts = text.match(/[^.!?]+[.!?]+["')\]]*|[^.!?]+$/g) || [text];
    const out = []; let cur = '';
    for (const p of parts.map((x) => x.trim()).filter(Boolean)) {
      if (cur && (cur + ' ' + p).length > 260) { out.push(cur); cur = p; } else cur = cur ? cur + ' ' + p : p;
      if (!out.length && cur.length >= 40) { out.push(cur); cur = ''; } // short first chunk = Reeve starts talking sooner
    }
    if (cur) out.push(cur);
    return out;
  }
  // Speech queue: sentences are spoken as soon as they're written, while Reeve keeps working.
  let sq = [], sqBusy = false, chatLive = false;
  function stopSpeaking() { speakToken++; sq = []; sqBusy = false; try { if (currentSrc) currentSrc.stop(); } catch {} currentSrc = null; try { if ('speechSynthesis' in window) speechSynthesis.cancel(); } catch {} }
  function doneSpeaking() { convState = 'idle'; setCore('idle', idleLabel()); waveLevel = 0; setTimeout(() => { if (wake && !barged) wake.reset(); wakeResume(); }, 300); }
  const fetchTTS = (t) => { const ctx = ensurePlayCtx(); return fetch(API + '/api/tts', { method: 'POST', headers: authHeaders(true), body: JSON.stringify({ text: t }), cache: 'no-store', credentials: 'omit' })
    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('tts'))))
    .then((b) => new Promise((res, rej) => ctx.decodeAudioData(b, res, rej))); };
  function say(text) {
    if (!speakOn || barged) return;
    const clean = cleanForSpeech(text); if (!clean) return;
    chunksFor(clean).forEach((t) => { const item = { t, p: null }; sq.push(item); });
    if (sq[0] && !sq[0].p) { sq[0].p = fetchTTS(sq[0].t); sq[0].p.catch(() => {}); }
    pump();
  }
  // Reeve's own loudness drives the core's pulse while speaking.
  let analyser = null;
  function meter(ctx, src) {
    if (!analyser) { analyser = ctx.createAnalyser(); analyser.fftSize = 1024; analyser.connect(ctx.destination); }
    src.connect(analyser);
    const d = new Float32Array(analyser.fftSize);
    const tick = () => {
      if (currentSrc !== src || !sqBusy) { if (mainCore) mainCore.setOutput(0); return; }
      analyser.getFloatTimeDomainData(d);
      let sum = 0; for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
      if (mainCore) mainCore.setOutput(Math.sqrt(sum / d.length) * 5);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  // Cutting in (Wes, 2026-12-12): while Reeve talks the mic stays open. Speech clearly louder than the
  // leftover of Reeve's own voice, for about a third of a second, stops the reply.
  let barged = false, echo = 0, over = 0, voiceAt = 0, levelAt = 0;
  function watchForBargeIn(rms) {
    const now = performance.now(), dt = Math.min(100, now - levelAt); levelAt = now;
    if (convState !== 'speaking' || !currentSrc) { over = 0; return; }
    if (now - voiceAt < 500) { echo = Math.max(echo * 0.95, rms); return; } // learn how much of Reeve the mic hears
    if (rms > Math.max(0.035, echo * 2.2)) over += dt;
    else { over = Math.max(0, over - dt / 2); echo = echo * 0.97 + rms * 0.03; }
    if (over < 300) return;
    barged = true; over = 0; stopSpeaking(); if (wake) wake.keepLast(700);
    convState = chatLive ? 'thinking' : 'idle'; setCore('listening', 'Go on…');
  }
  async function pump() {
    if (sqBusy) return;
    const item = sq.shift();
    if (!item) { if (!chatLive && convState === 'speaking') doneSpeaking(); return; }
    sqBusy = true; const my = speakToken;
    convState = 'speaking'; setCore('speaking'); waveLevel = 0.5;
    if (!item.p) item.p = fetchTTS(item.t);
    if (sq[0] && !sq[0].p) { sq[0].p = fetchTTS(sq[0].t); sq[0].p.catch(() => {}); } // prepare the next sentence while this one plays
    try {
      const buf = await item.p; if (my !== speakToken) return;
      const ctx = ensurePlayCtx();
      await new Promise((res) => { const src = ctx.createBufferSource(); src.buffer = buf; meter(ctx, src); voiceAt = performance.now(); over = 0; src.onended = res; currentSrc = src; src.start(); });
    } catch {
      if (my !== speakToken) return;
      await new Promise((res) => speakBrowser(item.t, res));
    }
    if (my !== speakToken) return;
    sqBusy = false;
    if (!sq.length && chatLive) { convState = 'thinking'; setCore('thinking'); }
    pump();
  }
  function speak(text) { stopSpeaking(); say(text); }
  // Fallback if the speech service is down: the device's built-in voice.
  function pickVoice() {
    const vs = speechSynthesis.getVoices();
    return vs.find((v) => /Daniel/.test(v.name) && /en-GB/.test(v.lang)) || vs.find((v) => /en-GB/.test(v.lang)) || vs.find((v) => /^en/.test(v.lang)) || null;
  }
  function speakBrowser(clean, done) {
    if (!('speechSynthesis' in window)) return done && done();
    const u = new SpeechSynthesisUtterance(clean);
    const v = pickVoice(); if (v) { u.voice = v; u.lang = v.lang; }
    u.onend = u.onerror = () => done && done();
    speechSynthesis.speak(u);
  }
  function primeSpeech() { ensurePlayCtx(); }

  // With chat off, buttons that used to talk to Reeve copy their request and open Claude, ready to paste.
  function handOff(button, text) {
    const t = document.createElement('textarea'); t.value = `From my Reeve dashboard: ${text}`; t.className = 'copy-buf';
    document.body.appendChild(t); t.select(); let ok = false; try { ok = document.execCommand('copy'); } catch {} t.remove();
    const was = button.textContent; button.disabled = true; button.textContent = ok ? 'Copied. Paste it in Claude.' : "Couldn't copy. Ask Claude directly.";
    setTimeout(() => { button.textContent = was; button.disabled = false; }, 4000);
    window.open($('open-chat').href, '_blank', 'noopener');
  }
  async function send(message) {
    if (!CHAT_ON) return;
    message = message.trim(); if (!message || chatLive) return;
    primeSpeech(); stopSpeaking(); barged = false;
    addMsg('user', markdown(message));
    if (!chatAvailable) { addMsg('reeve', "<p>My link to Claude Code isn't installed on the Mac mini yet, so I can't answer here. Ask me in a desktop session for now.</p>", 'err'); return; }
    convState = 'thinking'; setCore('thinking'); waveLevel = 0.2; chatLive = true;
    const el = addMsg('reeve', '<span class="tool">Working…</span>');
    const toolLine = el.querySelector('.tool');
    let shown = '', spokenUpTo = 0, any = false;
    const paint = () => { el.innerHTML = `<span class="who">Reeve</span>${markdown(shown)}`; el.appendChild(toolLine); };
    // Speak every complete sentence as soon as it appears.
    const speakReady = (flush) => {
      const pending = shown.slice(spokenUpTo);
      const m = flush ? pending : (pending.match(/^[\s\S]*[.!?:](?=\s)/) || [''])[0];
      if (m.trim().length >= (flush ? 1 : 12)) { say(m); spokenUpTo += m.length; }
    };
    try {
      const res = await fetch(API + '/api/chat', { method: 'POST', headers: authHeaders(true), body: JSON.stringify({ message }), cache: 'no-store', credentials: 'omit' });
      if (res.status === 401) { chatLive = false; localStorage.removeItem(TOKEN_KEY); showLock(); return; }
      if (!res.ok || !res.body) { let b = {}; try { b = await res.json(); } catch {} throw new Error(b.message || 'Reeve is unavailable right now.'); }
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
      for (;;) {
        const { value, done } = await reader.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, idx); buf = buf.slice(idx + 2);
          const ev = (/^event: (.*)$/m.exec(block) || [])[1], raw = (/^data: (.*)$/m.exec(block) || [])[1];
          let d = {}; try { d = JSON.parse(raw || '{}'); } catch {}
          if (ev === 'delta') { any = true; shown += d.text; paint(); speakReady(false); }
          if (ev === 'block_end') { speakReady(true); if (shown && !/\n\n$/.test(shown)) { shown += '\n\n'; spokenUpTo = shown.length; } }
          if (ev === 'text' && !any) { shown += (shown ? '\n\n' : '') + d.text; paint(); say(d.text); spokenUpTo = shown.length; }
          if (ev === 'tool') { toolLine.textContent = d.label + '…'; if (convState !== 'speaking') setCore('thinking', d.label.split(' ')[0]); }
          if (ev === 'error') throw new Error(d.message);
        }
      }
      speakReady(true);
      toolLine.remove();
      if (!shown.trim()) throw new Error('I came back empty. Try again.');
      chatLive = false;
      if (!sqBusy && !sq.length) doneSpeaking();
      loadDash(true).catch(() => {});
    } catch (e) {
      chatLive = false; stopSpeaking();
      el.classList.add('err'); el.innerHTML = `<span class="who">Reeve</span><p>${esc(e.message || 'Something went wrong.')}</p>`;
      doneSpeaking();
    }
  }

  // Typing: tap the core to open a text box under it.
  let activationTap = false;
  const typeBox = $('talk'), typeInput = $('talk-input');
  function openType() { typeBox.hidden = false; typeInput.focus(); }
  function closeType() { if (!typeInput.value.trim()) typeBox.hidden = true; }
  $('core-tap').addEventListener('click', () => { if (!CHAT_ON) return; if (activationTap) { activationTap = false; return; } typeBox.hidden ? openType() : closeType(); });
  $('core-tap').addEventListener('keydown', (e) => { if (CHAT_ON) if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openType(); } });
  typeBox.addEventListener('submit', (e) => { e.preventDefault(); const v = typeInput.value; typeInput.value = ''; typeBox.hidden = true; typeInput.blur(); send(v); });
  typeInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') { typeInput.value = ''; typeBox.hidden = true; } });
  $('commands').addEventListener('click', (e) => { const b = e.target.closest('[data-cmd]'); if (b) { if (CHAT_ON) send(b.dataset.cmd); else handOff(b, b.dataset.cmd); } });
  function paintSpeak() {
    $('speak-switch').textContent = speakOn ? 'On' : 'Off'; $('speak-switch').classList.toggle('off', !speakOn);
  }
  function toggleSpeak() { speakOn = !speakOn; localStorage.setItem(SPEAK_KEY, speakOn ? 'on' : 'off'); paintSpeak(); if (!speakOn) { stopSpeaking(); if (chatLive) { convState = 'thinking'; setCore('thinking'); } else doneSpeaking(); } }
  paintSpeak();

  // ---------- wake word: "Reeve" ----------
  const WAKE_KEY = 'reeve.wake';
  const WAKE = /^\W*(?:(?:hey|hi|okay|ok|yo)[\s,]+)?(?:reeve|reeves|reave|reve|reev|rieve|reef|reed|reave's|reeve's)\b[\s,.!?:;-]*/i;
  let wake = null, wakeOn = localStorage.getItem(WAKE_KEY) !== 'off', awaitingCmd = false, awaitTimer = null;
  const idleLabel = () => (wake ? 'Listening' : 'Standing by');
  function chime() {
    try {
      const C = window.AudioContext || window.webkitAudioContext; const a = new C();
      [[880, 0], [1320, 0.11]].forEach(([f, t]) => { const o = a.createOscillator(), g = a.createGain(); o.type = 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, a.currentTime + t); g.gain.exponentialRampToValueAtTime(0.18, a.currentTime + t + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, a.currentTime + t + 0.18);
        o.connect(g); g.connect(a.destination); o.start(a.currentTime + t); o.stop(a.currentTime + t + 0.2); });
      setTimeout(() => a.close(), 600);
    } catch {}
  }
  function wakePause() { if (wake) wake.pause(); }
  function wakeResume() { if (wake && convState === 'idle') { wake.resume(); if (!awaitingCmd) setCore('idle', idleLabel()); } }
  // Conversation mode (Wes, 2026-12-12): once logged in, everything said goes to Reeve; no wake word needed.
  // Ignore what speech-to-text tends to "hear" in background noise.
  const JUNK = /^(?:you|thank you|thanks|thanks for watching|bye|um+|uh+|hmm+|mm+|ah+|oh)[.!?,\s]*$/i;
  // Don't answer half a thought: if what was heard trails off ("and...", "um", "I..."), hold it and join what comes next.
  const TRAILS = /(?:\.\.\.|…|[,:;\-])\s*$|\b(?:and|but|or|so|because|cause|if|then|the|a|an|my|your|to|with|like|um+|uh+|er+|i|i'm)[.!?\s]*$/i;
  const HOLD_MS = 3500;
  let held = '', holdTimer = null, queued = 0, chain = Promise.resolve();
  function dropHeld() { held = ''; clearTimeout(holdTimer); }
  function holdOn() { clearTimeout(holdTimer); holdTimer = setTimeout(flushHeld, HOLD_MS); setCore('listening', 'Go on…'); }
  function flushHeld() {
    if (!held) return;
    if (!$('lock').hidden) return dropHeld();
    if (queued || (wake && wake.talking()) || chatLive || convState === 'speaking') return holdOn();
    const out = held; dropHeld(); send(out);
  }
  function onWakeSegment(audio) {
    if ((chatLive && !barged) || convState === 'speaking' || !$('lock').hidden) return;
    queued++; // queue, so words spoken while the last bit is still being transcribed aren't lost
    chain = chain.then(() => hearSegment(audio));
  }
  async function hearSegment(audio) {
    try {
      setCore('listening', 'Heard you…');
      const { status, body } = await api('/api/transcribe', { method: 'POST', body: JSON.stringify({ audio, prompt: "The assistant's name is Reeve. Transcript:" }) });
      queued--;
      const text = status === 200 ? String(body.text || '').trim() : '';
      const cmd = text.replace(WAKE, '').trim();
      if (!text || (cmd && JUNK.test(cmd))) { if (held) holdOn(); else setCore('idle', idleLabel()); return; }
      if (!cmd) { chime(); setCore('listening', 'Yes, Wes?'); if (held) holdOn(); return; } // just "Reeve"
      held = held ? `${held.replace(/(?:\.\.\.|…)\s*$/, '')} ${cmd}` : cmd;
      if (TRAILS.test(held) || queued || (wake && wake.talking())) holdOn(); else flushHeld();
    } catch { queued--; if (held) holdOn(); else setCore('idle', idleLabel()); }
  }
  async function startWake(opts = {}) {
    if (wake || !window.ReeveRecorder || !ReeveRecorder.supported()) return;
    try {
      wake = await ReeveRecorder.listen({
        endSilenceMs: 1200, maxSegMs: 20000,
        onSegment: (a) => ($('lock').hidden ? onWakeSegment(a) : lockSegment(a)),
        onLevel: (r, loud) => { watchForBargeIn(r); if (!$('lock').hidden) { if (lockCore) lockCore.setLevel(loud ? r * 8 : 0); return; } if (convState === 'idle') { waveLevel = Math.min(1, r * 6); if (mainCore && loud) mainCore.heard(); } },
        onReady: () => { if ($('lock').hidden) setCore('idle', idleLabel()); },
      });
      tapTries = 0; if ($('lock').hidden) setCore('idle', idleLabel());
    } catch (e) {
      wake = null;
      if (opts.fromLock) return e; // the lock screen decides what to do
      if (e && e.name === 'NoAudioError') { armTapToWake(); }  // iPhone: audio may only start from a tap
      else { wakeOn = false; localStorage.setItem(WAKE_KEY, 'off'); setCore('idle', e && e.name === 'NotAllowedError' ? 'Mic blocked for wake word' : 'Wake word unavailable'); }
    }
    paintWake();
  }
  // iPhone/Safari: start wake listening on the first touch anywhere (Apple requires a tap to start audio).
  let tapArmed = false, tapTries = 0;
  function armTapToWake() {
    // After the first try the iPhone usually showed its microphone permission pop-up, which cancels the audio; one more tap fixes it.
    setCore('idle', tapTries ? 'Tap once more to start listening' : 'Tap anywhere to start talking');
    if (tapArmed) return; tapArmed = true;
    const go = (ev) => {
      if (ev.target.closest && ev.target.closest('#nav-listen, .overlay, input, a')) return;
      document.removeEventListener('pointerdown', go, true); tapArmed = false;
      if (ev.target.closest && ev.target.closest('#core-tap')) activationTap = true; // don't also open the text box
      if (wakeOn && !wake && !$('dash').hidden) { tapTries++; startWake(); }
    };
    document.addEventListener('pointerdown', go, true);
  }
  function stopWake() { if (wake) { wake.stop(); wake = null; } dropHeld(); awaitingCmd = false; clearTimeout(awaitTimer); paintWake(); if (convState === 'idle') setCore('idle'); }
  function paintWake() {
    const lb = $('core-listen'), live = wakeOn && !!wake;
    lb.textContent = live ? 'Stop listening' : 'Start listening'; lb.classList.toggle('off', !live);
    const sw = $('listen-switch');
    sw.textContent = wakeOn ? (wake ? 'On' : 'Tap') : 'Off'; sw.classList.toggle('off', !wakeOn);
  }
  $('core-listen').addEventListener('click', () => { if (wakeOn && !wake) startWake(); else toggleListen(); });
  function toggleListen() {
    if (wakeOn) { wakeOn = false; localStorage.setItem(WAKE_KEY, 'off'); stopWake(); setCore('idle', 'Listening paused'); }
    else { wakeOn = true; localStorage.setItem(WAKE_KEY, 'on'); startWake(); }
    paintWake();
  }

  // ---------- nav, search, reader ----------
  const closeMenu = () => { document.querySelector('.side').classList.remove('open'); $('scrim').hidden = true; };
  $('menu-btn').addEventListener('click', () => { document.querySelector('.side').classList.add('open'); $('scrim').hidden = false; });
  $('scrim').addEventListener('click', closeMenu);
  $('nav').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-nav]'); if (!b) return;
    const t = b.dataset.nav; closeMenu();
    if (t === 'voice') return openTrainer();
    if (t === 'listen') return toggleListen();
    if (t === 'speak') return toggleSpeak();
    if (t === 'new-convo') { await api('/api/chat/new', { method: 'POST', body: '{}' }).catch(() => {}); convo.innerHTML = ''; setCore('idle', 'New conversation'); return; }
    document.querySelectorAll('#nav button').forEach((x) => x.classList.toggle('on', x === b));
    const el = t === 'top' ? document.scrollingElement : $(t); (t === 'top' ? window.scrollTo({ top: 0, behavior: 'smooth' }) : el.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  });
  $('domains').addEventListener('click', (e) => { const li = e.target.closest('[data-area]'); if (!li) return; filter = li.dataset.area; render(); $('loops-panel').scrollIntoView({ behavior: 'smooth' }); });
  $('chips').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (b) { filter = b.dataset.f; render(); } });
  $('search').addEventListener('input', (e) => { query = e.target.value.trim().toLowerCase(); if (data) render(); });
  async function openDoc(p) {
    const { status, body } = await api('/api/doc?path=' + encodeURIComponent(p)); if (status !== 200) return;
    $('reader-title').textContent = body.path; $('reader-body').innerHTML = markdown(body.markdown); $('reader').hidden = false; $('reader-body').scrollTop = 0;
  }
  $('docs').addEventListener('click', (e) => { const b = e.target.closest('[data-doc]'); if (b) openDoc(b.dataset.doc); });
  $('briefing-open').addEventListener('click', () => openDoc('ops/briefing.md'));
  $('reader-close').addEventListener('click', () => ($('reader').hidden = true));
  $('reader').addEventListener('click', (e) => { if (e.target === $('reader')) $('reader').hidden = true; });
  const doLock = async () => { try { await api('/api/lock', { method: 'POST', body: '{}' }); } catch {} localStorage.removeItem(TOKEN_KEY); showLock(); };
  $('lock-btn').addEventListener('click', doLock); $('lock-btn-sm').addEventListener('click', doLock);
  $('refresh-btn').addEventListener('click', () => { loadDash().catch(() => {}); loadSystem(); loadFinance(); });

  // ---------- voice trainer ----------
  let tBusy = false;
  const tMsg = (t, cls = '') => { const m = $('t-msg'); m.textContent = t; m.className = 't-msg ' + cls; };
  const devName = () => /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Macintosh/.test(navigator.userAgent) ? 'Mac' : 'device';
  function openTrainer() { $('t-device').textContent = `your ${devName()}'s`; tMsg(window.ReeveRecorder && ReeveRecorder.supported() ? '' : "This browser can't record audio.", 'bad'); $('trainer').hidden = false; if (window.ReeveMicPicker) ReeveMicPicker($('t-mic')); }
  $('trainer-close').addEventListener('click', () => { if (!tBusy) $('trainer').hidden = true; });
  async function tRun(path, onOk) {
    if (tBusy) return; tBusy = true; $('t-rec').disabled = $('t-test').disabled = true;
    try {
      tMsg('Starting the microphone…'); let mic = 'microphone';
      const out = await ReeveRecorder.record({ onDevice: (n) => { mic = n; }, onReady: () => tMsg(`Speak now (${mic}).`), onLevel: (r) => { $('t-level').style.width = Math.min(100, r * 600) + '%'; } });
      $('t-level').style.width = '0%'; if (window.ReeveMicPicker) ReeveMicPicker($('t-mic'));
      if (!out.heard) { tMsg("I didn't hear anything. Try again.", 'bad'); return; }
      tMsg('Checking…');
      const { status, body } = await api(path, { method: 'POST', body: JSON.stringify({ audio: out.audio }) });
      if (status !== 200) { tMsg((body && body.message) || 'That did not work. Try again.', 'bad'); return; }
      onOk(body);
    } catch (e) { if (e && e.message !== 'unauthorized') tMsg(micError(e), 'bad'); }
    finally { tBusy = false; $('t-rec').disabled = $('t-test').disabled = false; }
  }
  $('t-rec').addEventListener('click', () => tRun('/api/voice/sample', (b) => tMsg(`Saved. ${b.deviceSamples} ${b.deviceSamples === 1 ? 'sample' : 'samples'} from your ${b.device}${b.deviceSamples < 3 ? '. A couple more helps.' : '. Try "Test my voice."'}`, 'good')));
  $('t-test').addEventListener('click', () => tRun('/api/voice/test', (b) => { const why = !b.words ? `the words didn't match ("${b.heard}")` : `voice similarity ${b.score}, needs ${b.threshold}`; tMsg(`${b.pass ? 'Pass' : 'No match'}: ${why}.`, b.pass ? 'good' : 'bad'); }));

  // ---------- boot ----------
  let timers = [];
  async function loadDash(quiet) {
    const { status, body } = await api('/api/data');
    if (status !== 200) throw new Error('load failed');
    data = body; render();
  }
  async function enter() {
    await loadDash();
    $('lock').hidden = true; $('dash').hidden = false;
    if (!mainCore && window.ReeveCore) mainCore = ReeveCore.mount($('core-canvas'), { points: 420 });
    setCore('idle');
    requestAnimationFrame(drawConstellation);
    tickClock(); loadSystem(); loadWeather(); loadFinance(); if (CHAT_ON) loadHistory();
    if (wake && (!CHAT_ON || !wakeOn)) stopWake(); // without chat, the microphone is only for voice unlock
    if (wake) { wake.resume(); setCore('idle', idleLabel()); }
    paintWake(); if (CHAT_ON && wakeOn && !wake) { if (document.documentElement.classList.contains('ios')) armTapToWake(); else startWake(); }
    timers.forEach(clearInterval);
    timers = [setInterval(tickClock, 1000), setInterval(loadSystem, 15000), setInterval(loadWeather, 15 * 60000), setInterval(() => { if (document.hidden) return; if (finTab === 'targets') loadTargets(); else loadFinance(false, ++finTick % 6 === 0); }, 5000), setInterval(() => { if (convState === 'idle') loadDash(true).catch(() => {}); }, 60000)];
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('dash').hidden) { loadDash(true).catch(() => {}); loadSystem(); loadFinance(); } });
  window.addEventListener('resize', () => { if (data) drawConstellation(); });
  tickClock();
  if (token()) enter().catch(() => showLock()); else showLock();
})();
