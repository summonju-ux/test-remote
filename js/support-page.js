// Page CardScan Dock : petites interactions (sélecteur de format, animations au défilement).
(function () {
  document.documentElement.classList.add('js');

  var draws = document.querySelectorAll('.draw');
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || !('IntersectionObserver' in window)) {
    draws.forEach(function (d) { d.classList.add('in'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { threshold: 0.2 });
    draws.forEach(function (d) { io.observe(d); });
  }

  var fmts = {
    a: { w: '88', h: '63', txt: '<strong>63 × 88 mm, par défaut</strong> — Pokémon, Magic, One Piece, Lorcana.' },
    b: { w: '86', h: '59', txt: '<strong>59 × 86 mm</strong> — Yu-Gi-Oh!, à choisir dans le Personnaliseur.' }
  };
  var btns = document.querySelectorAll('.seg button');
  var A = document.getElementById('fmt-a'), B = document.getElementById('fmt-b');
  btns.forEach(function (b) {
    b.addEventListener('click', function () {
      var k = b.getAttribute('data-fmt');
      btns.forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      A.setAttribute('fill-opacity', k === 'a' ? '.6' : '0');
      A.setAttribute('stroke-dasharray', k === 'a' ? '' : '5 4');
      A.setAttribute('stroke-width', k === 'a' ? '2' : '1.6');
      B.setAttribute('fill-opacity', k === 'b' ? '.6' : '0');
      B.setAttribute('stroke-dasharray', k === 'b' ? '' : '5 4');
      B.setAttribute('stroke-width', k === 'b' ? '2' : '1.6');
      if (k === 'b') A.parentNode.insertBefore(B, A.nextSibling); else B.parentNode.insertBefore(A, B.nextSibling);
      document.getElementById('fmt-w').textContent = fmts[k].w;
      document.getElementById('fmt-h').textContent = fmts[k].h;
      document.getElementById('fmt-games').innerHTML = fmts[k].txt;
    });
  });
})();
