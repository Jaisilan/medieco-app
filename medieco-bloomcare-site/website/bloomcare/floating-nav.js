export function observeFloatingNav(nav, topbar) {
  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(([entry]) => {
      nav.classList.toggle('is-floating', !entry.isIntersecting && entry.boundingClientRect.bottom <= 0);
    });
    observer.observe(topbar);
  }
}
