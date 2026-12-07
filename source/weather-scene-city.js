"use strict";
/* =========================================================================
   ATMOS° — WebGL2 floating weather observatory.
   Part 1: math, procedural geometry, scene graph. Rendering in weather-gl.js.
   ========================================================================= */
(() => {
  const D2R = Math.PI / 180;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const mix = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a || 1e-6), 0, 1);
    return t * t * (3 - 2 * t);
  };
  const fract = x => x - Math.floor(x);

  /* ----------------------------- vectors ----------------------------- */
  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mulS = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const len = a => Math.hypot(a[0], a[1], a[2]);
  const norm = a => {
    const l = len(a) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
  const lerpV = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
  const rotateY = (p, a) => {
    const c = Math.cos(a), s = Math.sin(a);
    return [p[0] * c + p[2] * s, p[1], -p[0] * s + p[2] * c];
  };

  /* ----------------------------- mat4 ------------------------------- */
  function m4() {
    return new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  }
  function mul(out, a, b) {
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        out[c * 4 + r] =
          a[r] * b[c * 4] +
          a[4 + r] * b[c * 4 + 1] +
          a[8 + r] * b[c * 4 + 2] +
          a[12 + r] * b[c * 4 + 3];
      }
    }
    return out;
  }
  function perspective(out, fovy, aspect, near, far) {
    const f = 1 / Math.tan(fovy / 2);
    out.fill(0);
    out[0] = f / aspect;
    out[5] = f;
    out[10] = (far + near) / (near - far);
    out[11] = -1;
    out[14] = (2 * far * near) / (near - far);
    return out;
  }
  function ortho(out, l, r, b, t, n, f) {
    out.fill(0);
    out[0] = 2 / (r - l);
    out[5] = 2 / (t - b);
    out[10] = -2 / (f - n);
    out[12] = -(r + l) / (r - l);
    out[13] = -(t + b) / (t - b);
    out[14] = -(f + n) / (f - n);
    out[15] = 1;
    return out;
  }
  function lookAt(out, eye, center, up) {
    const z = norm(sub(eye, center));
    const x = norm(cross(up, z));
    const y = cross(z, x);
    out[0] = x[0]; out[1] = y[0]; out[2] = z[0]; out[3] = 0;
    out[4] = x[1]; out[5] = y[1]; out[6] = z[1]; out[7] = 0;
    out[8] = x[2]; out[9] = y[2]; out[10] = z[2]; out[11] = 0;
    out[12] = -dot(x, eye); out[13] = -dot(y, eye); out[14] = -dot(z, eye); out[15] = 1;
    return out;
  }
  function transformPoint(m, p) {
    const x = p[0], y = p[1], z = p[2];
    return [
      m[0] * x + m[4] * y + m[8] * z + m[12],
      m[1] * x + m[5] * y + m[9] * z + m[13],
      m[2] * x + m[6] * y + m[10] * z + m[14]
    ];
  }

  /* ----------------------------- colors ----------------------------- */
  function s2l(c) {
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  }
  function C(hex) {
    const h = String(hex).replace("#", "");
    const n = parseInt(h.length === 3 ? h.split("").map(x => x + x).join("") : h, 16);
    return [s2l(((n >> 16) & 255) / 255), s2l(((n >> 8) & 255) / 255), s2l((n & 255) / 255)];
  }
  function cmix(a, b, t) {
    return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
  }
  function cmul(a, s) {
    return [a[0] * s, a[1] * s, a[2] * s];
  }
  function cshift(a, d) {
    return [clamp(a[0] + d, 0, 2), clamp(a[1] + d, 0, 2), clamp(a[2] + d, 0, 2)];
  }

  const PAL = {
    mossA: C("#355043"), mossB: C("#506b55"), mossC: C("#72836a"), mossD: C("#3d5648"),
    soil: C("#3b3a32"), stone: C("#6b6c61"), stoneDark: C("#4b4d47"),
    rockA: C("#3b4248"), rockB: C("#4e565b"), rockC: C("#2a3035"), rockD: C("#5b6164"),
    wall: C("#b5b1a0"), wallShade: C("#94937f"), wallLight: C("#cbc6b1"),
    roof: C("#2b363d"), metal: C("#64737b"), metalDark: C("#303b43"), metalLight: C("#8a9ba4"),
    trim: C("#9eafb6"), trunk: C("#534437"),
    treeA: C("#355f47"), treeB: C("#477a5a"), treeC: C("#284a39"),
    water: C("#0c2b38"), waterEdge: C("#183f4b"),
    glass: C("#78a9bd"), warm: C("#ffb25c"), warmHi: C("#ffdca2"), amber: C("#ff8a3c"),
    red: C("#ff5848"), cyan: C("#69d2ff"), white: C("#e8f2f6"),
    path: C("#7c7b6d"), pathDark: C("#5c5d53")
  };

  /* ----------------------------- noise ------------------------------ */
  function hash2(x, y) {
    return fract(Math.sin(x * 127.1 + y * 311.7) * 43758.5453123);
  }
  function vnoise(x, y) {
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
    return mix(mix(a, b, u), mix(c, d, u), v);
  }
  function fbm(x, y, oct = 4) {
    let v = 0, a = 0.5, f = 1;
    for (let i = 0; i < oct; i++) {
      v += vnoise(x * f, y * f) * a;
      f *= 2.03;
      a *= 0.5;
    }
    return v;
  }

  /* ----------------------------- builder ---------------------------- */
  class MeshBuilder {
    constructor() {
      this.p = [];
      this.n = [];
      this.c = [];
    }
    v(p, n, c) {
      this.p.push(p[0], p[1], p[2]);
      this.n.push(n[0], n[1], n[2]);
      this.c.push(c[0], c[1], c[2]);
    }
    tri(a, b, c, col, normal) {
      const nn = normal || norm(cross(sub(b, a), sub(c, a)));
      this.v(a, nn, col); this.v(b, nn, col); this.v(c, nn, col);
    }
    triC(a, b, c, ca, cb, cc, normal) {
      const nn = normal || norm(cross(sub(b, a), sub(c, a)));
      this.v(a, nn, ca); this.v(b, nn, cb); this.v(c, nn, cc);
    }
    quad(a, b, c, d, col, normal) {
      const nn = normal || norm(cross(sub(b, a), sub(c, a)));
      this.v(a, nn, col); this.v(b, nn, col); this.v(c, nn, col);
      this.v(a, nn, col); this.v(c, nn, col); this.v(d, nn, col);
    }
    quadC(a, b, c, d, ca, cb, cc, cd, normal) {
      const nn = normal || norm(cross(sub(b, a), sub(c, a)));
      this.v(a, nn, ca); this.v(b, nn, cb); this.v(c, nn, cc);
      this.v(a, nn, ca); this.v(c, nn, cc); this.v(d, nn, cd);
    }
    quadN(a, b, c, d, na, nb, nc, nd, col) {
      this.v(a, na, col); this.v(b, nb, col); this.v(c, nc, col);
      this.v(a, na, col); this.v(c, nc, col); this.v(d, nd, col);
    }
    triN(a, b, c, na, nb, nc, col) {
      this.v(a, na, col); this.v(b, nb, col); this.v(c, nc, col);
    }
    box(cx, cy, cz, sx, sy, sz, col, ry = 0, colorTop) {
      const x = sx / 2, y = sy / 2, z = sz / 2;
      const P = (px, py, pz) => {
        const r = rotateY([px, py, pz], ry);
        return [cx + r[0], cy + r[1], cz + r[2]];
      };
      const N = (nx, ny, nz) => rotateY([nx, ny, nz], ry);
      const faces = [
        [[-x, -y, z], [x, -y, z], [x, y, z], [-x, y, z], [0, 0, 1]],
        [[x, -y, -z], [-x, -y, -z], [-x, y, -z], [x, y, -z], [0, 0, -1]],
        [[x, -y, z], [x, -y, -z], [x, y, -z], [x, y, z], [1, 0, 0]],
        [[-x, -y, -z], [-x, -y, z], [-x, y, z], [-x, y, -z], [-1, 0, 0]],
        [[-x, y, z], [x, y, z], [x, y, -z], [-x, y, -z], [0, 1, 0]],
        [[-x, -y, -z], [x, -y, -z], [x, -y, z], [-x, -y, z], [0, -1, 0]]
      ];
      let i = 0;
      for (const f of faces) {
        const fc = i === 2 ? cmul(col, 0.93) : i === 4 ? (colorTop ? cmix(col, colorTop, 0.75) : cmul(col, 1.06)) : col;
        this.quad(P(...f[0]), P(...f[1]), P(...f[2]), P(...f[3]), fc, N(...f[4]));
        i++;
      }
    }
    cyl(cx, baseY, cz, r, h, seg, col, capTop = true, capBottom = false, topCol = null) {
      const topY = baseY + h;
      const step = Math.PI * 2 / seg;
      for (let i = 0; i < seg; i++) {
        const a0 = i * step, a1 = (i + 1) * step;
        const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
        const p0 = [cx + c0 * r, baseY, cz + s0 * r];
        const p1 = [cx + c1 * r, baseY, cz + s1 * r];
        const p2 = [cx + c1 * r, topY, cz + s1 * r];
        const p3 = [cx + c0 * r, topY, cz + s0 * r];
        const nn = norm([(c0 + c1) * 0.5, 0, (s0 + s1) * 0.5]);
        const cc = cmul(col, 0.85 + 0.2 * hash2(i * 0.71, 3.1));
        this.quad(p0, p1, p2, p3, cc, nn);
      }
      if (capTop) {
        const cc = topCol || cmul(col, 1.08);
        const center = [cx, topY, cz];
        for (let i = 0; i < seg; i++) {
          const a0 = i * step, a1 = (i + 1) * step;
          this.tri(center, [cx + Math.cos(a0) * r, topY, cz + Math.sin(a0) * r], [cx + Math.cos(a1) * r, topY, cz + Math.sin(a1) * r], cc, [0, 1, 0]);
        }
      }
      if (capBottom) {
        const center = [cx, baseY, cz];
        for (let i = 0; i < seg; i++) {
          const a0 = i * step, a1 = (i + 1) * step;
          this.tri(center, [cx + Math.cos(a1) * r, baseY, cz + Math.sin(a1) * r], [cx + Math.cos(a0) * r, baseY, cz + Math.sin(a0) * r], cmul(col, 0.8), [0, -1, 0]);
        }
      }
    }
    disc(cx, y, cz, r, seg, col, up = true) {
      const center = [cx, y, cz];
      for (let i = 0; i < seg; i++) {
        const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
        const p0 = [cx + Math.cos(a0) * r, y, cz + Math.sin(a0) * r];
        const p1 = [cx + Math.cos(a1) * r, y, cz + Math.sin(a1) * r];
        if (up) this.tri(center, p0, p1, col, [0, 1, 0]);
        else this.tri(center, p1, p0, col, [0, -1, 0]);
      }
    }
    organicDisc(cx, y, cz, r, seg, col, edgeCol, seed, aspect = 1, edgeScale = 1) {
      const center = [cx, y, cz];
      const radius = a => r * edgeScale * (
        0.76
        + 0.100 * Math.sin(a * 3.0 + seed)
        + 0.064 * Math.sin(a * 5.0 - seed * 1.31)
        + 0.040 * Math.sin(a * 8.0 + seed * 0.73)
        + 0.022 * Math.sin(a * 13.0 - seed * 0.41)
      );
      for (let i = 0; i < seg; i++) {
        const a0 = i / seg * Math.PI * 2, a1 = (i + 1) / seg * Math.PI * 2;
        const r0 = radius(a0), r1 = radius(a1);
        const p0 = [cx + Math.cos(a0) * r0, y + Math.sin(a0 * 4.0 + seed) * 0.0025,
          cz + Math.sin(a0) * r0 * aspect];
        const p1 = [cx + Math.cos(a1) * r1, y + Math.sin(a1 * 4.0 + seed) * 0.0025,
          cz + Math.sin(a1) * r1 * aspect];
        this.triC(center, p0, p1, cmul(col, 1.04), edgeCol, edgeCol, [0, 1, 0]);
      }
    }
    cone(cx, baseY, cz, r, h, seg, col) {
      const apex = [cx, baseY + h, cz];
      const step = Math.PI * 2 / seg;
      for (let i = 0; i < seg; i++) {
        const a0 = i * step, a1 = (i + 1) * step;
        const p0 = [cx + Math.cos(a0) * r, baseY, cz + Math.sin(a0) * r];
        const p1 = [cx + Math.cos(a1) * r, baseY, cz + Math.sin(a1) * r];
        const cc = cmul(col, 0.9 + 0.18 * hash2(i * 1.7, 4.2));
        this.tri(apex, p0, p1, cc);
      }
      const center = [cx, baseY, cz];
      for (let i = 0; i < seg; i++) {
        const a0 = i * step, a1 = (i + 1) * step;
        this.tri(center, [cx + Math.cos(a1) * r, baseY, cz + Math.sin(a1) * r], [cx + Math.cos(a0) * r, baseY, cz + Math.sin(a0) * r], cmul(col, 0.75), [0, -1, 0]);
      }
    }
    hemiSphere(cx, cy, cz, r, seg, rings, col, topOnly = true, glass = false) {
      const maxPhi = topOnly ? Math.PI / 2 : Math.PI;
      for (let i = 0; i < rings; i++) {
        const p0 = i / rings * maxPhi, p1 = (i + 1) / rings * maxPhi;
        for (let j = 0; j < seg; j++) {
          const t0 = j / seg * Math.PI * 2, t1 = (j + 1) / seg * Math.PI * 2;
          const P = (phi, th) => [cx + r * Math.sin(phi) * Math.cos(th), cy + r * Math.cos(phi), cz + r * Math.sin(phi) * Math.sin(th)];
          const N = (phi, th) => [Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)];
          const a = P(p0, t0), b = P(p0, t1), c = P(p1, t1), d = P(p1, t0);
          const na = N(p0, t0), nb = N(p0, t1), nc = N(p1, t1), nd = N(p1, t0);
          const shade = 0.92 + 0.14 * hash2(i, j);
          this.quadN(a, b, c, d, na, nb, nc, nd, cmul(col, shade));
        }
      }
    }
    sphere(cx, cy, cz, r, seg, rings, col) {
      for (let i = 0; i < rings; i++) {
        const p0 = i / rings * Math.PI, p1 = (i + 1) / rings * Math.PI;
        for (let j = 0; j < seg; j++) {
          const t0 = j / seg * Math.PI * 2, t1 = (j + 1) / seg * Math.PI * 2;
          const P = (phi, th) => [cx + r * Math.sin(phi) * Math.cos(th), cy + r * Math.cos(phi), cz + r * Math.sin(phi) * Math.sin(th)];
          const N = (phi, th) => [Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th)];
          const a = P(p0, t0), b = P(p0, t1), c = P(p1, t1), d = P(p1, t0);
          this.quadN(a, b, c, d, N(p0, t0), N(p0, t1), N(p1, t1), N(p1, t0), cmul(col, 0.93 + 0.14 * hash2(i, j)));
        }
      }
    }
    torus(cx, cy, cz, R, r, seg, tube, col) {
      for (let i = 0; i < seg; i++) {
        const u0 = i / seg * Math.PI * 2, u1 = (i + 1) / seg * Math.PI * 2;
        for (let j = 0; j < tube; j++) {
          const v0 = j / tube * Math.PI * 2, v1 = (j + 1) / tube * Math.PI * 2;
          const P = (u, v) => [cx + (R + r * Math.cos(v)) * Math.cos(u), cy + r * Math.sin(v), cz + (R + r * Math.cos(v)) * Math.sin(u)];
          const N = (u, v) => [Math.cos(v) * Math.cos(u), Math.sin(v), Math.cos(v) * Math.sin(u)];
          this.quadN(P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1), N(u0, v0), N(u1, v0), N(u1, v1), N(u0, v1), col);
        }
      }
    }
  }

  /* ----------------------------- city scene ------------------------- */
  Object.assign(PAL, {
    asphalt: C("#28313a"), asphaltTop: C("#333d47"),
    sidewalk: C("#535c65"), sidewalkTop: C("#626b73"), curb: C("#7b838a"),
    facadeA: C("#35434f"), facadeB: C("#485560"), facadeC: C("#2a3845"),
    facadeD: C("#5e6062"), podium: C("#3d454d"), podiumTop: C("#515a63"),
    stone: C("#6b665d"), stoneLight: C("#8d8579"), stoneDark: C("#45423d"),
    concrete: C("#4b545c"), concreteTop: C("#6a7379"),
    curtainA: C("#223b47"), curtainB: C("#29464c"), glassDark: C("#16262e"),
    frame: C("#181f26"), awning: C("#2b3137"),
    winWarm: C("#ffba6a"), winCool: C("#9fdcff"), winPale: C("#d6ebf6"),
    neonCyan: C("#37e6ff"), neonMagenta: C("#ff5fc7"), neonAmber: C("#ffab42"),
    uvGlow: C("#c08bff"),
    lane: C("#d5cbb0"), laneDim: C("#8e8a7b"), carA: C("#3d4b56"), carB: C("#57443c"),
    cityRed: C("#ff5445")
  });

  const CITY_R = 62;
  const CITY_BASE = 0.18;
  const ROAD_HALF = 4.3;
  const terrainH = () => 0;
  const terrainN = () => [0, 1, 0];

  function makeCar(bodyCol) {
    const body = new MeshBuilder();
    const lights = new MeshBuilder();
    body.box(0, 0.54, 0, 1.86, 0.52, 0.92, bodyCol, 0);
    body.box(0, 0.92, 0, 0.98, 0.42, 0.78, cmul(bodyCol, 0.8), 0, PAL.winCool);
    for (const dx of [-0.58, 0.62]) {
      for (const dz of [-0.46, 0.46]) {
        body.box(dx, 0.22, dz, 0.34, 0.28, 0.26, PAL.metalDark);
      }
    }
    body.box(0, 0.26, 0, 1.7, 0.08, 0.84, PAL.metalDark);
    body.box(0, 0.72, 0.47, 1.45, 0.10, 0.03, PAL.laneDim);
    body.box(0, 0.72, -0.47, 1.45, 0.10, 0.03, PAL.laneDim);
    lights.box(0.96, 0.58, 0.30, 0.08, 0.13, 0.20, PAL.winPale);
    lights.box(0.96, 0.58, -0.30, 0.08, 0.13, 0.20, PAL.winPale);
    lights.box(-0.96, 0.58, 0.30, 0.05, 0.10, 0.16, PAL.cityRed);
    lights.box(-0.96, 0.58, -0.30, 0.05, 0.10, 0.16, PAL.cityRed);
    return { body, lights };
  }

  function addTower(paint, metal, light, detail, curtain, opt) {
    const { x, z, w, d, h, style, seed } = opt;
    const isGlass = style === 0;
    const isStone = style === 1 || style === 3;
    const isDeco = style === 3;
    const facade = isGlass ? PAL.curtainA : (isStone ? (seed % 2 ? PAL.stoneLight : PAL.stone) : PAL.concrete);
    const trim = isStone ? PAL.stoneLight : PAL.metal;
    const podH = 3.2;
    const crownH = h > 27 ? (isDeco ? 4.8 : 3.2) : 1.1;
    const shaftBase = CITY_BASE + podH;
    const shaftTop = CITY_BASE + h - crownH;
    const shaftH = Math.max(6, shaftTop - shaftBase);
    const baseW = w + 2.6, baseD = d + 2.6;
    const frontZ = z + baseD / 2;
    const backZ = z - baseD / 2;
    const sideX = x + baseW / 2;
    const accent = style === 1 ? PAL.neonMagenta : (style === 3 ? PAL.neonAmber : PAL.neonCyan);

    /* plinth, podium, stone base */
    paint.box(x, CITY_BASE + 0.16, z, w + 3.4, 0.32, d + 3.4, PAL.stoneDark);
    paint.box(x, CITY_BASE + podH / 2, z, baseW, podH, baseD, PAL.podium, 0, PAL.podiumTop);
    paint.box(x, CITY_BASE + 0.38, z, baseW + 0.06, 0.44, baseD + 0.06, PAL.stoneDark);
    metal.box(x, CITY_BASE + podH + 0.06, z, baseW + 0.2, 0.12, baseD + 0.2, PAL.metalDark);
    detail.box(x, CITY_BASE + 2.88, z, baseW + 0.08, 0.16, baseD + 0.08, trim);

    /* warm storefronts break up the podium */
    const shopW = baseW / 3;
    for (let k = 0; k < 3; k++) {
      const sx = x - baseW / 2 + (k + 0.5) * shopW;
      const sfW = shopW * 0.78;
      curtain.box(sx, CITY_BASE + 1.52, frontZ + 0.035, sfW, 1.86, 0.05, PAL.glassDark);
      light.box(sx, CITY_BASE + 1.48, frontZ + 0.07, sfW * 0.68, 0.96, 0.02, k === 1 ? PAL.winPale : PAL.winWarm);
      metal.box(sx - sfW / 2 - 0.035, CITY_BASE + 1.55, frontZ + 0.08, 0.06, 1.98, 0.08, PAL.frame);
      metal.box(sx + sfW / 2 + 0.035, CITY_BASE + 1.55, frontZ + 0.08, 0.06, 1.98, 0.08, PAL.frame);
      metal.box(sx, CITY_BASE + 2.50, frontZ + 0.08, sfW + 0.10, 0.07, 0.08, PAL.frame);
      metal.box(sx, CITY_BASE + 2.72, frontZ + 0.34, sfW + 0.22, 0.07, 0.72, PAL.awning);
      light.box(sx, CITY_BASE + 2.94, frontZ + 0.52, sfW * 0.52, 0.09, 0.03, accent);
    }
    /* side storefronts */
    for (let k = 0; k < 2; k++) {
      const sz = z - baseD / 2 + (k + 0.5) * baseD / 2;
      curtain.box(sideX + 0.035, CITY_BASE + 1.52, sz, 0.05, 1.86, baseD / 2 * 0.68, PAL.glassDark);
      light.box(sideX + 0.07, CITY_BASE + 1.48, sz, 0.02, 0.86, baseD / 2 * 0.46, PAL.winWarm);
      metal.box(sideX + 0.08, CITY_BASE + 2.72, sz, 0.66, 0.07, baseD / 2 * 0.78, PAL.awning);
    }
    /* entrance canopy and doors */
    curtain.box(x, CITY_BASE + 1.30, frontZ + 0.05, 1.05, 2.35, 0.04, PAL.glassDark);
    metal.box(x, CITY_BASE + 2.53, frontZ + 0.30, 1.55, 0.10, 0.62, PAL.metalDark);
    light.box(x, CITY_BASE + 1.92, frontZ + 0.09, 0.10, 0.72, 0.02, PAL.winPale);
    light.box(x, CITY_BASE + 2.08, frontZ + 0.48, 0.72, 0.06, 0.03, PAL.winWarm);

    /* main shaft */
    if (isGlass) {
      curtain.box(x, shaftBase + shaftH / 2, z, w, shaftH, d, seed % 2 ? PAL.curtainB : PAL.curtainA);
      const floors = Math.max(6, Math.floor(shaftH / 2.75));
      const fstep = shaftH / floors;
      const cols = Math.max(3, Math.min(6, Math.round(w / 1.55)));
      for (let f = 0; f < floors; f++) {
        const yb = shaftBase + 0.5 + f * fstep;
        metal.box(x, yb, z + d / 2 + 0.025, w + 0.04, 0.09, 0.06, PAL.metalDark);
        metal.box(x, yb, z - d / 2 - 0.025, w + 0.04, 0.09, 0.06, PAL.metalDark);
        metal.box(x + w / 2 + 0.025, yb, z, 0.06, 0.09, d + 0.04, PAL.metalDark);
        metal.box(x - w / 2 - 0.025, yb, z, 0.06, 0.09, d + 0.04, PAL.metalDark);
        for (let c = 0; c < cols; c++) {
          if (hash2(seed * 9 + f * 0.73, c * 2.1) < 0.64) continue;
          const off = -w / 2 + (c + 0.5) * w / cols;
          const offz = -d / 2 + (c + 0.5) * d / cols;
          const cc = hash2(seed + f, c * 1.7) > 0.58 ? PAL.winWarm : PAL.winCool;
          light.box(x + off, yb - fstep * 0.26, z + d / 2 + 0.045, w / cols * 0.62, fstep * 0.55, 0.02, cc);
          light.box(x + off, yb - fstep * 0.26, z - d / 2 - 0.045, w / cols * 0.62, fstep * 0.55, 0.02, cc);
          light.box(x + w / 2 + 0.045, yb - fstep * 0.26, z + offz, 0.02, fstep * 0.55, d / cols * 0.62, cc);
          light.box(x - w / 2 - 0.045, yb - fstep * 0.26, z + offz, 0.02, fstep * 0.55, d / cols * 0.62, cc);
        }
      }
      for (let c = 1; c < cols; c++) {
        const off = -w / 2 + c * w / cols;
        metal.box(x + off, shaftBase + shaftH / 2, z + d / 2 + 0.035, 0.05, shaftH, 0.04, PAL.metal);
        metal.box(x + off, shaftBase + shaftH / 2, z - d / 2 - 0.035, 0.05, shaftH, 0.04, PAL.metal);
      }
      for (let c = 1; c < cols; c++) {
        const offz = -d / 2 + c * d / cols;
        metal.box(x + w / 2 + 0.035, shaftBase + shaftH / 2, z + offz, 0.04, shaftH, 0.05, PAL.metal);
        metal.box(x - w / 2 - 0.035, shaftBase + shaftH / 2, z + offz, 0.04, shaftH, 0.05, PAL.metal);
      }
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        metal.box(x + sx * (w / 2 - 0.02), shaftBase + shaftH / 2, z + sz * (d / 2 - 0.02), 0.14, shaftH, 0.14, PAL.metalDark);
      }
    } else {
      paint.box(x, shaftBase + shaftH / 2, z, w, shaftH, d, facade, 0, cmul(facade, 1.14));
      /* corner piers */
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        paint.box(x + sx * (w / 2 - 0.05), shaftBase + shaftH / 2, z + sz * (d / 2 - 0.05), 0.24, shaftH, 0.24, trim);
      }
      const cols = Math.max(3, Math.min(5, Math.round(w / 1.6)));
      const floors = Math.max(6, Math.floor((shaftH - 1.4) / 2.45));
      const fstep = (shaftH - 1.4) / floors;
      /* vertical pilasters */
      for (let c = 1; c < cols; c++) {
        const off = -w / 2 + c * w / cols;
        paint.box(x + off, shaftBase + shaftH / 2, z + d / 2 + 0.045, 0.18, shaftH, 0.11, trim);
        paint.box(x + off, shaftBase + shaftH / 2, z - d / 2 - 0.045, 0.18, shaftH, 0.11, trim);
        if (isDeco) {
          paint.box(x + w / 2 + 0.045, shaftBase + shaftH / 2, z - d / 2 + c * d / cols, 0.11, shaftH, 0.18, trim);
          paint.box(x - w / 2 - 0.045, shaftBase + shaftH / 2, z - d / 2 + c * d / cols, 0.11, shaftH, 0.18, trim);
        }
      }
      for (let f = 0; f < floors; f++) {
        const yy = shaftBase + 1.0 + f * fstep;
        if (f % 3 === 0) {
          metal.box(x, yy - fstep * 0.47, z + d / 2 + 0.05, w + 0.10, 0.10, 0.08, trim);
          metal.box(x, yy - fstep * 0.47, z - d / 2 - 0.05, w + 0.10, 0.10, 0.08, trim);
          metal.box(x + w / 2 + 0.05, yy - fstep * 0.47, z, 0.08, 0.10, d + 0.10, trim);
          metal.box(x - w / 2 - 0.05, yy - fstep * 0.47, z, 0.08, 0.10, d + 0.10, trim);
        }
        for (let c = 0; c < cols; c++) {
          const off = -w / 2 + (c + 0.5) * w / cols;
          const offz = -d / 2 + (c + 0.5) * d / cols;
          const winW = Math.min(0.78, w / cols * 0.52);
          const winH = Math.min(1.32, fstep * 0.56);
          const lit = hash2(seed * 13 + f * 0.91, c * 1.77) > 0.38;
          const cc = hash2(seed + f * 0.7, c * 2.3) > 0.55 ? PAL.winWarm : PAL.winCool;
          const colsList = 0;
          const faces = [
            [0, 1, x + off, z + d / 2, winW, 0.05, 0.035],
            [0, -1, x + off, z - d / 2, winW, 0.05, 0.035],
            [1, 0, x + w / 2, z + offz, 0.05, winW, 0.035],
            [-1, 0, x - w / 2, z + offz, 0.05, winW, 0.035]
          ];
          for (const F of faces) {
            const nx = F[0], nz = F[1], cxx = F[2], czz = F[3], ww = F[4], dd = F[5], ox = F[6];
            const sx = nx === 0 ? winW + 0.14 : 0.06;
            const sz = nz === 0 ? winW + 0.14 : 0.06;
            metal.box(cxx + nx * 0.018, yy, czz + nz * 0.018, sx, winH + 0.14, sz, PAL.frame);
            const gx = nx === 0 ? winW : 0.025;
            const gz = nz === 0 ? winW : 0.025;
            curtain.box(cxx + nx * ox + nx * 0.012, yy, czz + nz * ox + nz * 0.012, gx, winH, gz, PAL.glassDark);
            if (lit) {
              light.box(cxx + nx * ox * 1.6, yy, czz + nz * ox * 1.6,
                nx === 0 ? winW * 0.78 : 0.012, winH * 0.82, nz === 0 ? winW * 0.78 : 0.012, cc);
            }
            const sillW = nx === 0 ? winW + 0.22 : 0.16;
            const sillD = nz === 0 ? winW + 0.22 : 0.16;
            detail.box(cxx + nx * 0.10, yy - winH / 2 - 0.045, czz + nz * 0.10, sillW, 0.07, sillD, trim);
          }
        }
        /* occasional balcony on the front and east face */
        if ((f + seed) % 4 === 0) {
          const balY = yy - fstep * 0.48;
          const bw = w * 0.30;
          metal.box(x + w * 0.16, balY, z + d / 2 + 0.30, bw, 0.08, 0.56, trim);
          for (let r = -2; r <= 2; r++) {
            metal.box(x + w * 0.16 + r * bw * 0.11, balY + 0.28, z + d / 2 + 0.56, 0.035, 0.52, 0.035, PAL.metal);
          }
          metal.box(x + w * 0.16, balY + 0.53, z + d / 2 + 0.56, bw, 0.045, 0.045, PAL.metal);
        }
      }
    }

    /* articulated crown, parapet and roof machinery */
    const crownW = w * (isDeco ? 0.70 : 0.82);
    const crownD = d * (isDeco ? 0.70 : 0.82);
    const crownBase = CITY_BASE + h - crownH;
    paint.box(x, crownBase + crownH / 2, z, crownW, crownH, crownD, cmul(facade, 1.08), 0, cmul(facade, 1.2));
    paint.box(x, crownBase + crownH + 0.12, z, crownW + 0.18, 0.22, crownD + 0.18, cmul(trim, 1.03));
    for (const sx of [-1, 1]) {
      paint.box(x + sx * crownW / 2, crownBase + crownH + 0.42, z, 0.16, 0.44, crownD, trim);
      paint.box(x, crownBase + crownH + 0.42, z + sx * crownD / 2, crownW, 0.44, 0.16, trim);
    }
    if (isDeco) {
      paint.box(x, crownBase + crownH + 0.9, z, crownW * 0.62, 1.1, crownD * 0.62, cmul(facade, 1.16));
      paint.box(x, crownBase + crownH + 1.45, z, crownW * 0.40, 0.5, crownD * 0.40, trim);
    }
    detail.box(x - w * 0.16, crownBase + crownH + 0.68, z + d * 0.10, 1.25, 0.78, 1.05, PAL.metalDark);
    detail.box(x + w * 0.18, crownBase + crownH + 0.55, z - d * 0.12, 0.82, 0.55, 0.82, PAL.metal);
    for (let k = 0; k < 3; k++) {
      metal.cyl(x - w * 0.22 + k * 0.34, crownBase + crownH + 0.22, z - d * 0.20, 0.10, 0.55, 8, PAL.metalDark);
    }
    metal.cyl(x + w * 0.26, crownBase + crownH + 0.22, z - d * 0.24, 0.045, 3.6, 7, PAL.metal);
    light.sphere(x + w * 0.26, crownBase + crownH + 3.90, z - d * 0.24, 0.075, PAL.cityRed, 8, 5);

    /* restrained signage: podium sign and one vertical blade */
    light.box(x + w / 2 + 0.06, shaftBase + 4.8, z + d / 2 + 0.06, 0.10, 3.2, 0.10, accent);
    light.box(x, CITY_BASE + h * 0.74, z + d / 2 + 0.06, w * 0.56, 0.30, 0.04, accent);
  }

  function addDistantBlock(paint, metal, light, x, z, w, d, h, seed) {
    const c = [PAL.facadeC, PAL.facadeA, PAL.facadeB][Math.floor(hash2(seed, 4) * 3) % 3];
    paint.box(x, CITY_BASE + h / 2, z, w, h, d, c, 0, cmul(c, 1.1));
    metal.box(x, CITY_BASE + h + 0.08, z, w * 0.82, 0.16, d * 0.82, PAL.metalDark);
    if (hash2(seed, 7) > 0.42) {
      const wc = hash2(seed, 9) > 0.5 ? PAL.winCool : PAL.winWarm;
      const yy = CITY_BASE + h * 0.58;
      light.box(x, yy, z + d / 2 + 0.012, w * 0.52, 0.20, 0.025, wc);
      light.box(x, yy, z - d / 2 - 0.012, w * 0.52, 0.20, 0.025, wc);
      light.box(x + w / 2 + 0.012, yy, z, 0.025, 0.20, d * 0.52, wc);
      light.box(x - w / 2 - 0.012, yy, z, 0.025, 0.20, d * 0.52, wc);
    }
    if (h > 18) light.sphere(x, CITY_BASE + h + 1.0, z, 0.05, PAL.cityRed, 6, 4);
  }

  function buildWorld() {
    const terrain = new MeshBuilder();
    const rock = new MeshBuilder();
    const paint = new MeshBuilder();
    const metal = new MeshBuilder();
    const detail = new MeshBuilder();
    const curtain = new MeshBuilder();
    const water = new MeshBuilder();
    const light = new MeshBuilder();
    const uv = new MeshBuilder();

    /* ---- asphalt city floor, no island, no cliffs ---- */
    terrain.box(0, -0.55, 0, 130, 1.1, 130, PAL.asphalt, 0, PAL.asphaltTop);
    /* ---- raised sidewalk quadrants around the crossroads ---- */
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        rock.box(sx * 34.15, 0.09, sz * 34.15, 59.4, 0.18, 59.4, PAL.sidewalk, 0, PAL.sidewalkTop);
      }
    }
    /* curbs */
    for (const s of [-1, 1]) {
      rock.box(s * ROAD_HALF, 0.08, 34.1, 0.24, 0.16, 59.4, PAL.curb);
      rock.box(s * ROAD_HALF, 0.08, -34.1, 0.24, 0.16, 59.4, PAL.curb);
      rock.box(34.1, 0.08, s * ROAD_HALF, 59.4, 0.16, 0.24, PAL.curb);
      rock.box(-34.1, 0.08, s * ROAD_HALF, 59.4, 0.16, 0.24, PAL.curb);
    }

    /* ---- avenue markings ---- */
    for (let x = -56; x <= 56; x += 4.2) {
      if (Math.abs(x) < 6.4) continue;
      detail.box(x, 0.018, 0, 2.0, 0.012, 0.13, PAL.lane, 0);
    }
    for (let z = -56; z <= 56; z += 4.2) {
      if (Math.abs(z) < 6.4) continue;
      detail.box(0, 0.018, z, 0.13, 0.012, 2.0, PAL.lane, 0);
    }
    for (const s of [-1, 1]) {
      for (let k = -3; k <= 3; k++) {
        detail.box(s * 6.3, 0.026, k * 0.72, 1.25, 0.014, 0.34, PAL.laneDim, 0);
        detail.box(k * 0.72, 0.026, s * 6.3, 0.34, 0.014, 1.25, PAL.laneDim, 0);
      }
    }

    /* ---- skyline: three dense blocks framing an open southeast plaza ---- */
    const towers = [
      { x: -11, z: -15, w: 7.6, d: 7.4, h: 41, style: 0, seed: 1 },
      { x: 8.5, z: -18, w: 6.4, d: 6.4, h: 33, style: 1, seed: 2 },
      { x: 18, z: -9, w: 5.8, d: 5.8, h: 24, style: 3, seed: 3 },
      { x: -20, z: -7, w: 5.4, d: 5.4, h: 21, style: 1, seed: 4 },
      { x: -7, z: -24, w: 5.8, d: 5.8, h: 27, style: 2, seed: 5 },
      { x: -19, z: -20, w: 4.8, d: 5.0, h: 16, style: 0, seed: 6 },
      { x: 17, z: -21, w: 5.2, d: 5.2, h: 19, style: 0, seed: 7 },
      { x: -12, z: 9, w: 6.4, d: 6.4, h: 25, style: 2, seed: 8 },
    ];
    for (const t of towers) addTower(paint, metal, light, detail, curtain, t);
    /* UV halo: only visible when the UV index is meaningful */
    uv.torus(-11.0, 43.6, -15.0, 5.8, 0.055, 56, 6, PAL.uvGlow);
    uv.torus(-11.0, 43.6, -15.0, 6.8, 0.030, 56, 6, PAL.uvGlow);

    /* distant perimeter blocks fill the horizon without turning into a wall */
    const R = (() => {
      let s = 9127;
      return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
      };
    })();
    for (let i = 0; i < 38; i++) {
      const a = i / 38 * Math.PI * 2 + (R() - 0.5) * 0.08;
      const r = 27 + R() * 28;
      const da = Math.atan2(Math.sin(a - 0.72), Math.cos(a - 0.72));
      if (Math.abs(da) < 0.95 && r > 30) continue;
      const x = Math.cos(a) * r, z = Math.sin(a) * r;
      const camX = 74.0 * Math.cos(0.10) * Math.sin(0.72);
      const camZ = 74.0 * Math.cos(0.10) * Math.cos(0.72);
      if (Math.hypot(x - camX, z - camZ) < 90.0) continue;
      const w = 3.0 + R() * 5.4, d = 3.0 + R() * 5.4, h = 7 + R() * 25;
      addDistantBlock(paint, metal, light, x, z, w, d, h, 30 + i);
    }

    /* ---- wet street puddles; also used for rain rings ---- */
    const puddles = [
      [2.4, 0.022, 1.4, 1.15], [-1.7, 0.022, 1.8, 1.32], [0.8, 0.022, -0.8, 0.72],
      [-2.5, 0.022, -2.2, 0.58], [7.6, 0.022, 1.3, 1.05], [-9.0, 0.022, -1.1, 1.18],
      [1.2, 0.022, 8.4, 0.92], [-1.4, 0.022, -8.2, 0.82], [15.5, 0.022, 1.6, 0.68],
      [-17.0, 0.022, -1.5, 0.76], [1.4, 0.022, 17.0, 0.7], [-1.8, 0.022, -17.5, 0.74]
    ];
    for (let pi = 0; pi < puddles.length; pi++) {
      const p = puddles[pi];
      const seed = 3.1 + pi * 2.37;
      const aspect = 0.74 + hash2(pi * 0.91, 4.7) * 0.34;
      water.organicDisc(p[0], 0.024, p[2], p[3], 48, PAL.water, PAL.waterEdge, seed, aspect);
      for (let k = 0; k < 2; k++) {
        const a = seed * 1.7 + k * 2.63 + pi * 0.57;
        const reach = p[3] * (1.12 + hash2(pi + 1.7, k + 2.1) * 0.16);
        const sr = p[3] * (0.20 + hash2(pi + 4.9, k + 8.3) * 0.11);
        const sx = p[0] + Math.cos(a) * reach;
        const sz = p[2] + Math.sin(a) * reach;
        const ss = seed + 4.9 + k * 2.2;
        water.organicDisc(sx, 0.024, sz, sr, 30, PAL.water, PAL.waterEdge, ss, 0.82);
      }
    }

    /* ---- street surface detail: pavers, drains, covers, bollards ---- */
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        for (let k = 0; k < 8; k++) {
          const d = 6.4 + k * 2.6;
          detail.box(sx * (8.2 + d * 0.5), 0.185, sz * d, d * 0.75, 0.007, 0.032, cmul(PAL.sidewalkTop, 0.74));
          detail.box(sx * d, 0.185, sz * (8.2 + d * 0.5), 0.032, 0.007, d * 0.75, cmul(PAL.sidewalkTop, 0.74));
        }
      }
    }
    for (const [mx, mz] of [[8.6, 1.3], [-3.4, 10.1], [12.2, -3.4], [-12.8, -10.6], [2.5, -18.4]]) {
      detail.cyl(mx, 0.013, mz, 0.43, 0.025, 18, PAL.metalDark);
      metal.cyl(mx, 0.018, mz, 0.31, 0.014, 16, cmul(PAL.metal, 0.6));
    }
    for (const s of [-1, 1]) {
      for (const z of [-10.5, -8.2, 8.2, 10.5]) {
        const x = s * 4.12;
        detail.box(x, 0.025, z, 0.36, 0.025, 0.62, PAL.metalDark);
        for (let k = -1; k <= 1; k++) metal.box(x, 0.033, z + k * 0.15, 0.30, 0.008, 0.035, PAL.metal);
      }
    }
    for (let k = 0; k < 7; k++) {
      const x = 10.6 + k * 1.35, z = 14.2;
      metal.cyl(x, 0.18, z, 0.08, 0.76, 8, PAL.metalDark);
      metal.cyl(x, 0.90, z, 0.10, 0.06, 8, PAL.metalLight);
    }
    for (const [bx, bz] of [[18.8, 13.4], [21.2, 13.4]]) {
      metal.cyl(bx, 0.18, bz, 0.24, 0.52, 10, PAL.metalDark);
      metal.cyl(bx, 0.66, bz, 0.20, 0.06, 10, PAL.metal);
    }
    /* small bus shelter on the open plaza */
    for (const dx of [-1.45, 1.45]) {
      metal.cyl(21.2 + dx, 0.18, 15.8, 0.055, 2.84, 7, PAL.metalDark);
    }
    metal.box(21.2, 2.88, 15.8, 3.25, 0.10, 1.55, PAL.metalDark);
    curtain.box(21.2, 1.55, 16.52, 3.15, 2.55, 0.045, PAL.glassDark);
    metal.box(21.2, 0.58, 15.95, 2.55, 0.10, 0.52, PAL.metal);
    light.box(21.2, 1.88, 16.55, 0.95, 0.42, 0.025, PAL.winWarm);
    /* street name sign and a pair of bollards by the crossing */
    metal.cyl(6.15, 0.18, -6.15, 0.045, 3.1, 6, PAL.metalDark);
    metal.box(6.15, 2.80, -6.15, 1.15, 0.24, 0.06, PAL.winCool);
    metal.box(6.15, 2.50, -6.15, 0.82, 0.18, 0.06, PAL.winWarm);
    for (const [bx, bz] of [[-4.55, 6.2], [4.55, 6.2], [-4.55, -6.2], [4.55, -6.2]]) {
      metal.cyl(bx, 0.18, bz, 0.07, 0.68, 8, PAL.metalDark);
    }
    /* asphalt patches and tyre polish */
    for (const [px, pz, pw, pd] of [[7.5, 2.0, 2.4, 0.7], [-6.8, -2.3, 1.8, 0.55], [1.8, 13.5, 0.45, 2.8], [-2.4, -15.0, 0.5, 2.4]]) {
      detail.box(px, 0.008, pz, pw, 0.008, pd, cmul(PAL.asphaltTop, 0.72));
    }

    /* ---- four working street lamps (actual point lights) ---- */
    const lampPositions = [];
    const corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
    for (let i = 0; i < corners.length; i++) {
      const sx = corners[i][0], sz = corners[i][1];
      const x = sx * 5.0, z = sz * 5.0;
      const headX = x - sx * 1.15;
      metal.cyl(x, CITY_BASE, z, 0.085, 5.65, 8, PAL.metalDark);
      metal.box(x - sx * 0.55, 5.52, z, 1.22, 0.075, 0.075, PAL.metalDark);
      light.sphere(headX, 5.44, z, 0.105, PAL.warmHi, 10, 6);
      lampPositions.push([headX, 5.38, z, 12.0]);
    }
    /* additional lamps down the avenues, emissive only */
    for (const x of [-14, -28, 14, 28]) {
      for (const z of [-5.45, 5.45]) {
        metal.cyl(x, CITY_BASE, z, 0.06, 4.2, 6, PAL.metalDark);
        light.sphere(x, 4.28, z, 0.075, PAL.warmHi, 8, 5);
      }
    }
    for (const z of [-14, -28, 14, 28]) {
      for (const x of [-5.45, 5.45]) {
        metal.cyl(x, CITY_BASE, z, 0.06, 4.2, 6, PAL.metalDark);
        light.sphere(x, 4.28, z, 0.075, PAL.warmHi, 8, 5);
      }
    }

    /* ---- traffic signals and stop bars ---- */
    const sigColors = {
      red: C("#ff3a2c"),
      yellow: C("#ffbf3a"),
      green: C("#2ee08a")
    };
    const signalHeads = [
      { x: -5.65, z: 5.65, dir: "ew" },
      { x: 5.65, z: -5.65, dir: "ew" },
      { x: -5.65, z: -5.65, dir: "ns" },
      { x: 5.65, z: 5.65, dir: "ns" }
    ];
    const signalBatches = [];
    for (const dir of ["ew", "ns"]) {
      for (const color of ["red", "yellow", "green"]) {
        const b = new MeshBuilder();
        for (const head of signalHeads) {
          if (head.dir !== dir) continue;
          const li = color === "red" ? 0 : (color === "yellow" ? 1 : 2);
          b.sphere(head.x + 0.28, 3.45 + li * 0.35, head.z + 0.28, 0.23, 10, 6, sigColors[color]);
        }
        signalBatches.push({
          name: "signal_" + dir + "_" + color,
          mesh: b,
          mat: { rough: 0.25, metal: 0, emissive: 3.0, alpha: 1 },
          signal: true,
          signalDir: dir,
          signalColor: color
        });
      }
    }
    for (const head of signalHeads) {
      metal.cyl(head.x, CITY_BASE, head.z, 0.07, 4.35, 8, PAL.metalDark);
      detail.box(head.x, 3.80, head.z, 0.54, 1.35, 0.38, PAL.metalDark);
      /* dark lens caps omitted: colored lamps sit proud of the housing */
    }
    for (const s of [-5.65, 5.65]) {
      paint.box(s, CITY_BASE + 0.018, 0, 0.42, 0.03, 8.0, PAL.lane);
      paint.box(0, CITY_BASE + 0.018, s, 8.0, 0.03, 0.42, PAL.lane);
    }

    /* ---- animated cars ---- */
    const carSpecs = [
      { axis: "x", lane: 1.55, dir: 1, speed: 4.2, phase: 0.75, color: PAL.carA },
      { axis: "x", lane: -1.55, dir: -1, speed: 3.8, phase: 0.84, color: PAL.carB },
      { axis: "z", lane: 1.55, dir: -1, speed: 4.6, phase: 0.73, color: PAL.carA },
      { axis: "z", lane: -1.55, dir: 1, speed: 4.8, phase: 0.70, color: PAL.carB }
    ];
    const cars = [];
    const carBatches = [];
    carSpecs.forEach((spec, i) => {
      const car = makeCar(spec.color);
      carBatches.push({
        name: "car" + i + "body",
        mesh: car.body,
        mat: { rough: 0.50, metal: 0.30, emissive: 0, alpha: 1 },
        car: i
      });
      carBatches.push({
        name: "car" + i + "lights",
        mesh: car.lights,
        mat: { rough: 0.22, metal: 0, emissive: 1.4, alpha: 1 },
        car: i,
        carLight: true
      });
      cars.push({ axis: spec.axis, lane: spec.lane, dir: spec.dir, speed: spec.speed, phase: spec.phase });
    });

    /* ---- plaza furniture (no trees, no observatory) ---- */
    for (let k = 0; k < 4; k++) {
      const x = 11 + (k % 2) * 3.4, z = 17 + Math.floor(k / 2) * 2.0;
      metal.box(x, 0.55, z, 2.4, 0.12, 0.55, PAL.metalDark, 0.08);
      metal.box(x - 1.0, 0.33, z - 0.18, 0.10, 0.42, 0.10, PAL.metal);
      metal.box(x + 1.0, 0.33, z - 0.18, 0.10, 0.42, 0.10, PAL.metal);
    }

    return {
      batches: [
        { name: "terrain", mesh: terrain, mat: { rough: 0.78, metal: 0.10, emissive: 0, alpha: 1, detail: 0.15, reflect: 0.02 } },
        { name: "rock", mesh: rock, mat: { rough: 0.86, metal: 0.02, emissive: 0, alpha: 1, detail: 0.32, reflect: 0.02 } },
        { name: "paint", mesh: paint, mat: { rough: 0.62, metal: 0.16, emissive: 0, alpha: 1, detail: 0.72, reflect: 0.04 } },
        { name: "curtain", mesh: curtain, mat: { rough: 0.18, metal: 0.48, emissive: 0, alpha: 1, detail: 0.85, reflect: 0.60 } },
        { name: "metal", mesh: metal, mat: { rough: 0.38, metal: 0.68, emissive: 0, alpha: 1, detail: 0.30, reflect: 0.18 } },
        { name: "detail", mesh: detail, mat: { rough: 0.72, metal: 0.15, emissive: 0, alpha: 1, detail: 0.55, reflect: 0.04 } },
        { name: "water", mesh: water, mat: { rough: 0.06, metal: 0.40, emissive: 0, alpha: 0.84, detail: 0, reflect: 0 } },
        { name: "light", mesh: light, mat: { rough: 0.22, metal: 0.0, emissive: 2.4, alpha: 1, detail: 0, reflect: 0.08 } },
        { name: "uv", mesh: uv, mat: { rough: 0.2, metal: 0.0, emissive: 0, alpha: 1 } },
        ...signalBatches,
        ...carBatches
      ],
      cars,
      lampPositions,
      puddles,
      anchors: {
        rain: [2.5, 1.5, 2.3],
        cloud: [-2.0, 34.0, -8.0],
        uv: [-11.0, 42.8, -15.0],
        light: [3.85, 5.9, 3.9]
      }
    };
  }

  /* ----------------------------- class ------------------------------ */
  class WeatherScene {
    constructor(canvas, place) {
      this.canvas = canvas;
      this.gl = null;
      this.place = place ? { ...place } : { name: "上海", latitude: 31.2304, longitude: 121.4737, timezone: "Asia/Shanghai" };
      this.env = null;
      this.autoOrbit = true;
      this.view = 0;
      this.userHold = 0;
      this.dragging = false;
      this.pointers = new Map();
      this.dragLast = null;
      this.pinchDist = 0;
      this.start = performance.now();
      this.cssW = window.innerWidth;
      this.cssH = window.innerHeight;
      this.width = 0;
      this.height = 0;
      this.dpr = 1;
      this.lastVP = m4();
      this.lastView = m4();
      this.lastProj = m4();
      this.fx = { rain: 0, cloud: 0, uv: 0, light: 0, wet: 0, snow: 0, fog: 0 };
      this.snowCover = 0;
      this.fxTarget = { rain: 0, cloud: 0, uv: 0, light: 0, wet: 0, snow: 0, fog: 0 };
      this.world = buildWorld();
      this.batches = [];
      this.lampPositions = this.world.lampPositions;
      this.anchors = this.world.anchors;
      this.puddles = this.world.puddles || [];
      this.cam = { az: 0.72, el: 0.10, dist: 74.0, tx: 0, ty: 17.0, tz: -6.0 };
      this.camGoal = { az: 0.72, el: 0.10, dist: 74.0, tx: 0, ty: 17.0, tz: -6.0 };
      this.sun = { dir: [0, -1, 0], alt: -1, moon: [0, 1, 0], day: 0, twilight: 0 };
      this.quality = { bloomScale: 0.5, rainMax: 2600, pixelScale: 1, reflectionInterval: 0 };
      this._initRenderer();
      if (new URLSearchParams(location.search).has("metrics")) window.__atmos = this;
    }

    setPlace(p) {
      if (!p) return;
      this.place = { ...this.place, ...p };
    }

    setEnvironment(e) {
      this.env = e ? { ...e } : null;
      const snow = e?.snow ? clamp((e?.rainRate || 1.4) / 5.0, 0.28, 1) : 0;
      const rain = snow ? 0 : clamp((e?.rainRate || 0) / 9, 0, 1);
      const cloud = clamp((e?.cloud || 0) / 100, 0, 1);
      const uv = clamp((e?.uv || 0) / 11, 0, 1);
      const light = clamp((e?.shortwave || 0) / 1000, 0, 1);
      const wet = snow ? 0 : (rain > 0.015 ? clamp(0.35 + rain * 0.8, 0, 1) : (e?.dailyRain > 0.1 ? 0.22 : 0));
      const visibility = Number(e?.visibility);
      const mist = Number.isFinite(visibility) ? clamp((9000 - visibility) / 8500, 0, 1) : 0;
      const fog = e?.group === "fog" ? Math.max(0.72, mist) : clamp(mist * 0.72 + rain * 0.10 + snow * 0.18, 0, 1);
      this.fxTarget = { rain, cloud, uv, light, wet, snow, fog };
      if (snow) this.snowCover = Math.max(this.snowCover || 0, snow * 0.82);
    }

    projectPoint(p) {
      const m = this.lastVP;
      const x = p[0], y = p[1], z = p[2];
      const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
      const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
      const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
      if (cw <= 0.02) return { x: -999, y: -999, visible: false };
      const nx = cx / cw, ny = cy / cw, nz = cz / cw;
      return {
        x: (nx * 0.5 + 0.5) * this.cssW,
        y: (-ny * 0.5 + 0.5) * this.cssH,
        visible: nz > -1 && nz < 1
      };
    }
  }

  window.WeatherScene = WeatherScene;
  window.WeatherTerrain = { H: terrainH, N: terrainN, R: 62 };
})();
