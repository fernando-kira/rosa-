/**
 * main.js
 * Bucle principal a 60 FPS, control de crecimiento progresivo, parallax 3D con
 * mouse/touch, atajos de teclado (H / Espacio / Escape) y modal de código Python.
 */

(function (global) {
  "use strict";

  const GROWTH_DURATION_SEC = 10.5;

  const PYTHON_EQUIVALENT = `"""Flores 3D procedurales en arte ASCII (NumPy + Tkinter, 60 FPS)."""
import time, tkinter as tk
import numpy as np

RAMP = np.array(list(" .:-=+*#%@"))
LIGHT = np.array([0.48, 0.62, 0.72], dtype=np.float32)
LIGHT /= np.linalg.norm(LIGHT)

def bezier_stem(t):
    u = 1.0 - t
    p0, p1 = np.array([0.0, -1.25, 0.0]), np.array([-0.14, -0.55, 0.12])
    p2, p3 = np.array([0.12, 0.08, -0.10]), np.array([0.0, 0.56, 0.02])
    return (u**3)*p0 + 3*(u**2)*t*p1 + 3*u*(t**2)*p2 + (t**3)*p3

def rot_xy(ax, ay):
    cx, sx = np.cos(ax), np.sin(ax)
    cy, sy = np.cos(ay), np.sin(ay)
    return np.array([
        [cy, 0.0, sy],
        [sx*sy, cx, -sx*cy],
        [-cx*sy, sx, cx*cy],
    ], dtype=np.float32)

def project_zbuffer(pts, nrms, kinds, cols, rows, ax, ay):
    R = rot_xy(ax, ay)
    p = pts @ R.T
    n = nrms @ R.T
    z = 3.85 - p[:, 2]
    ooz = np.where(z > 0.45, 1.0 / z, 0.0)
    k = min(cols * 0.55, rows) * 1.15
    c = np.rint(cols * 0.5 + (k / 0.55) * p[:, 0] * ooz).astype(np.int32)
    r = np.rint(rows * 0.54 - k * p[:, 1] * ooz).astype(np.int32)
    mask = (ooz > 0) & (c >= 0) & (c < cols) & (r >= 0) & (r < rows)
    order = np.argsort(ooz[mask])  # Z-buffer back-to-front
    diff = np.maximum(0.0, n[mask][order] @ LIGHT)
    lum = np.clip(0.14 + 0.75 * diff, 0.08, 1.0)
    grid = np.full((rows, cols), " ", dtype="<U1")
    idx = np.clip(np.rint(1 + lum * (len(RAMP) - 2)).astype(int), 1, len(RAMP) - 1)
    grid[r[mask][order], c[mask][order]] = RAMP[idx]
    return grid

# Bucle Tkinter (Canvas) con time.perf_counter() -> 60 FPS`;

  function init() {
    const canvas = document.getElementById("ascii-canvas");
    const hud = document.getElementById("hud");
    const statusBadge = document.getElementById("status-badge");
    const fpsBadge = document.getElementById("fps-badge");
    const btnReplay = document.getElementById("btn-replay");
    const btnPause = document.getElementById("btn-pause");
    const btnCode = document.getElementById("btn-code");
    const paletteBtns = document.querySelectorAll(".palette-btn");

    const codeModal = document.getElementById("code-modal");
    const pythonCodeEl = document.getElementById("python-code");
    const btnCopy = document.getElementById("btn-copy");
    const btnCloseModal = document.getElementById("btn-close-modal");

    pythonCodeEl.textContent = PYTHON_EQUIVALENT;

    const engine = new global.FlowerMathEngine();
    const renderer = new global.AsciiCanvasRenderer(canvas);
    renderer.resize();

    let paused = false;
    let growth = 0.0;
    let animTime = 0.0;
    let lastTimestamp = performance.now();

    // Control de parallax con mouse / touch
    let targetTiltX = 0.16;
    let targetTiltY = 0.0;
    let currentTiltX = 0.16;
    let currentTiltY = 0.0;
    let dragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let dragOriginTiltX = 0;
    let dragOriginTiltY = 0;

    // Medición de FPS real
    let fpsCounter = 0;
    let fpsTimer = lastTimestamp;

    function updateStatusUI() {
      const pct = Math.min(100, Math.round(growth * 100));
      if (paused) {
        statusBadge.textContent = `En pausa · ${pct}%`;
      } else if (growth < 0.38) {
        statusBadge.textContent = `Tallos · ${pct}%`;
      } else if (growth < 0.62) {
        statusBadge.textContent = `Brotes y hojas · ${pct}%`;
      } else if (growth < 0.995) {
        statusBadge.textContent = `Floreciendo · ${pct}%`;
      } else {
        statusBadge.textContent = "En flor · 100%";
      }
    }

    function replay() {
      growth = 0.0;
      if (paused) {
        paused = false;
        btnPause.textContent = "Pausa";
      }
      updateStatusUI();
    }

    function togglePause() {
      paused = !paused;
      btnPause.textContent = paused ? "Reanudar" : "Pausa";
      updateStatusUI();
    }

    function toggleHud() {
      hud.classList.toggle("is-hidden");
    }

    function openModal() {
      codeModal.hidden = false;
    }

    function closeModal() {
      codeModal.hidden = true;
    }

    // Eventos UI
    btnReplay.addEventListener("click", replay);
    btnPause.addEventListener("click", togglePause);
    btnCode.addEventListener("click", openModal);
    btnCloseModal.addEventListener("click", closeModal);

    codeModal.addEventListener("click", (ev) => {
      if (ev.target === codeModal) closeModal();
    });

    btnCopy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(PYTHON_EQUIVALENT);
        btnCopy.textContent = "¡Copiado!";
      } catch (_err) {
        // Respaldo si clipboard API no está disponible en contexto local
        const range = document.createRange();
        range.selectNodeContents(pythonCodeEl);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        btnCopy.textContent = "Seleccionado";
      }
      setTimeout(() => {
        btnCopy.textContent = "Copiar script";
      }, 1600);
    });

    paletteBtns.forEach((btn) => {
      btn.addEventListener("click", () => {
        paletteBtns.forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        renderer.setPalette(btn.dataset.palette);
      });
    });

    // Atajos de teclado
    window.addEventListener("keydown", (ev) => {
      if (ev.key === "h" || ev.key === "H") {
        toggleHud();
      } else if (ev.key === "Escape" && !codeModal.hidden) {
        closeModal();
      } else if (ev.code === "Space" && codeModal.hidden) {
        ev.preventDefault();
        togglePause();
      }
    });

    // Parallax suave al mover mouse + arrastre libre con clic o touch
    canvas.addEventListener("pointerdown", (ev) => {
      dragging = true;
      dragStartX = ev.clientX;
      dragStartY = ev.clientY;
      dragOriginTiltX = targetTiltX;
      dragOriginTiltY = targetTiltY;
      canvas.setPointerCapture(ev.pointerId);
    });

    canvas.addEventListener("pointermove", (ev) => {
      if (dragging) {
        const dx = (ev.clientX - dragStartX) / Math.max(1, window.innerWidth);
        const dy = (ev.clientY - dragStartY) / Math.max(1, window.innerHeight);
        targetTiltY = dragOriginTiltY + dx * 2.4;
        targetTiltX = Math.max(-0.65, Math.min(0.75, dragOriginTiltX + dy * 1.8));
      } else {
        const nx = (ev.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
        const ny = (ev.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
        targetTiltY = nx * 0.42;
        targetTiltX = 0.16 + ny * 0.26;
      }
    });

    const endDrag = (ev) => {
      if (!dragging) return;
      dragging = false;
      if (canvas.hasPointerCapture(ev.pointerId)) {
        canvas.releasePointerCapture(ev.pointerId);
      }
    };
    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);

    window.addEventListener("resize", () => {
      renderer.resize();
    });

    // Bucle principal a 60 FPS sincronizado con requestAnimationFrame
    function frame(now) {
      const dt = Math.min(0.05, Math.max(0.0, (now - lastTimestamp) / 1000));
      lastTimestamp = now;

      if (!paused) {
        animTime += dt;
        if (growth < 1.0) {
          growth = Math.min(1.0, growth + dt / GROWTH_DURATION_SEC);
        }
      }

      // Suavizado exponencial del parallax 3D
      const lerp = 1 - Math.exp(-8.5 * dt);
      currentTiltX += (targetTiltX - currentTiltX) * lerp;
      currentTiltY += (targetTiltY - currentTiltY) * lerp;

      const camRotY = animTime * 0.34 + currentTiltY;
      const camRotX = currentTiltX;

      engine.render(
        animTime,
        growth,
        camRotX,
        camRotY,
        renderer.cols,
        renderer.rows,
        renderer.charAspect
      );
      renderer.draw(engine);

      // Actualizar FPS y estado cada 250 ms
      fpsCounter++;
      const fpsElapsed = now - fpsTimer;
      if (fpsElapsed >= 250) {
        const fps = (fpsCounter * 1000) / fpsElapsed;
        fpsBadge.textContent = `${Math.round(fps)} FPS`;
        updateStatusUI();
        fpsCounter = 0;
        fpsTimer = now;
      }

      requestAnimationFrame(frame);
    }

    updateStatusUI();
    requestAnimationFrame(frame);
  }

  window.addEventListener("DOMContentLoaded", init);
})(window);
