/**
 * renderer.js
 * Renderizador Canvas 2D de alto rendimiento (60 FPS, adaptado a devicePixelRatio)
 * con agrupación por tramos horizontales y buffer de bloom neón en una sola pasada.
 */

(function (global) {
  "use strict";

  const BG_COLOR = "#050507";
  const NUM_SHADES = 18;
  const GLOW_THRESHOLD = 0.76;
  const GLOW_SCALE = 0.25;

  const PALETTE_DEFS = {
    rosa: {
      label: "Rosa Neón",
      stemStops: [
        [0.0, [10, 61, 36]],     // #0a3d24
        [0.58, [34, 197, 94]],   // #22c55e
        [1.0, [187, 247, 208]],  // #bbf7d0
      ],
      petalStops: [
        [0.0, [112, 26, 117]],   // #701a75
        [0.48, [236, 72, 153]],  // #ec4899
        [0.82, [251, 207, 232]], // #fbcfe8
        [1.0, [255, 255, 255]],  // #ffffff
      ],
      particleColor: "#fde68a",
      glowColor: "rgba(236, 72, 153, 0.85)",
    },
    cian: {
      label: "Cian Cibernético",
      stemStops: [
        [0.0, [8, 51, 68]],      // #083344
        [0.58, [6, 182, 212]],   // #06b6d4
        [1.0, [165, 243, 252]],  // #a5f3fc
      ],
      petalStops: [
        [0.0, [49, 46, 129]],    // #312e81
        [0.45, [59, 130, 246]],  // #3b82f6
        [0.80, [34, 211, 238]],  // #22d3ee
        [1.0, [255, 255, 255]],  // #ffffff
      ],
      particleColor: "#67e8f9",
      glowColor: "rgba(34, 211, 238, 0.85)",
    },
    dorado: {
      label: "Dorado",
      stemStops: [
        [0.0, [20, 51, 29]],     // #14331d
        [0.58, [74, 222, 128]],  // #4ade80
        [1.0, [217, 249, 157]],  // #d9f99d
      ],
      petalStops: [
        [0.0, [120, 53, 15]],    // #78350f
        [0.46, [245, 158, 11]],  // #f59e0b
        [0.82, [254, 240, 138]], // #fef08a
        [1.0, [255, 255, 255]],  // #ffffff
      ],
      particleColor: "#fef08a",
      glowColor: "rgba(251, 191, 36, 0.85)",
    },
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

      this.width = 0;
      this.height = 0;
      this.dpr = 1;
      this.cols = 0;
      this.rows = 0;
      this.charW = 8;
      this.charH = 14;
      this.charAspect = 8 / 14;
      this.offsetX = 0;
      this.offsetY = 0;
      this.fontCss = "13px 'JetBrains Mono', 'Fira Code', Consolas, monospace";

      this.palettes = {};
      for (const [key, def] of Object.entries(PALETTE_DEFS)) {
        this.palettes[key] = {
          stem: buildGradientLUT(def.stemStops, NUM_SHADES),
          petal: buildGradientLUT(def.petalStops, NUM_SHADES),
          particleColor: def.particleColor,
          glowColor: def.glowColor,
        };
      }
      this.activePaletteKey = "rosa";

      // Cubetas de tramos horizontales [x, y, str, ...] por tono
      this._stemBuckets = Array.from({ length: NUM_SHADES }, () => []);
      this._petalBuckets = Array.from({ length: NUM_SHADES }, () => []);
      this._glowRuns = []; // [x, y, text, color]
      this._particleList = [];
    }

    setPalette(key) {
      if (this.palettes[key]) {
        this.activePaletteKey = key;
      }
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

      // Buffer de bloom a 1/4 de resolución para efecto glow instantáneo a 60 FPS
      this.glowCanvas.width = Math.max(1, Math.floor(w * GLOW_SCALE));
      this.glowCanvas.height = Math.max(1, Math.floor(h * GLOW_SCALE));

      const minDim = Math.min(w, h);
      const fontSize = Math.max(11, Math.min(16, Math.round(minDim / 52)));
      this.fontCss = `${fontSize}px 'JetBrains Mono', 'Fira Code', Consolas, 'Courier New', monospace`;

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

      const measuredW = ctx.measureText("MMMMMMMMMM").width / 10;
      this.charW = Math.max(6, measuredW);
      this.charH = Math.max(11, Math.round(fontSize * 1.28));
      this.charAspect = this.charW / this.charH;

      this.cols = Math.max(24, Math.floor(w / this.charW));
      this.rows = Math.max(16, Math.floor(h / this.charH));
      this.offsetX = (w - this.cols * this.charW) * 0.5;
      this.offsetY = (h - this.rows * this.charH) * 0.5;
    }

    draw(engine) {
      const ctx = this.ctx;
      const gctx = this.glowCtx;
      const cols = engine.cols;
      const rows = engine.rows;
      const kindBuf = engine.kindBuffer;
      const lumBuf = engine.lumBuffer;
      const chBuf = engine.charIdxBuffer;
      const pal = this.palettes[this.activePaletteKey];
      const ramp = global.ASCII_RAMP;

      ctx.shadowBlur = 0;
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = 1.0;
      ctx.fillStyle = BG_COLOR;
      ctx.fillRect(0, 0, this.width, this.height);

      for (let i = 0; i < NUM_SHADES; i++) {
        this._stemBuckets[i].length = 0;
        this._petalBuckets[i].length = 0;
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
          const isGlow = lum0 >= GLOW_THRESHOLD;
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
          }
        }
      }

      // Pasada 1: Dibujar todos los tramos de tallo, hojas y pétalos con máxima nitidez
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

      // Pasada 2: Partículas flotantes
      if (this._particleList.length > 0) {
        ctx.fillStyle = pal.particleColor;
        for (let i = 0; i < this._particleList.length; i += 4) {
          ctx.globalAlpha = this._particleList[i + 3];
          ctx.fillText(this._particleList[i + 2], this._particleList[i], this._particleList[i + 1]);
        }
        ctx.globalAlpha = 1.0;
      }

      // Pasada 3: Halo glow neón en buffer reducido (blur en 1/4 de resolución)
      if (this._glowRuns.length > 0 || this._particleList.length > 0) {
        gctx.clearRect(0, 0, this.width, this.height);
        gctx.shadowColor = pal.glowColor;
        gctx.shadowBlur = 3;
        for (let i = 0; i < this._glowRuns.length; i += 4) {
          gctx.fillStyle = this._glowRuns[i + 3];
          gctx.fillText(this._glowRuns[i + 2], this._glowRuns[i], this._glowRuns[i + 1]);
        }
        if (this._particleList.length > 0) {
          gctx.shadowColor = pal.particleColor;
          gctx.fillStyle = pal.particleColor;
          for (let i = 0; i < this._particleList.length; i += 4) {
            gctx.fillText(this._particleList[i + 2], this._particleList[i], this._particleList[i + 1]);
          }
        }
        gctx.shadowBlur = 0;

        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = 0.78;
        ctx.drawImage(this.glowCanvas, 0, 0, this.width, this.height);
        ctx.restore();
      }
    }
  }

  global.AsciiCanvasRenderer = AsciiCanvasRenderer;
})(window);
