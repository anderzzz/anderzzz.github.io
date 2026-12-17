/* The pen-line avatar: a head baked from a photograph (tools/make_avatar.py), drawn in one ink.
   It turns toward the pointer; left alone it sways, breathes, blinks, and by turns winks, nods and frowns.

   Any <canvas data-avatar> on the page is drawn automatically, from the files beside this script.
   Optional attributes:  data-exaggeration="0.5"   0 = the photograph's proportions, 1 = full caricature
   By hand:              EngravedAvatar(canvas, {base: '/assets/avatar/'}).then(a => a.play('wink'))

   No dependencies. Needs WebGL2; without it the canvas stays empty and the promise rejects.
   Visitors who ask for reduced motion get a still portrait. */
(function () {
  'use strict';
  const HERE = (document.currentScript && document.currentScript.src || '').replace(/[^/]*$/, '');

  const VERT = `#version 300 es
  in vec3 aPos;                           // where the vertex sits once the head is restyled
  in vec2 aBase, aOff;                    // where it sits in the photograph; the expressions' offset
  in float aW;                            // 1 turns with the head, 0 stays with the shoulders
  uniform vec2 uSize, uPivot, uView, uRot;
  uniform float uHalf, uPivotZ, uDepth, uRoll, uBreath;
  out vec2 vUv; out float vW;
  void main() {
    vec3 q = vec3(aPos.xy + aOff - uPivot, aPos.z * uDepth - uPivotZ);
    float yaw = uRot.x * aW, pitch = uRot.y * aW, roll = uRoll * aW;
    float c = cos(roll), s = sin(roll);
    q.xy = mat2(c, s, -s, c) * q.xy;
    c = cos(yaw); s = sin(yaw);
    q = vec3(q.x * c + q.z * s, q.y, -q.x * s + q.z * c);
    c = cos(pitch); s = sin(pitch);
    q = vec3(q.x, q.y * c - q.z * s, q.y * s + q.z * c);
    q.y += uBreath * (1.0 - aW) * 3.0 - uBreath * aW * 1.2;
    float persp = 2200.0 / (2200.0 - (q.z + uPivotZ));
    vec2 scr = (q.xy * persp + uPivot - uView) / uHalf;
    gl_Position = vec4(scr.x, -scr.y, -(q.z + uPivotZ) / 1800.0, 1.0);
    vUv = aBase / uSize;
    vW = aW;
  }`;

  const FRAG = `#version 300 es
  precision highp float;
  in vec2 vUv; in float vW;
  uniform sampler2D uLines, uForm;        // (line, solid black, silhouette) and (stroke-bending field, relief, broad tone)
  uniform vec2 uSize, uBendRange, uDepthRange, uRot;
  uniform vec3 uInk;
  uniform float uPeriod, uDepth;
  out vec4 frag;
  void main() {
    vec3 l = texture(uLines, vUv).rgb;
    float mask = l.b;
    if (mask < 0.004) discard;
    vec3 f = texture(uForm, vUv).rgb;
    vec2 px = vUv * uSize;

    // relief: as the head turns, the side going away gathers shadow and the side coming forward clears
    vec2 e = vec2(2.0 / 384.0, 0.0);
    float k = (uDepthRange.y - uDepthRange.x) * uDepth / (2.0 * e.x * uSize.x);
    vec3 n = normalize(vec3(-(texture(uForm, vUv + e.xy).g - texture(uForm, vUv - e.xy).g) * k,
                            -(texture(uForm, vUv + e.yx).g - texture(uForm, vUv - e.yx).g) * k, 1.0));
    float sy = sin(uRot.x * vW), cy = cos(uRot.x * vW), sp = sin(uRot.y * vW), cp = cos(uRot.y * vW);
    float turn = clamp(n.z - (n.y * sp + (-n.x * sy + n.z * cy) * cp), -0.30, 0.45);

    // a few parallel strokes in the shadows, curving with the form
    float inside = smoothstep(0.0, 0.5, mask);
    float tone = clamp(pow(1.0 - f.b, 1.15) + turn * 0.8, 0.0, 1.0) * smoothstep(0.0, 0.55, mask);
    float zb = mix(uBendRange.x, uBendRange.y, f.r);
    float ph = (dot(px, vec2(cos(-0.62), sin(-0.62))) + 0.30 * zb) / (uPeriod * 1.7);
    float tri = abs(fract(ph) - 0.5) * 2.0, fw = fwidth(ph) * 1.4;
    float wdt = clamp((tone - 0.30) * 1.3, 0.0, 0.42);
    float stroke = (1.0 - smoothstep(wdt - fw, wdt + fw, tri)) * smoothstep(0.02, 0.10, wdt);

    float ink = max(max(l.r, l.g) * inside, stroke) * smoothstep(0.0, 0.12, mask);
    frag = vec4(uInk * ink, ink);         // premultiplied ink on transparent paper
  }`;

  /* Expressions: expression weights at their peak, and a gesture. t = [attack, hold, release] seconds. */
  const EXPRESSIONS = {
    wink:  { t: [0.12, 0.30, 0.25], w: { blinkL: 1, smile: 0.8, browR: 0.3 } },
    nod:   { t: [0.10, 1.20, 0.30], w: { smile: 0.4 }, nod: 1 },
    frown: { t: [0.35, 1.40, 0.70], w: { knit: 1.2, sad: 1, blinkL: 0.18, blinkR: 0.18 }, pitch: 0.04 },
  };
  const ROUND = ['wink', 'nod', 'frown'];           // played in turn while nobody is asking

  function compile(gl, type, src) {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  const loadImg = src => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('missing ' + src)); i.src = src; });

  function EngravedAvatar(canvas, opts) {
    opts = opts || {};
    const base = opts.base || HERE;
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: true });
    if (!gl) return Promise.reject(new Error('WebGL2 unavailable'));
    const prog = gl.createProgram();
    try {
      gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
      gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    } catch (err) { return Promise.reject(err); }
    gl.useProgram(prog);
    const U = n => gl.getUniformLocation(prog, n);

    const fixed = opts.fixed || null;                 // {yaw, pitch, roll, w: {...}} freezes a pose (for checking)
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const exaggeration = Math.max(0, Math.min(1.3, opts.exaggeration == null ? 0.5 : +opts.exaggeration || 0));

    return Promise.all([
      fetch(base + 'avatar-mesh.json').then(r => { if (!r.ok) throw new Error('missing avatar-mesh.json'); return r.json(); }),
      loadImg(base + 'avatar-lines.png'), loadImg(base + 'avatar-form.png'),
    ]).then(([m, linesImg, formImg]) => {
      const N = m.n, span = m.frame.span, c = m.frame.centre, fv = m.frame.v;
      const attr = (name, data, size, usage) => {
        const loc = gl.getAttribLocation(prog, name), buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, data, usage || gl.STATIC_DRAW);
        if (loc >= 0) { gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0); }
        return buf;
      };

      // ---- caricature: 'lenses' swell or shrink a region of the head. 0 leaves the photograph's proportions.
      const P = i => [m.pos[3 * i], m.pos[3 * i + 1]];
      const mid = (a, b) => { const p = P(a), q = P(b); return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; };
      const pivot = [c[0] + fv[0] * span * 0.55, c[1] + fv[1] * span * 0.55];          // near the top of the neck
      const top = P(10);
      const LENSES = [                                                                  // [centre, sigma, swell]
        [mid(33, 133), 0.17 * span, 0.36], [mid(263, 362), 0.17 * span, 0.36],          // eyes larger
        [mid(13, 14), 0.20 * span, 0.16],                                               // mouth a little larger
        [P(1), 0.13 * span, -0.12],                                                     // nose smaller
        [P(152), 0.36 * span, -0.17],                                                   // jaw and chin narrower
        [[top[0] - fv[0] * span * 0.25, top[1] - fv[1] * span * 0.25], 0.62 * span, 0.15],   // brow and hair fuller
      ];
      const warp = (x, y, i, out) => {
        let dx = 0, dy = 0;
        for (const [lc, sg, a] of LENSES) {
          const rx = x - lc[0], ry = y - lc[1], f = a * exaggeration * Math.exp(-(rx * rx + ry * ry) / (2 * sg * sg));
          dx += rx * f; dy += ry * f;
        }
        const hs = 1 + 0.15 * exaggeration * m.w[i];                                    // head larger on the shoulders
        out[0] = pivot[0] + (x + dx - pivot[0]) * hs; out[1] = pivot[1] + (y + dy - pivot[1]) * hs;
      };
      const photo = new Float32Array(N * 2), pos = new Float32Array(m.pos), a2 = [0, 0], b2 = [0, 0];
      for (let i = 0; i < N; i++) {
        photo[2 * i] = m.pos[3 * i]; photo[2 * i + 1] = m.pos[3 * i + 1];
        warp(photo[2 * i], photo[2 * i + 1], i, a2); pos[3 * i] = a2[0]; pos[3 * i + 1] = a2[1];
      }
      const morphs = {};                              // every expression re-expressed in the restyled proportions
      for (const name in m.morphs) {
        const mo = m.morphs[name], d = new Float32Array(mo.d.length);
        for (let j = 0; j < mo.i.length; j++) {
          const i = mo.i[j], x = photo[2 * i], y = photo[2 * i + 1];
          warp(x, y, i, a2); warp(x + mo.d[2 * j], y + mo.d[2 * j + 1], i, b2);
          d[2 * j] = b2[0] - a2[0]; d[2 * j + 1] = b2[1] - a2[1];
        }
        morphs[name] = { i: mo.i, d };
      }
      attr('aPos', pos, 3); attr('aBase', photo, 2); attr('aW', new Float32Array(m.w), 1);
      const off = new Float32Array(N * 2), offBuf = attr('aOff', off, 2, gl.DYNAMIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(m.tri), gl.STATIC_DRAW);

      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
      const tex = (unit, image, name) => {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.uniform1i(U(name), unit);
      };
      tex(0, linesImg, 'uLines'); tex(1, formImg, 'uForm');

      // the ink is the page's own text colour, so the portrait follows the stylesheet
      const rgb = (getComputedStyle(canvas).color.match(/[\d.]+/g) || [43, 39, 35]).slice(0, 3).map(x => x / 255);
      const view = opts.view || { x: c[0] + span * 0.10, y: c[1] + span * (0.04 - 0.10 * exaggeration), half: span * 1.72 * (1 + 0.13 * exaggeration) };
      gl.uniform2f(U('uSize'), m.size[0], m.size[1]);
      gl.uniform2f(U('uBendRange'), m.bendRange[0], m.bendRange[1]);
      gl.uniform2f(U('uDepthRange'), m.depthRange[0], m.depthRange[1]);
      gl.uniform2f(U('uPivot'), pivot[0], pivot[1]);
      gl.uniform1f(U('uPivotZ'), -span * 0.80);
      gl.uniform1f(U('uDepth'), 1.35);
      gl.uniform2f(U('uView'), view.x, view.y);
      gl.uniform1f(U('uHalf'), view.half);
      gl.uniform3f(U('uInk'), rgb[0], rgb[1], rgb[2]);
      gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LESS); gl.disable(gl.BLEND);
      gl.clearColor(0, 0, 0, 0);

      const blend = (weights) => {                    // a few hundred additions per frame
        off.fill(0);
        for (const name in weights) {
          const wt = weights[name], mo = morphs[name];
          if (!wt || !mo) continue;
          for (let j = 0; j < mo.i.length; j++) { off[2 * mo.i[j]] += mo.d[2 * j] * wt; off[2 * mo.i[j] + 1] += mo.d[2 * j + 1] * wt; }
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, offBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, off);
      };

      // ---- state
      const target = { yaw: 0, pitch: 0 }, pose = { yaw: 0, pitch: 0 }, playing = [];
      let pointerUntil = 0, nextBlink = 1.5, blinkAt = -9, nextTurn = 4, turn = 0, now = 0, last = 0, visible = true, running = false;
      const play = (name) => {
        const def = EXPRESSIONS[name]; if (!def || fixed || still) return;
        for (let i = playing.length - 1; i >= 0; i--) if (playing[i].def === def) playing.splice(i, 1);
        playing.push({ def, start: now });
        nextTurn = now + 6 + Math.random() * 5;
      };
      const envelope = (def, age) => {
        const [a, h, r] = def.t;
        const x = age < a ? age / a : age < a + h ? 1 : 1 - (age - a - h) / r;
        return x <= 0 ? 0 : x * x * (3 - 2 * x);
      };
      const onMove = e => {
        const r = canvas.getBoundingClientRect();
        const dx = (e.clientX - (r.left + r.width / 2)) / Math.max(r.width, 320);
        const dy = (e.clientY - (r.top + r.height * 0.42)) / Math.max(r.height, 320);
        target.yaw = Math.max(-1, Math.min(1, dx * 0.9)) * 0.26;
        target.pitch = Math.max(-1, Math.min(1, dy * 0.9)) * 0.16;
        pointerUntil = performance.now() / 1000 + 2.5;
      };
      if (!fixed && !still) window.addEventListener('pointermove', onMove, { passive: true });

      const resize = () => {
        const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
        const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        gl.viewport(0, 0, w, h);
        // strokes stay about 5 device px apart whatever the size, so they never turn to moiré
        gl.uniform1f(U('uPeriod'), Math.max(5.2 * (2 * view.half) / Math.max(w, 1), 5.0));
      };

      const bell = x => x <= 0 || x >= 1 ? 0 : Math.sin(Math.PI * x) ** 2;
      const gain = 1 + 0.55 * exaggeration;           // the further from life the drawing, the broader the acting
      const draw = (ms) => {
        running = false;
        const t = now = ms / 1000, dt = Math.min(0.05, t - last || 0.016); last = t;
        let yaw = 0, pitch = 0, roll = 0, breath = 0;
        const weights = {};
        if (fixed) {
          yaw = fixed.yaw || 0; pitch = fixed.pitch || 0; roll = fixed.roll || 0;
          Object.assign(weights, fixed.w || {});
        } else if (!still) {
          const follow = t < pointerUntil;
          const ease = 1 - Math.exp(-dt * (follow ? 7 : 2.2));
          const restYaw = 0.085 * Math.sin(t * 0.31) + 0.035 * Math.sin(t * 0.83 + 1.3);
          const restPitch = 0.035 * Math.sin(t * 0.43 + 0.6) + 0.02 * Math.sin(t * 1.07);
          pose.yaw += ((follow ? target.yaw : restYaw) - pose.yaw) * ease;
          pose.pitch += ((follow ? target.pitch : restPitch) - pose.pitch) * ease;
          yaw = pose.yaw; pitch = pose.pitch;
          roll = 0.018 * Math.sin(t * 0.27 + 2.0);
          breath = Math.sin(t * 1.15);
          if (t > nextBlink) { blinkAt = t; nextBlink = t + (Math.random() < 0.18 ? 0.38 : 2.2 + Math.random() * 4.5); }
          const blink = bell((t - blinkAt) / 0.22);
          if (t > nextTurn && !playing.length) play(ROUND[turn++ % ROUND.length]);
          for (let i = playing.length - 1; i >= 0; i--) {
            const { def, start } = playing[i], age = t - start, e = envelope(def, age);
            if (age > def.t[0] + def.t[1] + def.t[2]) { playing.splice(i, 1); continue; }
            for (const n in def.w) weights[n] = (weights[n] || 0) + def.w[n] * e;
            pitch += (def.pitch || 0) * e;
            if (def.nod) pitch += 0.085 * e * Math.sin(age * 9.5);
          }
          for (const lid of ['blinkL', 'blinkR']) { const b = weights[lid] || 0; weights[lid] = Math.min(1, b + (1 - b) * blink); }
        }
        for (const n of ['browR', 'knit', 'smile', 'sad']) if (weights[n]) weights[n] *= gain;
        resize();
        blend(weights);
        gl.uniform2f(U('uRot'), yaw, pitch);
        gl.uniform1f(U('uRoll'), roll);
        gl.uniform1f(U('uBreath'), breath);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        gl.drawElements(gl.TRIANGLES, m.tri.length, gl.UNSIGNED_SHORT, 0);
        if (!fixed && !still && visible) request();
      };
      const request = () => { if (!running) { running = true; requestAnimationFrame(draw); } };
      if (fixed || still) {
        if ('ResizeObserver' in window) new ResizeObserver(request).observe(canvas);
      } else if ('IntersectionObserver' in window) {      // off screen, the portrait rests
        new IntersectionObserver(es => { visible = es[0].isIntersecting; if (visible) request(); }).observe(canvas);
      }
      request();
      return { play, still: still || !!fixed };
    });
  }
  EngravedAvatar.EXPRESSIONS = EXPRESSIONS;
  window.EngravedAvatar = EngravedAvatar;

  const auto = () => document.querySelectorAll('canvas[data-avatar]').forEach(cv => {
    EngravedAvatar(cv, { exaggeration: cv.dataset.exaggeration }).catch(err => { cv.hidden = true; console.warn('Avatar not drawn:', err.message); });
  });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', auto); else auto();
})();
