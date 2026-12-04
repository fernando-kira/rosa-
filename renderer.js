/**
 * renderer.js
 * Renderizador Canvas 2D de alto rendimiento (60 FPS, adaptado a móvil y DPR)
 * exclusivo para paleta dorada, con agrupación por tramos horizontales,
 * viñeta atmosférica cálida y bloom de doble etapa sin sobrecarga de GPU.
 */

(function (global) {
  "use strict";

  const BG_COLOR = "#040406";
  const NUM_SHADES = 20;
  const GLOW_THRESHOLD = 0.72;
  const GLOW_SCALE = 0.25;
  const BLOOM_SCALE = 0.10;

  const GOLD_DEF = {
    stemStops: [
      [0.0, [14, 42, 22]],      // Verde bosque profundo
      [0.45, [48, 148, 78]],    // Esmeralda orgánico
      [0.82, [148, 212, 108]],  // Verde oliva dorado
      [1.0, [226, 245, 168]],   // Borde bañado en luz cálida
    ],
    petalStops: [
      [0.0, [108, 44, 6]],      // Bronce ámbar oscuro en sombra
      [0.36, [217, 119, 6]],    // Oro cobrizo intenso
      [0.64, [245, 182, 24]],   // Dorado puro luminoso
      [0.86, [254, 236, 142]],  // Oro champán brillante
      [1.0, [255, 252, 230]],   // Destello especular oro blanco
    ],
    centerStops: [
      [0.0, [146, 64, 14]],     // Ámbar tostado
      [0.52, [245, 158, 11]],   // Miel dorada
      [0.85, [254, 240, 138]],  // Polen brillante
      [1.0, [255, 253, 238]],   // Núcleo resplandeciente
    ],
    particleColor: "#fde68a",
  };

  function buildGradientLUT(stops, count) {
    const lut = new Array(count);
    for (let i = 0; i < count; i++) {
      const t = count === 1 ? 1 : i / (count - 1);
      let s0 = stops[0];
      let s1 = stops[stops.length - 1];
      for (let k = 0; k < stops.length - 1; k++) {
        if (t >= stops[k][0] && t <= stops[k + 1][0]) {
          s0 = stops[k];
          s1 = stops[k + 1];
          break;
        }
      }
      const span = s1[0] - s0[0] || 1;
      const f = Math.max(0, Math.min(1, (t - s0[0]) / span));
      const r = Math.round(s0[1][0] + (s1[1][0] - s0[1][0]) * f);
      const g = Math.round(s0[1][1] + (s1[1][1] - s0[1][1]) * f);
      const b = Math.round(s0[1][2] + (s1[1][2] - s0[1][2]) * f);
      lut[i] = `rgb(${r},${g},${b})`;
    }
    return lut;
  }

  class AsciiCanvasRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d", { alpha: false });

      this.glowCanvas = document.createElement("canvas");
      this.glowCtx = this.glowCanvas.getContext("2d");

      this.bloomCanvas = document.createElement("canvas");
      this.bloomCtx = this.bloomCanvas.getContext("2d");

      this.width = 0;
      this.height = 0;
      this.dpr = 1;
      this.cols = 0;
      this.rows = 0;
      this.charW = 6;
      this.charH = 10;
      this.charAspect = 0.6;
      this.offsetX = 0;
      this.offsetY = 0;
      this.fontCss = "10px 'JetBrains Mono', 'SF Mono', 'Menlo', 'Roboto Mono', Consolas, monospace";
      this.bgGradient = null;

      this.palette = {
        stem: buildGradientLUT(GOLD_DEF.stemStops, NUM_SHADES),
        petal: buildGradientLUT(GOLD_DEF.petalStops, NUM_SHADES),
        center: buildGradientLUT(GOLD_DEF.centerStops, NUM_SHADES),
        particleColor: GOLD_DEF.particleColor,
      };

      // Cubetas de tramos horizontales [x, y, str, ...] por tono
      this._stemBuckets = Array.from({ length: NUM_SHADES }, () => []);
      this._petalBuckets = Array.from({ length: NUM_SHADES }, () => []);
      this._centerBuckets = Array.from({ length: NUM_SHADES }, () => []);
      this._glowRuns = []; // [x, y, text, color]
      this._particleList = [];
    }

    resize() {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = window.innerWidth;
      const h = window.innerHeight;

      this.dpr = dpr;
      this.width = w;
      this.height = h;
      this.canvas.width = Math.max(1, Math.floor(w * dpr));
      this.canvas.height = Math.max(1, Math.floor(h * dpr));

      // Buffers de bloom en cascada (1/4 y 1/10) para halo dorado suave a 60 FPS en móvil
      this.glowCanvas.width = Math.max(1, Math.floor(w * GLOW_SCALE));
      this.glowCanvas.height = Math.max(1, Math.floor(h * GLOW_SCALE));
      this.bloomCanvas.width = Math.max(1, Math.floor(w * BLOOM_SCALE));
      this.bloomCanvas.height = Math.max(1, Math.floor(h * BLOOM_SCALE));

      // Fuente fina y nítida en móvil para maximizar columnas y detalle ASCII
      const isPortrait = h > w;
      let fontSize;
      if (w <= 540) {
        fontSize = Math.max(7.5, Math.min(10.5, w / 52));
      } else if (isPortrait) {
        fontSize = Math.max(8.5, Math.min(12, w / 64));
      } else {
        fontSize = Math.max(9.5, Math.min(13.5, Math.min(w, h) / 68));
      }
      fontSize = Math.round(fontSize * 2) / 2;

      this.fontCss = `${fontSize}px 'JetBrains Mono', 'SF Mono', 'Menlo', 'Roboto Mono', 'Cascadia Mono', Consolas, monospace`;

      const ctx = this.ctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = this.fontCss;
      ctx.textBaseline = "top";
      ctx.textAlign = "left";

      const gctx = this.glowCtx;
      gctx.setTransform(GLOW_SCALE, 0, 0, GLOW_SCALE, 0, 0);
      gctx.font = this.fontCss;
      gctx.textBaseline = "top";
      gctx.textAlign = "left";

      const bctx = this.bloomCtx;
      bctx.setTransform(1, 0, 0, 1, 0, 0);
      bctx.imageSmoothingEnabled = true;

      const measuredW = ctx.measureText("MMMMMMMMMM").width / 10;
      this.charW = Math.max(4.4, measuredW);
      this.charH = Math.max(8.5, Math.round(fontSize * 1.16));
      this.charAspect = this.charW / this.charH;

      this.cols = Math.max(32, Math.floor(w / this.charW));
      this.rows = Math.max(24, Math.floor(h / this.charH));
      this.offsetX = (w - this.cols * this.charW) * 0.5;
      this.offsetY = (h - this.rows * this.charH) * 0.5;

      // Viñeta radial cálida sutil detrás del ramo dorado
      const cx = w * 0.5;
      const cy = h * 0.46;
      const rad = Math.max(w, h) * 0.65;
      const grad = ctx.createRadialGradient(cx, cy, rad * 0.04, cx, cy, rad);
      grad.addColorStop(0.0, "#140d04");
      grad.addColorStop(0.45, "#090705");
      grad.addColorStop(1.0, BG_COLOR);
      this.bgGradient = grad;
    }

    draw(engine) {
      const ctx = this.ctx;
      const gctx = this.glowCtx;
      const bctx = this.bloomCtx;
      const cols = engine.cols;
      const rows = engine.rows;
      const kindBuf = engine.kindBuffer;
      const lumBuf = engine.lumBuffer;
      const chBuf = engine.charIdxBuffer;
      const pal = this.palette;
      const ramp = global.ASCII_RAMP;

      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1.0;
      ctx.fillStyle = this.bgGradient || BG_COLOR;
      ctx.fillRect(0, 0, this.width, this.height);

      for (let i = 0; i < NUM_SHADES; i++) {
        this._stemBuckets[i].length = 0;
        this._petalBuckets[i].length = 0;
        this._centerBuckets[i].length = 0;
      }
      this._glowRuns.length = 0;
      this._particleList.length = 0;

      const ox = this.offsetX;
      const oy = this.offsetY;
      const cw = this.charW;
      const ch = this.charH;

      const KIND_STEM = global.KIND_STEM;
      const KIND_PETAL = global.KIND_PETAL;
      const KIND_PARTICLE = global.KIND_PARTICLE;
      const KIND_CENTER = global.KIND_CENTER;
      const maxShade = NUM_SHADES - 1;

      // Agrupar caracteres adyacentes del mismo tipo y tono en tramos horizontales
      for (let r = 0; r < rows; r++) {
        const py = oy + r * ch;
        const rowBase = r * cols;
        let c = 0;

        while (c < cols) {
          const idx = rowBase + c;
          const kind = kindBuf[idx];
          if (kind === 0) {
            c++;
            continue;
          }

          if (kind === KIND_PARTICLE) {
            const lum = lumBuf[idx];
            this._particleList.push(ox + c * cw, py, ramp[chBuf[idx]], lum);
            c++;
            continue;
          }

          const startC = c;
          const lum0 = lumBuf[idx];
          const shade = Math.min(maxShade, Math.max(0, Math.round(lum0 * maxShade)));
          const isGlow = lum0 >= GLOW_THRESHOLD || kind === KIND_CENTER;
          let runText = ramp[chBuf[idx]];
          c++;

          while (c < cols) {
            const nIdx = rowBase + c;
            if (kindBuf[nIdx] !== kind) break;
            const nLum = lumBuf[nIdx];
            const nShade = Math.min(maxShade, Math.max(0, Math.round(nLum * maxShade)));
            if (nShade !== shade) break;
            runText += ramp[chBuf[nIdx]];
            c++;
          }

          const px = ox + startC * cw;
          if (kind === KIND_STEM) {
            this._stemBuckets[shade].push(px, py, runText);
            if (isGlow) this._glowRuns.push(px, py, runText, pal.stem[shade]);
          } else if (kind === KIND_PETAL) {
            this._petalBuckets[shade].push(px, py, runText);
            if (isGlow) this._glowRuns.push(px, py, runText, pal.petal[shade]);
          } else if (kind === KIND_CENTER) {
            this._centerBuckets[shade].push(px, py, runText);
            this._glowRuns.push(px, py, runText, pal.center[shade]);
          }
        }
      }

      // Pasada 1: Tallos, hojas, pétalos y corazón dorado nítidos
      for (let s = 0; s < NUM_SHADES; s++) {
        const list = this._stemBuckets[s];
        if (list.length > 0) {
          ctx.fillStyle = pal.stem[s];
          for (let i = 0; i < list.length; i += 3) {
            ctx.fillText(list[i + 2], list[i], list[i + 1]);
          }
        }
      }

      for (let s = 0; s < NUM_SHADES; s++) {
        const list = this._petalBuckets[s];
        if (list.length > 0) {
          ctx.fillStyle = pal.petal[s];
          for (let i = 0; i < list.length; i += 3) {
            ctx.fillText(list[i + 2], list[i], list[i + 1]);
          }
        }
      }

      for (let s = 0; s < NUM_SHADES; s++) {
        const list = this._centerBuckets[s];
        if (list.length > 0) {
          ctx.fillStyle = pal.center[s];
          for (let i = 0; i < list.length; i += 3) {
            ctx.fillText(list[i + 2], list[i], list[i + 1]);
          }
        }
      }

      // Pasada 2: Polen dorado flotante
      if (this._particleList.length > 0) {
        ctx.fillStyle = pal.particleColor;
        for (let i = 0; i < this._particleList.length; i += 4) {
          ctx.globalAlpha = this._particleList[i + 3];
          ctx.fillText(this._particleList[i + 2], this._particleList[i], this._particleList[i + 1]);
        }
        ctx.globalAlpha = 1.0;
      }

      // Pasada 3: Bloom dorado de doble etapa (rápido en móvil, sin shadowBlur)
      if (this._glowRuns.length > 0 || this._particleList.length > 0) {
        gctx.clearRect(0, 0, this.width, this.height);
        for (let i = 0; i < this._glowRuns.length; i += 4) {
          gctx.fillStyle = this._glowRuns[i + 3];
          gctx.fillText(this._glowRuns[i + 2], this._glowRuns[i], this._glowRuns[i + 1]);
        }
        if (this._particleList.length > 0) {
          gctx.fillStyle = pal.particleColor;
          for (let i = 0; i < this._particleList.length; i += 4) {
            gctx.globalAlpha = this._particleList[i + 3];
            gctx.fillText(this._particleList[i + 2], this._particleList[i], this._particleList[i + 1]);
          }
          gctx.globalAlpha = 1.0;
        }

        // Submuestreo suave a 1/10 para aura amplia cálida
        bctx.clearRect(0, 0, this.bloomCanvas.width, this.bloomCanvas.height);
        bctx.drawImage(this.glowCanvas, 0, 0, this.bloomCanvas.width, this.bloomCanvas.height);

        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.imageSmoothingEnabled = true;

        // Halo cercano nítido
        ctx.globalAlpha = 0.48;
        ctx.drawImage(this.glowCanvas, 0, 0, this.width, this.height);

        // Aura difusa amplia
        ctx.globalAlpha = 0.56;
        ctx.drawImage(this.bloomCanvas, 0, 0, this.width, this.height);

        ctx.restore();
      }
    }
  }

  global.AsciiCanvasRenderer = AsciiCanvasRenderer;
})(window);
