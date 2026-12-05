(() => {
  const finePointer = matchMedia('(hover: hover) and (pointer: fine) and (forced-colors: none)');
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const root = document.documentElement;
  const trail = document.createElement('canvas');
  const context = trail.getContext('2d');
  if (!context) return;

  trail.className = 'bloom-cursor-trail';
  trail.setAttribute('aria-hidden', 'true');
  trail.hidden = true;
  document.body.append(trail);

  const hearts = [];
  const maxHearts = 16;
  const lifetime = 760;
  const spacing = 19;
  let lastPoint = null;
  let frame = null;
  let side = 1;

  function sizeTrail() {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    trail.width = Math.round(window.innerWidth * ratio);
    trail.height = Math.round(window.innerHeight * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
  }

  function stop() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    lastPoint = null;
    hearts.length = 0;
    context.clearRect(0, 0, innerWidth, innerHeight);
    trail.hidden = true;
  }

  function draw(now) {
    frame = null;
    context.clearRect(0, 0, innerWidth, innerHeight);
    context.fillStyle = '#d45980';

    for (let i = hearts.length - 1; i >= 0; i -= 1) {
      const heart = hearts[i];
      const progress = (now - heart.start) / lifetime;
      if (progress >= 1) {
        hearts.splice(i, 1);
        continue;
      }
      const sway = Math.sin(progress * Math.PI * 1.8) * heart.sway;
      const size = heart.size * (1 - progress * 0.3);
      context.save();
      context.translate(heart.x + sway, heart.y - progress * 16);
      context.rotate(sway * 0.023);
      context.scale(size, size);
      context.globalAlpha = 0.25 * (1 - progress) ** 1.7 * Math.min(progress * 45, 1);
      context.beginPath();
      context.moveTo(0, 3.5);
      context.bezierCurveTo(-0.5, 2.4, -4, 0.6, -4, -1.5);
      context.bezierCurveTo(-4, -4.1, -1.2, -4.5, 0, -2.4);
      context.bezierCurveTo(1.2, -4.5, 4, -4.1, 4, -1.5);
      context.bezierCurveTo(4, 0.6, 0.5, 2.4, 0, 3.5);
      context.fill();
      context.restore();
    }

    if (hearts.length) frame = requestAnimationFrame(draw);
    else trail.hidden = true;
  }

  function move(event) {
    if (!finePointer.matches || reducedMotion.matches || event.pointerType !== 'mouse' || event.buttons) return;
    const point = { x: event.clientX, y: event.clientY };
    if (!lastPoint) {
      lastPoint = point;
      return;
    }
    const dx = point.x - lastPoint.x;
    const dy = point.y - lastPoint.y;
    const distance = Math.hypot(dx, dy);
    if (distance < spacing) return;

    const now = performance.now();
    const count = Math.min(Math.floor(distance / spacing), 4);
    for (let i = 1; i <= count; i += 1) {
      const t = i / (count + 1);
      hearts.push({
        x: lastPoint.x + dx * t - dy / distance * side * 3,
        y: lastPoint.y + dy * t + dx / distance * side * 3,
        sway: side * (3 + i),
        size: 0.76 + (i % 3) * 0.085,
        start: now - (count - i) * 25,
      });
      side *= -1;
    }
    if (hearts.length > maxHearts) hearts.splice(0, hearts.length - maxHearts);
    lastPoint = point;
    trail.hidden = false;
    if (frame === null) frame = requestAnimationFrame(draw);
  }

  function refresh() {
    root.classList.toggle('bloom-pink-cursor', finePointer.matches);
    stop();
  }

  finePointer.addEventListener('change', refresh);
  reducedMotion.addEventListener('change', refresh);
  window.addEventListener('resize', sizeTrail, { passive: true });
  window.addEventListener('pointermove', move, { passive: true });
  root.addEventListener('pointerleave', () => { lastPoint = null; });
  window.addEventListener('blur', stop);
  sizeTrail();
  refresh();
})();
