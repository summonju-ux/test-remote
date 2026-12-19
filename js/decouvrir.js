// Page de présentation.
// 1. Hero : reconstitution animée d'un scan (carte visée → bords détectés → reconnue → cote → ajoutée),
//    en boucle sur trois jeux. Purement décorative (aria-hidden, texte équivalent dans la légende),
//    en pause hors écran ou onglet masqué, figée sur l'état final si « mouvement réduit ».
//    Les cotes sont celles du jour, lues dans data/landing-prices.json (écrit par tools/build-prices.mjs
//    avec le price guide Cardmarket servi à l'appli) ; les valeurs ci-dessous ne servent qu'en secours.
// 2. Démo : la vraie appli en mode démo dans un iframe, lancée dès qu'elle apparaît à l'écran.

/* ---------------- 1. Séquence de scan du hero ---------------- */
{
  // Cartes réelles ; prix tendance Cardmarket de secours (price guide du 19/12/2026), remplacés au chargement
  const CARDS = [
    { game: 'pokemon', name: 'Charizard', alt: 'Dracaufeu', set: 'Base (BS) · n° 4/102', price: 224.45, secs: 1.7, img: 'landing/pokemon-base1-4.jpg' },
    { game: 'magic', name: 'The One Ring', alt: 'L\'Anneau Unique', set: 'The Lord of the Rings: Tales of Middle-earth (LTR) · n° 246', price: 108.01, secs: 1.9, img: 'landing/magic-ltr-246.jpg' },
    { game: 'lorcana', name: 'Mickey Mouse', alt: 'Brave Little Tailor', set: 'The First Chapter · n° 115', price: 4.76, secs: 1.6, img: 'demo/lorcana-crd_e74ef94562b9440e8dd95ada098728d6.jpg' },
  ];
  const eurFmt = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
  const cumul = () => CARDS.reduce((a, c, i) => (a.push((a[i - 1] || 0) + c.price), a), []);
  let totals = cumul();
  let animated = false;
  // Cotes du jour : légende datée, texte équivalent, et état figé (mouvement réduit) mis à jour
  fetch('data/landing-prices.json').then((r) => (r.ok ? r.json() : null)).then((d) => {
    if (!d || typeof d.prices !== 'object' || !/^\d{4}-\d{2}-\d{2}$/.test(d.date || '')) return;
    for (const c of CARDS) {
      const v = Number(d.prices[c.game]);
      if (Number.isFinite(v) && v > 0 && v < 1e7) c.price = Math.round(v * 100) / 100;
    }
    totals = cumul();
    const date = d.date.split('-').reverse().join('/');
    const when = document.getElementById('hero-price-date');
    if (when) when.textContent = `Prix Cardmarket du ${date}`;
    const sr = document.getElementById('hero-sr');
    if (sr) {
      sr.textContent = `Animation : un téléphone vise une carte, ses bords sont détectés, elle est reconnue en moins de deux secondes et sa cote s'affiche. `
        + `Charizard (Dracaufeu, Set de base) à ${eurFmt.format(CARDS[0].price)}, The One Ring à ${eurFmt.format(CARDS[1].price)}, `
        + `Mickey Mouse - Brave Little Tailor à ${eurFmt.format(CARDS[2].price)}, ajoutées une à une à la collection. Prix Cardmarket du ${date}.`;
    }
    if (!animated) { // scène figée : première carte affichée
      document.querySelectorAll('#scan .scan__price, #scan .scan__total').forEach((el) => { el.textContent = eurFmt.format(CARDS[0].price); });
    }
  }).catch(() => { /* hors ligne : valeurs de secours */ });
  // Repères d'une carte (ms depuis son entrée)
  const T = { detect: 650, match: 1150, ok: 1750, count: 1850, press: 3350, add: 3560, addDur: 650, exit: 5700, next: 6300 };
  const CYCLE = T.next * CARDS.length;

  const hero = document.getElementById('hero');
  const scan = document.getElementById('scan');
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');

  if (hero && scan && !reduce.matches && 'requestAnimationFrame' in window) {
    const $ = (s) => scan.querySelector(s);
    const cards = [...scan.querySelectorAll('.scan__card')];
    const frame = $('.scan__frame');
    const peek = $('.scan__peek');
    const coll = $('.scan__coll');
    const add = $('.scan__btn--add');
    const out = {
      state: $('.scan__state'), t: $('.scan__t'), thumb: $('.scan__thumb'), name: $('.scan__name'), alt: $('.scan__alt'),
      set: $('.scan__set'), price: $('.scan__price'), count: $('.scan__count'), total: $('.scan__total'),
    };
    const games = [...hero.querySelectorAll('.games-line li')];
    const eur = eurFmt;
    animated = true;
    const secs = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const easeOut = (x) => 1 - (1 - x) ** 3;
    const clamp01 = (x) => Math.min(1, Math.max(0, x));

    // Écrit seulement ce qui change (évite les recalculs de style inutiles)
    const memo = new Map();
    const text = (el, v) => { if (memo.get(el) !== v) { memo.set(el, v); el.textContent = v; } };
    const cls = (el, c, on) => { if (el.classList.contains(c) !== on) el.classList.toggle(c, on); };
    const attr = (el, a, v) => { if (el.getAttribute(a) !== v) el.setAttribute(a, v); };

    let shown = -1;
    const showCard = (i) => {
      if (shown === i) return;
      shown = i;
      const c = CARDS[i];
      hero.dataset.game = c.game;
      games.forEach((li) => cls(li, 'is-active', li.dataset.game === c.game));
      out.thumb.src = c.img;
      text(out.name, c.name); text(out.alt, c.alt); text(out.set, c.set);
    };

    // État complet de la scène pour un instant t de la boucle : la pause/reprise est triviale.
    const render = (t) => {
      const i = Math.floor(t / T.next) % CARDS.length;
      const lt = t % T.next;
      const c = CARDS[i];
      showCard(i);

      cards.forEach((el, k) => {
        const prev = k === (i + CARDS.length - 1) % CARDS.length;
        const inNow = k === i && lt < T.exit;
        const outNow = (k === i && lt >= T.exit) || (prev && lt < 500);
        // une carte qui revient en jeu repart d'en bas sans traverser l'écran
        if (!inNow && !outNow && el.classList.contains('is-out')) { el.classList.add('is-snap'); el.classList.remove('is-out'); void el.offsetWidth; el.classList.remove('is-snap'); }
        cls(el, 'is-in', inNow);
        cls(el, 'is-out', outNow);
      });

      const step = lt < T.detect ? 'aim' : lt < T.match ? 'detect' : lt < T.ok ? 'match' : lt < T.exit ? 'ok' : 'aim';
      attr(scan, 'data-step', step);
      text(out.state, { aim: 'Visez une carte', detect: 'Bords détectés', match: 'Reconnaissance…', ok: 'Carte reconnue' }[step]);
      cls(frame, 'is-on', lt >= T.detect && lt < T.exit);
      cls(frame, 'is-ok', lt >= T.ok && lt < T.exit);

      // Chronomètre réel : de la carte en place jusqu'à la cote affichée
      const stop = T.detect + c.secs * 1000;
      const el = lt < T.detect ? 0 : Math.min(lt, stop) - T.detect;
      text(out.t, `${secs.format(lt >= T.exit ? 0 : el / 1000)}\u00a0s`);

      cls(peek, 'is-up', lt >= T.ok && lt < T.exit);
      const p = clamp01((lt - T.count) / (stop - T.count));
      text(out.price, lt < T.count ? '…' : eur.format(Math.round(c.price * easeOut(p) * 100) / 100));

      cls(add, 'is-press', lt >= T.press && lt < T.press + 220);
      const before = totals[i - 1] || 0;
      const a = clamp01((lt - T.add) / T.addDur);
      cls(coll, 'is-on', lt >= T.add && lt < T.exit);
      if (lt >= T.add) {
        text(out.total, eur.format(Math.round((before + c.price * easeOut(a)) * 100) / 100));
        text(out.count, `(${i + 1})`);
      }
    };

    // Horloge virtuelle : n'avance que si la scène est visible et l'onglet affiché
    let origin = 0; let paused = 0; let raf = 0; let visible = false;
    // (l'horodatage de rAF peut précéder performance.now() : on ramène t dans [0, CYCLE[)
    const tick = (now) => { render((((now - origin) % CYCLE) + CYCLE) % CYCLE); raf = requestAnimationFrame(tick); };
    const play = () => {
      if (raf || !visible || document.hidden) return;
      const now = performance.now();
      origin = now - paused;
      raf = requestAnimationFrame(tick);
    };
    const pause = () => {
      if (!raf) return;
      cancelAnimationFrame(raf); raf = 0;
      paused = (performance.now() - origin) % CYCLE;
    };

    // Départ : scène vide sans transition, puis la première carte entre dans le cadre
    scan.classList.add('is-instant');
    render(CYCLE - 1);
    void scan.offsetWidth;
    scan.classList.remove('is-instant');
    if ('IntersectionObserver' in window) {
      new IntersectionObserver(([e]) => { visible = e.isIntersecting; visible ? play() : pause(); }, { threshold: 0.15 }).observe(scan);
    } else { visible = true; play(); }
    document.addEventListener('visibilitychange', () => (document.hidden ? pause() : play()));
    reduce.addEventListener?.('change', (e) => { if (e.matches) { pause(); visible = false; render(T.exit - 200); } });
  } else if (hero) {
    hero.querySelector('.games-line li[data-game="pokemon"]')?.classList.add('is-active');
  }
}

/* ---------------- 2. Démo en direct ---------------- */
{
  const GAMES = ['pokemon', 'magic', 'yugioh', 'onepiece', 'lorcana'];
  const frame = document.getElementById('demo-frame');
  const poster = document.getElementById('demo-poster');
  const playBtn = document.getElementById('demo-play');
  const hint = document.getElementById('demo-hint');
  const full = document.getElementById('demo-full');
  const buttons = document.querySelectorAll('#demo .seg button');
  let current = 'pokemon';

  const url = (game) => `index.html?demo&game=${encodeURIComponent(game)}#demo`;
  const started = () => frame.getAttribute('src') !== 'about:blank';
  const load = (game) => {
    if (poster && !poster.classList.contains('is-gone')) {
      poster.classList.add('is-loading');
      playBtn.querySelector('.poster__label').textContent = 'Chargement…';
      playBtn.disabled = true;
    }
    frame.src = url(game);
  };

  if (frame) {
    frame.addEventListener('load', () => {
      if (!started()) return;
      poster?.classList.add('is-gone');
      if (hint) hint.textContent = 'Démo en cours : de vraies cartes passent sous la caméra simulée.';
    });
    playBtn?.addEventListener('click', () => { if (!started()) load(current); });
    if ('IntersectionObserver' in window) {
      const io = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          if (!started()) load(current);
          io.disconnect();
        }
      }, { threshold: 0.3 });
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
    if (game === current && started()) return;
    current = game;
    load(game);
  }));
}
