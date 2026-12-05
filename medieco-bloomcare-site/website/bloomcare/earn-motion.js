const scene = document.querySelector('.earn-scene');

if ('IntersectionObserver' in window) {
  const observer = new IntersectionObserver(([entry]) => {
    scene.toggleAttribute('data-motion-visible', entry.intersectionRatio >= 0.35);
  }, { threshold: 0.35 });
  observer.observe(scene);
}
