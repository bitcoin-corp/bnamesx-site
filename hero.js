/* bNamesX hero: cycles example names in the headline. Stays still under reduced motion or while the visitor types. */
(() => {
  'use strict';
  const w = document.getElementById('bhword');
  if (!w || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const names = ['alice', 'studio', 'maya', 'coffee', 'sam', 'gallery', 'leo', 'bakery'];
  const q = document.getElementById('q');
  let i = 0, t;
  const type = (word, k = 0) => { w.textContent = word.slice(0, k); if (k < word.length) t = setTimeout(() => type(word, k + 1), 90); else t = setTimeout(erase, 2200); };
  const erase = () => { const s = w.textContent; if (q && q.value) { t = setTimeout(erase, 1500); return; } if (s) { w.textContent = s.slice(0, -1); t = setTimeout(erase, 45); } else { i = (i + 1) % names.length; type(names[i]); } };
  t = setTimeout(erase, 2200);
})();
