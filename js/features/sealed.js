// Module « sealed » : produits scellés (coffrets, displays, boosters, decks…) et leur cote Cardmarket.
// Données : data/sealed-<jeu>.json, produites par tools/build-sealed.mjs à partir des fichiers publics de Cardmarket
//   { date, categories: [categoryName], products: [[idProduct, nom, iCat, tendance, moy7j, moy30j, plusBas, 'AAAA-MM', moyenne]] }
// Un produit ajouté à la collection est une « carte » { kind: 'sealed', id: 'sealed-<idProduct>', … } :
// la fiche, la collection et « Actualiser les cotes » (priceProviders) le traitent comme une carte.
import { $, esc, eur, GAME_LABEL, GAMES, CM_GAME, isGame, hooks, on } from '../core.js';

const PAGE = 60;
const STALE_MS = 10 * 60 * 1000; // au-delà, « Actualiser les cotes » relit le fichier sans cache HTTP

/* ---------- Icônes (SVG au trait, viewBox 24) ---------- */
const ICONS = {
  booster: '<path d="M6 3.5l1.5 1 1.5-1 1.5 1 1.5-1 1.5 1 1.5-1 1.5 1 1.5-1v17l-1.5-1-1.5 1-1.5-1-1.5 1-1.5-1-1.5 1-1.5-1-1.5 1z"/><path d="M9 10.5h6M9 13.5h4"/>',
  display: '<rect x="3" y="9" width="18" height="11" rx="1.5"/><path d="M6 9V5.5h3V9M10.5 9V4h3v5M15 9V5.5h3V9M3 13h18"/>',
  box: '<path d="M4 9.5h16V20H4z"/><path d="M2.5 5.5h19v4h-19zM10 13.5h4"/>',
  deck: '<rect x="8" y="3.5" width="11" height="15" rx="1.5"/><path d="M5 6.5v12A2 2 0 0 0 7 20.5h9"/><path d="M11.5 8.5l2.5 2.5-2.5 2.5"/>',
  tin: '<ellipse cx="12" cy="7" rx="8" ry="3"/><path d="M4 7v10c0 1.7 3.6 3 8 3s8-1.3 8-3V7M4 10.5c0 1.7 3.6 3 8 3s8-1.3 8-3"/>',
  blister: '<rect x="5" y="2.5" width="14" height="19" rx="1.5"/><path d="M10.5 5.5h3"/><rect x="8" y="9" width="8" height="9.5" rx="1"/>',
  promo: '<path d="M12 3.5l2.5 5 5.5.8-4 3.9.9 5.5L12 16.1l-4.9 2.6.9-5.5-4-3.9 5.5-.8z"/>',
  gift: '<rect x="3.5" y="9" width="17" height="4" rx=".5"/><path d="M5 13v7.5h14V13M12 9v11.5M12 9C10.5 5.5 7 5 7 7.2 7 8.6 9.5 9 12 9zm0 0c1.5-3.5 5-4 5-1.8C17 8.6 14.5 9 12 9z"/>',
  special: '<rect x="3.5" y="4" width="17" height="16" rx="2"/><path d="M8 4v16M3.5 9H8M12 10l1.2 2.3 2.5.4-1.8 1.8.4 2.5-2.3-1.2-2.3 1.2.4-2.5-1.8-1.8 2.5-.4z"/>',
};
const VIEW_ICON = '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 2.8l8.5 4.6v9.2L12 21.2l-8.5-4.6V7.4z"/><path d="M3.5 7.4L12 12l8.5-4.6M12 12v9.2M7.8 5.1l8.5 4.6"/></svg>';
const svg = (k, cls = '') => `<svg class="${cls}" aria-hidden="true" viewBox="0 0 24 24">${ICONS[k] || ICONS.box}</svg>`;

/* ---------- Catégories Cardmarket -> libellé français + icône ---------- */
const CAT = {
  'Magic Booster': ['Booster', 'booster'], 'Magic the Gathering Boosters': ['Booster', 'booster'],
  'Magic Display': ['Display', 'display'], 'Magic Theme Deck Display': ['Display de decks', 'display'],
  'Magic Fatpack': ['Fat Pack / Bundle', 'box'], 'Magic Intropack': ['Intro Pack', 'deck'],
  'Magic Starter Deck': ['Deck de démarrage', 'deck'], 'Magic TournamentPack': ['Tournament Pack', 'deck'],
  'MtG Set': ['Secret Lair et séries spéciales', 'special'],
  'Yugioh Booster': ['Booster', 'booster'], 'Yugioh Display': ['Display', 'display'],
  'Yugioh Structure Deck': ['Structure Deck', 'deck'], 'Yugioh Starter Deck': ['Deck de démarrage', 'deck'],
  'Yugioh Special Edition': ['Édition spéciale', 'special'], 'Yugioh Promo Products': ['Produits promo', 'promo'],
  'Yugioh Collector Tins': ['Tin', 'tin'],
  'Pokémon Booster': ['Booster', 'booster'], 'Pokémon Display': ['Display', 'display'],
  'Pokémon Elite Trainer Boxes': ['Coffret Dresseur d\'élite (ETB)', 'box'], 'Pokémon Box Set': ['Coffret / collection', 'gift'],
  'Pokémon Tins': ['Tin', 'tin'], 'Pokémon Blisters': ['Blister', 'blister'], 'Pokémon Theme Decks': ['Deck à thème', 'deck'],
  'Pokémon Trainer Kits': ['Kit du dresseur', 'deck'], 'PCG Set': ['Coffret / collection', 'gift'],
  'One Piece Booster': ['Booster', 'booster'], 'One Piece Booster Boxes': ['Display', 'display'],
  'One Piece Preconstructed Decks': ['Deck préconstruit', 'deck'], 'One Piece Promo Products': ['Produits promo', 'promo'],
  'Lorcana Booster': ['Booster', 'booster'], 'Lorcana Booster Boxes': ['Display', 'display'],
  'Lorcana Starter Decks': ['Deck de démarrage', 'deck'], 'Lorcana Box Set': ['Coffret / collection', 'gift'],
  'Lorcana Gift Set': ['Coffret cadeau', 'gift'], 'Lorcana Sets': ['Coffret collector', 'special'],
};
function catInfo(name) {
  if (Object.hasOwn(CAT, name)) return CAT[name];
  const n = name.toLowerCase();
  if (/display|booster box/.test(n)) return ['Display', 'display'];
  if (/booster/.test(n)) return ['Booster', 'booster'];
  if (/tin/.test(n)) return ['Tin', 'tin'];
  if (/blister/.test(n)) return ['Blister', 'blister'];
  if (/deck|kit|starter/.test(n)) return ['Deck', 'deck'];
  if (/promo/.test(n)) return ['Produits promo', 'promo'];
  return ['Coffret / collection', 'box'];
}

/* ---------- Données ---------- */
const norm = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const frDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('/') : '');
const cache = new Map(); // jeu -> { at, promise }

/** Valide le fichier : rien d'inattendu n'entre dans l'interface. */
function parse(raw, game) {
  if (!raw || !Array.isArray(raw.categories) || !Array.isArray(raw.products)) throw new Error('fichier illisible');
  const cats = raw.categories.map((c) => { const name = String(c).slice(0, 80); const [label, icon] = catInfo(name); return { name, label, icon }; });
  const products = [];
  for (const r of raw.products) {
    if (!Array.isArray(r) || !Number.isInteger(r[0]) || r[0] <= 0 || typeof r[1] !== 'string' || !Number.isInteger(r[2]) || !cats[r[2]]) continue;
    const name = r[1].slice(0, 200);
    const cat = cats[r[2]];
    products.push({ idProduct: r[0], name, cat, trend: num(r[3]), avg7: num(r[4]), avg30: num(r[5]), low: num(r[6]),
      added: typeof r[7] === 'string' && /^\d{4}-\d{2}$/.test(r[7]) ? r[7] : '', avg: num(r[8]),
      key: norm(`${name} ${cat.label}`) });
  }
  return { game, date: typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? raw.date : '', cats, products,
    byId: new Map(products.map((p) => [p.idProduct, p])) };
}

function loadGame(game, fresh = false) {
  const c = cache.get(game);
  if (c && !(fresh && Date.now() - c.at > STALE_MS)) return c.promise;
  const promise = fetch(`data/sealed-${game}.json`, fresh ? { cache: 'no-cache' } : {})
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then((raw) => parse(raw, game));
  promise.catch(() => cache.delete(game)); // un échec ne reste pas en cache
  cache.set(game, { at: Date.now(), promise });
  return promise;
}

const mainOf = (p) => p.trend ?? p.avg30 ?? p.avg ?? null;

/** Produit -> « carte » utilisable par la fiche, la collection et l'actualisation des cotes. */
function toCard(p, data) {
  const prices = [
    ['Prix tendance', p.trend], ['Prix de vente moyen', p.avg], ['Moyenne 7 jours', p.avg7], ['Moyenne 30 jours', p.avg30], ['Prix le plus bas', p.low],
  ].filter(([, v]) => v !== null).map(([label, value]) => ({ label, value }));
  const main = mainOf(p);
  const mainRow = prices.find((x) => x.value === main && x.label !== 'Prix le plus bas');
  if (mainRow) mainRow.main = true;
  const trend = [['−30 j', p.avg30], ['−7 j', p.avg7], ['Tendance', p.trend]].filter(([, v]) => v !== null).map(([label, v]) => ({ label, v }));
  return {
    kind: 'sealed', game: data.game, id: `sealed-${p.idProduct}`, idProduct: p.idProduct,
    name: p.name, set: p.cat.label, category: p.cat.name, number: '', rarity: '',
    image: null, imageLarge: null, editions: [], // pas d'éditions : masque « Toutes les éditions » dans la fiche
    prices, mainPrice: main, trend,
    cardmarketUrl: `https://www.cardmarket.com/fr/${CM_GAME[data.game]}/Products/Search?searchString=${encodeURIComponent(p.name)}`,
    updatedAt: frDate(data.date),
  };
}

/* ---------- Vue ---------- */
const S = { game: null, q: '', cat: '', sort: 'recent', shown: PAGE, data: null, seq: 0 };
let root = null;

const SORTS = [['recent', 'Plus récents'], ['price-desc', 'Prix décroissant'], ['price-asc', 'Prix croissant'], ['name', 'Nom (A → Z)']];
const collator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });

function filtered() {
  const d = S.data;
  if (!d) return [];
  const words = norm(S.q).split(/\s+/).filter(Boolean);
  let list = d.products.filter((p) => (!S.cat || p.cat.label === S.cat) && words.every((w) => p.key.includes(w)));
  const price = (p) => mainOf(p);
  if (S.sort === 'name') list = [...list].sort((a, b) => collator.compare(a.name, b.name));
  else if (S.sort === 'price-desc' || S.sort === 'price-asc') {
    const dir = S.sort === 'price-desc' ? -1 : 1;
    list = [...list].sort((a, b) => { const x = price(a), y = price(b); if (x === null) return y === null ? 0 : 1; if (y === null) return -1; return (x - y) * dir; });
  } // 'recent' : ordre du fichier (date d'ajout sur Cardmarket, puis identifiant décroissant)
  return list;
}

function rowHtml(p) {
  const main = mainOf(p);
  const priceHtml = main !== null ? eur(main) : p.low !== null ? `<small class="from">dès</small>${eur(p.low)}` : '—';
  const sub = p.avg !== null && p.avg !== main ? `<small>moy. ${eur(p.avg)}</small>` : p.avg30 !== null ? `<small>30 j ${eur(p.avg30)}</small>` : '<small>&nbsp;</small>';
  return `<button type="button" class="card-row sealed-row" data-id="${p.idProduct}">
    <span class="sealed-tile sealed-${p.cat.icon}">${svg(p.cat.icon)}</span>
    <span class="meta"><span class="name">${esc(p.name)}</span><span class="set">${esc(p.cat.label)}${p.added && p.added > '2008' ? ` · ${esc(p.added.slice(5))}/${esc(p.added.slice(0, 4))}` : ''}</span></span>
    <span class="price">${priceHtml}${sub}</span>
  </button>`;
}

function renderChips() {
  const box = $('.sealed-chips', root);
  if (!S.data) { box.innerHTML = ''; return; }
  const counts = new Map();
  for (const p of S.data.products) {
    const c = counts.get(p.cat.label) || { n: 0, icon: p.cat.icon };
    c.n++; counts.set(p.cat.label, c);
  }
  const chips = [['', S.data.products.length, null], ...[...counts].sort((a, b) => b[1].n - a[1].n).map(([l, c]) => [l, c.n, c.icon])];
  if (S.cat && !counts.has(S.cat)) S.cat = '';
  box.innerHTML = chips.map(([label, n, icon]) => `<button type="button" class="sealed-chip" data-cat="${esc(label)}" aria-pressed="${S.cat === label}">
    ${icon ? svg(icon) : ''}<span>${label ? esc(label) : 'Tout'}</span><span class="n">${n.toLocaleString('fr-FR')}</span></button>`).join('');
}

function renderList() {
  const list = $('.sealed-list', root);
  const status = $('.sealed-status', root);
  if (!S.data) return;
  const all = filtered();
  const items = all.slice(0, S.shown);
  const date = frDate(S.data.date);
  status.textContent = `${all.length.toLocaleString('fr-FR')} produit${all.length > 1 ? 's' : ''}${S.q.trim() ? ` pour « ${S.q.trim()} »` : ''}${date ? ` · prix du ${date}` : ''}`;
  list.innerHTML = items.length
    ? items.map(rowHtml).join('') + (all.length > items.length
      ? `<button type="button" class="btn ghost sealed-more" data-more>Afficher plus (${(all.length - items.length).toLocaleString('fr-FR')} restants)</button>` : '')
    : `<p class="empty">Aucun produit scellé ${S.q ? `ne correspond à « ${esc(S.q.trim())} »` : 'dans cette catégorie'}.<br>Essayez un autre mot (en anglais, comme sur Cardmarket : « booster box », « tin »…).</p>`;
  $('.sealed-date', root).textContent = date || 'date inconnue';
}

async function selectGame(game) {
  if (!isGame(game)) return;
  S.game = game; S.shown = PAGE;
  root.querySelectorAll('.sealed-games [data-game]').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.game === game)));
  const seq = ++S.seq;
  S.data = null;
  $('.sealed-list', root).innerHTML = '<p class="empty">Chargement du catalogue…</p>';
  $('.sealed-chips', root).innerHTML = '';
  $('.sealed-status', root).textContent = `Chargement des produits scellés ${GAME_LABEL[game]}…`;
  try {
    const data = await loadGame(game);
    if (seq !== S.seq) return;
    S.data = data;
    renderChips(); renderList();
  } catch {
    if (seq !== S.seq) return;
    $('.sealed-status', root).textContent = 'Catalogue indisponible.';
    $('.sealed-list', root).innerHTML = '<p class="empty">Impossible de charger le catalogue des produits scellés (hors ligne ?).<br><button type="button" class="btn" data-retry>Réessayer</button></p>';
  }
}

function mount(el) {
  root = el;
  el.innerHTML = `<div class="sealed">
    <header class="sealed-head">
      <h2>Produits scellés</h2>
      <p>Coffrets, displays, boosters, decks, tins : estimez vos produits scellés et suivez leur cote dans votre collection.</p>
    </header>
    <div class="sealed-games" role="radiogroup" aria-label="Jeu des produits scellés">
      ${GAMES.map((g) => `<button type="button" role="radio" data-game="${g}" aria-checked="false">${esc(GAME_LABEL[g])}</button>`).join('')}
    </div>
    <form class="sealed-search" role="search">
      <label class="visually-hidden" for="sealed-q">Rechercher un produit scellé</label>
      <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>
      <input id="sealed-q" type="search" placeholder="Elite Trainer Box, booster box, 151…" autocomplete="off" enterkeyhint="search" maxlength="80">
    </form>
    <div class="sealed-chips" role="group" aria-label="Catégories"></div>
    <div class="sealed-bar">
      <p class="sealed-status" aria-live="polite"></p>
      <label class="sealed-sort"><span>Trier</span>
        <select>${SORTS.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select>
      </label>
    </div>
    <div class="sealed-list results"></div>
    <p class="note sealed-note">Prix Cardmarket (price guide du <span class="sealed-date">…</span>), produits en anglais par défaut ; la langue et l'édition changent le prix.
      Cardmarket ne publie pas de moyenne sur 7 ou 30 jours pour les produits scellés : ajoutez-les à votre collection pour suivre leur cote à chaque actualisation.</p>
  </div>`;

  let t = 0;
  const input = $('#sealed-q', el);
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { S.q = input.value; S.shown = PAGE; renderList(); }, 150); });
  $('.sealed-search', el).addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(t); S.q = input.value; S.shown = PAGE; renderList(); input.blur(); });
  $('.sealed-sort select', el).addEventListener('change', (e) => { S.sort = SORTS.some(([v]) => v === e.target.value) ? e.target.value : 'recent'; S.shown = PAGE; renderList(); });
  el.addEventListener('click', (e) => {
    const g = e.target.closest('.sealed-games [data-game]');
    if (g) { if (g.dataset.game !== S.game) { S.cat = ''; selectGame(g.dataset.game); } return; }
    const chip = e.target.closest('.sealed-chip');
    if (chip) { S.cat = chip.dataset.cat; S.shown = PAGE; renderChips(); renderList(); return; }
    if (e.target.closest('[data-more]')) { S.shown += PAGE; renderList(); return; }
    if (e.target.closest('[data-retry]')) { selectGame(S.game); return; }
    const row = e.target.closest('.sealed-row');
    if (row && S.data) {
      const p = S.data.byId.get(Number(row.dataset.id));
      if (p) app.openDetail(toCard(p, S.data));
    }
  });
  // flèches gauche/droite dans le sélecteur de jeu (radiogroup)
  $('.sealed-games', el).addEventListener('keydown', (e) => {
    if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const i = GAMES.indexOf(S.game) + (e.key === 'ArrowRight' ? 1 : -1);
    const g = GAMES[(i + GAMES.length) % GAMES.length];
    S.cat = ''; selectGame(g);
    $(`.sealed-games [data-game="${g}"]`, el).focus();
  });
}

let app;
export function init(a) {
  app = a;
  hooks.views.push({
    id: 'sealed', label: 'Scellés', icon: VIEW_ICON, mount,
    show() { if (!S.game) selectGame(isGame(app.state?.game) ? app.state.game : 'pokemon'); },
  });
  // le jeu choisi en haut de l'appli est repris s'il change pendant qu'on est ailleurs
  on('game:change', ({ game }) => {
    if (!root || !S.game || game === S.game) return;
    S.cat = '';
    if (root.classList.contains('active')) selectGame(game); else S.game = null; // rechargé à la prochaine ouverture
  });

  hooks.priceProviders.push({
    test: (c) => c?.kind === 'sealed',
    async fetch(c) {
      const id = Number(/^sealed-(\d+)$/.exec(String(c.id))?.[1]);
      if (!isGame(c.game) || !id) return null;
      const data = await loadGame(c.game, true);
      const p = data.byId.get(id);
      return p ? toCard(p, data) : null;
    },
  });

  hooks.detailSections.push({
    id: 'sealed-info', order: 5,
    render(card) {
      if (card.kind !== 'sealed') return '';
      return `<p class="note sealed-detail-note">Produit scellé · prix Cardmarket (price guide${card.updatedAt ? ` du ${esc(card.updatedAt)}` : ''}), produits en anglais par défaut ; la langue et l'édition changent le prix.
        Le prix tendance sert à la valeur de votre collection.</p>`;
    },
  });
}
