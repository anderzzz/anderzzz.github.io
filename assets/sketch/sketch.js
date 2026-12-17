/* The pencil caricature: a drawing that makes itself, stroke by stroke, with the pencil in view.
   The strokes are baked from a photograph by tools/make_sketch.py into sketch.json beside this script,
   in the order a cartoonist would lay them: construction lines, contour, features, hair,
   hatching (and, when asked, the scenery behind). Then the pencil signs, leaves, and the guide lines are
   half rubbed out.

   Any <figure data-sketch> on the page is drawn when it scrolls into view, in about 7.5 s.
   A click while it is drawing finishes it at once; reloading the page draws it again.
   Attributes:  data-signature="A. Öhrn"   written in the corner when the drawing is done
                data-scene="print"         the scenery behind: "print" (already on the page, engraved
                                           in --green), "pencil" (sketched in at the end) or "none";
                                           ?scene=… in the page's address overrides it, for comparing
   The ink is the figure's CSS `color`; the pencil is filled with --paper.
   Visitors who ask for reduced motion get the finished drawing at once.  No dependencies. */
(function () {
  'use strict';
  const HERE = (document.currentScript && document.currentScript.src || '').replace(/[^/]*$/, '');

  /* Seconds given to each part of the drawing, and how dark it is drawn (times each stroke's own alpha). */
  const PARTS = {
    guide:   { t: 0.6, ink: 0.85 },
    contour: { t: 1.0, ink: 1.0 },
    feature: { t: 1.6, ink: 1.0 },
    hair:    { t: 1.5, ink: 1.0 },
    hatch:   { t: 1.0, ink: 0.95 },
    scene:   { t: 1.6, ink: 0.75 },                              // only when the pencil draws the scenery
  };
  const ENTER = 0.35, STEP_BACK = 0.12, SIGN = 0.6, LEAVE = 0.4; // seconds; 7.5 in all with the printed scenery
  const GUIDES_LEFT = 0.4;                                       // what is left of the guide lines after rubbing out
  const LINE = 1.15;                                             // stroke width multiplier, in CSS px per photo px at full size

  const ease = u => 0.55 * u + 0.45 * (0.5 - 0.5 * Math.cos(Math.PI * u));
  const taper = f => Math.min(1, 0.35 + f * 5) * Math.min(1, 0.25 + (1 - f) * 3.5);

  function decode(d) {
    return d.strokes.map(a => {
      const n = (a.length - 3) / 2, p = new Float32Array(n * 2), L = new Float32Array(n);
      let x = a[3], y = a[4];
      p[0] = x / 2; p[1] = y / 2;
      for (let i = 1; i < n; i++) {
        x += a[3 + 2 * i]; y += a[4 + 2 * i];
        p[2 * i] = x / 2; p[2 * i + 1] = y / 2;
        L[i] = L[i - 1] + Math.hypot(p[2 * i] - p[2 * i - 2], p[2 * i + 1] - p[2 * i - 1]);
      }
      return { g: d.groups[a[0]], w: a[1], a: a[2], p, L, len: L[n - 1] };
    });
  }

  /* When each stroke starts and ends: every part gets its seconds, shared by length (short strokes
     relatively slower, as a hand is) and by how far the pencil travels in the air between them. */
  function schedule(strokes) {
    let t = ENTER, prev = null, group = null;
    const plan = [];
    for (const g of Object.keys(PARTS)) {
      const mine = strokes.filter(s => s.g === g);
      if (!mine.length) continue;
      let sum = 0, px = prev;
      const w = mine.map(s => {
        const air = px ? Math.sqrt(Math.hypot(s.p[0] - px[0], s.p[1] - px[1])) * 0.35 : 0;
        const draw = Math.pow(s.len + 4, 0.72);
        px = [s.p[s.p.length - 2], s.p[s.p.length - 1]];
        sum += air + draw;
        return [air, draw];
      });
      const k = PARTS[g].t / sum;
      if (group) t += STEP_BACK;
      mine.forEach((s, i) => {
        s.t0 = t + w[i][0] * k; s.t1 = s.t0 + w[i][1] * k; s.air = t;
        t = s.t1;
        plan.push(s);
      });
      prev = px; group = g;
    }
    return { plan, end: t };
  }

  function at(s, len) {                                       // the point at a length along the stroke
    const L = s.L, n = L.length;
    if (len >= s.len) return [s.p[2 * n - 2], s.p[2 * n - 1]];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (L[m] <= len) lo = m; else hi = m; }
    const f = (len - L[lo]) / Math.max(1e-6, L[hi] - L[lo]);
    return [s.p[2 * lo] + (s.p[2 * hi] - s.p[2 * lo]) * f, s.p[2 * lo + 1] + (s.p[2 * hi + 1] - s.p[2 * lo + 1]) * f];
  }

  function grainPattern(ctx, dpr) {
    const c = document.createElement('canvas'); c.width = c.height = 96;
    const g = c.getContext('2d'), im = g.createImageData(96, 96);
    for (let i = 0; i < im.data.length; i += 4) {
      const r = Math.random();
      im.data[i + 3] = r < 0.55 ? 0 : Math.min(255, (r - 0.55) * 520);  // specks of paper showing through the graphite
    }
    g.putImageData(im, 0, 0);
    const pat = ctx.createPattern(c, 'repeat');
    if (pat.setTransform) pat.setTransform(new DOMMatrix().scale(Math.max(1, dpr * 0.75)));
    return pat;
  }

  class Sketch {
    constructor(fig, data) {
      this.fig = fig;
      this.d = data;
      this.strokes = decode(data);
      this.mode = new URLSearchParams(location.search).get('scene') || fig.dataset.scene || 'print';
      this.scene = this.mode === 'print' ? this.strokes.filter(s => s.g === 'scene') : [];
      const drawn = this.strokes.filter(s => s.g !== 'scene' || this.mode === 'pencil');
      ({ plan: this.plan, end: this.end } = schedule(drawn));
      this.signature = fig.dataset.signature || '';
      this.still = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const mk = cls => { const c = document.createElement('canvas'); c.className = cls; c.setAttribute('aria-hidden', 'true'); fig.appendChild(c); return c; };
      this.sceneC = mk('sketch-scene'); this.guideC = mk('sketch-guides'); this.inkC = mk('sketch-ink'); this.penC = mk('sketch-pencil');
      this.sceneC.style.opacity = 0;
      this.scratch = document.createElement('canvas');
      this.done = 0; this.state = 'idle';
      new ResizeObserver(() => this.layout()).observe(fig);
      fig.addEventListener('click', () => this.finish());
      this.layout();
    }

    layout() {
      const r = this.fig.getBoundingClientRect();
      if (!r.width) return;
      const dpr = this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const cw = r.width, ch = r.height;
      this.s = Math.min(cw / this.d.w, ch / this.d.h);
      this.ox = (cw - this.d.w * this.s) / 2; this.oy = (ch - this.d.h * this.s) / 2;
      for (const c of [this.sceneC, this.guideC, this.inkC, this.scratch]) { c.width = Math.round(cw * dpr); c.height = Math.round(ch * dpr); }
      // the pencil's canvas reaches past the drawing, down and to the right, where the pencil lies
      const room = Math.max(0, document.documentElement.clientWidth - r.right - 2);
      this.pl = 0.12 * cw; this.pt = 0.08 * ch;
      const pw = cw + this.pl + Math.min(0.75 * cw, room), ph = ch * 1.55 + this.pt;
      Object.assign(this.penC.style, { left: -this.pl + 'px', top: -this.pt + 'px', width: pw + 'px', height: ph + 'px' });
      this.penC.width = Math.round(pw * dpr); this.penC.height = Math.round(ph * dpr);
      const css = getComputedStyle(this.fig);
      this.ink = css.color;
      this.paper = css.getPropertyValue('--paper').trim() || '#F3EEE3';
      this.green = css.getPropertyValue('--green').trim() || '#2D4A37';
      this.font = css.getPropertyValue('--serif').trim() || 'serif';
      this.sctx = this.scratch.getContext('2d');
      this.grain = grainPattern(this.sctx, dpr);
      // redraw what was already on the paper
      const g = this.guideC.getContext('2d'), k = this.inkC.getContext('2d');
      g.clearRect(0, 0, this.guideC.width, this.guideC.height); k.clearRect(0, 0, this.inkC.width, this.inkC.height);
      for (let i = 0; i < this.done; i++) this.commit(this.plan[i]);
      // the printed scenery: engraved in green, crisp, no graphite grain
      const sc = this.sceneC.getContext('2d');
      sc.clearRect(0, 0, this.sceneC.width, this.sceneC.height);
      for (const s of this.scene) this.lay(s, s.len, sc, 0, 0, { ink: this.green, grain: false, width: 0.7, cap: 'butt' });
      if (this.scene.length && this.sceneC.style.opacity === '0') {
        requestAnimationFrame(() => { this.sceneC.style.transition = 'opacity 0.9s ease'; this.sceneC.style.opacity = 1; });
      }
      if (this.state === 'done' || this.state === 'leaving') this.sign(k, 1);
    }

    /* photo px -> device px on the drawing canvases */
    X(x) { return (this.ox + x * this.s) * this.dpr; }
    Y(y) { return (this.oy + y * this.s) * this.dpr; }

    /* One stroke up to a length, as graphite: tapered, grained, laid on `ctx` (offset by dx, dy device px). */
    lay(s, upto, ctx, dx = 0, dy = 0, style = {}) {
      const c = this.sctx, dpr = this.dpr, n = s.L.length;
      const base = Math.max(0.5, s.w * this.s * LINE * 1.35 * (style.width || 1)) * dpr;
      const pts = [];
      for (let i = 0; i < n && s.L[i] <= upto; i++) pts.push([s.p[2 * i], s.p[2 * i + 1], s.L[i]]);
      if (upto < s.len) { const q = at(s, upto); pts.push([q[0], q[1], upto]); }
      if (pts.length < 2) return;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of pts) { const x = this.X(p[0]), y = this.Y(p[1]); x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
      const pad = base * 2 + 2;
      x0 = Math.floor(x0 - pad); y0 = Math.floor(y0 - pad); x1 = Math.ceil(x1 + pad); y1 = Math.ceil(y1 + pad);
      const bw = x1 - x0, bh = y1 - y0;
      c.globalCompositeOperation = 'source-over';
      c.clearRect(x0, y0, bw, bh);
      c.strokeStyle = style.ink || this.ink; c.lineCap = style.cap || 'round';
      for (let i = 1; i < pts.length; i++) {
        const f = (pts[i][2] + pts[i - 1][2]) / 2 / Math.max(s.len, 1e-6);
        c.lineWidth = base * taper(f);
        c.beginPath();
        c.moveTo(this.X(pts[i - 1][0]), this.Y(pts[i - 1][1]));
        c.lineTo(this.X(pts[i][0]), this.Y(pts[i][1]));
        c.stroke();
      }
      if (style.grain !== false) {
        c.globalCompositeOperation = 'destination-out';
        c.fillStyle = this.grain; c.fillRect(x0, y0, bw, bh);
      }
      ctx.globalAlpha = Math.min(1, s.a * PARTS[s.g].ink);
      ctx.drawImage(this.scratch, x0, y0, bw, bh, x0 + dx, y0 + dy, bw, bh);
      ctx.globalAlpha = 1;
    }

    commit(s) {
      this.lay(s, s.len, (s.g === 'guide' ? this.guideC : this.inkC).getContext('2d'));
    }

    /* The signature, written left to right up to fraction f, on `ctx` offset by (dx, dy) device px
       (the pencil's canvas reaches past the drawing's); returns where the pencil is, on the drawing. */
    sign(ctx, f, dx = 0, dy = 0) {
      if (!this.signature) return null;
      const dpr = this.dpr, size = this.d.w * this.s * 0.052 * dpr;
      const xr = this.X(this.d.w * 0.995), yb = this.Y(this.d.h * 0.99);
      ctx.save();
      ctx.translate(dx, dy);
      ctx.font = `italic ${size}px ${this.font}`;
      const tw = ctx.measureText(this.signature).width, xl = xr - tw;
      ctx.beginPath(); ctx.rect(xl - size, yb - size * 1.5, (tw + size) * f + size * (f > 0 ? 1 : 0), size * 2.2); ctx.clip();
      ctx.fillStyle = this.ink; ctx.globalAlpha = 0.85; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
      ctx.fillText(this.signature, xl, yb);
      ctx.restore();
      return [xl + tw * f, yb - size * (0.25 + 0.3 * Math.abs(Math.sin(f * 23)))];
    }

    /* The pencil, engraved: tip at (x, y) device px on its own canvas, lying down and to the right. */
    pencil(ctx, x, y, lift, wob) {
      const dpr = this.dpr, Lp = this.d.w * this.s * 0.78 * dpr, hw = Lp * 0.034;
      const ang = 0.62 + wob - lift * 0.05;
      ctx.save();
      ctx.translate(x - lift * 3 * dpr, y - lift * 7 * dpr);
      ctx.rotate(ang);
      ctx.lineWidth = Math.max(1, 0.9 * dpr); ctx.lineJoin = 'round';
      ctx.strokeStyle = this.ink; ctx.fillStyle = this.paper;
      const tip = Lp * 0.035, cone = Lp * 0.12, body = Lp * 0.86, fer = Lp * 0.93;
      const r0 = hw * tip / cone;
      // the wood, and the paint ending in scallops where the knife cut it
      ctx.beginPath(); ctx.moveTo(tip, -r0); ctx.lineTo(cone, -hw);
      for (let i = 0; i < 3; i++) {
        const v0 = -hw + 2 * hw * i / 3, v1 = -hw + 2 * hw * (i + 1) / 3;
        ctx.quadraticCurveTo(cone - hw * 0.55, (v0 + v1) / 2, cone, v1);
      }
      ctx.lineTo(tip, r0); ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.lineWidth = Math.max(0.6, 0.55 * dpr);
      for (let k = 1; k <= 3; k++) {                         // shading on the cone's far side
        ctx.beginPath(); ctx.moveTo(tip + 2 * dpr, r0 * (0.2 + 0.2 * k)); ctx.lineTo(cone - hw * 0.5, hw * (0.15 + 0.22 * k)); ctx.stroke();
      }
      ctx.lineWidth = Math.max(1, 0.9 * dpr);
      // the lead
      ctx.fillStyle = this.ink;
      ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(tip, -r0); ctx.lineTo(tip, r0); ctx.closePath(); ctx.fill();
      // the body: three facets
      ctx.fillStyle = this.paper;
      ctx.beginPath(); ctx.rect(cone, -hw, body - cone, 2 * hw); ctx.fill();
      ctx.beginPath(); ctx.moveTo(cone, -hw);
      for (let i = 0; i < 3; i++) {
        const v0 = -hw + 2 * hw * i / 3, v1 = -hw + 2 * hw * (i + 1) / 3;
        ctx.quadraticCurveTo(cone - hw * 0.55, (v0 + v1) / 2, cone, v1);
      }
      ctx.fill(); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(cone, -hw); ctx.lineTo(body, -hw); ctx.moveTo(cone, hw); ctx.lineTo(body, hw); ctx.stroke();
      ctx.lineWidth = Math.max(0.6, 0.55 * dpr);
      ctx.beginPath(); ctx.moveTo(cone, -hw * 0.34); ctx.lineTo(body, -hw * 0.34); ctx.moveTo(cone, hw * 0.34); ctx.lineTo(body, hw * 0.34); ctx.stroke();
      for (const v of [0.5, 0.64, 0.78, 0.9]) {               // the facet in shadow, engraved
        ctx.beginPath(); ctx.moveTo(cone + hw * 0.6, hw * v); ctx.lineTo(body - hw * 0.2, hw * v); ctx.stroke();
      }
      ctx.fillStyle = this.ink;
      ctx.font = `${hw * 0.62}px ${this.font}`; ctx.textBaseline = 'middle';
      ctx.fillText('ÖHRN  ·  Nº 2  ·  HB', cone + Lp * 0.14, 0);
      // the ferrule and the rubber
      ctx.fillStyle = this.paper; ctx.lineWidth = Math.max(1, 0.9 * dpr);
      ctx.beginPath(); ctx.rect(body, -hw * 1.06, fer - body, hw * 2.12); ctx.fill(); ctx.stroke();
      ctx.lineWidth = Math.max(0.6, 0.55 * dpr);
      for (const u of [0.18, 0.28, 0.72, 0.82]) { ctx.beginPath(); ctx.moveTo(body + (fer - body) * u, -hw * 1.06); ctx.lineTo(body + (fer - body) * u, hw * 1.06); ctx.stroke(); }
      ctx.lineWidth = Math.max(1, 0.9 * dpr);
      ctx.beginPath(); ctx.moveTo(fer, -hw); ctx.lineTo(Lp - hw * 0.6, -hw); ctx.quadraticCurveTo(Lp, -hw, Lp, 0); ctx.quadraticCurveTo(Lp, hw, Lp - hw * 0.6, hw); ctx.lineTo(fer, hw); ctx.fill(); ctx.stroke();
      ctx.restore();
    }

    play() {
      if (this.state !== 'idle') return;
      if (this.still) {
        this.done = this.plan.length; this.state = 'done';
        this.guideC.style.opacity = GUIDES_LEFT;
        this.layout(); return;
      }
      this.state = 'drawing';
      this.fig.classList.add('is-drawing');
      this.guideC.style.transition = 'none'; this.guideC.style.opacity = 1;
      const start = performance.now();
      const pen = this.penC.getContext('2d');
      const home = () => [this.penC.width * 0.98, this.penC.height * 0.98];
      let last = home();
      const toPen = (x, y) => [this.X(x) + this.pl * this.dpr, this.Y(y) + this.pt * this.dpr];
      const tick = now => {
        if (this.state === 'done') return;                     // finished early by a click
        const t = (now - start) / 1000, P = this.plan;
        while (this.done < P.length && P[this.done].t1 <= t) this.commit(P[this.done++]);
        pen.clearRect(0, 0, this.penC.width, this.penC.height);
        let tipX, tipY, lift = 0, wob = 0;
        if (t < ENTER) {                                       // the pencil comes in
          const f = ease(t / ENTER), [hx, hy] = home(), [fx, fy] = toPen(P[0].p[0], P[0].p[1]);
          tipX = hx + (fx - hx) * f; tipY = hy + (fy - hy) * f; lift = 1;
        } else if (this.done < P.length) {
          const s = P[this.done];
          if (t < s.t0) {                                      // in the air, between strokes
            const prev = this.done ? P[this.done - 1] : null;
            const from = prev ? toPen(prev.p[prev.p.length - 2], prev.p[prev.p.length - 1]) : last;
            const to = toPen(s.p[0], s.p[1]);
            const f = Math.min(1, Math.max(0, (t - (prev ? prev.t1 : s.air)) / Math.max(1e-3, s.t0 - (prev ? prev.t1 : s.air))));
            const e = ease(f);
            tipX = from[0] + (to[0] - from[0]) * e; tipY = from[1] + (to[1] - from[1]) * e;
            lift = Math.sin(Math.PI * f) * Math.min(1, Math.hypot(to[0] - from[0], to[1] - from[1]) / (40 * this.dpr));
          } else {                                             // on the paper
            const f = ease(Math.min(1, (t - s.t0) / (s.t1 - s.t0)));
            this.lay(s, f * s.len, pen, this.pl * this.dpr, this.pt * this.dpr);
            const q = at(s, f * s.len);
            [tipX, tipY] = toPen(q[0], q[1]);
            wob = 0.03 * Math.sin(t * 9) * (s.g === 'hatch' || s.g === 'hair' ? 1 : 0.3);
          }
        } else if (t < this.end + SIGN) {                      // the signature
          const f = (t - this.end) / SIGN;
          const k = this.inkC.getContext('2d');
          const q = this.sign(pen, Math.min(1, f), this.pl * this.dpr, this.pt * this.dpr);
          if (q) { tipX = q[0] + this.pl * this.dpr; tipY = q[1] + this.pt * this.dpr; }
          else { tipX = last[0]; tipY = last[1]; }
          if (f >= 1) this.sign(k, 1);
        } else if (t < this.end + SIGN + LEAVE) {              // and goes
          if (this.state === 'drawing') { this.sign(this.inkC.getContext('2d'), 1); this.state = 'leaving'; this.rubOut(); }
          const f = ease((t - this.end - SIGN) / LEAVE), [hx, hy] = home();
          tipX = last[0] + (hx * 1.3 - last[0]) * f; tipY = last[1] + (hy * 1.3 - last[1]) * f; lift = 1;
          this.pencil(pen, tipX, tipY, lift, 0);
          return requestAnimationFrame(tick);
        } else {
          pen.clearRect(0, 0, this.penC.width, this.penC.height);
          this.state = 'done';
          this.fig.classList.remove('is-drawing');
          return;
        }
        last = [tipX, tipY];
        this.pencil(pen, tipX, tipY, lift, wob);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }

    rubOut() {
      this.guideC.style.transition = 'opacity 1.6s ease';
      this.guideC.style.opacity = GUIDES_LEFT;
    }

    /* Everything at once: what is left of the drawing, the signature, the pencil gone. */
    finish() {
      if (this.state !== 'drawing' && this.state !== 'leaving') return;
      this.state = 'done';
      this.done = this.plan.length;
      this.fig.classList.remove('is-drawing');
      this.penC.getContext('2d').clearRect(0, 0, this.penC.width, this.penC.height);
      this.layout();
      this.rubOut();
    }
  }

  function start() {
    const figs = document.querySelectorAll('[data-sketch]');
    if (!figs.length) return;
    Promise.all([
      fetch(HERE + 'sketch.json').then(r => r.json()),
      document.fonts ? document.fonts.load('italic 20px "EB Garamond"').catch(() => null) : null,
    ]).then(([data]) => figs.forEach(fig => {
      const sk = new Sketch(fig, data);
      const io = new IntersectionObserver(es => {
        if (es.some(e => e.isIntersecting)) { io.disconnect(); sk.play(); }
      }, { threshold: 0.35 });
      io.observe(fig);
    }));
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
