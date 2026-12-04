/**
 * flower_math.js
 * Motor matemático 3D procedural para ramo de flores ASCII (tallos Bézier,
 * hojas laterales, pétalos en espiral con apertura progresiva, partículas,
 * matrices de rotación X/Y, iluminación direccional y Z-buffer real).
 */

(function (global) {
  "use strict";

  const ASCII_RAMP = " .:-=+*#%@";
  const RAMP_LEN = ASCII_RAMP.length;

  // Tipos de elemento en el Z-buffer
  const KIND_EMPTY = 0;
  const KIND_STEM = 1;
  const KIND_PETAL = 2;
  const KIND_PARTICLE = 3;

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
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
    // Escoge vector auxiliar no colineal con tangent
    const ax = Math.abs(tangent[0]) < 0.85 ? 1 : 0;
    const ay = 0;
    const az = ax === 1 ? 0 : 1;
    // outRight = normalize(tangent x aux)
    let rx = tangent[1] * az - tangent[2] * ay;
    let ry = tangent[2] * ax - tangent[0] * az;
    let rz = tangent[0] * ay - tangent[1] * ax;
    const rLen = Math.hypot(rx, ry, rz) || 1e-6;
    rx /= rLen;
    ry /= rLen;
    rz /= rLen;
    outRight[0] = rx;
    outRight[1] = ry;
    outRight[2] = rz;
    // outFwd = tangent x outRight
    outFwd[0] = tangent[1] * rz - tangent[2] * ry;
    outFwd[1] = tangent[2] * rx - tangent[0] * rz;
    outFwd[2] = tangent[0] * ry - tangent[1] * rx;
  }

  class FlowerMathEngine {
    constructor() {
      // Luz direccional (espacio de cámara: +X derecha, +Y arriba, +Z hacia el espectador)
      const lx = 0.48, ly = 0.62, lz = 0.72;
      const lLen = Math.hypot(lx, ly, lz);
      this.lightDir = [lx / lLen, ly / lLen, lz / lLen];

      // Vector medio para brillo especular Blinn-Phong
      const hx = this.lightDir[0];
      const hy = this.lightDir[1];
      const hz = this.lightDir[2] + 1.0;
      const hLen = Math.hypot(hx, hy, hz);
      this.halfDir = [hx / hLen, hy / hLen, hz / hLen];

      this.cameraDist = 4.25;

      // Definición de los 3 tallos Bézier del ramo (central alto + 2 laterales separados)
      this.stems = [
        {
          // Tallo principal central
          p0: [0.0, -1.32, 0.0],
          p1: [-0.14, -0.58, 0.10],
          p2: [0.10, 0.14, -0.08],
          p3: [0.0, 0.72, 0.02],
          rBase: 0.052,
          rTip: 0.032,
          startGrowth: 0.0,
          endGrowth: 0.42,
          stepsT: 48,
          stepsA: 12,
        },
        {
          // Tallo izquierdo separado
          p0: [-0.04, -0.56, 0.03],
          p1: [-0.34, -0.26, 0.14],
          p2: [-0.68, 0.02, 0.22],
          p3: [-0.84, 0.22, 0.18],
          rBase: 0.038,
          rTip: 0.026,
          startGrowth: 0.12,
          endGrowth: 0.46,
          stepsT: 38,
          stepsA: 10,
        },
        {
          // Tallo derecho separado
          p0: [0.04, -0.44, -0.02],
          p1: [0.36, -0.14, -0.10],
          p2: [0.70, 0.08, -0.18],
          p3: [0.86, 0.26, -0.14],
          rBase: 0.038,
          rTip: 0.026,
          startGrowth: 0.16,
          endGrowth: 0.48,
          stepsT: 38,
          stepsA: 10,
        },
      ];

      // Precalcular geometría base de tallos (posiciones y normales por anillo)
      this._stemRings = this.stems.map((s) => this._buildStemRings(s));

      // Definir hojas laterales anchas y orgánicas brotando sobre los tallos
      this.leaves = [
        { stemIdx: 0, tAttach: 0.30, yaw: 0.25, pitch: 0.92, len: 0.52, width: 0.24, start: 0.22, end: 0.48 },
        { stemIdx: 0, tAttach: 0.48, yaw: 3.35, pitch: 0.96, len: 0.48, width: 0.22, start: 0.26, end: 0.52 },
        { stemIdx: 0, tAttach: 0.68, yaw: 1.65, pitch: 0.85, len: 0.40, width: 0.19, start: 0.31, end: 0.56 },
        { stemIdx: 1, tAttach: 0.48, yaw: 2.75, pitch: 0.94, len: 0.42, width: 0.20, start: 0.30, end: 0.55 },
        { stemIdx: 1, tAttach: 0.74, yaw: 4.15, pitch: 0.84, len: 0.36, width: 0.17, start: 0.35, end: 0.58 },
        { stemIdx: 2, tAttach: 0.46, yaw: -0.35, pitch: 0.94, len: 0.42, width: 0.20, start: 0.33, end: 0.57 },
        { stemIdx: 2, tAttach: 0.74, yaw: 0.90, pitch: 0.84, len: 0.36, width: 0.17, start: 0.37, end: 0.60 },
      ];
      this._leafPatches = this.leaves.map((lf) => this._buildLeafGrid(lf, 16, 11));

      // Definir las 3 flores en las puntas de los tallos (tamaños balanceados sin solaparse)
      this.flowers = [
        {
          stemIdx: 0,
          tiltX: 0.14,
          tiltZ: 0.04,
          scale: 0.92,
          baseStart: 0.40,
          spinSpeed: 0.28,
          layers: [
            { count: 5, openStart: 0.40, openEnd: 0.72, tiltMin: 0.10, tiltMax: 0.42, len: 0.30, width: 0.19, cup: 0.10, radiusOff: 0.03, yOff: 0.02, phase: 0.0 },
            { count: 7, openStart: 0.50, openEnd: 0.86, tiltMin: 0.14, tiltMax: 0.74, len: 0.39, width: 0.24, cup: 0.12, radiusOff: 0.05, yOff: 0.01, phase: 0.45 },
            { count: 9, openStart: 0.62, openEnd: 1.00, tiltMin: 0.18, tiltMax: 1.08, len: 0.45, width: 0.27, cup: 0.11, radiusOff: 0.08, yOff: 0.00, phase: 0.92 },
          ],
        },
        {
          stemIdx: 1,
          tiltX: 0.22,
          tiltZ: 0.32,
          scale: 0.70,
          baseStart: 0.45,
          spinSpeed: -0.34,
          layers: [
            { count: 5, openStart: 0.45, openEnd: 0.76, tiltMin: 0.10, tiltMax: 0.42, len: 0.30, width: 0.19, cup: 0.10, radiusOff: 0.03, yOff: 0.02, phase: 0.2 },
            { count: 6, openStart: 0.56, openEnd: 0.90, tiltMin: 0.14, tiltMax: 0.76, len: 0.38, width: 0.23, cup: 0.11, radiusOff: 0.05, yOff: 0.01, phase: 0.75 },
            { count: 8, openStart: 0.68, openEnd: 1.00, tiltMin: 0.18, tiltMax: 1.08, len: 0.44, width: 0.26, cup: 0.10, radiusOff: 0.07, yOff: 0.00, phase: 1.25 },
          ],
        },
        {
          stemIdx: 2,
          tiltX: 0.20,
          tiltZ: -0.32,
          scale: 0.72,
          baseStart: 0.48,
          spinSpeed: 0.32,
          layers: [
            { count: 5, openStart: 0.48, openEnd: 0.78, tiltMin: 0.10, tiltMax: 0.42, len: 0.30, width: 0.19, cup: 0.10, radiusOff: 0.03, yOff: 0.02, phase: 0.5 },
            { count: 6, openStart: 0.58, openEnd: 0.92, tiltMin: 0.14, tiltMax: 0.76, len: 0.38, width: 0.23, cup: 0.11, radiusOff: 0.05, yOff: 0.01, phase: 1.05 },
            { count: 8, openStart: 0.70, openEnd: 1.00, tiltMin: 0.18, tiltMax: 1.08, len: 0.44, width: 0.26, cup: 0.10, radiusOff: 0.07, yOff: 0.00, phase: 1.55 },
          ],
        },
      ];

      // Precalcular rejilla paramétrica base (u, v) de pétalo para evaluación rápida
      this.petalU = 13;
      this.petalV = 9;
      this._petalGrid = this._initPetalParamGrid(this.petalU, this.petalV);

      // Partículas ASCII flotantes (luciérnagas / polen)
      this.particleCount = 68;
      this.particles = this._initParticles(this.particleCount);

      // Buffers del Z-buffer (se redimensionan solo cuando cambia cols/rows)
      this.cols = 0;
      this.rows = 0;
      this.zBuffer = new Float32Array(0);
      this.lumBuffer = new Float32Array(0);
      this.kindBuffer = new Uint8Array(0);
      this.charIdxBuffer = new Uint8Array(0);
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

        const r = stem.rBase + (stem.rTip - stem.rBase) * t;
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
        rings.push({ t, center: [center[0], center[1], center[2]], tan: [tan[0], tan[1], tan[2]], data: ringPts });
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

      // Dirección de crecimiento de la hoja en el plano radial + elevación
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

      // Eje lateral de la hoja
      let latX = -rVec[0] * sy + fVec[0] * cy;
      let latY = -rVec[1] * sy + fVec[1] * cy;
      let latZ = -rVec[2] * sy + fVec[2] * cy;
      const lLen = Math.hypot(latX, latY, latZ) || 1e-6;
      latX /= lLen; latY /= lLen; latZ /= lLen;

      // Normal hacia arriba de la hoja = lat x dir
      let upX = latY * dirZ - latZ * dirY;
      let upY = latZ * dirX - latX * dirZ;
      let upZ = latX * dirY - latY * dirX;
      const uLen = Math.hypot(upX, upY, upZ) || 1e-6;
      upX /= uLen; upY /= uLen; upZ /= uLen;

      // Almacenar desplazamientos locales respecto a `anchor` y normales en espacio mundo base
      const pts = new Float32Array(nu * nv * 6);
      const evalLeaf = (u, v) => {
        const w = lf.width * Math.pow(Math.sin(Math.PI * u), 0.75) * (1 - 0.25 * u);
        const arch = -0.14 * lf.len * (u * u);
        const fold = 0.035 * Math.abs(v) * Math.sin(Math.PI * u);
        const along = lf.len * u;
        const across = w * v;
        return [
          dirX * along + latX * across + upX * (arch + fold),
          dirY * along + latY * across + upY * (arch + fold),
          dirZ * along + latZ * across + upZ * (arch + fold),
        ];
      };

      const eps = 0.02;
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

          // Normal de la hoja (t_v x t_u apunta hacia up)
          let nx = tvy * tuz - tvz * tuy;
          let ny = tvz * tux - tvx * tuz;
          let nz = tvx * tuy - tvy * tux;
          const nLen = Math.hypot(nx, ny, nz) || 1e-6;
          nx /= nLen; ny /= nLen; nz /= nLen;

          pts[idx++] = p[0];
          pts[idx++] = p[1];
          pts[idx++] = p[2];
          pts[idx++] = nx;
          pts[idx++] = ny;
          pts[idx++] = nz;
        }
      }

      return { anchor, start: lf.start, end: lf.end, count: nu * nv, data: pts };
    }

    _initPetalParamGrid(nu, nv) {
      const grid = new Float32Array(nu * nv * 4); // u, v, widthFactor, cupFactor
      let idx = 0;
      for (let i = 0; i < nu; i++) {
        const u = i / (nu - 1);
        // Forma orgánica de pétalo de rosa/loto
        const wFactor = Math.pow(Math.sin(Math.PI * Math.pow(u, 0.72)), 0.82);
        const curlOut = Math.pow(u, 2.3);
        for (let j = 0; j < nv; j++) {
          const v = -1 + (2 * j) / (nv - 1);
          const cupFactor = 1.0 - v * v;
          grid[idx++] = u;
          grid[idx++] = v;
          grid[idx++] = wFactor;
          grid[idx++] = cupFactor * (0.35 + 0.65 * Math.sin(Math.PI * u)) + 0.30 * curlOut;
        }
      }
      return grid;
    }

    _initParticles(count) {
      const arr = [];
      for (let i = 0; i < count; i++) {
        // Distribución determinista tipo halton/golden-ratio para verse uniforme y orgánica
        const h1 = ((i * 0.61803398875) % 1);
        const h2 = ((i * 0.38196601125 + 0.17) % 1);
        const h3 = ((i * 0.7548776662) % 1);
        arr.push({
          radius: 0.45 + h1 * 1.15,
          angle0: h2 * Math.PI * 2,
          y0: -1.15 + h3 * 2.25,
          angSpeed: 0.18 + h1 * 0.34,
          riseSpeed: 0.08 + h2 * 0.16,
          phase: h3 * Math.PI * 2,
          glyph: i % 5 === 0 ? "*" : i % 3 === 0 ? "+" : ".",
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

    /**
     * Proyecta un punto 3D rotado al Z-buffer e ilumina según su normal.
     */
    _splatPoint(wx, wy, wz, nx, ny, nz, kind, lumBias, rMat, kX, kY, cx, cy, cols, rows, overrideCharIdx) {
      // Aplicar matriz de rotación 3x3 (espacio mundo -> espacio cámara)
      const px = rMat[0] * wx + rMat[1] * wy + rMat[2] * wz;
      const py = rMat[3] * wx + rMat[4] * wy + rMat[5] * wz;
      const pz = rMat[6] * wx + rMat[7] * wy + rMat[8] * wz;

      const zDist = this.cameraDist - pz;
      if (zDist <= 0.45) return;

      const ooz = 1.0 / zDist;
      const col = Math.round(cx + kX * px * ooz);
      const row = Math.round(cy - kY * py * ooz);
      if (col < 0 || col >= cols || row < 0 || row >= rows) return;

      const cell = row * cols + col;
      // Prueba real de Z-buffer: solo escribe si el punto actual está más cerca
      if (ooz <= this.zBuffer[cell]) return;

      // Rotar normal y asegurar orientación hacia cámara para superficies delgadas (pétalos/hojas)
      let rnx = rMat[0] * nx + rMat[1] * ny + rMat[2] * nz;
      let rny = rMat[3] * nx + rMat[4] * ny + rMat[5] * nz;
      let rnz = rMat[6] * nx + rMat[7] * ny + rMat[8] * nz;

      if (kind === KIND_PETAL && rnz < 0) {
        rnx = -rnx;
        rny = -rny;
        rnz = -rnz;
      }

      const l = this.lightDir;
      const h = this.halfDir;
      const diff = Math.max(0, rnx * l[0] + rny * l[1] + rnz * l[2]);
      const specDot = Math.max(0, rnx * h[0] + rny * h[1] + rnz * h[2]);
      const s2 = specDot * specDot;
      const s4 = s2 * s2;
      const s8 = s4 * s4;
      const spec = s8 * s8 * 0.48;
      const rimBase = 1 - Math.abs(rnz);
      const rim = rimBase * rimBase * 0.24;

      const lum = clamp(0.14 + 0.68 * diff + spec + rim + lumBias, 0.08, 1.0);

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

    /**
     * Renderiza un fotograma completo al Z-buffer interno.
     * @param {number} timeSec Tiempo continuo en segundos (para rotación y partículas).
     * @param {number} growth Progreso de crecimiento [0.0 .. 1.0].
     * @param {number} camRotX Ángulo de rotación X (parallax + base).
     * @param {number} camRotY Ángulo de rotación Y (giro continuo + parallax).
     * @param {number} cols Columnas de caracteres.
     * @param {number} rows Filas de caracteres.
     * @param {number} charAspect Relación ancho/alto de un carácter monoespaciado.
     */
    render(timeSec, growth, camRotX, camRotY, cols, rows, charAspect) {
      this.ensureGrid(cols, rows);
      this.zBuffer.fill(0);
      this.kindBuffer.fill(KIND_EMPTY);
      this.lumBuffer.fill(0);

      // Matriz de rotación combinada Ry(camRotY) seguida de Rx(camRotX)
      const cxA = Math.cos(camRotX), sxA = Math.sin(camRotX);
      const cyA = Math.cos(camRotY), syA = Math.sin(camRotY);
      const rMat = [
        cyA, 0, syA,
        sxA * syA, cxA, -sxA * cyA,
        -cxA * syA, sxA, cxA * cyA,
      ];

      // Escala de proyección adaptativa al viewport
      const fovScale = Math.min(cols * charAspect, rows) * 1.15;
      const kX = fovScale / charAspect;
      const kY = fovScale;
      const cx = cols * 0.5;
      const cy = rows * 0.54;

      // Ligero vaivén orgánico por brisa
      const breeze = Math.sin(timeSec * 1.1) * 0.035;

      // 1. Tallos Bézier creciendo desde abajo hacia arriba
      for (let sIdx = 0; sIdx < this._stemRings.length; sIdx++) {
        const stem = this.stems[sIdx];
        const stemProg = smoothstep(stem.startGrowth, stem.endGrowth, growth);
        if (stemProg <= 0.005) continue;

        const rings = this._stemRings[sIdx];
        const maxRing = Math.floor(stemProg * (rings.length - 1));
        for (let rIdx = 0; rIdx <= maxRing; rIdx++) {
          const ring = rings[rIdx];
          const sway = breeze * ring.t * ring.t;
          const data = ring.data;
          for (let j = 0; j < data.length; j += 6) {
            this._splatPoint(
              data[j] + sway,
              data[j + 1],
              data[j + 2],
              data[j + 3],
              data[j + 4],
              data[j + 5],
              KIND_STEM,
              0.0,
              rMat, kX, kY, cx, cy, cols, rows, -1
            );
          }
        }
      }

      // 2. Hojas laterales brotando
      for (let lIdx = 0; lIdx < this._leafPatches.length; lIdx++) {
        const leaf = this._leafPatches[lIdx];
        const leafProg = smoothstep(leaf.start, leaf.end, growth);
        if (leafProg <= 0.01) continue;

        const scale = 0.15 + 0.85 * leafProg;
        const ax = leaf.anchor[0] + breeze * 0.35;
        const ay = leaf.anchor[1];
        const az = leaf.anchor[2];
        const data = leaf.data;
        for (let i = 0; i < data.length; i += 6) {
          this._splatPoint(
            ax + data[i] * scale,
            ay + data[i + 1] * scale,
            az + data[i + 2] * scale,
            data[i + 3],
            data[i + 4],
            data[i + 5],
            KIND_STEM,
            0.04,
            rMat, kX, kY, cx, cy, cols, rows, -1
          );
        }
      }

      // 3. Tres flores 3D con pétalos en espiral desplegándose por capas
      const pGrid = this._petalGrid;
      const totalPetalVerts = this.petalU * this.petalV;

      for (let fIdx = 0; fIdx < this.flowers.length; fIdx++) {
        const fl = this.flowers[fIdx];
        const stem = this.stems[fl.stemIdx];
        const stemProg = smoothstep(stem.startGrowth, stem.endGrowth, growth);
        if (stemProg < 0.88) continue;

        const bloomIntro = smoothstep(fl.baseStart, fl.baseStart + 0.14, growth);
        if (bloomIntro <= 0.01) continue;

        const tipRings = this._stemRings[fl.stemIdx];
        const tip = tipRings[tipRings.length - 1].center;
        const fx = tip[0] + breeze;
        const fy = tip[1];
        const fz = tip[2];

        // Orientación local de la flor (inclinación + giro suave independiente)
        const fSpin = timeSec * fl.spinSpeed;
        const ctxX = Math.cos(fl.tiltX), stxX = Math.sin(fl.tiltX);
        const ctzZ = Math.cos(fl.tiltZ), stzZ = Math.sin(fl.tiltZ);

        // Centro luminoso / pistilo
        for (let cStep = 0; cStep < 24; cStep++) {
          const a = cStep * 2.39996 + fSpin;
          const rC = 0.055 * fl.scale * Math.sqrt(cStep / 24) * bloomIntro;
          const lx = rC * Math.cos(a);
          const lz = rC * Math.sin(a);
          const ly = 0.03 * fl.scale * (1 - cStep / 24);
          this._splatPoint(
            fx + lx, fy + ly, fz + lz,
            0, 1, 0,
            KIND_PETAL, 0.25,
            rMat, kX, kY, cx, cy, cols, rows, 8
          );
        }

        // Capas de pétalos
        for (let lIdx = 0; lIdx < fl.layers.length; lIdx++) {
          const layer = fl.layers[lIdx];
          const layerOpen = smoothstep(layer.openStart, layer.openEnd, growth);
          if (layerOpen <= 0.01) continue;

          const pScale = fl.scale * (0.25 + 0.75 * smoothstep(layer.openStart, layer.openStart + 0.18, growth));
          const tilt = layer.tiltMin + (layer.tiltMax - layer.tiltMin) * layerOpen;
          const cTilt = Math.cos(tilt);
          const sTilt = Math.sin(tilt);

          for (let p = 0; p < layer.count; p++) {
            const azim = layer.phase + (p / layer.count) * Math.PI * 2 + fSpin;
            const cAz = Math.cos(azim);
            const sAz = Math.sin(azim);

            // Vectores base del pétalo en espacio local de la flor
            // Eje longitudinal (desde centro hacia arriba/afuera)
            const dirX = sTilt * cAz;
            const dirY = cTilt;
            const dirZ = sTilt * sAz;

            // Eje ancho tangencial
            const latX = -sAz;
            const latY = 0;
            const latZ = cAz;

            // Eje cóncavo hacia adentro de la flor (dir x lat)
            const inX = dirY * latZ - dirZ * latY;
            const inY = dirZ * latX - dirX * latZ;
            const inZ = dirX * latY - dirY * latX;

            const baseR = layer.radiusOff * fl.scale * bloomIntro;
            const ox = baseR * cAz;
            const oy = layer.yOff * fl.scale;
            const oz = baseR * sAz;

            // Normal aproximada promedio del pétalo más curvatura local por vértice
            for (let vIdx = 0; vIdx < totalPetalVerts; vIdx++) {
              const gOff = vIdx * 4;
              const u = pGrid[gOff];
              const v = pGrid[gOff + 1];
              const wFac = pGrid[gOff + 2];
              const cFac = pGrid[gOff + 3];

              const along = layer.len * pScale * u;
              const across = layer.width * pScale * 0.5 * wFac * v;
              const cup = layer.cup * pScale * cFac;

              // Coordenadas locales de la flor
              const px0 = ox + dirX * along + latX * across + inX * cup;
              const py0 = oy + dirY * along + latY * across + inY * cup;
              const pz0 = oz + dirZ * along + latZ * across + inZ * cup;

              // Normal local combinando cara del pétalo + curvatura lateral por v
              const u2 = u * u * 0.32;
              let lnx = inX + latX * v * 0.45 - dirX * u2;
              let lny = inY + latY * v * 0.45 - dirY * u2;
              let lnz = inZ + latZ * v * 0.45 - dirZ * u2;
              const lnLen = Math.hypot(lnx, lny, lnz) || 1e-6;
              lnx /= lnLen; lny /= lnLen; lnz /= lnLen;

              // Aplicar inclinación de cada flor (tiltX, tiltZ)
              // Rotación Z luego X
              const px1 = px0 * ctzZ - py0 * stzZ;
              const py1 = px0 * stzZ + py0 * ctzZ;
              const pz1 = pz0;

              const wx = fx + px1;
              const wy = fy + (py1 * ctxX - pz1 * stxX);
              const wz = fz + (py1 * stxX + pz1 * ctxX);

              const nx1 = lnx * ctzZ - lny * stzZ;
              const ny1 = lnx * stzZ + lny * ctzZ;
              const nz1 = lnz;

              const wnx = nx1;
              const wny = ny1 * ctxX - nz1 * stxX;
              const wnz = ny1 * stxX + nz1 * ctxX;

              // Degradado luminoso ligeramente más brillante hacia la punta (u -> 1)
              const tipBoost = u * 0.18 + (lIdx === 0 ? -0.06 : lIdx * 0.05);

              this._splatPoint(
                wx, wy, wz,
                wnx, wny, wnz,
                KIND_PETAL, tipBoost,
                rMat, kX, kY, cx, cy, cols, rows, -1
              );
            }
          }
        }
      }

      // 4. Partículas flotantes (luciérnagas / polen ASCII)
      const partReveal = smoothstep(0.05, 0.45, growth);
      if (partReveal > 0.01) {
        const visibleCount = Math.floor(this.particleCount * partReveal);
        for (let i = 0; i < visibleCount; i++) {
          const pt = this.particles[i];
          const ang = pt.angle0 + timeSec * pt.angSpeed;
          const y = (((pt.y0 + timeSec * pt.riseSpeed + 1.25) % 2.5) + 2.5) % 2.5 - 1.25;
          const r = pt.radius + 0.08 * Math.sin(timeSec * 1.3 + pt.phase);
          const wx = r * Math.cos(ang);
          const wz = r * Math.sin(ang);
          const wy = y + 0.08 * Math.cos(timeSec * 1.7 + pt.phase);

          const twinkle = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(timeSec * 3.4 + pt.phase));
          const gIdx = ASCII_RAMP.indexOf(pt.glyph);

          const px = rMat[0] * wx + rMat[1] * wy + rMat[2] * wz;
          const py = rMat[3] * wx + rMat[4] * wy + rMat[5] * wz;
          const pz = rMat[6] * wx + rMat[7] * wy + rMat[8] * wz;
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
  global.FlowerMathEngine = FlowerMathEngine;
})(window);
