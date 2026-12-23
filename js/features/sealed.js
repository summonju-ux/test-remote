// Module « sealed » : produits scellés (coffrets, displays, boosters, decks…) et leur cote Cardmarket.
// Données : data/sealed-<jeu>.json, produites par tools/build-sealed.mjs à partir des fichiers publics de Cardmarket
//   { date, categories: [categoryName], products: [[idProduct, nom, iCat, tendance, moy7j, moy30j, plusBas, 'AAAA-MM', moyenne]] }
// Un produit ajouté à la collection est une « carte » { kind: 'sealed', id: 'sealed-<idProduct>', … } :
// la fiche, la collection et « Actualiser les cotes » (priceProviders) le traitent comme une carte.
import { $, esc, eur, GAME_LABEL, CM_GAME, isGame, hooks, on } from '../core.js';
import { safeImage } from '../api.js';
import { packHtml, packShape } from '../pack.js';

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
  'Riftbound Booster': ['Booster', 'booster'], 'Riftbound Display': ['Display', 'display'],
  'Riftbound Champion Decks': ['Deck de champion', 'deck'], 'Riftbound Riftbound Box Sets': ['Coffret / collection', 'gift'],
  'RB Set': ['Coffret collector', 'special'],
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

/* ---------- Type de produit (étiquette) et rang de tri ---------- */
// Noms Cardmarket quasi identiques (« … Booster Box » / « … Booster Box Case ») : une étiquette courte les distingue.
// rang : ordre par défaut à date égale (la display avant le booster, avant la caisse de 6 ou 12 displays…)
function productType(name, cat) {
  const n = name.toLowerCase();
  const x = /\((\d+)\s*x\b/i.exec(name) || /\b(\d+)\s*(?:booster box|display)e?s?\s+case\b/i.exec(name);
  if (/\bcase\b/.test(n)) return { label: `Caisse${x ? ` ×${x[1]}` : ''}`, rank: 6 };
  if (cat.icon === 'display' || /booster box|\bdisplay\b/.test(n)) return { label: /collector/.test(n) ? 'Display collector' : 'Display', rank: 0 };
  if (/elite trainer box|\betb\b/.test(n)) return { label: 'ETB', rank: 1 };
  if (/bundle|fat ?pack/.test(n)) return { label: 'Bundle', rank: 2 };
  if (cat.icon === 'booster' || /\bbooster\b/.test(n)) return { label: /sleeved/.test(n) ? 'Booster (blister)' : 'Booster', rank: 3 };
  if (cat.icon === 'tin' || /\btin\b/.test(n)) return { label: 'Tin', rank: 4 };
  if (cat.icon === 'deck' || /\bdeck\b/.test(n)) return { label: 'Deck', rank: 4 };
  if (cat.icon === 'blister') return { label: 'Blister', rank: 4 };
  return { label: cat.label.split(' / ')[0], rank: 5 };
}
const regionOf = (name) => (/non-english/i.test(name) ? 'Non anglais' : /asia/i.test(name) ? 'Asie' : /\bjapanese\b|\bJP\b/.test(name) ? 'Japonais' : '');

/* ---------- Données ---------- */
const norm = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
/** Forme compacte pour la recherche : « OP-05 », « op 05 » et « OP05 » se rejoignent. */
const compact = (s) => norm(s).replace(/[^a-z0-9]+/g, '');

/* Codes d'extension One Piece (OP05, EB01, ST10, PRB01…) d'après la base locale de cartes (data/onepiece.json). */
let opCodes = null;
function loadOpCodes() {
  if (!opCodes) {
    opCodes = fetch('data/onepiece.json').then((r) => (r.ok ? r.json() : null)).then((base) => {
      const out = [];
      if (!base || !Array.isArray(base.sets) || !Array.isArray(base.cards)) return out;
      const counts = base.sets.map(() => new Map());
      for (const row of base.cards) {
        const m = Array.isArray(row) && /^([A-Z]+\d+)-/.exec(String(row[3]));
        if (m && counts[row[2]]) counts[row[2]].set(m[1], (counts[row[2]].get(m[1]) || 0) + 1);
      }
      // un code n'appartient qu'à l'extension où il est le plus présent (les rééditions partagent des codes)
      const owner = new Map();
      base.sets.forEach((name, i) => {
        const st = /^Starter Deck (\d+)\b/i.exec(name);
        if (st) { out.push([String(name), `ST${st[1].padStart(2, '0')}`]); return; }
        const [code, n] = [...counts[i]].sort((a, b) => b[1] - a[1])[0] || [];
        if (code && (!owner.has(code) || owner.get(code).n < n)) owner.set(code, { name: String(name), n });
      });
      for (const [code, { name }] of owner) out.push([name, code]);
      out.push(['Premium Booster -The Best- Vol. 2', 'PRB02'], ['Premium Booster -The Best-', 'PRB01']);
      // noms les plus longs d'abord (« … Vol. 2 » avant « … »)
      return out.map(([name, code]) => [norm(name).replace(/[^a-z0-9]+/g, ' ').trim(), code])
        .filter(([name]) => name.length > 3).sort((a, b) => b[0].length - a[0].length);
    }).catch(() => []);
  }
  return opCodes;
}
const codeFor = (codes, name) => {
  const n = norm(name).replace(/[^a-z0-9]+/g, ' ');
  return codes.find(([setName]) => n.includes(setName))?.[1] || '';
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const frDate = (d) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('/') : '');
const cache = new Map(); // jeu -> { at, promise }

/** Valide le fichier : rien d'inattendu n'entre dans l'interface. */
let artP = null; // data/sealed-art.json, partagé par les jeux (tools/build-sealed-art.mjs)
const loadArt = () => (artP ||= fetch('data/sealed-art.json').then((r) => (r.ok ? r.json() : null)).catch(() => null).then((a) => { if (!a) artP = null; return a; }));
/** Visuel d'un produit : image officielle propre au produit, sinon illustration de son extension. */
function artOf(art, idProduct, idExp) {
  const i = art?.p?.[idProduct] ?? art?.e?.[idExp];
  const a = Number.isInteger(i) ? art.arts?.[i] : null;
  if (!Array.isArray(a) || !safeImage(a[0])) return null;
  return { src: safeImage(a[0]), name: String(a[1] || '').slice(0, 80), kind: a[2] === 'set' ? 'set' : 'card' };
}

function parse(raw, game, codes = [], art = null) {
  if (!raw || !Array.isArray(raw.categories) || !Array.isArray(raw.products)) throw new Error('fichier illisible');
  const cats = raw.categories.map((c) => { const name = String(c).slice(0, 80); const [label, icon] = catInfo(name); return { name, label, icon }; });
  const products = [];
  for (const r of raw.products) {
    if (!Array.isArray(r) || !Number.isInteger(r[0]) || r[0] <= 0 || typeof r[1] !== 'string' || !Number.isInteger(r[2]) || !cats[r[2]]) continue;
    const name = r[1].slice(0, 200);
    const cat = cats[r[2]];
    const type = productType(name, cat);
    const region = regionOf(name);
    const code = codes.length ? codeFor(codes, name) : '';
    const visual = artOf(art, r[0], r[9]);
    products.push({ idProduct: r[0], name, cat, type, region, code, visual, pack: packShape(cat.icon, type.label), trend: num(r[3]), avg7: num(r[4]), avg30: num(r[5]), low: num(r[6]),
      added: typeof r[7] === 'string' && /^\d{4}-\d{2}$/.test(r[7]) ? r[7] : '', avg: num(r[8]),
      key: norm(`${name} ${cat.label} ${type.label} ${code}`), ckey: compact(`${name} ${code}`) });
  }
  return { game, date: typeof raw.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.date) ? raw.date : '', cats, products,
    byId: new Map(products.map((p) => [p.idProduct, p])) };
}

function loadGame(game, fresh = false) {
  const c = cache.get(game);
  if (c && !(fresh && Date.now() - c.at > STALE_MS)) return c.promise;
  const promise = Promise.all([
    fetch(`data/sealed-${game}.json`, fresh ? { cache: 'no-cache' } : {}).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }),
    game === 'onepiece' ? loadOpCodes() : [],
    loadArt(),
  ]).then(([raw, codes, art]) => parse(raw, game, codes, art?.games?.[game]));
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
    image: p.visual?.src || null, imageLarge: p.visual?.src || null, editions: [],
    pack: p.pack, artKind: p.visual?.kind, artName: p.visual?.name, // pas d'éditions : masque « Toutes les éditions » dans la fiche
    prices, mainPrice: main, trend,
    cardmarketUrl: `https://www.cardmarket.com/fr/${CM_GAME[data.game]}/Products/Search?searchString=${encodeURIComponent(p.name)}`,
    updatedAt: frDate(data.date),
    priceDate: /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : undefined,
    priceSource: 'le relevé quotidien Cardmarket',
  };
}

/* ---------- Vue ---------- */
const S = { game: null, q: '', cat: '', sort: 'relevance', shown: PAGE, data: null, seq: 0 };
let root = null;

const SORTS = [['relevance', 'Pertinence'], ['recent', 'Plus récents'], ['price-desc', 'Prix décroissant'], ['price-asc', 'Prix croissant'], ['name', 'Nom (A → Z)']];
const collator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });

function filtered() {
  const d = S.data;
  if (!d) return [];
  // mots : « op-05 » / « op 05 » / « op05 » sont rapprochés de leur forme compacte
  const q = norm(S.q).replace(/\b([a-z]{1,4})[\s-]+(\d{1,3})\b/g, '$1$2');
  const words = q.split(/\s+/).filter(Boolean);
  const hit = (p, w) => p.key.includes(w) || p.ckey.includes(w.replace(/[^a-z0-9]+/g, ''));
  let list = d.products.filter((p) => (!S.cat || p.cat.label === S.cat) && words.every((w) => hit(p, w)));
  const price = (p) => mainOf(p);
  if (S.sort === 'relevance') {
    // sans recherche : les plus récents d'abord ; à date égale (ou avec une recherche), display avant booster
    // avant caisse, version anglaise avant les autres
    const idx = new Map(d.products.map((p, i) => [p, i]));
    const reg = (p) => (p.region ? 1 : 0);
    list = [...list].sort(words.length
      ? (a, b) => reg(a) - reg(b) || a.type.rank - b.type.rank || idx.get(a) - idx.get(b)
      : (a, b) => (b.added || '').localeCompare(a.added || '') || reg(a) - reg(b) || a.type.rank - b.type.rank || idx.get(a) - idx.get(b));
  } else if (S.sort === 'name') list = [...list].sort((a, b) => collator.compare(a.name, b.name));
  else if (S.sort === 'price-desc' || S.sort === 'price-asc') {
    const dir = S.sort === 'price-desc' ? -1 : 1;
    list = [...list].sort((a, b) => { const x = price(a), y = price(b); if (x === null) return y === null ? 0 : 1; if (y === null) return -1; return (x - y) * dir; });
  } // 'recent' : ordre du fichier (date d'ajout sur Cardmarket, puis identifiant décroissant)
  return list;
}

/** « Secret Lair Drop Series: Foo » : le préfixe commun passe en petit au-dessus, la partie distinctive reste lisible. */
function nameHtml(name) {
  const i = name.indexOf(': ');
  if (i < 8 || i > name.length - 5) return `<span class="sealed-row__name">${esc(name)}</span>`;
  return `<span class="sealed-row__pre">${esc(name.slice(0, i))}</span><span class="sealed-row__name">${esc(name.slice(i + 2))}</span>`;
}

function rowHtml(p) {
  const main = mainOf(p);
  const priceHtml = main !== null ? eur(main) : p.low !== null ? `<small class="from">dès</small>${eur(p.low)}` : '—';
  const sub = p.avg !== null && p.avg !== main ? `<small>moy. ${eur(p.avg)}</small>` : p.avg30 !== null ? `<small>30 j ${eur(p.avg30)}</small>` : '<small>&nbsp;</small>';
  const date = p.added && p.added > '2008' ? `${esc(p.added.slice(5))}/${esc(p.added.slice(0, 4))}` : '';
  return `<button type="button" class="sealed-row" data-id="${p.idProduct}">
    ${p.visual ? packHtml({ kind: 'sealed', game: S.game, image: p.visual.src, pack: p.pack, artKind: p.visual.kind }) : `<span class="sealed-tile sealed-${p.cat.icon}">${svg(p.cat.icon)}</span>`}
    <span class="sealed-row__meta">${nameHtml(p.name)}
      <span class="sealed-row__tags"><span class="tag sealed-type">${esc(p.type.label)}</span>${p.code ? `<span class="tag">${esc(p.code)}</span>` : ''}${p.region ? `<span class="tag tag--gold">${esc(p.region)}</span>` : ''}${date ? `<span class="sealed-row__date">${date}</span>` : ''}</span></span>
    <span class="sealed-row__price"><span class="price price--sm">${priceHtml}</span>${sub}</span>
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
  box.innerHTML = chips.map(([label, n, icon]) => `<button type="button" class="chip sealed-chip" data-cat="${esc(label)}" aria-pressed="${S.cat === label}">
    ${icon ? svg(icon) : ''}<span>${label ? esc(label) : 'Tout'}</span><span class="n">${n.toLocaleString('fr-FR')}</span></button>`).join('');
}

function renderList() {
  const list = $('.sealed-list', root);
  const status = $('.sealed-status', root);
  if (!S.data) return;
  const all = filtered();
  const items = all.slice(0, S.shown);
  const date = frDate(S.data.date);
  status.textContent = `${all.length.toLocaleString('fr-FR')} produit${all.length > 1 ? 's' : ''}${S.q.trim() ? ` pour « ${S.q.trim()} »` : ''}`;
  list.innerHTML = items.length
    ? items.map(rowHtml).join('') + (all.length > items.length
      ? `<button type="button" class="btn ghost sealed-more" data-more>Afficher plus (${(all.length - items.length).toLocaleString('fr-FR')} restants)</button>` : '')
    : `<div class="empty"><p class="empty__title">Aucun produit ${S.q ? `pour « ${esc(S.q.trim())} »` : 'dans cette catégorie'}</p>
      <p class="empty__text">Essayez un autre mot, en anglais comme sur Cardmarket (« booster box », « tin »…)${S.game === 'onepiece' ? ' ou un code (« OP-05 »)' : ''}.</p></div>`;
  $('.sealed-date', root).textContent = date || 'date inconnue';
}

async function selectGame(game) {
  if (!isGame(game)) return;
  S.game = game; S.shown = PAGE;
  const input = $('#sealed-q', root);
  if (input) input.placeholder = PLACEHOLDER[game] || 'Nom du produit';
  const seq = ++S.seq;
  S.data = null;
  $('.sealed-list', root).innerHTML = '<p class="sealed-loading" role="status">Chargement du catalogue…</p>';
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
    $('.sealed-list', root).innerHTML = '<div class="empty"><p class="empty__title">Catalogue indisponible</p><p class="empty__text">Impossible de charger les produits scellés (hors ligne ?).</p><button type="button" class="btn" data-retry>Réessayer</button></div>';
  }
}

const PLACEHOLDER = {
  pokemon: 'Elite Trainer Box, display, 151…', magic: 'Play Booster Box, Bundle, Secret Lair…', yugioh: 'Booster Box, Structure Deck, Tin…',
  onepiece: 'OP-05, Booster Box, Starter Deck…', lorcana: 'Booster Box, Illumineer\'s Trove…', riftbound: 'Booster Display, Champion Deck…',
};

function mount(el) {
  root = el;
  el.innerHTML = `<div class="sealed">
    <p class="screen-sub sealed-intro">Coffrets, displays, boosters, decks : leur cote Cardmarket, à suivre dans votre collection.</p>
    <form class="sealed-search xp-search" role="search">
      <label class="visually-hidden" for="sealed-q">Rechercher un produit scellé</label>
      <svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>
      <input id="sealed-q" class="input" type="search" placeholder="Nom du produit" autocomplete="off" enterkeyhint="search" maxlength="80">
    </form>
    <div class="sealed-chips" role="group" aria-label="Catégories"></div>
    <div class="sealed-bar">
      <p class="sealed-status" aria-live="polite"></p>
      <label class="sealed-sort"><span class="visually-hidden">Trier les produits</span>
        <select class="select">${SORTS.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('')}</select>
      </label>
    </div>
    <div class="sealed-list"></div>
    <p class="note sealed-note">Cotes Cardmarket (relevé quotidien du <span class="sealed-date">…</span>), produits en anglais par défaut ; la langue et l'édition changent le prix.
      Cardmarket ne publie pas de moyenne sur 7 ou 30 jours pour les produits scellés : la courbe vient de l'historique que CardScan relève chaque jour.</p>
  </div>`;

  let t = 0;
  const input = $('#sealed-q', el);
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => { S.q = input.value; S.shown = PAGE; renderList(); }, 150); });
  $('.sealed-search', el).addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(t); S.q = input.value; S.shown = PAGE; renderList(); input.blur(); });
  $('.sealed-sort select', el).addEventListener('change', (e) => { S.sort = SORTS.some(([v]) => v === e.target.value) ? e.target.value : 'relevance'; S.shown = PAGE; renderList(); });
  el.addEventListener('click', (e) => {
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
}

let app;
/** Volet affiché par l'onglet Explorer > Scellés (js/features/explore.js). */
export const pane = {
  mount,
  show() {
    const g = isGame(app?.state?.game) ? app.state.game : 'pokemon';
    if (S.game !== g) { S.cat = ''; selectGame(g); }
  },
  isVisible: () => false,
};

export function init(a) {
  app = a;
  // le jeu se choisit dans la barre du haut : repris tout de suite si le volet est visible, sinon à la prochaine ouverture
  on('game:change', ({ game }) => {
    if (!root || !S.game || game === S.game) return;
    S.cat = '';
    if (pane.isVisible()) selectGame(game); else S.game = null;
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
      return `<p class="note sealed-detail-note">Produit scellé · cote Cardmarket (relevé quotidien${card.updatedAt ? ` du ${esc(card.updatedAt)}` : ''}), produits en anglais par défaut ; la langue et l'édition changent le prix.
        Cette cote sert à calculer la valeur de votre collection.</p>`;
    },
  });
}

// Réutilisés par Explorer > Sorties (js/features/releases.js) : nouveautés scellées du catalogue.
export { loadGame as loadSealed, toCard as sealedToCard, rowHtml as sealedRowHtml };
