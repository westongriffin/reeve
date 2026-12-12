'use strict';
(() => {
  const API = String(window.REEVE_API || '').replace(/\/$/, '');
  const TOKEN_KEY = 'reeve.token';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // ---------- markdown (small, safe: escapes first) ----------
  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*\w])_([^_]+)_(?=[^\w]|$)/g, '$1<em>$2</em>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*(?!\*)/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }
  const plain = (s) => String(s ?? '').replace(/\*\*|`/g, '');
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
      if (/^\s*>/.test(line)) {
        let q = [];
        while (i < lines.length && /^\s*>/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, '')); i++; }
        html += `<blockquote>${markdown(q.join('\n'))}</blockquote>`; continue;
      }
      if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
        const items = [];
        while (i < lines.length && (/^\s*([-*]|\d+\.)\s+/.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
          const l = lines[i];
          const indent = l.match(/^\s*/)[0].length;
          const ordered = /^\s*\d+\./.test(l);
          const text = l.replace(/^\s*([-*]|\d+\.)\s+/, '').trim();
          items.push({ indent, ordered, text, bullet: /^\s*([-*]|\d+\.)\s+/.test(l) });
          i++;
        }
        html += renderList(items); continue;
      }
      const para = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*([-*]|\d+\.)\s+|\s*>|\s*\|)/.test(lines[i])) { para.push(lines[i].trim()); i++; }
      html += `<p>${inline(para.join(' '))}</p>`;
    }
    return html;
  }
  function renderList(items) {
    let out = '', stack = [];
    for (const it of items) {
      if (!it.bullet) { out = out.replace(/<\/li>$/, ` ${inline(it.text)}</li>`); continue; }
      while (stack.length && it.indent < stack[stack.length - 1].indent) { out += `</${stack.pop().tag}></li>`; out = out.replace(/<\/li><\/li>$/, '</li>'); }
      if (!stack.length || it.indent > stack[stack.length - 1].indent) {
        if (stack.length) out = out.replace(/<\/li>$/, '');
        const tag = it.ordered ? 'ol' : 'ul'; stack.push({ indent: it.indent, tag }); out += `<${tag}>`;
      }
      out += `<li>${inline(it.text)}</li>`;
    }
    while (stack.length) { const s = stack.pop(); out += `</${s.tag}>`; if (stack.length) out += '</li>'; }
    return out;
  }

  // ---------- api ----------
  const token = () => localStorage.getItem(TOKEN_KEY);
  async function api(path, opts = {}) {
    const headers = { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(token() ? { Authorization: `Bearer ${token()}` } : {}) };
    const res = await fetch(API + path, { ...opts, headers, cache: 'no-store', credentials: 'omit' });
    let body = null; try { body = await res.json(); } catch {}
    if (res.status === 401 && !path.startsWith('/api/unlock')) { localStorage.removeItem(TOKEN_KEY); showLock(); throw new Error('unauthorized'); }
    return { status: res.status, body };
  }

  // ---------- lock screen ----------
  let pin = '', busy = false, lockTimer = null, voiceMode = null;
  const dots = () => [...$('dots').children];
  function paintDots() { dots().forEach((d, i) => d.classList.toggle('on', i < pin.length)); }
  function setMsg(text, info = false) { const m = $('lock-msg'); m.textContent = text; m.classList.toggle('info', info); }
  function setKeypad(enabled) { $('keypad').setAttribute('aria-disabled', enabled ? 'false' : 'true'); }
  function fmtWait(ms) { const m = Math.ceil(ms / 60000); return m >= 120 ? `${Math.round(m / 60)} hours` : m > 1 ? `${m} minutes` : 'a minute'; }
  function applyLockState(s) {
    clearInterval(lockTimer);
    if (s.hard) { setKeypad(false); setMsg('Locked after too many wrong tries. Reset it on the Mac mini.'); return; }
    if (s.lockedUntil && s.lockedUntil > Date.now()) {
      setKeypad(false);
      const tick = () => {
        const left = s.lockedUntil - Date.now();
        if (left <= 0) { clearInterval(lockTimer); setKeypad(true); setMsg(''); return; }
        setMsg(`Too many wrong tries. Try again in ${fmtWait(left)}.`);
      };
      tick(); lockTimer = setInterval(tick, 15000); return;
    }
    setKeypad(true);
  }
  async function showLock() {
    $('dash').hidden = true; $('reader').hidden = true; $('lock').hidden = false;
    pin = ''; paintDots(); setMsg('');
    try {
      const { body } = await api('/api/status');
      if (!body.setUp) { setKeypad(false); setMsg('Reeve is not set up yet. Open the setup page on the Mac mini.'); return; }
      voiceMode = body.voice && window.ReeveRecorder && ReeveRecorder.supported() ? 'print' : (body.phrase && ('webkitSpeechRecognition' in window || 'SpeechRecognition' in window)) ? 'text' : null;
      const canVoice = !!voiceMode;
      $('voice-btn').hidden = !canVoice; $('voice-spacer').hidden = canVoice;
      $('lock-sub').textContent = canVoice ? 'Enter your PIN or speak your phrase' : 'Enter your PIN';
      applyLockState(body);
      if (!body.locked && body.voiceLockedUntil) setMsg(`Voice is paused for ${fmtWait(body.voiceLockedUntil - Date.now())}. Use your PIN.`, true);
    } catch { setKeypad(false); setMsg("Can't reach Reeve right now. The Mac mini may be offline."); }
  }
  async function submit(method, values) {
    if (busy) return; busy = true; setKeypad(false);
    try {
      const { status, body } = await api('/api/unlock', { method: 'POST', body: JSON.stringify({ method, values }) });
      if (status === 200 && body.token) { localStorage.setItem(TOKEN_KEY, body.token); setMsg(''); await loadDash(); return; }
      $('dots').classList.remove('shake'); void $('dots').offsetWidth; $('dots').classList.add('shake');
      pin = ''; paintDots();
      if (body && body.error === 'voice_locked') { setKeypad(true); setMsg(`Voice is paused for ${fmtWait(body.voiceLockedUntil - Date.now())}. Use your PIN.`); }
      else if (body && body.error === 'locked') applyLockState(body);
      else if (body && body.error === 'no_speech') { setKeypad(true); setMsg("I didn't catch that. Try again."); }
      else if (body && body.error === 'voice_offline') { setKeypad(true); setMsg('Voice check is offline. Use your PIN.'); }
      else { setKeypad(true); setMsg(method === 'pin' ? "That PIN didn't match." : "That didn't match. Try again or use your PIN."); }
      if (method === 'voice' && status === 401 && body && body.voiceRemaining === 1) setMsg("That didn't match. One more voice try, then use your PIN.");
    } catch { setKeypad(true); setMsg("Can't reach Reeve right now."); }
    finally { busy = false; }
  }
  function press(k) {
    if (busy || $('keypad').getAttribute('aria-disabled') === 'true') return;
    if (k === 'del') { pin = pin.slice(0, -1); paintDots(); return; }
    if (k === 'voice') { listen(); return; }
    if (!/^\d$/.test(k) || pin.length >= 6) return;
    pin += k; paintDots(); setMsg('');
    if (pin.length === 6) setTimeout(() => submit('pin', [pin]), 120);
  }
  async function listenPrint() {
    const btn = $('voice-btn');
    btn.classList.add('listening'); setMsg('Starting the microphone…', true);
    try {
      const out = await ReeveRecorder.record({ onReady: () => setMsg('Speak now.', true) });
      btn.classList.remove('listening');
      if (!out.heard) { setMsg("I didn't hear anything. Try again."); return; }
      setMsg('Checking your voice…', true);
      await submit('voice', [out.audio]);
    } catch (e) {
      btn.classList.remove('listening');
      setMsg(e && e.name === 'NotAllowedError' ? 'Microphone access was blocked.' : "Couldn't use the microphone.");
    }
  }
  function listen() {
    if (voiceMode === 'print') return listenPrint();
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) return;
    const rec = new SR();
    rec.lang = 'en-US'; rec.interimResults = false; rec.maxAlternatives = 5; rec.continuous = false;
    const btn = $('voice-btn');
    btn.classList.add('listening'); setMsg('Listening…', true);
    rec.onresult = (e) => {
      const alts = [...e.results[0]].map((a) => a.transcript).filter(Boolean);
      btn.classList.remove('listening'); setMsg('Checking…', true);
      submit('phrase', alts);
    };
    rec.onerror = (e) => { btn.classList.remove('listening'); setMsg(e.error === 'not-allowed' ? 'Microphone access was blocked.' : "I didn't catch that. Try again."); };
    rec.onend = () => btn.classList.remove('listening');
    try { rec.start(); } catch { btn.classList.remove('listening'); }
  }
  $('keypad').addEventListener('click', (e) => { const b = e.target.closest('button[data-k]'); if (b) press(b.dataset.k); });
  document.addEventListener('keydown', (e) => {
    if ($('lock').hidden) { if (e.key === 'Escape') { closeReader(); if (!tBusy) $('trainer').hidden = true; } return; }
    if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('del');
  });

  // ---------- dashboard ----------
  const AREAS = { career: 'Career', academic: 'Academic', health: 'Health', home: 'Home', vehicle: 'Vehicle', chief: 'Chief of Staff' };
  const areaKey = (d) => { const s = plain(d).toLowerCase(); return s.startsWith('chief') ? 'chief' : (Object.keys(AREAS).find((k) => s.startsWith(k)) || 'other'); };
  const areaVar = (k) => `--a: var(--a-${k})`;
  const todayISO = () => { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); };
  function dueInfo(due) {
    const d = plain(due).trim();
    if (/^asap$/i.test(d)) return { label: 'ASAP', hot: true, rank: 0 };
    if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
      const days = Math.round((new Date(d + 'T12:00') - new Date(todayISO() + 'T12:00')) / 864e5);
      const label = days < 0 ? `${-days}d overdue` : days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : new Date(d + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
      return { label, hot: days <= 7, rank: days <= 0 ? 0 : days };
    }
    if (!d || d === '—' || /^tbd$/i.test(d)) return { label: '', hot: false, rank: 9999 };
    return { label: d, hot: false, rank: 5000 };
  }
  const isOpen = (r) => !/^(closed|done)$/i.test(plain(r.status));
  const needsWes = (r) => /^wes\b/i.test(plain(r.owner)) && /^open$/i.test(plain(r.status));
  const isParked = (r) => /^(backlog|deferred)$/i.test(plain(r.status));
  let data = null, filter = 'all';

  function itemHTML(r, showArea = true) {
    const k = areaKey(r.domain), d = dueInfo(r.due);
    return `<li class="item"><span class="t">${inline(r.item)}</span>${d.label ? `<span class="due ${d.hot ? 'hot' : ''}">${esc(d.label)}</span>` : '<span></span>'}
      ${r.next_action ? `<span class="next">${inline(r.next_action)}</span>` : ''}
      <span class="meta">${showArea ? `<span class="tag" style="${areaVar(k)}">${esc(AREAS[k] || plain(r.domain))}</span>` : ''}<span class="status">${esc(plain(r.status))}</span><span class="due">${esc(plain(r.owner).replace(/\bCoS\b/g, 'Reeve'))}</span></span></li>`;
  }
  function render() {
    const now = new Date();
    const hour = now.getHours();
    const part = hour < 5 ? 'Good evening' : hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
    $('today').textContent = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
    $('greeting').textContent = `${part}, Wes.`;

    const open = data.loops.filter(isOpen);
    const needs = open.filter(needsWes).sort((a, b) => dueInfo(a.due).rank - dueInfo(b.due).rank);
    const urgent = open.filter((r) => dueInfo(r.due).hot);
    const reeve = open.filter((r) => !/^wes\b/i.test(plain(r.owner)) && !isParked(r));
    const parked = open.filter(isParked);
    const u = urgent.length;
    $('summary').textContent = needs.length
      ? `${needs.length} ${needs.length === 1 ? 'thing needs' : 'things need'} you${u ? `, ${u} ${u === 1 ? 'is' : 'are'} time-sensitive` : ''}. Reeve is handling ${reeve.length}.`
      : `Nothing needs you right now. Reeve is handling ${reeve.length}.`;

    $('tiles').innerHTML = [
      ['Needs you', needs.length, ''], ['Time-sensitive', u, u ? 'urgent' : ''], ['Reeve is handling', reeve.length, ''], ['Parked', parked.length, ''],
    ].map(([l, n, c]) => `<div class="tile ${c}"><div class="n">${n}</div><div class="l">${l}</div></div>`).join('');

    $('briefing').innerHTML = data.briefing ? markdown(data.briefing.replace(/^#\s+.*\n/, '')) : '<p class="empty">No briefing yet.</p>';
    const TOP = 5;
    $('needs').innerHTML = needs.length
      ? needs.slice(0, TOP).map((r) => itemHTML(r)).join('') + (needs.length > TOP ? `<li class="more">+${needs.length - TOP} more in Open loops</li>` : '')
      : '<li class="empty">All clear.</li>';

    const present = [...new Set(open.map((r) => areaKey(r.domain)))];
    const order = ['career', 'academic', 'health', 'home', 'vehicle', 'chief', 'other'].filter((k) => present.includes(k));
    if (filter !== 'all' && !order.includes(filter)) filter = 'all';
    $('chips').innerHTML = [['all', 'All', open.length], ...order.map((k) => [k, AREAS[k] || 'Other', open.filter((r) => areaKey(r.domain) === k).length])]
      .map(([k, l, n]) => `<button class="chip" role="tab" data-f="${k}" aria-selected="${filter === k}">${esc(l)} · ${n}</button>`).join('');
    $('loops').innerHTML = order.filter((k) => filter === 'all' || filter === k).map((k) => {
      const rows = open.filter((r) => areaKey(r.domain) === k).sort((a, b) => dueInfo(a.due).rank - dueInfo(b.due).rank);
      return `<div class="loop-group"><h4 style="${areaVar(k)}"><span class="sw"></span>${esc(AREAS[k] || 'Other')}</h4><ul class="items">${rows.map((r) => itemHTML(r, false)).join('')}</ul></div>`;
    }).join('') || '<p class="empty">No open loops.</p>';

    $('docs').innerHTML = data.docs.map((d) => `<li><button data-doc="${esc(d.path)}"><span class="dt">${esc(plain(d.title))}</span><span class="dd">${esc(new Date(d.updated).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}</span></button></li>`).join('');
    $('decisions').innerHTML = data.decisions.slice().reverse().map((d) => `<li><span class="when">${esc(d.date)}</span>${inline(d.decision)}</li>`).join('') || '<li class="empty">None yet.</li>';
    $('closed').innerHTML = data.closed.slice().reverse().slice(0, 8).map((c) => { const m = /^([0-9-]+)\s*·\s*(.*)$/.exec(c); return m ? `<li><span class="when">${esc(m[1])}</span>${inline(m[2])}</li>` : `<li>${inline(c)}</li>`; }).join('') || '<li class="empty">None yet.</li>';
    $('foot').textContent = `Live from the Mac mini · updated ${new Date(data.generatedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}`;
  }
  async function loadDash() {
    const { status, body } = await api('/api/data');
    if (status !== 200) throw new Error('load failed');
    data = body; render();
    $('lock').hidden = true; $('dash').hidden = false;
  }
  $('chips').addEventListener('click', (e) => { const b = e.target.closest('[data-f]'); if (b) { filter = b.dataset.f; render(); } });
  $('docs').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-doc]'); if (!b) return;
    const { status, body } = await api('/api/doc?path=' + encodeURIComponent(b.dataset.doc));
    if (status !== 200) return;
    $('reader-title').textContent = body.path; $('reader-body').innerHTML = markdown(body.markdown);
    $('reader').hidden = false; $('reader-body').scrollTop = 0; $('reader-close').focus();
  });
  function closeReader() { $('reader').hidden = true; }
  $('reader-close').addEventListener('click', closeReader);
  $('reader').addEventListener('click', (e) => { if (e.target === $('reader')) closeReader(); });
  $('lock-btn').addEventListener('click', async () => { try { await api('/api/lock', { method: 'POST', body: '{}' }); } catch {} localStorage.removeItem(TOKEN_KEY); showLock(); });
  $('refresh-btn').addEventListener('click', () => loadDash().catch(() => {}));
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('dash').hidden) loadDash().catch(() => {}); });

  // ---------- voice trainer (signed-in only) ----------
  let tBusy = false;
  const tMsg = (t, cls = '') => { const m = $('t-msg'); m.textContent = t; m.className = 't-msg ' + cls; };
  const devName = () => /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Macintosh/.test(navigator.userAgent) ? 'Mac' : 'this device';
  $('voice-train-btn').addEventListener('click', () => {
    $('t-device').textContent = `your ${devName()}'s`;
    tMsg(window.ReeveRecorder && ReeveRecorder.supported() ? '' : "This browser can't record audio.", 'bad');
    $('trainer').hidden = false;
    ReeveMicPicker($('t-mic'));
  });
  $('trainer-close').addEventListener('click', () => { if (!tBusy) $('trainer').hidden = true; });
  async function tCapture() {
    tMsg('Starting the microphone…');
    let mic = 'microphone';
    const out = await ReeveRecorder.record({ onDevice: (n) => { mic = n; }, onReady: () => tMsg(`Speak now (${mic}).`), onLevel: (rms) => { $('t-level').style.width = Math.min(100, rms * 600) + '%'; } });
    $('t-level').style.width = '0%';
    ReeveMicPicker($('t-mic'));
    if (!out.heard) { tMsg("I didn't hear anything. Try again.", 'bad'); return null; }
    tMsg('Checking…');
    return out.audio;
  }
  async function tRun(path, onOk) {
    if (tBusy) return; tBusy = true; $('t-rec').disabled = $('t-test').disabled = true;
    try {
      const audio = await tCapture(); if (!audio) return;
      const { status, body } = await api(path, { method: 'POST', body: JSON.stringify({ audio }) });
      if (status !== 200) { tMsg((body && body.message) || 'That did not work. Try again.', 'bad'); return; }
      onOk(body);
    } catch (e) { if (e && e.message !== 'unauthorized') tMsg(e && e.name === 'NotAllowedError' ? 'Microphone access was blocked.' : "Couldn't use the microphone.", 'bad'); }
    finally { tBusy = false; $('t-rec').disabled = $('t-test').disabled = false; }
  }
  $('t-rec').addEventListener('click', () => tRun('/api/voice/sample', (b) => {
    tMsg(`Saved. ${b.deviceSamples} ${b.deviceSamples === 1 ? 'sample' : 'samples'} from your ${b.device}${b.deviceSamples < 3 ? '. A couple more helps.' : '. That should do it; try "Test my voice."'}`, 'good');
  }));
  $('t-test').addEventListener('click', () => tRun('/api/voice/test', (b) => {
    const why = !b.words ? `the words didn't match (heard "${b.heard}")` : `voice similarity ${b.score}, needs ${b.threshold}`;
    tMsg(b.pass ? `Pass: ${why}.` : `No match: ${why}.`, b.pass ? 'good' : 'bad');
  }));

  // ---------- boot ----------
  if (token()) loadDash().catch(() => showLock()); else showLock();
})();
