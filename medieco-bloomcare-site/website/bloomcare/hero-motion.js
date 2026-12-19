const scene = document.querySelector('.hero-product-visual');
const image = scene.querySelector('.hero-product');
const overlay = scene.querySelector('.hero-product-motion');
const layers = [...overlay.querySelectorAll('img')];
const motion = matchMedia('(prefers-reduced-motion: no-preference)');
let inView = false;
let update = 0;
let layersReady;

function loadLayers() {
  return Promise.all(layers.map((layer) => {
    layer.src = layer.dataset.src;
    return layer.decode();
  }));
}

async function refresh() {
  const current = ++update;
  if (!inView || !motion.matches || document.hidden) {
    overlay.hidden = true;
    return;
  }

  try {
    layersReady ??= loadLayers();
    await Promise.all([image.decode(), layersReady]);
    if (current === update) overlay.hidden = false;
  } catch {
    // A missing layer must never cover the complete illustration.
    if (current === update) overlay.hidden = true;
    layersReady = undefined;
  }
}

if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(([entry]) => {
    inView = entry.intersectionRatio >= 0.45;
    refresh();
  }, { threshold: 0.45 });

  observer.observe(image);
  motion.addEventListener('change', refresh);
  document.addEventListener('visibilitychange', refresh);
}
