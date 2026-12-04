/**
 * flower_math.js
 * Motor matemático 3D procedural para ramo de flores doradas en arte ASCII:
 * tallos Bézier con crecimiento orgánico, hojas con nervadura y despliegue,
 * sépalos, flores multicapa en espiral aurea, estambres luminosos, partículas
 * flotantes, iluminación Blinn-Phong + Fresnel y Z-buffer real con adaptación móvil.
 */

(function (global) {
  "use strict";

  const ASCII_RAMP = " .',:-~=+*#%@$";
  const RAMP_LEN = ASCII_RAMP.length;

  // Tipos de elemento en el Z-buffer
  const KIND_EMPTY = 0;
  const KIND_STEM = 1;
  const KIND_PETAL = 2;
  const KIND_PARTICLE = 3;
  const KIND_CENTER = 4;

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function smootherstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * t * (t * (t * 6 - 15) + 10);
  }

  function easeOutBackSoft(x) {
    const t = clamp(x, 0, 1);
    const inv = 1 - t;
    return 1 - inv * inv * inv + Math.sin(t * Math.PI) * 0.06 * (1 - t);
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function cubicBezier(p0, p1, p2, p3, t, out) {
    const u = 1 - t;
    const tt = t * t;
    const uu = u * u;
    const uuu = uu * u;
    const ttt = tt * t;
    const a = 3 * uu * t;
    const b = 3 * u * tt;
    out[0] = uuu * p0[0] + a * p1[0] + b * p2[0] + ttt * p3[0];
    out[1] = uuu * p0[1] + a * p1[1] + b * p2[1] + ttt * p3[1];
    out[2] = uuu * p0[2] + a * p1[2] + b * p2[2] + ttt * p3[2];
  }

  function cubicBezierTangent(p0, p1, p2, p3, t, out) {
    const u = 1 - t;
    const a = 3 * u * u;
    const b = 6 * u * t;
    const c = 3 * t * t;
    out[0] = a * (p1[0] - p0[0]) + b * (p2[0] - p1[0]) + c * (p3[0] - p2[0]);
    out[1] = a * (p1[1] - p0[1]) + b * (p2[1] - p1[1]) + c * (p3[1] - p2[1]);
    out[2] = a * (p1[2] - p0[2]) + b * (p2[2] - p1[2]) + c * (p3[2] - p2[2]);
    const len = Math.hypot(out[0], out[1], out[2]) || 1e-6;
    out[0] /= len;
    out[1] /= len;
    out[2] /= len;
  }

  function buildOrthonormalFrame(tangent, outRight, outFwd) {
    const ax = Math.abs(tangent[0]) < 0.85 ? 1 : 0;
    const az = ax === 1 ? 0 : 1;
    let rx = tangent[1] * az;
    let ry = tangent[2] * ax - tangent[0] * az;
    let rz = -tangent[1] * ax;
    const rLen = Math.hypot(rx, ry, rz) || 1e-6;
    rx /= rLen;
    ry /= rLen;
    rz /= rLen;
    outRight[0] = rx;
    outRight[1] = ry;
    outRight[2] = rz;
    outFwd[0] = tangent[1] * rz - tangent[2] * ry;
    outFwd[1] = tangent[2] * rx - tangent[0] * rz;
    outFwd[2] = tangent[0] * ry - tangent[1] * rx;
  }

  class FlowerMathEngine {
    constructor() {
      // Luz direccional principal (arriba-derecha-frente)
      const lx = 0.46, ly = 0.66, lz = 0.68;
      const lLen = Math.hypot(lx, ly, lz);
      this._lx = lx / lLen; this._ly = ly / lLen; this._lz = lz / lLen;

      // Luz de relleno cálida lateral-izquierda para evitar sombras muertas en móvil
      const fx = -0.58, fy = 0.28, fz = 0.52;
      const fLen = Math.hypot(fx, fy, fz);
      this._fx = fx / fLen; this._fy = fy / fLen; this._fz = fz / fLen;

      // Vector medio para brillo especular metálico/dorado Blinn-Phong
      const hx = this._lx;
      const hy = this._ly;
      const hz = this._lz + 1.0;
      const hLen = Math.hypot(hx, hy, hz);
      this._hx = hx / hLen; this._hy = hy / hLen; this._hz = hz / hLen;

      this.cameraDist = 4.25;
      this._portraitBlend = -1;

      // Parámetros de cámara/proyección cacheados por fotograma para _splatPoint
      this._r0 = 1; this._r1 = 0; this._r2 = 0;
      this._r3 = 0; this._r4 = 1; this._r5 = 0;
      this._r6 = 0; this._r7 = 0; this._r8 = 1;
      this._kX = 1; this._kY = 1;
      this._cx = 0; this._cy = 0;
      this._cols = 0; this._rows = 0;

      this.stems = [];
      this._stemRings = [];
      this.leaves = [];
      this._leafPatches = [];

      // Definición de las 3 flores doradas multicapa en los extremos de los tallos
      this.flowers = [
        {
          stemIdx: 0,
          tiltX: 0.28,
          tiltZ: 0.03,
          scale: 1.02,
          baseStart: 0.36,
          spinSpeed: 0.22,
          sepalCount: 5,
          layers: [
            { count: 5,  openStart: 0.38, openEnd: 0.66, tiltMin: 0.08, tiltMax: 0.42, len: 0.25, width: 0.18, cup: 0.10, radiusOff: 0.028, yOff: 0.024, phase: 0.0 },
            { count: 7,  openStart: 0.46, openEnd: 0.78, tiltMin: 0.12, tiltMax: 0.72, len: 0.34, width: 0.22, cup: 0.11, radiusOff: 0.045, yOff: 0.014, phase: 0.48 },
            { count: 9,  openStart: 0.56, openEnd: 0.90, tiltMin: 0.16, tiltMax: 1.04, len: 0.42, width: 0.26, cup: 0.11, radiusOff: 0.065, yOff: 0.005, phase: 0.96 },
            { count: 11, openStart: 0.66, openEnd: 1.00, tiltMin: 0.20, tiltMax: 1.34, len: 0.47, width: 0.28, cup: 0.09, radiusOff: 0.084, yOff: -0.005, phase: 1.44 },
          ],
        },
        {
          stemIdx: 1,
          tiltX: 0.34,
          tiltZ: 0.32,
          scale: 0.78,
          baseStart: 0.42,
          spinSpeed: -0.26,
          sepalCount: 5,
          layers: [
            { count: 5, openStart: 0.43, openEnd: 0.70, tiltMin: 0.08, tiltMax: 0.42, len: 0.24, width: 0.18, cup: 0.10, radiusOff: 0.026, yOff: 0.020, phase: 0.25 },
            { count: 6, openStart: 0.52, openEnd: 0.82, tiltMin: 0.12, tiltMax: 0.72, len: 0.33, width: 0.21, cup: 0.10, radiusOff: 0.042, yOff: 0.011, phase: 0.82 },
            { count: 8, openStart: 0.62, openEnd: 0.93, tiltMin: 0.16, tiltMax: 1.04, len: 0.40, width: 0.25, cup: 0.10, radiusOff: 0.062, yOff: 0.003, phase: 1.38 },
            { count: 9, openStart: 0.72, openEnd: 1.00, tiltMin: 0.20, tiltMax: 1.32, len: 0.45, width: 0.27, cup: 0.09, radiusOff: 0.078, yOff: -0.005, phase: 1.92 },
          ],
        },
        {
          stemIdx: 2,
          tiltX: 0.32,
          tiltZ: -0.32,
          scale: 0.80,
          baseStart: 0.45,
          spinSpeed: 0.25,
          sepalCount: 5,
          layers: [
            { count: 5, openStart: 0.46, openEnd: 0.72, tiltMin: 0.08, tiltMax: 0.42, len: 0.24, width: 0.18, cup: 0.10, radiusOff: 0.026, yOff: 0.020, phase: 0.55 },
            { count: 6, openStart: 0.55, openEnd: 0.85, tiltMin: 0.12, tiltMax: 0.72, len: 0.33, width: 0.21, cup: 0.10, radiusOff: 0.042, yOff: 0.011, phase: 1.12 },
            { count: 8, openStart: 0.65, openEnd: 0.95, tiltMin: 0.16, tiltMax: 1.04, len: 0.40, width: 0.25, cup: 0.10, radiusOff: 0.062, yOff: 0.003, phase: 1.68 },
            { count: 9, openStart: 0.74, openEnd: 1.00, tiltMin: 0.20, tiltMax: 1.32, len: 0.45, width: 0.27, cup: 0.09, radiusOff: 0.078, yOff: -0.005, phase: 2.22 },
          ],
        },
      ];

      // Rejillas paramétricas densas y optimizadas para 60 FPS en móvil
      this.petalU = 19;
      this.petalV = 13;
      this._petalGrid = this._initPetalParamGrid(this.petalU, this.petalV);

      this.sepalU = 11;
      this.sepalV = 7;
      this._sepalGrid = this._initSepalParamGrid(this.sepalU, this.sepalV);

      // Partículas de polen dorado y destellos atmosféricos
      this.particleCount = 96;
      this.particles = this._initParticles(this.particleCount);

      // Inicializar geometría del ramo (se recalcula solo al cambiar orientación/aspecto)
      this._rebuildBouquetLayout(0.0);

      // Buffers del Z-buffer
      this.cols = 0;
      this.rows = 0;
      this.zBuffer = new Float32Array(0);
      this.lumBuffer = new Float32Array(0);
      this.kindBuffer = new Uint8Array(0);
      this.charIdxBuffer = new Uint8Array(0);
    }

    /**
     * Adapta la silueta del ramo según la relación de aspecto (vertical en móvil vs panorámico).
     */
    _rebuildBouquetLayout(portraitBlend) {
      this._portraitBlend = portraitBlend;
      const pb = portraitBlend;

      // En móvil vertical: ramo más esbelto, alto y escalonado para llenar el viewport sin recortes
      this.stems = [
        {
          // Tallo principal central
          p0: [0.0, lerp(-1.32, -1.62, pb), 0.0],
          p1: [lerp(-0.14, -0.10, pb), lerp(-0.56, -0.68, pb), 0.10],
          p2: [lerp(0.10, 0.08, pb), lerp(0.16, 0.26, pb), -0.08],
          p3: [0.0, lerp(0.74, 1.02, pb), 0.02],
          rBase: 0.056,
          rTip: 0.033,
          startGrowth: 0.0,
          endGrowth: 0.42,
          stepsT: 56,
          stepsA: 12,
        },
        {
          // Tallo izquierdo
          p0: [-0.04, lerp(-0.58, -0.68, pb), 0.03],
          p1: [lerp(-0.34, -0.24, pb), lerp(-0.24, -0.22, pb), 0.14],
          p2: [lerp(-0.68, -0.46, pb), lerp(0.04, 0.14, pb), 0.20],
          p3: [lerp(-0.84, -0.56, pb), lerp(0.24, 0.36, pb), 0.16],
          rBase: 0.041,
          rTip: 0.027,
          startGrowth: 0.10,
          endGrowth: 0.46,
          stepsT: 44,
          stepsA: 10,
        },
        {
          // Tallo derecho
          p0: [0.04, lerp(-0.46, -0.78, pb), -0.02],
          p1: [lerp(0.36, 0.25, pb), lerp(-0.14, -0.34, pb), -0.10],
          p2: [lerp(0.70, 0.47, pb), lerp(0.08, -0.04, pb), -0.18],
          p3: [lerp(0.86, 0.58, pb), lerp(0.28, 0.16, pb), -0.14],
          rBase: 0.041,
          rTip: 0.027,
          startGrowth: 0.14,
          endGrowth: 0.48,
          stepsT: 44,
          stepsA: 10,
        },
      ];

      this._stemRings = this.stems.map((s) => this._buildStemRings(s));

      // Hojas detalladas distribuidas orgánicamente (más ricas en vertical para equilibrar el tallo largo)
      this.leaves = [
        { stemIdx: 0, tAttach: 0.22, yaw: 0.45,  pitch: 0.98, len: 0.54, width: 0.25, start: 0.18, end: 0.45, phase: 0.2 },
        { stemIdx: 0, tAttach: 0.38, yaw: 3.45,  pitch: 0.94, len: 0.52, width: 0.24, start: 0.23, end: 0.49, phase: 1.4 },
        { stemIdx: 0, tAttach: 0.58, yaw: 1.75,  pitch: 0.88, len: 0.46, width: 0.21, start: 0.28, end: 0.53, phase: 2.6 },
        { stemIdx: 0, tAttach: 0.76, yaw: 4.85,  pitch: 0.82, len: 0.38, width: 0.18, start: 0.33, end: 0.57, phase: 3.5 },
        { stemIdx: 1, tAttach: 0.45, yaw: 2.75,  pitch: 0.94, len: 0.44, width: 0.20, start: 0.29, end: 0.54, phase: 0.9 },
        { stemIdx: 1, tAttach: 0.74, yaw: 4.20,  pitch: 0.84, len: 0.37, width: 0.17, start: 0.34, end: 0.58, phase: 2.1 },
        { stemIdx: 2, tAttach: 0.44, yaw: -0.35, pitch: 0.94, len: 0.44, width: 0.20, start: 0.31, end: 0.56, phase: 1.7 },
        { stemIdx: 2, tAttach: 0.74, yaw: 0.95,  pitch: 0.84, len: 0.37, width: 0.17, start: 0.36, end: 0.60, phase: 3.0 },
      ];
      this._leafPatches = this.leaves.map((lf) => this._buildLeafGrid(lf, 18, 11));
    }

    _buildStemRings(stem) {
      const rings = [];
      const center = [0, 0, 0];
      const tan = [0, 1, 0];
      const right = [1, 0, 0];
      const fwd = [0, 0, 1];

      for (let i = 0; i <= stem.stepsT; i++) {
        const t = i / stem.stepsT;
        cubicBezier(stem.p0, stem.p1, stem.p2, stem.p3, t, center);
        cubicBezierTangent(stem.p0, stem.p1, stem.p2, stem.p3, t, tan);
        buildOrthonormalFrame(tan, right, fwd);

        // Ligero engrosamiento en el receptáculo superior (t -> 1)
        const calyxFlare = t > 0.90 ? Math.pow((t - 0.90) / 0.10, 1.5) * 0.022 : 0;
        const r = stem.rBase + (stem.rTip - stem.rBase) * t + calyxFlare;
        const ringPts = new Float32Array(stem.stepsA * 6);
        for (let j = 0; j < stem.stepsA; j++) {
          const ang = (j / stem.stepsA) * Math.PI * 2;
          const ca = Math.cos(ang);
          const sa = Math.sin(ang);
          const nx = right[0] * ca + fwd[0] * sa;
          const ny = right[1] * ca + fwd[1] * sa;
          const nz = right[2] * ca + fwd[2] * sa;
          const base = j * 6;
          ringPts[base] = center[0] + r * nx;
          ringPts[base + 1] = center[1] + r * ny;
          ringPts[base + 2] = center[2] + r * nz;
          ringPts[base + 3] = nx;
          ringPts[base + 4] = ny;
          ringPts[base + 5] = nz;
        }
        rings.push({
          t,
          center: [center[0], center[1], center[2]],
          tan: [tan[0], tan[1], tan[2]],
          data: ringPts,
        });
      }
      return rings;
    }

    _buildLeafGrid(lf, nu, nv) {
      const stem = this.stems[lf.stemIdx];
      const anchor = [0, 0, 0];
      const stemTan = [0, 1, 0];
      const rVec = [1, 0, 0];
      const fVec = [0, 0, 1];
      cubicBezier(stem.p0, stem.p1, stem.p2, stem.p3, lf.tAttach, anchor);
      cubicBezierTangent(stem.p0, stem.p1, stem.p2, stem.p3, lf.tAttach, stemTan);
      buildOrthonormalFrame(stemTan, rVec, fVec);

      const cy = Math.cos(lf.yaw);
      const sy = Math.sin(lf.yaw);
      const radX = rVec[0] * cy + fVec[0] * sy;
      const radY = rVec[1] * cy + fVec[1] * sy;
      const radZ = rVec[2] * cy + fVec[2] * sy;

      const sp = Math.sin(lf.pitch);
      const cp = Math.cos(lf.pitch);
      let dirX = radX * sp + stemTan[0] * cp;
      let dirY = radY * sp + stemTan[1] * cp;
      let dirZ = radZ * sp + stemTan[2] * cp;
      const dLen = Math.hypot(dirX, dirY, dirZ) || 1e-6;
      dirX /= dLen; dirY /= dLen; dirZ /= dLen;

      let latX = -rVec[0] * sy + fVec[0] * cy;
      let latY = -rVec[1] * sy + fVec[1] * cy;
      let latZ = -rVec[2] * sy + fVec[2] * cy;
      const lLen = Math.hypot(latX, latY, latZ) || 1e-6;
      latX /= lLen; latY /= lLen; latZ /= lLen;

      let upX = latY * dirZ - latZ * dirY;
      let upY = latZ * dirX - latX * dirZ;
      let upZ = latX * dirY - latY * dirX;
      const uLen = Math.hypot(upX, upY, upZ) || 1e-6;
      upX /= uLen; upY /= uLen; upZ /= uLen;

      // 7 floats por vértice: px, py, pz, nx, ny, nz, veinBoost
      const pts = new Float32Array(nu * nv * 7);
      const evalLeaf = (u, v) => {
        const w = lf.width * Math.pow(Math.sin(Math.PI * Math.pow(u, 0.82)), 0.72) * (1 - 0.18 * u);
        const arch = -0.17 * lf.len * (u * u);
        const fold = 0.042 * Math.abs(v) * Math.sin(Math.PI * u);
        const wave = 0.014 * Math.sin(u * Math.PI * 3.0) * v * v;
        const along = lf.len * u;
        const across = w * v;
        return [
          dirX * along + latX * across + upX * (arch + fold + wave),
          dirY * along + latY * across + upY * (arch + fold + wave),
          dirZ * along + latZ * across + upZ * (arch + fold + wave),
        ];
      };

      const eps = 0.015;
      let idx = 0;
      for (let i = 0; i < nu; i++) {
        const u = i / (nu - 1);
        for (let j = 0; j < nv; j++) {
          const v = -1 + (2 * j) / (nv - 1);
          const p = evalLeaf(u, v);
          const pu = evalLeaf(Math.min(1, u + eps), v);
          const pu0 = evalLeaf(Math.max(0, u - eps), v);
          const pv = evalLeaf(u, Math.min(1, v + eps));
          const pv0 = evalLeaf(u, Math.max(-1, v - eps));

          const tux = pu[0] - pu0[0], tuy = pu[1] - pu0[1], tuz = pu[2] - pu0[2];
          const tvx = pv[0] - pv0[0], tvy = pv[1] - pv0[1], tvz = pv[2] - pv0[2];

          let nx = tvy * tuz - tvz * tuy;
          let ny = tvz * tux - tvx * tuz;
          let nz = tvx * tuy - tvy * tux;
          const nLen = Math.hypot(nx, ny, nz) || 1e-6;
          nx /= nLen; ny /= nLen; nz /= nLen;

          // Nervadura central + bordes sutiles manteniendo contraste frente a los pétalos dorados
          const midrib = Math.exp(-v * v * 28.0) * (1 - u * 0.45) * 0.10;
          const edgeGlow = Math.pow(Math.abs(v), 3.0) * 0.05;

          pts[idx++] = p[0];
          pts[idx++] = p[1];
          pts[idx++] = p[2];
          pts[idx++] = nx;
          pts[idx++] = ny;
          pts[idx++] = nz;
          pts[idx++] = midrib + edgeGlow - 0.08;
        }
      }

      return {
        anchor,
        tAttach: lf.tAttach,
        start: lf.start,
        end: lf.end,
        phase: lf.phase,
        count: nu * nv,
        data: pts,
      };
    }

    _initPetalParamGrid(nu, nv) {
      const grid = new Float32Array(nu * nv * 5); // u, v, widthFactor, cupFactor, ridgeBoost
      let idx = 0;
      for (let i = 0; i < nu; i++) {
        const u = i / (nu - 1);
        // Contorno de pétalo elegante tipo rosa/loto dorado con punta suavemente acuminada
        const wFactor = Math.pow(Math.sin(Math.PI * Math.pow(u, 0.68)), 0.78) * (1 - 0.12 * u * u);
        const curlOut = Math.pow(u, 2.4);
        for (let j = 0; j < nv; j++) {
          const v = -1 + (2 * j) / (nv - 1);
          const cupFactor = (1.0 - v * v) * (0.38 + 0.62 * Math.sin(Math.PI * u)) + 0.34 * curlOut;
          // Realce sutil en los bordes del pétalo y vena central para distinguir capas superpuestas
          const rimHighlight = Math.pow(Math.abs(v), 2.8) * 0.11 + Math.exp(-v * v * 24) * 0.05;
          grid[idx++] = u;
          grid[idx++] = v;
          grid[idx++] = wFactor;
          grid[idx++] = cupFactor;
          grid[idx++] = rimHighlight;
        }
      }
      return grid;
    }

    _initSepalParamGrid(nu, nv) {
      const grid = new Float32Array(nu * nv * 4); // u, v, widthFactor, curlFactor
      let idx = 0;
      for (let i = 0; i < nu; i++) {
        const u = i / (nu - 1);
        const wFactor = Math.sin(Math.PI * Math.pow(u, 0.55)) * (1 - u * 0.55);
        const curl = -0.26 * Math.pow(u, 1.9);
        for (let j = 0; j < nv; j++) {
          const v = -1 + (2 * j) / (nv - 1);
          grid[idx++] = u;
          grid[idx++] = v;
          grid[idx++] = wFactor;
          grid[idx++] = (1 - v * v) * 0.25 + curl;
        }
      }
      return grid;
    }

    _initParticles(count) {
      const arr = [];
      const glyphs = ["*", "+", ".", "'"];
      for (let i = 0; i < count; i++) {
        const h1 = (i * 0.61803398875) % 1;
        const h2 = (i * 0.38196601125 + 0.17) % 1;
        const h3 = (i * 0.7548776662) % 1;
        const h4 = (i * 0.4655712318 + 0.31) % 1;
        arr.push({
          radius: 0.28 + h1 * 1.15,
          angle0: h2 * Math.PI * 2,
          y0: -1.45 + h3 * 2.95,
          angSpeed: (i % 2 === 0 ? 1 : -1) * (0.14 + h1 * 0.30),
          riseSpeed: 0.07 + h2 * 0.15,
          phase: h4 * Math.PI * 2,
          glyph: glyphs[i % 7 === 0 ? 0 : i % 4 === 0 ? 1 : i % 2 === 0 ? 2 : 3],
        });
      }
      return arr;
    }

    ensureGrid(cols, rows) {
      if (cols === this.cols && rows === this.rows) return;
      this.cols = cols;
      this.rows = rows;
      const total = cols * rows;
      this.zBuffer = new Float32Array(total);
      this.lumBuffer = new Float32Array(total);
      this.kindBuffer = new Uint8Array(total);
      this.charIdxBuffer = new Uint8Array(total);
    }

    _splatPoint(wx, wy, wz, nx, ny, nz, kind, lumBias, overrideCharIdx) {
      const px = this._r0 * wx + this._r1 * wy + this._r2 * wz;
      const py = this._r3 * wx + this._r4 * wy + this._r5 * wz;
      const pz = this._r6 * wx + this._r7 * wy + this._r8 * wz;

      const zDist = this.cameraDist - pz;
      if (zDist <= 0.45) return;

      const ooz = 1.0 / zDist;
      const cols = this._cols;
      const col = Math.round(this._cx + this._kX * px * ooz);
      const row = Math.round(this._cy - this._kY * py * ooz);
      if (col < 0 || col >= cols || row < 0 || row >= this._rows) return;

      const cell = row * cols + col;
      if (ooz <= this.zBuffer[cell]) return;

      let rnx = this._r0 * nx + this._r1 * ny + this._r2 * nz;
      let rny = this._r3 * nx + this._r4 * ny + this._r5 * nz;
      let rnz = this._r6 * nx + this._r7 * ny + this._r8 * nz;

      if ((kind === KIND_PETAL || kind === KIND_STEM) && rnz < 0) {
        rnx = -rnx;
        rny = -rny;
        rnz = -rnz;
      }

      const diff = Math.max(0, rnx * this._lx + rny * this._ly + rnz * this._lz);
      const fillDiff = Math.max(0, rnx * this._fx + rny * this._fy + rnz * this._fz) * 0.14;
      const specDot = Math.max(0, rnx * this._hx + rny * this._hy + rnz * this._hz);
      const s2 = specDot * specDot;
      const s4 = s2 * s2;
      const s8 = s4 * s4;
      const spec = s8 * s8 * 0.42;
      const rimBase = 1 - Math.abs(rnz);
      const rim = rimBase * rimBase * 0.18;
      const kindBase = kind === KIND_STEM ? -0.05 : 0.0;

      const lum = clamp(0.10 + 0.48 * diff + fillDiff + spec + rim + kindBase + lumBias, 0.08, 1.0);

      this.zBuffer[cell] = ooz;
      this.lumBuffer[cell] = lum;
      this.kindBuffer[cell] = kind;

      if (overrideCharIdx >= 0) {
        this.charIdxBuffer[cell] = overrideCharIdx;
      } else {
        const idx = clamp(Math.round(1 + lum * (RAMP_LEN - 2)), 1, RAMP_LEN - 1);
        this.charIdxBuffer[cell] = idx;
      }
    }

    render(timeSec, growth, camRotX, camRotY, cols, rows, charAspect) {
      this.ensureGrid(cols, rows);
      this.zBuffer.fill(0);
      this.kindBuffer.fill(KIND_EMPTY);
      this.lumBuffer.fill(0);

      // Adaptar composición según aspecto del viewport (portrait móvil vs escritorio)
      const viewAspect = (cols * charAspect) / Math.max(1, rows);
      const portraitBlend = clamp((0.92 - viewAspect) / 0.48, 0, 1);
      if (Math.abs(portraitBlend - this._portraitBlend) > 0.06) {
        this._rebuildBouquetLayout(portraitBlend);
      }

      // Matriz de rotación combinada Ry(camRotY) seguida de Rx(camRotX)
      const cxA = Math.cos(camRotX), sxA = Math.sin(camRotX);
      const cyA = Math.cos(camRotY), syA = Math.sin(camRotY);
      const r0 = cyA,        r1 = 0,   r2 = syA;
      const r3 = sxA * syA,  r4 = cxA, r5 = -sxA * cyA;
      const r6 = -cxA * syA, r7 = sxA, r8 = cxA * cyA;

      // Proyección adaptativa: llena ancho y alto en móvil vertical sin recortes
      const fitX = cols * charAspect * lerp(1.26, 1.88, portraitBlend);
      const fitY = rows * lerp(1.16, 1.24, portraitBlend);
      const fovScale = Math.min(fitX, fitY);
      const kX = fovScale / charAspect;
      const kY = fovScale;
      const cx = cols * 0.5;
      const cy = rows * lerp(0.55, 0.525, portraitBlend);

      this._r0 = r0; this._r1 = r1; this._r2 = r2;
      this._r3 = r3; this._r4 = r4; this._r5 = r5;
      this._r6 = r6; this._r7 = r7; this._r8 = r8;
      this._kX = kX; this._kY = kY;
      this._cx = cx; this._cy = cy;
      this._cols = cols; this._rows = rows;

      // Brisa orgánica bidimensional con armónicos suaves
      const breezeX = Math.sin(timeSec * 1.15) * 0.036 + Math.sin(timeSec * 2.35) * 0.010;
      const breezeZ = Math.cos(timeSec * 0.88) * 0.024;

      // 1. Tallos Bézier creciendo desde abajo con ligero serpenteo vivo en la punta
      for (let sIdx = 0; sIdx < this._stemRings.length; sIdx++) {
        const stem = this.stems[sIdx];
        const stemProg = smootherstep(stem.startGrowth, stem.endGrowth, growth);
        if (stemProg <= 0.005) continue;

        const rings = this._stemRings[sIdx];
        const maxRing = Math.floor(stemProg * (rings.length - 1));
        const uncurl = (1 - stemProg) * 0.06;

        for (let rIdx = 0; rIdx <= maxRing; rIdx++) {
          const ring = rings[rIdx];
          const tNorm = ring.t;
          const swayFactor = tNorm * tNorm;
          const swayX = breezeX * swayFactor + Math.sin(tNorm * 6.0 - timeSec * 2.4) * uncurl * tNorm;
          const swayZ = breezeZ * swayFactor;
          const data = ring.data;

          for (let j = 0; j < data.length; j += 6) {
            this._splatPoint(
              data[j] + swayX,
              data[j + 1],
              data[j + 2] + swayZ,
              data[j + 3],
              data[j + 4],
              data[j + 5],
              KIND_STEM,
              0.0,
              -1
            );
          }
        }
      }

      // 2. Hojas laterales desplegándose con nervadura brillante y aleteo de brisa
      for (let lIdx = 0; lIdx < this._leafPatches.length; lIdx++) {
        const leaf = this._leafPatches[lIdx];
        const leafProg = easeOutBackSoft(smoothstep(leaf.start, leaf.end, growth));
        if (leafProg <= 0.01) continue;

        const scale = 0.14 + 0.86 * leafProg;
        const swayFactor = leaf.tAttach * leaf.tAttach;
        const flutter = Math.sin(timeSec * 1.9 + leaf.phase) * 0.016 * leafProg;
        const ax = leaf.anchor[0] + breezeX * swayFactor;
        const ay = leaf.anchor[1] + flutter;
        const az = leaf.anchor[2] + breezeZ * swayFactor;
        const data = leaf.data;

        for (let i = 0; i < data.length; i += 7) {
          this._splatPoint(
            ax + data[i] * scale,
            ay + data[i + 1] * scale + (1 - leafProg) * 0.08 * (data[i] * data[i] + data[i + 2] * data[i + 2]),
            az + data[i + 2] * scale,
            data[i + 3],
            data[i + 4],
            data[i + 5],
            KIND_STEM,
            data[i + 6],
            -1
          );
        }
      }

      // 3. Flores doradas 3D: sépalos, pistilo, estambres y 4 capas de pétalos
      const pGrid = this._petalGrid;
      const totalPetalVerts = this.petalU * this.petalV;
      const sGrid = this._sepalGrid;
      const totalSepalVerts = this.sepalU * this.sepalV;

      for (let fIdx = 0; fIdx < this.flowers.length; fIdx++) {
        const fl = this.flowers[fIdx];
        const stem = this.stems[fl.stemIdx];
        const stemProg = smootherstep(stem.startGrowth, stem.endGrowth, growth);
        if (stemProg < 0.86) continue;

        const bloomIntro = smoothstep(fl.baseStart, fl.baseStart + 0.14, growth);
        if (bloomIntro <= 0.01) continue;

        const tipRings = this._stemRings[fl.stemIdx];
        const tip = tipRings[tipRings.length - 1].center;
        const fPhase = fIdx * 1.7;
        const fx = tip[0] + breezeX + Math.sin(timeSec * 1.45 + fPhase) * 0.012;
        const fy = tip[1] + Math.cos(timeSec * 1.15 + fPhase) * 0.008;
        const fz = tip[2] + breezeZ + Math.cos(timeSec * 1.35 + fPhase) * 0.012;

        const fSpin = timeSec * fl.spinSpeed;
        const ctxX = Math.cos(fl.tiltX), stxX = Math.sin(fl.tiltX);
        const ctzZ = Math.cos(fl.tiltZ), stzZ = Math.sin(fl.tiltZ);
        const breath = Math.sin(timeSec * 0.95 + fPhase) * 0.042 * smoothstep(0.88, 1.0, growth);

        // 3a. Sépalos verdes-dorados bajo el cáliz de la flor
        const sepalOpen = smoothstep(fl.baseStart - 0.06, fl.baseStart + 0.22, growth);
        if (sepalOpen > 0.02) {
          const sepTilt = lerp(0.18, 1.42, sepalOpen);
          const csT = Math.cos(sepTilt), ssT = Math.sin(sepTilt);
          const sepScale = fl.scale * (0.35 + 0.65 * sepalOpen);
          for (let sp = 0; sp < fl.sepalCount; sp++) {
            const az = (sp / fl.sepalCount) * Math.PI * 2 + fSpin * 0.5 + 0.3;
            const cA = Math.cos(az), sA = Math.sin(az);
            const dX = ssT * cA, dY = csT, dZ = ssT * sA;
            const lX = -sA, lZ = cA;
            const iX = dY * lZ, iY = dZ * lX - dX * lZ, iZ = -dY * lX;
            const snx1 = iX * ctzZ - iY * stzZ;
            const sny1 = iX * stzZ + iY * ctzZ;
            const swnx = snx1;
            const swny = sny1 * ctxX - iZ * stxX;
            const swnz = sny1 * stxX + iZ * ctxX;

            for (let vIdx = 0; vIdx < totalSepalVerts; vIdx++) {
              const gOff = vIdx * 4;
              const u = sGrid[gOff];
              const v = sGrid[gOff + 1];
              const wF = sGrid[gOff + 2];
              const cF = sGrid[gOff + 3];

              const along = 0.24 * sepScale * u;
              const across = 0.095 * sepScale * wF * v;
              const cup = 0.06 * sepScale * cF;

              const px0 = 0.032 * fl.scale * cA + dX * along + lX * across + iX * cup;
              const py0 = -0.025 * fl.scale + dY * along + iY * cup;
              const pz0 = 0.032 * fl.scale * sA + dZ * along + lZ * across + iZ * cup;

              const px1 = px0 * ctzZ - py0 * stzZ;
              const py1 = px0 * stzZ + py0 * ctzZ;
              const wx = fx + px1;
              const wy = fy + (py1 * ctxX - pz0 * stxX);
              const wz = fz + (py1 * stxX + pz0 * ctxX);

              this._splatPoint(
                wx, wy, wz,
                swnx, swny, swnz,
                KIND_STEM, 0.08 + u * 0.10,
                -1
              );
            }
          }
        }

        // 3b. Corazón luminoso de la flor (receptáculo áureo + corona de estambres)
        for (let cStep = 0; cStep < 42; cStep++) {
          const a = cStep * 2.3999632 + fSpin;
          const rC = 0.085 * fl.scale * Math.sqrt(cStep / 42) * bloomIntro;
          const px0 = rC * Math.cos(a);
          const pz0 = rC * Math.sin(a);
          const py0 = (0.072 - 0.028 * (cStep / 42)) * fl.scale;

          const px1 = px0 * ctzZ - py0 * stzZ;
          const py1 = px0 * stzZ + py0 * ctzZ;
          const wx = fx + px1;
          const wy = fy + (py1 * ctxX - pz0 * stxX);
          const wz = fz + (py1 * stxX + pz0 * ctxX);

          this._splatPoint(
            wx, wy, wz,
            0, 1, 0,
            KIND_CENTER, 0.32,
            cStep % 3 === 0 ? RAMP_LEN - 2 : RAMP_LEN - 3
          );
        }

        // Estambres dorados radiantes con anteras brillantes
        const stamenReveal = smoothstep(fl.baseStart + 0.10, fl.baseStart + 0.32, growth);
        if (stamenReveal > 0.02) {
          const stamenCount = 14;
          for (let st = 0; st < stamenCount; st++) {
            const ang = (st / stamenCount) * Math.PI * 2 + fSpin * 1.15;
            const cA = Math.cos(ang), sA = Math.sin(ang);
            const swaySt = 0.012 * Math.sin(timeSec * 2.8 + st * 0.9);
            for (let seg = 1; seg <= 4; seg++) {
              const tSeg = (seg / 4) * stamenReveal;
              const rad = (0.032 + 0.085 * tSeg + swaySt * tSeg) * fl.scale;
              const ht = (0.04 + 0.145 * Math.sin(tSeg * 1.35)) * fl.scale;
              const px0 = rad * cA;
              const py0 = ht;
              const pz0 = rad * sA;

              const px1 = px0 * ctzZ - py0 * stzZ;
              const py1 = px0 * stzZ + py0 * ctzZ;
              const wx = fx + px1;
              const wy = fy + (py1 * ctxX - pz0 * stxX);
              const wz = fz + (py1 * stxX + pz0 * ctxX);

              const isTip = seg === 4;
              this._splatPoint(
                wx, wy, wz,
                cA * 0.5, 0.85, sA * 0.5,
                KIND_CENTER, isTip ? 0.55 : 0.25,
                isTip ? 9 : 4
              );
            }
          }
        }

        // 3c. Capas de pétalos dorados desplegándose en espiral orgánica
        for (let lIdx = 0; lIdx < fl.layers.length; lIdx++) {
          const layer = fl.layers[lIdx];
          const rawOpen = smoothstep(layer.openStart, layer.openEnd, growth);
          if (rawOpen <= 0.01) continue;

          const layerOpen = easeOutBackSoft(rawOpen);
          const pScale = fl.scale * (0.24 + 0.76 * smoothstep(layer.openStart, layer.openStart + 0.18, growth));

          for (let p = 0; p < layer.count; p++) {
            // Sutil desfase orgánico entre pétalos de la misma capa
            const petalLag = Math.sin(p * 1.7 + lIdx) * 0.025;
            const localOpen = clamp(layerOpen + petalLag * (1 - rawOpen), 0, 1.06);
            const tilt = layer.tiltMin + (layer.tiltMax - layer.tiltMin) * localOpen + breath * (0.4 + lIdx * 0.28);
            const cTilt = Math.cos(tilt);
            const sTilt = Math.sin(tilt);

            const azim = layer.phase + (p / layer.count) * Math.PI * 2 + fSpin;
            const cAz = Math.cos(azim);
            const sAz = Math.sin(azim);

            const dirX = sTilt * cAz;
            const dirY = cTilt;
            const dirZ = sTilt * sAz;

            const latX = -sAz;
            const latZ = cAz;

            const inX = dirY * latZ;
            const inY = dirZ * latX - dirX * latZ;
            const inZ = -dirY * latX;

            const baseR = layer.radiusOff * fl.scale * bloomIntro;
            const ox0 = baseR * cAz;
            const oy0 = layer.yOff * fl.scale;
            const oz0 = baseR * sAz;

            // Rotar la base del pétalo (dir, lat, in, offset) una sola vez por pétalo
            const d1x = dirX * ctzZ - dirY * stzZ;
            const d1y = dirX * stzZ + dirY * ctzZ;
            const dirWX = d1x;
            const dirWY = d1y * ctxX - dirZ * stxX;
            const dirWZ = d1y * stxX + dirZ * ctxX;

            const l1x = latX * ctzZ;
            const l1y = latX * stzZ;
            const latWX = l1x;
            const latWY = l1y * ctxX - latZ * stxX;
            const latWZ = l1y * stxX + latZ * ctxX;

            const i1x = inX * ctzZ - inY * stzZ;
            const i1y = inX * stzZ + inY * ctzZ;
            const inWX = i1x;
            const inWY = i1y * ctxX - inZ * stxX;
            const inWZ = i1y * stxX + inZ * ctxX;

            const o1x = ox0 * ctzZ - oy0 * stzZ;
            const o1y = ox0 * stzZ + oy0 * ctzZ;
            const baseWX = fx + o1x;
            const baseWY = fy + (o1y * ctxX - oz0 * stxX);
            const baseWZ = fz + (o1y * stxX + oz0 * ctxX);

            const lenScaled = layer.len * pScale;
            const widthScaled = layer.width * pScale * 0.5;
            const cupScaled = layer.cup * pScale;
            const layerBoost = lIdx === 0 ? -0.09 : (lIdx - 1) * 0.025;

            for (let vIdx = 0; vIdx < totalPetalVerts; vIdx++) {
              const gOff = vIdx * 5;
              const u = pGrid[gOff];
              const v = pGrid[gOff + 1];
              const wFac = pGrid[gOff + 2];
              const cFac = pGrid[gOff + 3];
              const ridgeBoost = pGrid[gOff + 4];

              const along = lenScaled * u;
              const across = widthScaled * wFac * v;
              const cup = cupScaled * cFac;

              const wx = baseWX + dirWX * along + latWX * across + inWX * cup;
              const wy = baseWY + dirWY * along + latWY * across + inWY * cup;
              const wz = baseWZ + dirWZ * along + latWZ * across + inWZ * cup;

              const u2 = u * u * 0.34;
              const v46 = v * 0.46;
              let wnx = inWX + latWX * v46 - dirWX * u2;
              let wny = inWY + latWY * v46 - dirWY * u2;
              let wnz = inWZ + latWZ * v46 - dirWZ * u2;
              const invLen = 1.0 / (Math.sqrt(wnx * wnx + wny * wny + wnz * wnz) || 1e-6);
              wnx *= invLen; wny *= invLen; wnz *= invLen;

              const tipBoost = u * 0.14 + ridgeBoost * 0.65 + layerBoost;

              this._splatPoint(
                wx, wy, wz,
                wnx, wny, wnz,
                KIND_PETAL, tipBoost,
                -1
              );
            }
          }
        }
      }

      // 4. Partículas doradas ascendentes (polen y chispas áureas con fade suave)
      const partReveal = smoothstep(0.04, 0.42, growth);
      if (partReveal > 0.01) {
        const visibleCount = Math.floor(this.particleCount * partReveal);
        const ySpan = 3.1;
        const yHalf = ySpan * 0.5;
        for (let i = 0; i < visibleCount; i++) {
          const pt = this.particles[i];
          const ang = pt.angle0 + timeSec * pt.angSpeed;
          const yRaw = (((pt.y0 + timeSec * pt.riseSpeed + yHalf) % ySpan) + ySpan) % ySpan - yHalf;
          const yEdgeFade = smoothstep(-yHalf, -yHalf + 0.45, yRaw) * (1 - smoothstep(yHalf - 0.45, yHalf, yRaw));
          const r = pt.radius * lerp(1.0, 0.78, portraitBlend) + 0.08 * Math.sin(timeSec * 1.3 + pt.phase);
          const wx = r * Math.cos(ang);
          const wz = r * Math.sin(ang);
          const wy = yRaw + 0.08 * Math.cos(timeSec * 1.7 + pt.phase);

          const twinkle = (0.35 + 0.65 * (0.5 + 0.5 * Math.sin(timeSec * 3.2 + pt.phase))) * yEdgeFade;
          if (twinkle <= 0.05) continue;

          const gIdx = ASCII_RAMP.indexOf(pt.glyph);

          const px = r0 * wx + r1 * wy + r2 * wz;
          const py = r3 * wx + r4 * wy + r5 * wz;
          const pz = r6 * wx + r7 * wy + r8 * wz;
          const zDist = this.cameraDist - pz;
          if (zDist <= 0.45) continue;

          const ooz = 1.0 / zDist;
          const col = Math.round(cx + kX * px * ooz);
          const row = Math.round(cy - kY * py * ooz);
          if (col < 0 || col >= cols || row < 0 || row >= rows) continue;

          const cell = row * cols + col;
          if (ooz <= this.zBuffer[cell]) continue;

          this.zBuffer[cell] = ooz;
          this.lumBuffer[cell] = twinkle;
          this.kindBuffer[cell] = KIND_PARTICLE;
          this.charIdxBuffer[cell] = gIdx >= 0 ? gIdx : 1;
        }
      }
    }
  }

  global.ASCII_RAMP = ASCII_RAMP;
  global.KIND_EMPTY = KIND_EMPTY;
  global.KIND_STEM = KIND_STEM;
  global.KIND_PETAL = KIND_PETAL;
  global.KIND_PARTICLE = KIND_PARTICLE;
  global.KIND_CENTER = KIND_CENTER;
  global.FlowerMathEngine = FlowerMathEngine;
})(window);
