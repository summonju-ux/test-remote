// Essais de design : bascule « Une direction » / « Comparer côte à côte » et onglet courant dans la barre.
// Sans JavaScript, la page reste lisible (directions empilées, ancres fonctionnelles).
(() => {
  document.documentElement.classList.remove('no-js');
  const wrap = document.getElementById('directions');
  const buttons = [...document.querySelectorAll('.bar__mode button')];
  const links = [...document.querySelectorAll('.bar__nav a')];

  const setMode = (mode, push) => {
    wrap.dataset.mode = mode;
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.mode === mode));
    if (push) {
      const url = new URL(location.href);
      if (mode === 'compare') url.searchParams.set('vue', 'comparer'); else url.searchParams.delete('vue');
      history.replaceState(null, '', url);
    }
  };
  for (const b of buttons) b.addEventListener('click', () => setMode(b.dataset.mode, true));
  setMode(new URL(location.href).searchParams.get('vue') === 'comparer' ? 'compare' : 'rows', false);

  // En mode comparaison, un lien de direction défile vers sa colonne au lieu de sa section (qui n'a plus de boîte).
  for (const a of links) {
    a.addEventListener('click', (e) => {
      if (wrap.dataset.mode !== 'compare' || a.hash === '#avis') return;
      const head = document.querySelector(`${a.hash} .dir__head`);
      if (!head) return;
      e.preventDefault();
      head.scrollIntoView({ block: 'start', inline: 'center' });
    });
  }

  // Onglet courant selon la section visible
  if ('IntersectionObserver' in window) {
    const targets = links.map((a) => document.querySelector(a.hash)).filter(Boolean);
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        for (const a of links) a.toggleAttribute('aria-current', a.hash === `#${e.target.id}`);
        for (const a of links) if (a.hasAttribute('aria-current')) a.setAttribute('aria-current', 'true');
      }
    }, { rootMargin: '-45% 0px -50% 0px' });
    targets.forEach((t) => io.observe(t));
  }
})();
