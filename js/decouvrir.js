// Page de présentation : démo intégrée (la vraie appli en mode démo dans un iframe),
// chargée seulement quand elle approche de l'écran, et choix du jeu.
{
  const GAMES = ['pokemon', 'magic', 'yugioh', 'onepiece', 'lorcana'];
  const frame = document.getElementById('demo-frame');
  const full = document.getElementById('demo-full');
  const buttons = document.querySelectorAll('#demo .seg button');
  let current = 'pokemon';

  const url = (game) => `index.html?demo&game=${encodeURIComponent(game)}#demo`;
  const load = (game) => { frame.src = url(game); };

  if (frame) {
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          if (frame.getAttribute('src') === 'about:blank') load(current);
          io.disconnect();
        }
      }, { rootMargin: '300px' });
      io.observe(frame);
    } else {
      load(current);
    }
  }

  buttons.forEach((b) => b.addEventListener('click', () => {
    const game = b.dataset.game;
    if (!GAMES.includes(game)) return;
    buttons.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    if (full) full.href = url(game);
    if (game === current && frame.getAttribute('src') !== 'about:blank') return;
    current = game;
    load(game);
  }));
}
