import { initLocale } from '../locale.js';
import copy from './copy.js';

initLocale(copy);

document.getElementById('print').addEventListener('click', () => window.print());

const mobileContents = document.querySelector('.mobile-nav');
mobileContents.addEventListener('click', (event) => {
  if (event.target.closest('a')) mobileContents.open = false;
});

if ('IntersectionObserver' in window) {
  const links = document.querySelectorAll('.side nav a');
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      for (const link of links) {
        const active = link.dataset.section === entry.target.id;
        link.classList.toggle('active', active);
        if (active) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
    }
  }, { rootMargin: '-100px 0px -65% 0px' });
  document.querySelectorAll('.term-section').forEach((section) => observer.observe(section));
}
