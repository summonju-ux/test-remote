// Page de présentation : démo intégrée, chargée quand elle devient visible.
{
  const frame = document.getElementById('demo-frame');
  const load = (game) => { frame.src = `./?demo&game=${encodeURIComponent(game)}#demo`; };
  // la démo de la section ne démarre que lorsqu'elle devient visible
  const io = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting) && frame.src === 'about:blank') { load('pokemon'); io.disconnect(); }
  }, { rootMargin: '200px' });
  io.observe(frame);
  document.querySelectorAll('.seg button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.seg button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    load(b.dataset.game);
  }));
}
