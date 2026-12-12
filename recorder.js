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

  async function record({ maxMs = 9000, silenceMs = 1500, minSpeechMs = 1000, onLevel, onReady } = {}) {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    try { await ctx.resume(); } catch {}
    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const chunks = [];
    let t0 = null, speechStart = null, lastLoud = 0, loudRun = 0, heard = false, done = false;
    const floorSamples = [];
    return new Promise((resolve) => {
      const finish = () => {
        if (done) return; done = true;
        try { proc.disconnect(); src.disconnect(); } catch {}
        stream.getTracks().forEach((t) => t.stop());
        const rate = ctx.sampleRate;
        try { ctx.close(); } catch {}
        let len = 0; chunks.forEach((c) => (len += c.length));
        const all = new Float32Array(len); let o = 0; chunks.forEach((c) => { all.set(c, o); o += c.length; });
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
        if (age < 300) { if (onLevel) onLevel(rms, false); return; } // ignore the button tap
        if (!heard && floorSamples.length < 8) floorSamples.push(rms);
        const floor = Math.min(0.02, floorSamples.length ? floorSamples.slice().sort((a, b) => a - b)[Math.floor(floorSamples.length / 2)] : 0.005);
        const loud = rms > Math.max(0.012, floor * 3);
        if (onLevel) onLevel(rms, loud);
        if (loud) {
          loudRun += frameMs; lastLoud = now;
          if (!heard && loudRun >= 150) { heard = true; speechStart = now - loudRun; }
        } else if (!heard) { loudRun = 0; }
        if (heard && now - lastLoud > silenceMs && now - speechStart > minSpeechMs) finish();
        else if (age > maxMs) finish();
      };
      src.connect(proc); proc.connect(ctx.destination);
    });
  }
  return { supported, record };
})();
