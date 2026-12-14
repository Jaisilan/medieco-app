import english from './translations.js?v=verified-receipt-v1';

const languageKey = 'bloomcare-language';
const supported = ['ms', 'en'];
const translatedAttributes = ['aria-label', 'alt', 'placeholder', 'title'];
let initialized = false;

function readLanguage() {
  try {
    const value = localStorage.getItem(languageKey);
    if (supported.includes(value)) return value;
  } catch {
    // The toggle also works in browsers with storage disabled.
  }
  return 'ms';
}

export function initLocale(pageTranslations = {}) {
  initialized = true;
  let language = readLanguage();
  const dictionaries = { ms: pageTranslations.ms ?? {}, en: { ...english, ...pageTranslations.en } };
  const originals = new WeakMap();
  const originalAttributes = new WeakMap();
  const excluded = 'script, style, textarea, [data-no-translate]';

  function t(value) {
    const key = value.trim().replace(/\s+/g, ' ');
    const dictionary = dictionaries[language];
    return Object.hasOwn(dictionary, key) ? dictionary[key] : value;
  }

  function translateText(node) {
    if (!node.parentElement || node.parentElement.closest(excluded)) return;
    if (!originals.has(node)) originals.set(node, node.nodeValue);
    const source = originals.get(node);
    const text = source.trim();
    if (!text) return;
    const translated = t(text);
    node.nodeValue = translated === text ? source : source.replace(text, translated);
  }

  function translateAttributes(element) {
    if (element.closest(excluded)) return;
    let values = originalAttributes.get(element);
    if (!values) {
      values = Object.fromEntries(translatedAttributes.filter((name) => element.hasAttribute(name))
        .map((name) => [name, element.getAttribute(name)]));
      originalAttributes.set(element, values);
    }
    for (const [name, source] of Object.entries(values)) {
      element.setAttribute(name, t(source));
    }
  }

  function translate(root) {
    if (root.nodeType === Node.TEXT_NODE) {
      translateText(root);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE || root.closest(excluded)) return;
    translateAttributes(root);
    root.querySelectorAll('[aria-label], [alt], [placeholder], [title]').forEach(translateAttributes);
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) translateText(walker.currentNode);
  }

  function applyLanguage(value) {
    language = supported.includes(value) ? value : 'ms';
    document.documentElement.lang = language;
    translate(document.documentElement);
    document.querySelectorAll('button[data-lang]').forEach((button) => {
      button.setAttribute('aria-pressed', String(button.dataset.lang === language));
    });
    document.dispatchEvent(new Event('bloomcare:language'));
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-lang]');
    if (!button || !supported.includes(button.dataset.lang)) return;
    applyLanguage(button.dataset.lang);
    try {
      localStorage.setItem(languageKey, language);
    } catch {
      // Keep the selected language for this page.
    }
  });
  addEventListener('storage', (event) => {
    if (event.key === languageKey) applyLanguage(event.newValue);
  });
  new MutationObserver((records) => {
    for (const record of records) {
      for (const node of record.addedNodes) translate(node);
    }
  }).observe(document.body, { childList: true, subtree: true });

  applyLanguage(language);
  return { t, get language() { return language; } };
}

document.addEventListener('DOMContentLoaded', () => {
  if (!initialized) initLocale();
});
