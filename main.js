/**
 * main.js
 * Bucle principal a 60 FPS para la animación 3D de flores doradas en arte ASCII,
 * sin paneles ni controles superpuestos: experiencia web/móvil inmersiva con
 * rotación táctil fluida e inercia suave.
 */

(function (global) {
  "use strict";

  const GROWTH_DURATION_SEC = 9.5;

  function init() {
    const canvas = document.getElementById("ascii-canvas");
    const engine = new global.FlowerMathEngine();
    const renderer = new global.AsciiCanvasRenderer(canvas);
    renderer.resize();

    let growth = 0.0;
    let animTime = 0.0;
    let lastTimestamp = performance.now();

    // Control de inclinación y giro 3D con touch/mouse e inercia
    let targetTiltX = 0.30;
    let targetTiltY = 0.0;
    let currentTiltX = 0.30;
    let currentTiltY = 0.0;
    let velX = 0.0;
    let velY = 0.0;

    let dragging = false;
    let pointerType = "mouse";
    let dragStartX = 0;
    let dragStartY = 0;
    let lastMoveX = 0;
    let lastMoveY = 0;
    let lastMoveTime = 0;
    let dragOriginTiltX = 0;
    let dragOriginTiltY = 0;
    let totalDragDist = 0;
    let lastTapTime = 0;

    canvas.addEventListener("pointerdown", (ev) => {
      dragging = true;
      pointerType = ev.pointerType || "mouse";
      dragStartX = ev.clientX;
      dragStartY = ev.clientY;
      lastMoveX = ev.clientX;
      lastMoveY = ev.clientY;
      lastMoveTime = performance.now();
      dragOriginTiltX = targetTiltX;
      dragOriginTiltY = targetTiltY;
      velX = 0.0;
      velY = 0.0;
      totalDragDist = 0;
      canvas.setPointerCapture(ev.pointerId);
    });

    canvas.addEventListener("pointermove", (ev) => {
      const now = performance.now();
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);

      if (dragging) {
        const dxTotal = (ev.clientX - dragStartX) / w;
        const dyTotal = (ev.clientY - dragStartY) / h;
        totalDragDist += Math.hypot(ev.clientX - lastMoveX, ev.clientY - lastMoveY);

        // Sensibilidad adaptada a pantallas táctiles estrechas
        const sensY = pointerType === "touch" ? 3.2 : 2.5;
        const sensX = pointerType === "touch" ? 2.2 : 1.8;

        const nextTiltY = dragOriginTiltY + dxTotal * sensY;
        const nextTiltX = Math.max(-0.62, Math.min(0.78, dragOriginTiltX + dyTotal * sensX));

        const dtMove = Math.max(0.008, (now - lastMoveTime) / 1000);
        velY = (nextTiltY - targetTiltY) / dtMove;
        velX = (nextTiltX - targetTiltX) / dtMove;

        targetTiltY = nextTiltY;
        targetTiltX = nextTiltX;
        lastMoveX = ev.clientX;
        lastMoveY = ev.clientY;
        lastMoveTime = now;
      } else if (ev.pointerType !== "touch") {
        // Parallax sutil con puntero en escritorio
        const nx = (ev.clientX / w) * 2 - 1;
        const ny = (ev.clientY / h) * 2 - 1;
        targetTiltY = nx * 0.36;
        targetTiltX = 0.30 + ny * 0.22;
      }
    });

    const endDrag = (ev) => {
      if (!dragging) return;
      dragging = false;
      if (canvas.hasPointerCapture(ev.pointerId)) {
        canvas.releasePointerCapture(ev.pointerId);
      }

      // Doble toque rápido sin arrastre reinicia suavemente la floración
      if (totalDragDist < 14) {
        const now = performance.now();
        if (now - lastTapTime < 320) {
          growth = 0.0;
          lastTapTime = 0;
        } else {
          lastTapTime = now;
        }
      }
    };

    canvas.addEventListener("pointerup", endDrag);
    canvas.addEventListener("pointercancel", endDrag);

    const handleResize = () => {
      renderer.resize();
    };
    window.addEventListener("resize", handleResize);
    window.addEventListener("orientationchange", () => {
      setTimeout(handleResize, 120);
    });
    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", handleResize);
    }

    function frame(now) {
      const dt = Math.min(0.05, Math.max(0.0, (now - lastTimestamp) / 1000));
      lastTimestamp = now;

      animTime += dt;
      if (growth < 1.0) {
        growth = Math.min(1.0, growth + dt / GROWTH_DURATION_SEC);
      }

      // Inercia táctil suave tras soltar el dedo
      if (!dragging) {
        if (Math.abs(velY) > 0.002 || Math.abs(velX) > 0.002) {
          targetTiltY += velY * dt;
          targetTiltX = Math.max(-0.62, Math.min(0.78, targetTiltX + velX * dt));
          const damping = Math.exp(-4.2 * dt);
          velX *= damping;
          velY *= damping;
        }
      }

      const lerp = 1 - Math.exp(-9.0 * dt);
      currentTiltX += (targetTiltX - currentTiltX) * lerp;
      currentTiltY += (targetTiltY - currentTiltY) * lerp;

      // Oscilación vertical cinemática muy suave cuando está en reposo
      const idleNod = Math.sin(animTime * 0.42) * 0.055;
      const camRotY = animTime * 0.28 + currentTiltY;
      const camRotX = currentTiltX + idleNod;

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

      requestAnimationFrame(frame);
    }

    requestAnimationFrame(frame);
  }

  window.addEventListener("DOMContentLoaded", init);
})(window);
