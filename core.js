'use strict';
// Reeve's core: a rotating point-sphere with linked nodes, orbit rings and a glow platform.
// States: idle | listening | thinking | speaking. setLevel(0..1) drives the listening pulse.
window.ReeveCore = (() => {
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const STATE = {
    idle:      { spin: 0.0022, glow: 0.55, hue: [47, 211, 255], pulse: 0 },
    listening: { spin: 0.0035, glow: 0.85, hue: [80, 230, 255], pulse: 1 },
    thinking:  { spin: 0.0110, glow: 0.75, hue: [150, 140, 255], pulse: 0 },
    speaking:  { spin: 0.0045, glow: 0.95, hue: [70, 240, 210], pulse: 0 },
  };

  function fibSphere(n) {
    const pts = [], g = Math.PI * (3 - Math.sqrt(5));
    for (let i = 0; i < n; i++) {
      const y = 1 - (i / (n - 1)) * 2, r = Math.sqrt(1 - y * y), t = g * i;
      pts.push([Math.cos(t) * r, y, Math.sin(t) * r]);
    }
    return pts;
  }
  function links(pts, k) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const d = pts.map((p, j) => [j, (p[0] - pts[i][0]) ** 2 + (p[1] - pts[i][1]) ** 2 + (p[2] - pts[i][2]) ** 2]).sort((a, b) => a[1] - b[1]);
      for (let m = 1; m <= k; m++) if (d[m][0] > i) out.push([i, d[m][0]]);
    }
    return out;
  }

  function mount(canvas, { points = 380, rings = true, platform = true, small = false } = {}) {
    const ctx = canvas.getContext('2d');
    const pts = fibSphere(points), edges = links(pts, 3);
    const sats = [0, 1, 2].map((i) => ({ ring: i, a: Math.random() * Math.PI * 2, s: 0.004 + i * 0.002 }));
    let w = 0, h = 0, dpr = 1, rot = 0, tilt = 0.32, t = 0, raf = 0;
    let state = 'idle', cur = { ...STATE.idle }, level = 0, ripple = 0;
    let heardAt = -1e9, voice = 0, out = 0, outSm = 0, talk = 0;

    function resize() {
      const r = canvas.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = Math.max(1, r.width); h = Math.max(1, r.height);
      canvas.width = w * dpr; canvas.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const ro = new ResizeObserver(resize); ro.observe(canvas); resize();

    const lerp = (a, b, k) => a + (b - a) * k;
    function frame() {
      const target = STATE[state];
      cur.spin = lerp(cur.spin, target.spin, 0.04); cur.glow = lerp(cur.glow, target.glow, 0.05);
      cur.hue = cur.hue.map((v, i) => lerp(v, target.hue[i], 0.05));
      t += 1; rot += reduce ? cur.spin * 0.2 : cur.spin;
      // voice: eases in while Wes talks (colour glow only). talk: eases in while Reeve talks (pulse + ripples).
      const heard = performance.now() - heardAt < 450 && state !== 'speaking' && state !== 'thinking';
      voice = lerp(voice, heard ? 1 : 0, heard ? 0.08 : 0.04);
      talk = lerp(talk, state === 'speaking' ? 1 : 0, 0.05);
      outSm = lerp(outSm, out, 0.12);
      ripple = (ripple + 0.008) % 1;
      const gold = [255, 190, 90];
      const [cr, cg, cb] = cur.hue.map((v, i) => Math.round(lerp(v, gold[i], voice)));
      const glow = cur.glow + voice * 0.9 + talk * outSm * 0.5;
      const col = (a) => `rgba(${cr},${cg},${cb},${a})`;
      const cx = w / 2, cy = h * (platform ? 0.46 : 0.5);
      const base = Math.min(w, h) * (small ? 0.36 : 0.24);
      const breathe = reduce ? 0 : talk * (0.03 * Math.sin(t * 0.09) + outSm * 0.11);
      const pulse = (state === 'listening' ? 1 + level * 0.18 : 1 + Math.sin(t * 0.03) * 0.012 * (1 - voice)) + breathe;
      const R = base * pulse;
      ctx.clearRect(0, 0, w, h);

      // glow
      const g = ctx.createRadialGradient(cx, cy, R * 0.1, cx, cy, R * 1.9);
      g.addColorStop(0, col(0.22 * glow)); g.addColorStop(0.45, col(0.08 * glow)); g.addColorStop(1, col(0));
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);

      // platform
      if (platform) {
        for (let i = 0; i < 5; i++) {
          ctx.beginPath();
          ctx.ellipse(cx, cy + R * 1.18, R * (0.7 + i * 0.22), R * (0.11 + i * 0.035), 0, 0, Math.PI * 2);
          ctx.strokeStyle = col(0.32 - i * 0.05); ctx.lineWidth = 1; ctx.stroke();
        }
        const pg = ctx.createRadialGradient(cx, cy + R * 1.18, 0, cx, cy + R * 1.18, R * 0.9);
        pg.addColorStop(0, col(Math.min(1, 0.35 * glow))); pg.addColorStop(1, col(0));
        ctx.fillStyle = pg; ctx.beginPath(); ctx.ellipse(cx, cy + R * 1.18, R * 0.9, R * 0.16, 0, 0, Math.PI * 2); ctx.fill();
      }

      // project
      const cosR = Math.cos(rot), sinR = Math.sin(rot), cosT = Math.cos(tilt), sinT = Math.sin(tilt);
      const P = pts.map(([x, y, z]) => {
        const x1 = x * cosR + z * sinR, z1 = -x * sinR + z * cosR;
        const y2 = y * cosT - z1 * sinT, z2 = y * sinT + z1 * cosT;
        const f = 2.6 / (2.6 + z2);
        return [cx + x1 * R * f, cy + y2 * R * f, z2];
      });
      ctx.lineWidth = 0.6;
      for (const [a, b] of edges) {
        const za = (P[a][2] + P[b][2]) / 2; const al = 0.05 + (1 - (za + 1) / 2) * 0.32;
        ctx.strokeStyle = col(al); ctx.beginPath(); ctx.moveTo(P[a][0], P[a][1]); ctx.lineTo(P[b][0], P[b][1]); ctx.stroke();
      }
      for (const [x, y, z] of P) {
        const near = 1 - (z + 1) / 2;
        ctx.fillStyle = col(0.25 + near * 0.75);
        ctx.beginPath(); ctx.arc(x, y, (small ? 0.8 : 1.1) + near * 1.1, 0, Math.PI * 2); ctx.fill();
      }
      // a few bright nodes
      for (let i = 0; i < P.length; i += 37) {
        const [x, y, z] = P[i]; if (z > 0.2) continue;
        ctx.fillStyle = 'rgba(255,255,255,0.9)'; ctx.shadowColor = col(1); ctx.shadowBlur = 12;
        ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
      }

      // orbit rings + satellites
      if (rings) {
        const ringDefs = [[1.32, 0.34, -0.25], [1.55, 0.26, 0.42], [1.18, 0.5, 1.2]];
        ringDefs.forEach(([rx, ry, ang], i) => {
          ctx.save(); ctx.translate(cx, cy); ctx.rotate(ang + (reduce ? 0 : t * 0.0008 * (i + 1)));
          ctx.beginPath(); ctx.ellipse(0, 0, R * rx, R * ry * rx, 0, 0, Math.PI * 2);
          ctx.strokeStyle = col(0.22); ctx.lineWidth = 1; ctx.setLineDash(i === 1 ? [3, 7] : []); ctx.stroke(); ctx.setLineDash([]);
          const s = sats[i]; s.a += reduce ? 0 : s.s * (state === 'thinking' ? 2.5 : 1);
          const sx = Math.cos(s.a) * R * rx, sy = Math.sin(s.a) * R * ry * rx;
          ctx.fillStyle = 'rgba(255,255,255,0.95)'; ctx.shadowColor = col(1); ctx.shadowBlur = 14;
          ctx.beginPath(); ctx.arc(sx, sy, 2.4, 0, Math.PI * 2); ctx.fill(); ctx.shadowBlur = 0;
          ctx.restore();
        });
      }
      // speaking ripples
      if (talk > 0.01) {
        for (let k = 0; k < 2; k++) {
          const p = (ripple + k * 0.5) % 1;
          ctx.beginPath(); ctx.arc(cx, cy, R * (1 + p * 0.7), 0, Math.PI * 2);
          ctx.strokeStyle = col(0.35 * talk * Math.min(1, p * 5) * (1 - p)); ctx.lineWidth = 1.5; ctx.stroke();
        }
      }
      raf = requestAnimationFrame(frame);
    }
    const onVis = () => { cancelAnimationFrame(raf); if (!document.hidden) raf = requestAnimationFrame(frame); };
    document.addEventListener('visibilitychange', onVis);
    raf = requestAnimationFrame(frame);
    return {
      setState(s) { if (STATE[s]) state = s; },
      setLevel(v) { level = Math.max(0, Math.min(1, v)); },
      heard() { heardAt = performance.now(); },
      setOutput(v) { out = Math.max(0, Math.min(1, v)); },
      destroy() { cancelAnimationFrame(raf); ro.disconnect(); document.removeEventListener('visibilitychange', onVis); },
    };
  }
  return { mount };
})();
