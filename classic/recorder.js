'use strict';
// Records one spoken phrase and returns it as a base64 16 kHz mono WAV.
//  - onReady fires once audio is actually flowing (show "Speak now" then, not before).
//  - The first 300 ms are ignored for detection so the tap/click on the button can't count as speech.
//  - Speech must be sustained (~150 ms) before it counts, and we only stop after a 1.5 s pause
//    and at least 1 s of speech, so a short pause mid-phrase doesn't cut it off.
//  - Noise suppression and echo cancellation are off so the voice sounds natural to the voiceprint.
window.ReeveRecorder = (() => {
  const TARGET = 16000;
  const supported = () => !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && (window.AudioContext || window.webkitAudioContext));
  const PREF_KEY = 'reeve.mic';
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // Open the mic. The AudioContext is created and resumed BEFORE any await, so it happens inside the
  // user's tap: iOS Safari leaves it suspended (silent) otherwise. iPhone uses its built-in mic as-is;
  // picking devices there re-opens the mic, which iOS handles badly.
  async function openMic(base, onDevice) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const resumed = ctx.resume ? ctx.resume().catch(() => {}) : Promise.resolve();
    let stream, pick = null;
    try {
      if (!isIOS) pick = await preferredInput();
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: pick ? { ...base, deviceId: { exact: pick.deviceId } } : base }); }
      catch (e) { if (e && e.name === 'NotAllowedError') throw e; stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    } catch (e) { try { ctx.close(); } catch {} throw e; }
    await resumed;
    if (ctx.state !== 'running') { try { await ctx.resume(); } catch {} }
    const track = stream.getAudioTracks()[0];
    if (onDevice && track) onDevice(track.label || (pick && pick.label) || 'microphone');
    return { ctx, stream };
  }
  // Speech detector shared by record() and listen(). Background noise = 10th percentile of the last ~2 s of
  // frame levels, so the quiet gaps between words keep it honest even if you start talking immediately.
  function makeDetector(frameMs) {
    const histMax = Math.max(10, Math.round(2000 / frameMs));
    const hist = []; let peak = 0;
    return {
      push(rms) {
        hist.push(rms); if (hist.length > histMax) hist.shift();
        peak = Math.max(peak, rms);
        const sorted = hist.slice().sort((a, b) => a - b);
        const floor = Math.max(0.0015, sorted[Math.floor((sorted.length - 1) * 0.1)]);
        return { loud: rms > Math.max(0.0045, floor * 2.2), floor };
      },
      get peak() { return peak; },
      floor() { const s2 = hist.slice().sort((a, b) => a - b); return Math.max(0.0015, s2[Math.floor((s2.length - 1) * 0.1)] || 0); },
    };
  }
  const noAudio = () => Object.assign(new Error("The microphone didn't start."), { name: 'NoAudioError' });
  // Preferred mic order: the one Wes picked on this device, then the Maono PD200W (his desk mic),
  // then any Maono except the processed "AI Microphone", then the system default.
  async function listInputs() {
    let devs = await navigator.mediaDevices.enumerateDevices();
    if (!devs.some((d) => d.kind === 'audioinput' && d.label)) {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      devs = await navigator.mediaDevices.enumerateDevices();
    }
    return devs.filter((d) => d.kind === 'audioinput' && d.deviceId);
  }
  async function preferredInput() {
    const inputs = await listInputs().catch(() => []);
    const saved = localStorage.getItem(PREF_KEY);
    return (saved && inputs.find((d) => d.deviceId === saved))
      || inputs.find((d) => /pd200w/i.test(d.label))
      || inputs.find((d) => /maono/i.test(d.label) && !/\bai\b/i.test(d.label))
      || inputs.find((d) => d.deviceId === 'default')
      || inputs[0] || null;
  }
  const choose = (deviceId) => localStorage.setItem(PREF_KEY, deviceId);

  function toWavBase64(samples, rate) {
    const ratio = rate / TARGET;
    const n = Math.floor(samples.length / ratio);
    const pcm = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      const a = Math.floor(i * ratio), b = Math.min(samples.length, Math.floor((i + 1) * ratio));
      let s = 0; for (let j = a; j < b; j++) s += samples[j];
      const v = Math.max(-1, Math.min(1, s / Math.max(1, b - a)));
      pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    const buf = new ArrayBuffer(44 + pcm.byteLength);
    const dv = new DataView(buf);
    const str = (o, s) => { for (let i = 0; i < s.length; i++) dv.setUint8(o + i, s.charCodeAt(i)); };
    str(0, 'RIFF'); dv.setUint32(4, 36 + pcm.byteLength, true); str(8, 'WAVE'); str(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, TARGET, true); dv.setUint32(28, TARGET * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    str(36, 'data'); dv.setUint32(40, pcm.byteLength, true);
    new Int16Array(buf, 44).set(pcm);
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  async function record({ maxMs = 9000, silenceMs = 1500, minSpeechMs = 1000, onLevel, onReady, onDevice } = {}) {
    const base = { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true };
    const { ctx, stream } = await openMic(base, onDevice);
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const chunks = [];
    let t0 = null, speechStart = null, lastLoud = 0, loudRun = 0, heard = false, done = false;
    const det = makeDetector((2048 / ctx.sampleRate) * 1000);
    return new Promise((resolve, reject) => {
      const watchdog = setTimeout(() => { if (t0 === null && !done) { done = true; cleanup(); reject(noAudio()); } }, 3000);
      const cleanup = () => { try { proc.disconnect(); src.disconnect(); } catch {} stream.getTracks().forEach((t) => t.stop()); try { ctx.close(); } catch {} };
      const finish = () => {
        if (done) return; done = true; clearTimeout(watchdog);
        try { proc.disconnect(); src.disconnect(); } catch {}
        stream.getTracks().forEach((t) => t.stop());
        const rate = ctx.sampleRate;
        try { ctx.close(); } catch {}
        let len = 0; chunks.forEach((c) => (len += c.length));
        const all = new Float32Array(len); let o = 0; chunks.forEach((c) => { all.set(c, o); o += c.length; });
        // Safety net: if we never flagged speech but there was clearly sound, send it and let the Mac mini decide.
        if (!heard && det.peak > Math.max(0.01, det.floor() * 3)) heard = true;
        resolve({ heard, audio: heard ? toWavBase64(all, rate) : null });
      };
      proc.onaudioprocess = (e) => {
        if (done) return;
        const now = performance.now();
        if (t0 === null) { t0 = now; if (onReady) onReady(); }
        const d = new Float32Array(e.inputBuffer.getChannelData(0));
        chunks.push(d);
        let sum = 0; for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
        const rms = Math.sqrt(sum / d.length);
        const frameMs = (d.length / ctx.sampleRate) * 1000;
        const age = now - t0;
        if (age < 250) { if (onLevel) onLevel(rms, false); return; } // ignore the button tap
        const { loud } = det.push(rms);
        if (onLevel) onLevel(rms, loud);
        if (loud) {
          loudRun += frameMs; lastLoud = now;
          if (!heard && loudRun >= 120) { heard = true; speechStart = now - loudRun; }
        } else if (!heard) { loudRun = Math.max(0, loudRun - frameMs); }
        if (heard && now - lastLoud > silenceMs && now - speechStart > minSpeechMs) finish();
        else if (age > maxMs) finish();
      };
      src.connect(proc); proc.connect(ctx.destination);
    });
  }
  // Continuous listening for the wake word. Emits one WAV per stretch of speech (with ~350 ms pre-roll),
  // ignores everything while paused, and adapts to room noise. Returns { stop, pause, resume }.
  async function listen({ onSegment, onLevel, onReady, maxSegMs = 10000, endSilenceMs = 750, minSpeechMs = 280 } = {}) {
    const base = { channelCount: 1, echoCancellation: true, noiseSuppression: false, autoGainControl: true };
    const { ctx, stream } = await openMic(base);
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const rate = ctx.sampleRate, frameMs = (2048 / rate) * 1000, preFrames = Math.ceil(350 / frameMs);
    let pre = [], seg = null, loudRun = 0, quietRun = 0, speechMs = 0, paused = false, stopped = false, ready = false;
    const det = makeDetector(frameMs);
    proc.onaudioprocess = (e) => {
      if (stopped) return;
      if (!ready) { ready = true; if (onReady) onReady(); }
      const d = new Float32Array(e.inputBuffer.getChannelData(0));
      let sum = 0; for (let i = 0; i < d.length; i++) sum += d[i] * d[i];
      const rms = Math.sqrt(sum / d.length);
      if (paused) { seg = null; pre = []; loudRun = 0; if (onLevel) onLevel(0, false); return; }
      const { loud } = det.push(rms);
      if (onLevel) onLevel(rms, loud);
      if (!seg) {
        pre.push(d); if (pre.length > preFrames) pre.shift();
        loudRun = loud ? loudRun + frameMs : 0;
        if (loudRun >= 110) { seg = pre.slice(); pre = []; speechMs = loudRun; quietRun = 0; }
        return;
      }
      seg.push(d);
      if (loud) { speechMs += frameMs; quietRun = 0; } else quietRun += frameMs;
      const lenMs = seg.length * frameMs;
      if (quietRun >= endSilenceMs || lenMs >= maxSegMs) {
        const chunks = seg; seg = null; loudRun = 0;
        if (speechMs >= minSpeechMs && onSegment) {
          let len = 0; chunks.forEach((c) => (len += c.length));
          const all = new Float32Array(len); let o = 0; chunks.forEach((c) => { all.set(c, o); o += c.length; });
          onSegment(toWavBase64(all, rate));
        }
      }
    };
    src.connect(proc); proc.connect(ctx.destination);
    await new Promise((res, rej) => { const t = setTimeout(() => { if (!ready) { stopped = true; try { proc.disconnect(); src.disconnect(); } catch {} stream.getTracks().forEach((x) => x.stop()); try { ctx.close(); } catch {} rej(noAudio()); } else res(); }, 3000); const iv = setInterval(() => { if (ready) { clearTimeout(t); clearInterval(iv); res(); } }, 50); });
    return {
      talking() { return !paused && !!seg; },
      // drop whatever is being captured (used so Reeve's own voice is never sent as Wes's words)
      reset() { seg = null; pre = []; loudRun = 0; },
      // keep only the newest part of the capture: where Wes started cutting in
      keepLast(ms) { if (seg) { seg = seg.slice(-Math.ceil(ms / frameMs)); speechMs = minSpeechMs; quietRun = 0; } },
      pause() { paused = true; },
      resume() { paused = false; },
      stop() { stopped = true; try { proc.disconnect(); src.disconnect(); } catch {} stream.getTracks().forEach((t) => t.stop()); try { ctx.close(); } catch {} },
    };
  }
  return { supported, record, listen, listInputs, preferredInput, choose, _makeDetector: makeDetector };
})();

// Fills a <select> with this device's microphones and remembers the choice.
// Only lists names once the browser already has mic permission (so opening a page never pops a prompt).
window.ReeveMicPicker = async function (select) {
  if (!select || !window.ReeveRecorder || !ReeveRecorder.supported()) return;
  const devs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput' && d.deviceId);
  const pick = devs.some((d) => d.label) ? await ReeveRecorder.preferredInput() : null;
  if (!devs.some((d) => d.label)) {
    select.innerHTML = '<option>Chosen automatically (Maono if present). Record once to list mics.</option>';
    select.disabled = true; return;
  }
  select.disabled = false;
  select.innerHTML = devs.map((d) => `<option value="${d.deviceId.replace(/"/g, '&quot;')}">${(d.label || 'Microphone').replace(/[<&]/g, '')}</option>`).join('');
  if (pick) select.value = pick.deviceId;
  select.onchange = () => ReeveRecorder.choose(select.value);
};
