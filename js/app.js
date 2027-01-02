import { searchCards, fetchCard, safeUrl, safeImage, largeImage, magicSameArt, magicFrPrints } from './api.js';
import { loadBase, analyze, recognize, photoSource, baseSize, baseError, setSize, editionsOf, fitQuad, frenchPrint, SURE, MAYBE } from './recognizer.js';
import { applyFr, applyEn, FR_CLEAR } from './fr-cards.js';
import { startDemo } from './demo.js';
import { $, esc, eur, today, withTimeout, GAME_LABEL, GAMES, CM_GAME, isGame, keyOf, unitValue, itemValue, hooks, emit, on, app, toast, initGamePicker, CONDITIONS, conditionOf, conditionOptions, CONDITION_HINT, LANGS } from './core.js';
import { initOnboarding } from './onboarding.js';
import { initFeatures } from './features/index.js';
import { cardHistory, peekHistory } from './history.js';
import { ebaySoldUrl, ebayAffiliate } from './ebay.js';
import { packHtml, packNote } from './pack.js';
const PRICE_SOURCE = { pokemon: 'le relevé quotidien Cardmarket', magic: 'Scryfall', yugioh: 'YGOPRODeck', onepiece: 'le relevé quotidien Cardmarket', lorcana: 'le relevé quotidien Cardmarket', riftbound: 'le relevé quotidien Cardmarket' };
/** Source affichée sous la fiche (les fiches enregistrées avant le lexique unique disent encore « price guide »). */
const sourceLabel = (card) => String(card.kind === 'sealed' ? 'le relevé quotidien Cardmarket' : card.priceSource || PRICE_SOURCE[card.game] || 'Cardmarket').replace(/price guide/g, 'relevé quotidien');
const STORE_KEY = 'cardscan.collection.v1';
const BATCH_KEY = 'cardscan.batch.v1';
const params = new URLSearchParams(location.search);
const DEMO_URL = location.hash === '#demo' || params.has('demo');
app.demo = DEMO_URL; // la démo n'écrit rien dans le stockage (voir core.store)

/* Stockage local : une valeur abîmée ou un stockage plein ne doit jamais empêcher l'appli de démarrer. */
function readList(key) {
  try {
    const v = JSON.parse(localStorage.getItem(key) || '[]');
    if (!Array.isArray(v)) return [];
    return v.filter((it) => it && typeof it.key === 'string' && it.card && isGame(it.card.game) && typeof it.card.id === 'string'
      && Number.isInteger(it.qty) && it.qty > 0)
      .map((it) => ({ ...it,
        buyPrice: Number.isFinite(it.buyPrice) ? it.buyPrice : undefined,
        notes: typeof it.notes === 'string' ? it.notes.slice(0, 500) : undefined,
        history: Array.isArray(it.history) ? it.history.filter((h) => h && Number.isFinite(h.v)) : [],
        card: { ...it.card,
          name: String(it.card.name ?? ''), set: String(it.card.set ?? ''), number: String(it.card.number ?? ''),
          mainPrice: Number.isFinite(it.card.mainPrice) ? it.card.mainPrice : null,
          prices: Array.isArray(it.card.prices) ? it.card.prices.filter((p) => p && Number.isFinite(p.value)) : [],
          trend: Array.isArray(it.card.trend) ? it.card.trend.filter((p) => p && Number.isFinite(p.v)) : [] } }));
  } catch { return []; }
}
function store(key, value) {
  if (DEMO_URL || app.demo) return true; // démo (?demo ou bouton) : rien n'est écrit
  try { localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value)); return true; } catch { return false; }
}

const state = {
  game: isGame(localStorage.getItem('cardscan.game')) ? localStorage.getItem('cardscan.game') : 'pokemon',
  results: [], resultsNotice: '',
  collection: readList(STORE_KEY),
  batch: DEMO_URL ? [] : readList(BATCH_KEY), // pile du mode support (« rafale ») ; la démo garde la sienne en mémoire
  support: params.has('support') || (!DEMO_URL && localStorage.getItem('cardscan.support') === '1'),
  zone: null,                       // coins mémorisés de la carte en mode support
  stream: null,
  searchSeq: 0, // seule la dernière recherche lancée a le droit d'afficher ses résultats
};

/* ---------------- Collection (stockée sur le téléphone) ---------------- */

function saveCollection() {
  if (!store(STORE_KEY, state.collection)) {
    const msg = 'Stockage du téléphone plein : la collection n\'a pas pu être enregistrée.';
    setStatus(msg); toast(msg, { tone: 'error' }); // visible quel que soit l'onglet
  }
  renderCollection();
  emit('collection:change', { items: state.collection });
}
function removeItem(item) {
  state.collection = state.collection.filter((x) => x !== item);
  saveCollection();
}
function findItem(card) { return state.collection.find((it) => it.key === keyOf(card)); }
function pushHistory(item, value) {
  if (value === null || value === undefined) return;
  const d = today();
  const last = item.history[item.history.length - 1];
  if (last && last.d === d) last.v = value; else item.history.push({ d, v: value });
  if (item.history.length > 365) item.history.shift();
}
function addToCollection(card, extra = {}) {
  let item = findItem(card);
  if (item) item.qty += 1;
  else {
    // langue d'impression connue (reconnue au scan, ou VF / VO choisie sur la fiche) : celle de l'exemplaire
    const lang = ['fr', 'en', 'ja'].includes(card.printLang) ? { lang: card.printLang } : {};
    item = { key: keyOf(card), card, qty: 1, addedAt: Date.now(), history: [], ...lang, ...extra };
    state.collection.unshift(item);
  }
  item.card = card;
  pushHistory(item, card.mainPrice);
  saveCollection();
  return item;
}

/* ---------------- Rendu ---------------- */

/** Nom français d'un Pokémon (champ facultatif `nameFr`, ajouté par la recherche). */
/** Nom affiché en premier : le nom français quand il existe, sinon le nom d'origine. */
const mainName = (card) => card.nameFr || card.name;
/** Nom d'origine (anglais), en second, quand le nom français passe devant. */
const origLine = (card, cls) => (card.nameFr && card.nameFr !== card.name ? `<span class="${cls}" lang="en">${esc(card.name)}</span>` : '');
/** Pictogrammes (pas de caractères ▲ ▼ ▣ : leur dessin change d'un téléphone à l'autre). */
const GLYPH = {
  up: '<svg class="glyph" aria-hidden="true" viewBox="0 0 24 24"><path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/></svg>',
  down: '<svg class="glyph" aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14M5.5 12.5 12 19l6.5-6.5"/></svg>',
  sealed: '<svg class="glyph-sealed" aria-hidden="true" viewBox="0 0 24 24"><path d="M12 2.8l8.5 4.6v9.2L12 21.2l-8.5-4.6V7.4z"/><path d="M3.5 7.4L12 12l8.5-4.6M12 12v9.2"/></svg>',
};
/** Variation en % : flèche + valeur, et le sens en toutes lettres pour les lecteurs d'écran. */
const deltaHtml = (p) => `${p > 0 ? GLYPH.up : GLYPH.down}<span class="visually-hidden">${p > 0 ? 'hausse de' : 'baisse de'}</span> ${Math.abs(p).toFixed(1).replace('.', ',')} %`;

function cardRow(card, { qty, delta, item } = {}) {
  const src = safeImage(card.image), large = src?.startsWith('data/') ? largeImage(card) : null;
  // miniature locale (100 px) : l'image nette sur les écrans denses, la miniature en secours
  const hd = large && large !== src ? ` srcset="${esc(src)} 1x, ${esc(large)} 2x" data-fallback="${esc(src)}"` : '';
  const img = packHtml(card) || (src ? `<img src="${esc(src)}"${hd} alt="" loading="lazy">`
    : `<div class="noimg">${card.kind === 'sealed' ? GLYPH.sealed : ''}</div>`);
  const price = item ? unitValue(item) : card.mainPrice;
  const badges = item ? hooks.rowBadges.map((f) => { try { return f(item) || ''; } catch { return ''; } }).join('') : '';
  const dHtml = delta ? `<small class="${delta > 0 ? 'up' : 'down'}">${deltaHtml(delta)}</small>`
    : ''; // le jeu n'est pas répété sur chaque ligne : l'écran est déjà filtré par jeu
  const priceHtml = Number.isFinite(price) ? `${card.priceFrom ? '<small class="from">dès</small> ' : ''}${eur(price)}${staleTag(card)}`
    : '<small class="card-row__noprice">Pas de cote</small>';
  return `<button type="button" class="card-row" data-key="${esc(keyOf(card))}">
    ${img}
    <span class="meta">
      <span class="name">${esc(mainName(card))}${qty > 1 ? `<span class="qty">×${qty}</span>` : ''}</span>
      ${origLine(card, 'alt-name')}
      <span class="set">${esc(card.set || '')}${card.number ? ' · ' + esc(card.number) : ''}${card.rarity ? ' · ' + esc(card.rarity) : ''}</span>
    </span>
    <span class="price">${priceHtml}${dHtml}${badges}</span>
  </button>`;
}

const RESULTS_PAGE = 60; // longues listes (codes d'extension « MH2 », « OP-05 »…) : par pages
function renderResults(query, heading, shown = RESULTS_PAGE) {
  const box = $('#results');
  const notice = state.resultsNotice ? `<p class="results__notice" role="note">${esc(state.resultsNotice)}</p>` : '';
  if (!state.results.length) {
    box.innerHTML = notice + (query ? `<div class="empty"><p class="empty__title">Aucune carte trouvée</p>
      <p class="empty__text">Rien pour « ${esc(query)} » dans les cartes ${esc(GAME_LABEL[state.game])}. Corrigez le nom ci-dessus ou changez de jeu (${WIDE.matches ? 'barre de gauche' : 'en haut de l\'écran'}).</p></div>` : '');
    return;
  }
  const n = state.results.length;
  const more = n - shown;
  box.dataset.query = query || '';
  box.innerHTML = `<h2>${heading ? esc(heading) : `${n} version${n > 1 ? 's' : ''} de « ${esc(query)} »`}</h2>${notice}`
    + state.results.slice(0, shown).map((c) => cardRow(c)).join('')
    + (more > 0 ? `<button type="button" class="btn btn--block results__more" data-results-more="${shown}">Afficher plus (${Math.min(more, RESULTS_PAGE)} sur ${more} restantes)</button>` : '');
}

function itemDelta(item) {
  const h = item.history;
  if (h.length < 2 || !h[0].v) return null;
  return ((h[h.length - 1].v - h[0].v) / h[0].v) * 100;
}

/* ----- Collection : en-tête compact, bandeaux, barre d'outils, liste/grille, menu « ⋯ » ----- */
// Les panneaux des modules (hooks.collectionPanels) choisissent leur place avec `slot` :
//   'head' (sous le total), 'banner' (bandeau conditionnel), 'toolbar' (barre collante), sinon menu « ⋯ ».
// hooks.collectionView (portfolio.js) : { display() -> { layout: 'list'|'grid', game }, resetFilters() }.
const COLL_SLOTS = { head: '#collection-trend', banner: '#collection-banners', toolbar: '#collection-toolbar', menu: '#collection-panels' };
const COLL_ICON = {
  bell: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/></svg>',
  chev: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg>',
  sealed: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 2.8l8.5 4.6v9.2L12 21.2l-8.5-4.6V7.4z"/><path d="M3.5 7.4L12 12l8.5-4.6M12 12v9.2"/></svg>',
  empty: '<svg class="empty__icon" aria-hidden="true" viewBox="0 0 48 48"><rect x="12" y="6" width="24" height="34" rx="2.5" stroke-dasharray="4 3"/><path d="M24 17v10M19 22h10"/></svg>',
};
const PRICES_AT_KEY = 'cardscan.pricesAt';
let refreshing = false;
function collPricesDate() {
  // date du relevé le plus ancien parmi les cartes (pas celle de l'actualisation : le relevé peut dater de la veille)
  let iso = '';
  for (const it of state.collection) { const d = String(it.card.priceDate || '').slice(0, 10); if (/^\d{4}-\d{2}-\d{2}$/.test(d) && (!iso || d < iso)) iso = d; }
  const at = Number(localStorage.getItem(PRICES_AT_KEY)) || 0;
  if (!iso && at) iso = new Date(at).toISOString().slice(0, 10);
  if (!iso) return '';
  if (iso === today()) return 'cotes du jour';
  const [y, m, dd] = iso.split('-').map(Number);
  return `cotes du ${new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(y, m - 1, dd)))}`;
}

function renderCollection() {
  const items = state.collection;
  const total = items.reduce((s, it) => s + itemValue(it), 0);
  const count = items.reduce((s, it) => s + it.qty, 0);
  $('#view-collection').classList.toggle('is-empty', !items.length);
  $('#collection-total').textContent = eur(total);
  const sealed = items.filter((it) => it.card.kind === 'sealed').length;
  const noun = sealed === items.length ? 'produit' : sealed ? 'carte et produit' : 'carte';
  $('#collection-count').textContent = !items.length ? 'Ma collection'
    : `${items.length} ${items.length > 1 ? noun.replace(/(carte|produit)/g, '$1s') : noun}${count > items.length ? ` (${count} ex.)` : ''}`;
  const fresh = items.length ? collPricesDate() : '';
  $('#collection-fresh').textContent = fresh ? ` · ${fresh}` : '';
  $('#badge').textContent = count ? String(count) : '';
  renderSplit(items, total);
  if (!refreshing) $('#btn-refresh').disabled = !items.length;
  // panneaux des modules, chacun à sa place
  const html = { head: [], banner: [], toolbar: [], menu: [] };
  const panels = [...hooks.collectionPanels].sort((a, b) => (a.order ?? 50) - (b.order ?? 50));
  for (const p of panels) {
    const slot = Object.hasOwn(COLL_SLOTS, p.slot) ? p.slot : 'menu';
    try {
      const h = p.render(items);
      if (h) html[slot].push(`<div class="${slot === 'menu' ? 'coll-panel' : `coll-slot coll-slot--${slot}`}" data-panel="${esc(p.id)}">${h}</div>`);
    } catch (e) { console.error(e); }
  }
  for (const [slot, sel] of Object.entries(COLL_SLOTS)) $(sel).innerHTML = html[slot].join('');
  for (const p of panels) {
    const el = $(`#view-collection [data-panel="${CSS.escape(p.id)}"]`);
    if (el) try { p.bind?.(el); } catch (e) { console.error(e); }
  }
  // bandeau « alertes déclenchées » : seulement s'il y en a (lu dans le panneau d'alertes du menu)
  const fired = document.querySelectorAll('#collection-panels [data-mc-ack]').length;
  if (fired) {
    $('#collection-banners').insertAdjacentHTML('afterbegin', `<button type="button" class="coll-banner coll-banner--alert" data-open-panel="my-copy-alerts">
      ${COLL_ICON.bell}<span class="coll-banner__text"><strong>${fired} alerte${fired > 1 ? 's' : ''} de prix déclenchée${fired > 1 ? 's' : ''}</strong></span>
      <span class="coll-banner__more">Voir</span>${COLL_ICON.chev}</button>`);
  }
  renderCollectionList();
}

/** Barre de répartition de la valeur par jeu (segments à la couleur de chaque jeu) + légende. */
function renderSplit(items, total) {
  const box = $('#collection-split');
  const by = new Map();
  for (const it of items) by.set(it.card.game, (by.get(it.card.game) || 0) + itemValue(it));
  const parts = [...by].filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  box.hidden = !(total > 0 && parts.length > 1);
  if (box.hidden) { box.innerHTML = ''; return; }
  const pc = (v) => `${((v / total) * 100).toFixed(1).replace('.', ',')} %`;
  // barre (décorative) + une tuile par jeu possédé, à sa couleur : valeur et part du total
  box.innerHTML = `<div class="coll-split__bar" aria-hidden="true">${parts.map(([g]) => `<span class="coll-split__seg" data-game="${esc(g)}"></span>`).join('')}</div>
    <ul class="coll-split__legend" aria-label="Valeur par jeu" tabindex="0">${parts.map(([g, v]) => `<li class="coll-split__tile" data-game="${esc(g)}"><span class="coll-split__game">${esc(GAME_LABEL[g])}</span> <b class="price">${eur(v)}</b> <span class="coll-split__pc">${pc(v)}</span></li>`).join('')}</ul>`;
  // largeur de chaque segment : propriété posée par script (CSP : pas d'attribut style)
  box.querySelectorAll('.coll-split__seg').forEach((el, i) => el.style.setProperty('flex-grow', String(parts[i][1] / total)));
}

/* Grande image indisponible (CDN de la source) : on retombe sur la miniature locale. */
document.addEventListener('error', (e) => {
  const t = e.target;
  if (t instanceof HTMLImageElement && t.dataset.fallback) {
    const fb = t.dataset.fallback; delete t.dataset.fallback;
    t.removeAttribute('srcset'); t.src = fb;
  }
}, true);
/** Miniature de la collection : petite image, et la grande dès que l'écran est dense ou en grille. */
function collThumb(card, big = false) {
  const pack = packHtml(card, big ? 'tile' : 'sm');
  if (pack) return pack;
  const small = safeImage(card.image), large = largeImage(card);
  const src = big ? (large || small) : small;
  const hd = !big && large && large !== small ? ` srcset="${esc(small)} 1x, ${esc(large)} 2x"` : '';
  const fb = small && (src !== small || hd) ? ` data-fallback="${esc(small)}"` : '';
  return src ? `<img src="${esc(src)}"${hd}${fb} alt="" loading="lazy" decoding="async">`
    : `<span class="coll-noimg">${card.kind === 'sealed' ? COLL_ICON.sealed : ''}</span>`;
}
function collPrice(card, price) {
  return price === null ? '<span class="price price--sm coll-noprice">—<span class="visually-hidden">sans cote</span></span>'
    : `<span class="price price--sm">${card.priceFrom ? '<small class="from">dès</small> ' : ''}${eur(price)}${staleTag(card)}</span>`;
}
/** Ligne de la collection : prix aligné à droite ; pastille de jeu seulement si plusieurs jeux sont affichés. */
function collRow(it, showGame) {
  const c = it.card;
  const d = itemDelta(it);
  const badges = hooks.rowBadges.map((f) => { try { return f(it) || ''; } catch { return ''; } }).join('');
  const ver = it.finish && finishList(c).find((f) => f.id === it.finish);
  // Yu-Gi-Oh! : l'édition choisie (code · rareté) remplace « N éditions »
  const sub = (c.game === 'yugioh' && ver ? [c.set, ver.label] : [c.set, c.number, ver?.label]).filter(Boolean).map(esc).join(' · ');
  return `<button type="button" class="coll-row" data-key="${esc(it.key)}" data-game="${esc(c.game)}">
    <span class="coll-row__thumb">${collThumb(c)}</span>
    <span class="coll-row__meta">
      <span class="coll-row__name">${esc(mainName(c))}</span>
      <span class="coll-row__sub">${showGame ? `<span class="game-dot" aria-hidden="true"></span><span class="visually-hidden">${esc(GAME_LABEL[c.game])}, </span>` : ''}${it.qty > 1 ? `<span class="tag coll-qty">×${it.qty}</span>` : ''}<span class="coll-row__set">${sub}</span></span>
    </span>
    <span class="coll-row__end">${collPrice(c, unitValue(it))}
      <span class="coll-row__badges">${d ? `<span class="tag tag--${d > 0 ? 'up' : 'down'}">${deltaHtml(d)}</span>` : ''}${badges}</span>
    </span>
    <span class="coll-row__c coll-row__set2">${showGame ? `${esc(GAME_LABEL[c.game])} · ` : ''}${sub}</span>
    <span class="coll-row__c coll-row__q">${it.qty}</span>
    <span class="coll-row__c coll-row__tot">${unitValue(it) === null ? '—' : eur(itemValue(it))}</span>
  </button>`;
}
function collTile(it, showGame) {
  const c = it.card;
  return `<button type="button" class="coll-tile" data-key="${esc(it.key)}" data-game="${esc(c.game)}">
    <span class="coll-tile__img">${collThumb(c, true)}${it.qty > 1 ? `<span class="tag coll-tile__qty">×${it.qty}</span>` : ''}${showGame ? '<span class="game-dot coll-tile__dot" aria-hidden="true"></span>' : ''}</span>
    <span class="coll-tile__name">${esc(mainName(c))}</span>
    ${collPrice(c, unitValue(it))}
  </button>`;
}

/** Ré-affiche seulement la liste (après un changement de tri/filtre), sans toucher aux panneaux. */
function renderCollectionList() {
  const list = $('#collection-list');
  const items = state.collection;
  let shown = items;
  if (hooks.collectionTransform) try { shown = hooks.collectionTransform(items); } catch (e) { console.error(e); }
  let disp = { layout: 'list', game: 'all' };
  try { disp = { ...disp, ...(hooks.collectionView?.display?.() || {}) }; } catch (e) { console.error(e); }
  const showGame = disp.game === 'all' && new Set(shown.map((it) => it.card.game)).size > 1;
  const grid = disp.layout === 'grid' && shown.length > 0;
  list.classList.toggle('is-grid', grid);
  if (!items.length) {
    list.innerHTML = `<div class="empty coll-empty">${COLL_ICON.empty}
      <p class="empty__title">Votre collection est vide</p>
      <p class="empty__text">Scannez une carte ou cherchez-la par son nom, puis touchez «&nbsp;Ajouter&nbsp;» : sa cote sera suivie ici.</p>
      <button type="button" class="btn btn--primary" data-coll-act="scan">Scanner une carte</button>
      <div class="coll-empty__alt">
        <button type="button" class="btn btn--ghost" data-coll-act="search">Chercher par nom</button>
        <button type="button" class="btn btn--ghost" data-coll-act="import">Importer depuis une autre appli</button>
        <button type="button" class="btn btn--ghost" data-coll-act="restore">Recevoir une collection ou une sauvegarde</button>
      </div></div>`;
  } else if (!shown.length) {
    list.innerHTML = `<div class="empty coll-empty coll-empty--filter"><p class="empty__title">Aucune carte ne correspond</p>
      <p class="empty__text">Modifiez la recherche ou les filtres.</p>
      <button type="button" class="btn" data-coll-act="reset">Effacer les filtres</button></div>`;
  } else {
    list.innerHTML = grid ? shown.map((it) => collTile(it, showGame)).join('') : collHead() + shown.map((it) => collRow(it, showGame)).join('');
  }
}

/* En-tête du tableau de la collection (affiché sur grand écran seulement, css/desktop.css) : un clic trie
   par la colonne, via le sélecteur de tri de la barre d'outils (js/features/portfolio.js). */
const sortSelect = () => $('#collection-toolbar select[name="sort"]');
function collHead() {
  const cur = sortSelect()?.value || '';
  // libellé lu : « Trier par total, tri actif : décroissant » ; la flèche visible vient de data-dir (css/desktop.css)
  const th = (col, label, spoken, asc, desc) => {
    if (!asc && !desc) return `<span class="coll-head__th" data-col="${col}" aria-hidden="true">${label}</span>`;
    const dir = cur === asc ? 'asc' : cur === desc ? 'desc' : '';
    const state = dir ? `, tri actif : ${dir === 'asc' ? (asc === 'name' ? 'de A à Z' : 'croissant') : 'décroissant'}` : '';
    return `<button type="button" class="coll-head__th" data-col="${col}" data-sort-asc="${asc || ''}" data-sort-desc="${desc || ''}"${dir ? ` data-dir="${dir}"` : ''}><span aria-hidden="true">${label}</span><span class="visually-hidden">Trier par ${spoken}${state}</span></button>`;
  };
  return `<div class="coll-head">${th('name', 'Carte', 'nom', 'name', '')}${th('set', 'Édition')}${th('qty', 'Qté')}${th('end', 'Cote · variation', 'variation de cote', '', 'change')}${th('tot', 'Total', 'total', 'value-asc', 'value-desc')}</div>`;
}
function onCollHead(e) {
  const b = e.target.closest('.coll-head__th[data-sort-asc], .coll-head__th[data-sort-desc]');
  const sel = sortSelect();
  if (!b || !sel) return false;
  const { sortAsc: asc, sortDesc: desc } = b.dataset;
  const next = asc && desc ? (sel.value === desc ? asc : desc) : (asc || desc);
  sel.value = next;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  $(`#collection-list .coll-head__th[data-col="${b.dataset.col}"]`)?.focus();
  return true;
}

/** Menu « ⋯ » de la collection (feuille modale). `panelId` : panneau à faire défiler en vue. */
function openCollectionSheet(panelId) {
  const dlg = $('#coll-sheet');
  if (!dlg.open) dlg.showModal();
  const target = panelId && $(`#collection-panels [data-panel="${CSS.escape(panelId)}"]`);
  if (target) {
    target.scrollIntoView({ block: 'start' });
    const f = target.querySelector('h2, h3');
    if (f) { f.tabIndex = -1; f.focus({ preventScroll: true }); }
  }
  return dlg;
}

/**
 * Petit graphique en ligne (SVG) pour le cours d'une carte.
 * points : [{ label, v, t?, est? }] — t (ms) : abscisses proportionnelles au temps ; est : point estimé
 * (segment en pointillés, point creux).
 */
function lineChart(points) {
  if (points.length < 2) return '';
  const W = 320, H = 120, P = { l: 8, r: 8, t: 16, b: 22 };
  const vs = points.map((p) => p.v);
  let min = Math.min(...vs), max = Math.max(...vs);
  const top = max; // étiquette : le plus haut réel (pas la marge d'une courbe plate)
  if (min === max) { min *= 0.9; max *= 1.1 || 1; }
  const timed = points.every((p) => Number.isFinite(p.t)) && points[points.length - 1].t > points[0].t;
  const t0 = points[0].t, t1 = points[points.length - 1].t;
  const x = (i) => P.l + (timed ? (points[i].t - t0) / (t1 - t0) : i / (points.length - 1)) * (W - P.l - P.r);
  const y = (v) => P.t + (1 - (v - min) / (max - min)) * (H - P.t - P.b);
  const up = vs[vs.length - 1] >= vs[0];
  const color = up ? 'var(--up)' : 'var(--down)';
  const xy = (i) => `${x(i).toFixed(1)},${y(points[i].v).toFixed(1)}`;
  let solid = '', dashed = '';
  for (let i = 1; i < points.length; i++) {
    const seg = `M${xy(i - 1)} L${xy(i)} `;
    if (points[i - 1].est || points[i].est) dashed += seg; else solid += seg;
  }
  // étiquettes : au plus 5, réparties dans le temps (ou par rang) sans se chevaucher
  const picks = [];
  for (let k = 0; k < 5; k++) {
    let best = 0;
    if (timed) {
      const target = t0 + (k * (t1 - t0)) / 4;
      points.forEach((p, i) => { if (Math.abs(p.t - target) < Math.abs(points[best].t - target)) best = i; });
    } else best = Math.round((k * (points.length - 1)) / 4);
    if (!picks.length || (best !== picks[picks.length - 1] && x(best) - x(picks[picks.length - 1]) > 52)) picks.push(best);
  }
  if (picks[picks.length - 1] !== points.length - 1) {
    if (picks.length > 1 && x(points.length - 1) - x(picks[picks.length - 1]) < 52) picks.pop();
    picks.push(points.length - 1);
  }
  const labels = picks.map((i) => `<text x="${x(i)}" y="${H - 6}" text-anchor="${i === 0 ? 'start' : i === points.length - 1 ? 'end' : 'middle'}">${esc(points[i].label)}</text>`).join('');
  const many = points.length > 40; // longues périodes : pas de point sur chaque relevé (seulement le dernier)
  const dots = points.map((p, i) => (many && i !== points.length - 1 ? ''
    : `<circle cx="${x(i)}" cy="${y(p.v)}" r="3" ${p.est ? `class="chart__est"` : `fill="${color}"`}><title>${esc(p.label)} : ${eur(p.v)}${p.est ? ' (estimation)' : ''}</title></circle>`)).join('');
  // description lue par les lecteurs d'écran : début, fin, variation, plus haut et plus bas
  const first = points[0], last = points[points.length - 1];
  const change = first.v ? ((last.v - first.v) / first.v) * 100 : 0;
  const desc = `Évolution de la cote : de ${eur(first.v)} le ${first.label} à ${eur(last.v)} le ${last.label}`
    + `${first.v ? ` (${change > 0 ? '+' : change < 0 ? '−' : ''}${Math.abs(change).toFixed(1).replace('.', ',')} %)` : ''}`
    + `, plus haut ${eur(Math.max(...vs))}, plus bas ${eur(Math.min(...vs))}.`;
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(desc)}">
    ${solid ? `<path d="${solid}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>` : ''}
    ${dashed ? `<path class="chart__est-line" d="${dashed}" fill="none" stroke="${color}" stroke-width="2" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>` : ''}
    ${dots}${labels}
    <text x="${W - P.r}" y="11" text-anchor="end">${eur(top)}</text>
  </svg>`;
}

/* ---------------- Fiche de la carte (dialog) ---------------- */
// Au-dessus de la ligne de flottaison : image, nom, prix vedette + variation, versions, courbe.
// Sections des modules (hooks.detailSections) repliées en lignes résumées ; barre d'action collante en bas.

const ICON = {
  close: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  chev: '<svg class="dsec__chev" aria-hidden="true" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
  check: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>',
  ext: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
  plus: '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
};
const detailUI = { key: null, open: new Set(), period: null, finish: new Map(), opener: null };

/** Date d'une cote (« 2026/07/01 », ISO…) au format français. */
function fmtDate(s) {
  if (!s) return '';
  // « 2026-12-19 » seul serait lu à minuit UTC (la veille sur le continent américain) : midi
  const iso = String(s).replace(/\//g, '-');
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T12:00:00` : iso);
  return Number.isNaN(d.getTime()) ? String(s) : d.toLocaleDateString('fr-FR');
}
/** Cote ancienne : signalée par la source (pokemontcg.io) ou fiche enregistrée avant priceDate, datée de plus de 7 jours. */
function isStale(card) {
  if (card.priceStale) return true;
  if (card.priceDate || !card.updatedAt) return false;
  const t = Date.parse(String(card.updatedAt).replace(/\//g, '-'));
  return Number.isFinite(t) && Date.now() - t > 7 * 864e5;
}
/** Date des prix pour la note de bas de fiche : « , mis à jour le 19/12/2026 », « , cote du jour »… */
function priceWhen(card) {
  const d = card.priceDate || card.updatedAt; // updatedAt : fiches enregistrées avant priceDate
  if (isStale(card)) return d ? `, ancienne cote du ${esc(fmtDate(d))}` : ', cote ancienne';
  if (d) return `, mis à jour le ${esc(fmtDate(d))}`;
  return card.priceLive ? ', cote du jour' : '';
}
/** Ligne de date sous le prix : une cote ancienne est toujours signalée comme telle, jamais comme actuelle. */
function priceDateHtml(card) {
  if (card.light) return '';
  const d = card.priceDate || card.updatedAt;
  if (isStale(card)) {
    return `<p class="dt-date dt-date--stale" role="note">${d ? `Ancienne cote du ${esc(fmtDate(d))}` : 'Cote ancienne, non datée'} : ce n'est pas le prix actuel. Vérifiez sur Cardmarket.</p>`;
  }
  if (d) return `<p class="dt-date">Cote Cardmarket du ${esc(fmtDate(d))}</p>`;
  return card.priceLive && Number.isFinite(card.mainPrice) ? '<p class="dt-date">Cote Cardmarket du jour</p>' : '';
}
/** Mention courte pour les listes : « cote 11/2025 » quand le prix affiché est ancien. */
function staleTag(card) {
  if (!card || !isStale(card) || !Number.isFinite(card.mainPrice)) return '';
  const d = String(card.priceDate || card.updatedAt || '').replace(/\//g, '-');
  const label = /^\d{4}-\d{2}/.test(d) ? `cote ${d.slice(5, 7)}/${d.slice(0, 4)}` : 'cote ancienne';
  return `<small class="stale" title="Ancienne cote : prix actuel indisponible">${label}</small>`;
}
const finishList = (card) => (Array.isArray(card?.finishes) ? card.finishes.filter((f) => f && typeof f.id === 'string' && Number.isFinite(f.price)) : []);
/** Version par défaut : celle dont le prix est la cote affichée (ex. « Normale »), sinon aucune (édition à choisir). */
const defaultFinish = (card) => finishList(card).find((f) => f.price === card.mainPrice)?.id;
/**
 * Choix de la version (normale, reverse, holo, foil, édition…) : boutons jusqu'à 4 versions, liste au-delà
 * (Yu-Gi-Oh! : une version par édition). attr : data-finish (fiche) ou data-peek-finish (feuille de scan).
 */
function versionPicker(fins, chosen, attr, labelId) {
  if (fins.length <= 4) {
    return `<div class="${attr === 'data-finish' ? 'dt-chips' : 'peek__chips'}" role="group" aria-labelledby="${labelId}">${fins.map((f) => `<button type="button" class="chip" ${attr}="${esc(f.id)}" aria-pressed="${f.id === chosen}">${esc(f.label)}<span class="dt-chip-price">${f.approx ? '≈ ' : ''}${eur(f.price)}</span></button>`).join('')}</div>`;
  }
  return `<select class="select ver-select" ${attr}-select aria-labelledby="${labelId}">
    <option value=""${chosen ? '' : ' selected'}>Choisir (${fins.length} versions)…</option>
    ${fins.map((f) => `<option value="${esc(f.id)}"${f.id === chosen ? ' selected' : ''}>${esc(f.label)} — ${f.approx ? '≈ ' : ''}${eur(f.price)}</option>`).join('')}
  </select>`;
}
const setLine = (card) => `${esc(card.set || '')}${card.setCode ? ` (${esc(card.setCode)})` : ''}${card.number ? (card.priceFrom ? ' · ' : ' · n° ') + esc(card.number) : ''}`;
/**
 * Progression dans la série de la carte, en direct sur la fiche de scan : « 151 · 46 / 207 dans votre collection »,
 * avec « Nouvelle pour cette série » si la carte n'y est pas encore. Taille de la série : cartes de la base du jeu.
 */
function serieLine(card, item) {
  // Yu-Gi-Oh! : une fiche pour toutes les éditions ; Magic : la base ne garde qu'une impression par illustration
  // (la taille réelle de l'extension n'y est pas) -> nombre de cartes possédées seulement
  if (!card.set || card.game === 'yugioh' || card.kind === 'sealed') return '';
  const have = new Set(state.collection.filter((it) => it.card.game === card.game && it.card.set === card.set).map((it) => it.key)).size;
  const total = card.game === 'magic' ? 0 : setSize(card.game, card.set);
  if (!total) {
    if (card.game !== 'magic' || !have) return '';
    return `<div class="peek__serie"><p><span class="peek__serie-label">Série</span> <span class="peek__serie-count">${have} carte${have > 1 ? 's' : ''} de ${esc(card.set)} dans votre collection</span>
      ${item ? '' : '<span class="peek__serie-tag is-new">Nouvelle pour votre série</span>'}</p></div>`;
  }
  return `<div class="peek__serie">
    <p><span class="peek__serie-label">Série</span> <span class="peek__serie-count">${have} / ${total}</span>
      ${item ? '<span class="peek__serie-tag">Déjà dans votre série</span>' : '<span class="peek__serie-tag is-new">Nouvelle pour votre série</span>'}</p>
    <progress class="peek__serie-bar" max="${total}" value="${Math.min(have, total)}" aria-label="Cartes de la série ${esc(card.set)} dans votre collection : ${have} sur ${total}">${have} / ${total}</progress>
  </div>`;
}

/* Périodes de l'historique Cardmarket (data/history, js/history.js) ; « 7 j » / « 30 j » gardent les libellés
   des cours tirés des moyennes du price guide, utilisés quand l'archive n'a rien pour la carte. */
const HIST_PERIODS = [
  { id: '7j', label: '7 j', days: 7, title: 'Évolution de la cote · 7 jours', span: 'sur 7 j' },
  { id: '30j', label: '30 j', days: 30, title: 'Évolution de la cote · 30 jours', span: 'sur 30 j' },
  { id: '6m', label: '6 mois', days: 182, title: 'Évolution de la cote · 6 mois', span: 'sur 6 mois' },
  { id: '1a', label: '1 an', days: 365, title: 'Évolution de la cote · 1 an', span: 'sur 1 an' },
  { id: 'all', label: 'Tout', days: Infinity, title: 'Évolution de la cote · tout l\'historique', span: '' },
];
const dayMs = (d) => Date.parse(`${d}T12:00:00Z`);
const shortDate = (d) => fmtDate(d).replace(/\/\d{4}$/, '');
/** Version de la carte affichée par la fiche (celle de mon exemplaire, ou celle choisie). */
const chartFinish = (card, item) => (item ? item.finish : detailUI.finish.get(keyOf(card)));

/** Périodes tirées de l'archive (null si elle n'a pas assez de points pour cette carte). */
function historySeries(card, item) {
  const h = card.light ? null : peekHistory(card, chartFinish(card, item));
  if (!h) return null;
  const pts = h.pts.map((p) => ({ ...p }));
  // dernier relevé du jour de la fiche : valeur exacte de la fiche (l'archive tolère 2 % d'écart)
  const fin = finishList(card).find((f) => f.id === chartFinish(card, item));
  const cur = fin ? fin.price : card.mainPrice;
  // le graphique finit sur la cote affichée au-dessus (même chiffre), même si l'archive avait une estimation ce jour-là
  if (Number.isFinite(cur) && cur > 0 && card.priceDate) {
    const end = pts[pts.length - 1];
    if (end.d === card.priceDate) { end.v = cur; end.est = false; }
    else if (card.priceDate > end.d) pts.push({ d: card.priceDate, v: cur });
  }
  const last = pts[pts.length - 1];
  const end = dayMs(last.d);
  const multiYear = end - dayMs(pts[0].d) > 330 * 864e5;
  return HIST_PERIODS.map((per) => {
    const from = end - per.days * 864e5;
    let win = pts.filter((p) => dayMs(p.d) >= from - 864e5 / 2);
    if (win.length > 400) { // plusieurs années : un point par semaine
      win = win.filter((p, i) => i === win.length - 1 || new Date(dayMs(p.d)).getUTCDay() === 0);
    }
    if (win.length < 2) return null;
    const startsLate = dayMs(win[0].d) - from > Math.max(1, per.days / 30) * 864e5;
    const fmt = (d) => (multiYear && per.days > 182 ? fmtDate(d).slice(3) : shortDate(d));
    return {
      id: per.id, label: per.label, title: per.title,
      pts: win.map((p) => ({ label: fmt(p.d), v: p.v, t: dayMs(p.d), est: !!p.est })),
      span: per.days === Infinity || startsLate ? `depuis le ${shortDate(win[0].d)}` : per.span,
      // archive plus courte que la période : on le dit
      note: [h.since && dayMs(h.since) > from ? `Historique depuis le ${fmtDate(h.since)}` : '',
        win.some((p) => p.est) ? 'pointillés : estimations (moyennes des ventes Cardmarket)' : ''].filter(Boolean).join(' · '),
    };
  }).filter(Boolean);
}

/** Séries du graphique : historique Cardmarket (archive), sinon moyennes 30/7/1 j puis tendance ; suivi personnel. */
function chartSeries(card, item) {
  const out = historySeries(card, item) || [];
  const t = Array.isArray(card.trend) ? card.trend : [];
  if (!out.length && t.length >= 2) {
    const i7 = t.findIndex((p) => /7 j$/.test(p.label));
    const has30 = /30 j$/.test(t[0].label);
    if (has30 && i7 > 0 && t.length - i7 >= 2) out.push({ id: '7j', label: '7 j', title: 'Évolution de la cote · 7 jours', pts: t.slice(i7), span: 'sur 7 j' });
    out.push({ id: '30j', label: has30 ? '30 j' : 'Cote', title: has30 ? 'Évolution de la cote · 30 jours' : 'Évolution de la cote', pts: t, span: has30 ? 'sur 30 j' : '' });
  }
  const h = Array.isArray(item?.history) ? item.history : [];
  if (h.length >= 2) {
    out.push({ id: 'mine', label: 'Mon suivi', title: 'Mon suivi (à chaque actualisation)',
      pts: h.map((x) => ({ label: new Date(x.d).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }), v: x.v })),
      span: `depuis le ${new Date(h[0].d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })}` });
  }
  return out;
}
const pickPeriod = (series) => series.find((s) => s.id === detailUI.period) || series.find((s) => s.id === '30j') || series[0];
function chartHtml(series, period) {
  if (!period) return '';
  return `<div class="dt-chart">
      <div class="dt-chart__head"><h3 class="dt-chart__title" data-chart-title>${esc(period.title)}</h3>
      ${series.length > 1 ? `<div class="seg" role="radiogroup" aria-label="Période du graphique">${series.map((s) => `<button type="button" role="radio" data-period="${s.id}" aria-checked="${s === period}">${esc(s.label)}</button>`).join('')}</div>` : ''}</div>
      <div data-chart>${lineChart(period.pts)}</div>
      <p class="dt-chart__note" data-chart-note${period.note ? '' : ' hidden'}>${esc(period.note || '')}</p>
    </div>`;
}
/** L'historique arrive après l'ouverture de la fiche : seul le graphique est redessiné (pas de saut de focus). */
function loadChartHistory(card) {
  if (card.light) return;
  const k = keyOf(card);
  const fin = chartFinish(card, findItem(card));
  if (peekHistory(card, fin) !== undefined) return;
  cardHistory(card, fin).then((h) => {
    const dlg = $('#detail');
    if (!h || !dlg.open || detailUI.key !== k || chartFinish(card, findItem(card)) !== fin) return;
    const root = $('#detail-body');
    const series = chartSeries(card, findItem(card));
    const period = pickPeriod(series);
    const html = chartHtml(series, period);
    const old = root.querySelector('.dt-chart');
    const hadFocus = old?.contains(document.activeElement);
    if (old) old.outerHTML = html;
    else root.querySelector('.dt-sections')?.insertAdjacentHTML('beforebegin', html);
    const v = root.querySelector('[data-var]'); if (v && root.querySelector('.dt-price')) v.innerHTML = varHtml(period);
    if (hadFocus) root.querySelector(`[data-period="${CSS.escape(period.id)}"]`)?.focus({ preventScroll: true });
  }).catch(() => {});
}
function varHtml(series) {
  if (!series) return '';
  const a = series.pts[0]?.v, b = series.pts[series.pts.length - 1]?.v;
  if (!Number.isFinite(a) || !Number.isFinite(b) || !a) return '';
  const p = ((b - a) / a) * 100;
  if (Math.abs(p) < 0.05) return `<span class="tag">= stable</span> <span class="dt-var__span">${esc(series.span)}</span>`;
  const up = p > 0;
  return `<span class="tag tag--${up ? 'up' : 'down'}">${deltaHtml(p)}</span> <span class="dt-var__span">${esc(series.span)}</span>`;
}

/** Sélecteur qui retrouve « la même commande » après un nouvel affichage (focus clavier). */
function focusKey(el) {
  if (!el || el === document.body) return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  for (const a of ['data-qty', 'data-add', 'data-finish', 'data-period', 'data-retry', 'data-editions']) {
    if (el.hasAttribute(a)) return `[${a}="${CSS.escape(el.getAttribute(a))}"]`;
  }
  const d = el.matches('summary') && el.closest('details[data-dsec]');
  return d ? `details[data-dsec="${CSS.escape(d.dataset.dsec)}"] > summary` : null;
}

/** Lignes de prix complémentaires sous le prix vedette (hooks.priceLines : (card, finish) -> html, ex. TCGplayer). */
function priceLinesHtml(card, finish) {
  return (hooks.priceLines || []).map((f) => { try { return f(card, finish) || ''; } catch (e) { console.error(e); return ''; } }).join('');
}

function dsecHtml(id, title, summary, body, { titleHtml = false } = {}) {
  return `<details class="dsec" data-dsec="${esc(id)}"${detailUI.open.has(id) ? ' open' : ''}>
    <summary class="dsec__sum"><span class="dsec__title">${titleHtml ? title : esc(title)}</span>${summary ? `<span class="dsec__val">${esc(summary)}</span>` : ''}${ICON.chev}</summary>
    ${body}
  </details>`;
}

/** Sous l'image de la fiche (hooks.detailMedia, ex. sélecteur VF / VO). */
function detailMediaHtml(card, item) {
  return (hooks.detailMedia || []).map((m) => { try { return m.render(card, item) || ''; } catch (e) { console.error(e); return ''; } }).join('');
}

function detailHtml(card, item) {
  const k = keyOf(card);
  const fins = finishList(card);
  const chosen = item ? item.finish : detailUI.finish.get(k);
  const chosenF = fins.find((f) => f.id === chosen);
  const heroPrice = chosenF ? chosenF.price : card.mainPrice;
  const series = chartSeries(card, item);
  const period = pickPeriod(series);
  const src = largeImage(card) || safeImage(card.image);
  const small = safeImage(card.image);
  const pack = packHtml(card, 'lg');
  const img = pack ? `<div class="dt-pack">${pack}<p class="dt-pack__note">${packNote(card)}</p></div>`
    : src ? `<img src="${esc(src)}"${small && small !== src ? ` data-fallback="${esc(small)}"` : ''} alt="${esc(mainName(card))}">`
    : `<div class="noimg big">${card.kind === 'sealed' ? GLYPH.sealed : ''}</div>`;
  const label = chosenF?.approx ? 'Cote de l\'édition' : card.priceFrom ? 'À partir de' : 'Cote Cardmarket';
  const hasPrice = !card.light && Number.isFinite(heroPrice);

  // prix pas encore là : on attend un peu (nouvel essai automatique), puis on le dit et on propose de réessayer
  const priceBlock = card.light
    ? `<p class="dt-loading" role="status">${card.priceFailed ? 'Cote indisponible pour l\'instant : le service des prix ne répond pas ou la connexion est coupée.' : 'Cote en cours de chargement…'}</p><button type="button" class="btn btn--sm" data-retry>Réessayer</button>`
    : hasPrice ? `<p class="price price--lg price--gold dt-price">${chosenF?.approx ? '<small class="from">≈</small> ' : ''}${eur(heroPrice)}</p>`
    : `<p class="dt-noprice">${card.offline
        ? 'Cote indisponible pour l\'instant : le service des prix ne répond pas. Réessayez plus tard ou ouvrez Cardmarket.'
        : 'Pas encore de cote Cardmarket pour cette version : ouvrez Cardmarket pour voir les offres.'}</p>`;

  const versions = fins.length >= 2 ? `<div class="dt-versions">
      <p class="dt-vlabel" id="dt-vlabel">${item ? 'Version de mon exemplaire' : 'Version'}</p>
      ${versionPicker(fins, chosen, 'data-finish', 'dt-vlabel')}
      ${item && !chosen ? `<p class="dt-vhint">${fins.length > 4 ? 'Choisissez' : 'Touchez'} la version de votre exemplaire : sa valeur en dépend.</p>` : ''}
      ${card.finishNote ? `<p class="note">${esc(card.finishNote)}</p>` : ''}
    </div>` : '';

  const chart = chartHtml(series, period);

  const others = (card.prices || []).filter((p) => !p.main && Number.isFinite(p.value));
  const pricesRow = others.length ? dsecHtml('prices', 'Détails des prix', `${others[0].label} ${eur(others[0].value)}${others.length > 1 ? ` · +${others.length - 1}` : ''}`,
    `<div class="dsec__body"><table class="prices"><tbody>${(card.prices || []).map((p) => `<tr class="${p.main ? 'main' : ''}"><td>${esc(p.label)}</td><td>${eur(p.value)}</td></tr>`).join('')}</tbody></table>
     <p class="note">La cote est le prix tendance de Cardmarket, la référence pour une carte Near Mint. Les moyennes portent sur les ventes conclues et peuvent inclure d'autres états ou versions : elles peuvent donc s'en écarter.</p></div>`) : '';
  const editionsRow = card.editions?.length ? dsecHtml('editions', 'Éditions', String(card.editions.length),
    `<div class="dsec__body"><ul class="editions">${card.editions.slice(0, 40).map((e) => `<li><span>${esc(e.name)}</span><span>${esc(e.code)} · ${esc(e.rarity)}</span></li>`).join('')}</ul></div>`) : '';

  const bar = item
    ? `<div class="dt-owned" role="group" aria-label="Dans ma collection">
        <button type="button" class="stepper__btn" data-qty="-1" aria-label="Retirer un exemplaire" aria-describedby="dt-qty">−</button>
        <span class="dt-owned__val" id="dt-qty"><span class="dt-owned__n">${ICON.check}×${item.qty}</span><span class="dt-owned__label">Dans ma collection</span></span>
        <button type="button" class="stepper__btn" data-qty="1" aria-label="Ajouter un exemplaire" aria-describedby="dt-qty">+</button>
      </div>`
    : `<button type="button" class="btn primary dt-add" data-add>${ICON.plus}<span>Ajouter<span class="dt-add__long"> à ma collection</span></span></button>`;

  return `<div class="sheet-inner">
    <div class="sheet-top">
      <div>
        <h2 id="detail-title">${esc(mainName(card))}</h2>
        ${origLine(card, 'alt-name dt-alt-name')}
        <p>${setLine(card)}${card.rarity ? ' · ' + esc(card.rarity) : ''}</p>
      </div>
      <button type="button" class="icon-btn icon-btn--round close" data-close aria-label="Fermer la fiche">${ICON.close}</button>
    </div>
    <div class="dt-hero">
      <div class="dt-img">${img}${detailMediaHtml(card, item)}</div>
      <div class="dt-info">
        <p class="dt-plabel">${esc(label)}${chosenF ? ` · ${esc(chosenF.label)}` : ''}</p>
        ${priceBlock}
        <p class="dt-var" data-var>${hasPrice ? varHtml(period) : ''}</p>
        ${chosenF?.approx ? `<p class="dt-date">TCGplayer, converti en euros · Cardmarket dès ${eur(card.mainPrice)}</p>` : priceDateHtml(card)}
        ${priceLinesHtml(card, chosen)}
      </div>
    </div>
    ${versions}
    ${chart}
    <div class="dt-sections">
      ${detailSectionsHtml(card, item)}
      ${pricesRow}
      ${editionsRow}
      ${card.editions ? '' : `<button type="button" class="dt-rowbtn" data-editions><span>Autres éditions de cette carte</span>${ICON.chev}</button>`}
      <a class="dt-rowbtn dt-ebay" href="${esc(ebaySoldUrl(card))}" target="_blank" rel="${ebayAffiliate() ? 'sponsored ' : ''}noopener noreferrer"><span>Ventes réussies sur eBay${card.kind !== 'sealed' && card.printLang === 'fr' ? ' en VF' : card.kind !== 'sealed' && card.printLang === 'en' ? ' en VO' : card.kind !== 'sealed' && card.printLang === 'ja' ? ' (cartes japonaises)' : ''}</span>${ebayAffiliate() ? '<small class="dt-ebay__aff">lien affilié</small>' : ''}${ICON.ext}<span class="visually-hidden"> (nouvel onglet)</span></a>
    </div>
    ${card.priceFrom ? '<p class="note">Yu-Gi-Oh! : prix de la réédition la moins chère sur Cardmarket. Une édition rare peut valoir bien plus : vérifiez le code d\'édition imprimé sur votre carte.</p>' : ''}
    <p class="note">Cote Cardmarket en euros${priceWhen(card)}, via ${esc(sourceLabel(card))}. Vérifiez l'édition, la langue et l'état sur Cardmarket avant d'acheter ou de vendre.</p>
    <div class="dt-bar">
      <a class="btn dt-cm" href="${esc(safeUrl(card.cardmarketUrl, card))}" target="_blank" rel="noopener noreferrer"><span class="dt-cm__txt">Cardmarket</span>${ICON.ext}<span class="visually-hidden"> (nouvel onglet)</span></a>
      ${bar}
    </div>
  </div>`;
}

/** Annule un ajout : retire la carte si elle venait d'entrer dans la collection, sinon un exemplaire. */
function undoAdd(card, wasNew) {
  const it = findItem(card);
  if (!it) return;
  if (wasNew || it.qty <= 1) state.collection = state.collection.filter((x) => x !== it);
  else it.qty -= 1;
  saveCollection();
  emit('card:add-undone', { card }); // session de scan (js/features/session.js)
  if ($('#detail').open && detailUI.key === keyOf(card)) openDetail(card);
}

/**
 * Affiche (ou redessine) la fiche. Garde la position de défilement, les sections dépliées et le focus
 * quand on redessine la même carte. `focus` : sélecteur à focaliser après le rendu.
 */
function openDetail(card, { focus } = {}) {
  const dlg = $('#detail');
  const body = $('#detail-body');
  const k = keyOf(card);
  const same = dlg.open && detailUI.key === k;
  if (!same) { detailUI.open.clear(); detailUI.period = null; }
  else body.querySelectorAll('details[data-dsec]').forEach((d) => (d.open ? detailUI.open.add(d.dataset.dsec) : detailUI.open.delete(d.dataset.dsec)));
  detailUI.key = k;
  const top = same ? dlg.scrollTop : 0;
  const act = same && dlg.contains(document.activeElement) ? focusKey(document.activeElement) : null;
  const item = findItem(card);

  if (isGame(card.game)) dlg.dataset.game = card.game; // la fiche prend la couleur du jeu de la carte (collection multi-jeux)
  else delete dlg.dataset.game;
  body.innerHTML = detailHtml(card, item);
  dlg.removeAttribute('aria-label');
  dlg.setAttribute('aria-label', `Fiche : ${card.name}`); // decks.js reconnaît la fiche ouverte par ce libellé
  const media = body.querySelector('.dt-img');
  for (const m of hooks.detailMedia || []) if (media) try { m.bind?.(media, card, item, () => { if (dlg.open && detailUI.key === k) openDetail(card); }); } catch (e) { console.error(e); }
  for (const sec of hooks.detailSections) {
    const el = body.querySelector(`[data-section="${CSS.escape(sec.id)}"]`);
    if (el) try { sec.bind?.(el, card, item, () => openDetail(card)); } catch (e) { console.error(e); }
  }
  // prix pas chargés (service lent) : on relance tout seul une fois
  if (card.light && !card.retried) {
    card.retried = true;
    setTimeout(() => { if (dlg.open && detailUI.key === k) body.querySelector('[data-retry]')?.click(); }, 1200);
  }
  dlg.onclick = (e) => detailClick(e, card);
  dlg.onchange = (e) => {
    const sel = e.target.closest('[data-finish-select]');
    if (!sel) return;
    const id = sel.value, k = keyOf(card);
    if (id && !finishList(card).some((f) => f.id === id)) return;
    const it = findItem(card);
    if (it) { if (id) it.finish = id; else delete it.finish; saveCollection(); }
    else detailUI.finish.set(k, id || undefined);
    openDetail(card, { focus: '[data-finish-select]' });
  };
  loadChartHistory(card);
  if (!dlg.open) {
    const a = document.activeElement;
    detailUI.opener = a && a !== document.body && !dlg.contains(a) ? a : null;
    state.demoCtl?.pause(); // la démo attend que l'utilisateur ait fini de lire
    dlg.showModal();
    dlg.scrollTop = 0;
    $('#detail-body .close')?.focus({ preventScroll: true });
  } else {
    dlg.scrollTop = top;
    const target = (focus && body.querySelector(focus)) || (act && body.querySelector(act));
    target?.focus({ preventScroll: true });
  }
}

function detailClick(e, card) {
  const dlg = $('#detail');
  if (e.target === dlg || e.target.closest('[data-close]')) return dlg.close();
  const k = keyOf(card);
  if (e.target.closest('[data-add]')) {
    const fin = detailUI.finish.get(k);
    addToCollection(card, fin ? { finish: fin } : {});
    emit('card:added', { card, extra: fin ? { finish: fin } : {}, source: 'detail' });
    detailUI.finish.delete(k);
    openDetail(card, { focus: '[data-qty="1"]' });
    toast('Ajoutée', { tone: 'success', actions: [
      { label: 'Annuler', onClick: () => undoAdd(card, true) },
      ...(card.kind === 'sealed' || innerWidth < 380 ? [] : [{ label: 'Préciser', onClick: () => { // petits écrans : pas la place pour 2 actions
        if (!dlg.open || detailUI.key !== k) return;
        const d = $('#detail details[data-dsec="my-copy"]');
        if (d) { d.open = true; revealTop(d); d.querySelector('select, input')?.focus({ preventScroll: true }); }
      } }]),
    ] });
    return;
  }
  const fin = e.target.closest('[data-finish]');
  if (fin) {
    const id = fin.dataset.finish;
    if (!finishList(card).some((f) => f.id === id)) return;
    const it = findItem(card);
    if (it) { if (it.finish === id) return; it.finish = id; saveCollection(); }
    else detailUI.finish.set(k, detailUI.finish.get(k) === id ? undefined : id);
    openDetail(card, { focus: `[data-finish="${CSS.escape(id)}"]` });
    return;
  }
  const per = e.target.closest('[data-period]');
  if (per) {
    detailUI.period = per.dataset.period;
    const s = chartSeries(card, findItem(card)).find((x) => x.id === detailUI.period);
    if (!s) return;
    const root = $('#detail-body');
    root.querySelectorAll('[data-period]').forEach((b) => b.setAttribute('aria-checked', String(b === per)));
    root.querySelector('[data-chart]').innerHTML = lineChart(s.pts);
    root.querySelector('[data-chart-title]').textContent = s.title;
    const note = root.querySelector('[data-chart-note]');
    if (note) { note.textContent = s.note || ''; note.hidden = !s.note; }
    const v = root.querySelector('[data-var]'); if (v && root.querySelector('.dt-price')) v.innerHTML = varHtml(s);
    return;
  }
  const retry = e.target.closest('[data-retry]');
  if (retry) {
    retry.disabled = true; retry.textContent = 'Chargement…';
    withTimeout(refreshCard(card), 15000).then((full) => {
      if (!full) throw new Error('introuvable');
      if (card.printLang) for (const k of ['printLang', 'image', 'imageLarge', 'imageEn', 'imageEnLarge', 'nameFr', 'setFr', 'numberFr', 'imageFr', 'imageFrLarge', 'tcgdexId', 'priceNote', 'printPick']) if (card[k] !== undefined) full[k] = card[k];
      replaceCard(card, full);
      const item = findItem(full);
      if (item) { item.card = full; pushHistory(item, full.mainPrice); saveCollection(); }
      const b = state.batch.find((x) => x.key === keyOf(full));
      if (b) { b.card = full; saveBatch(); }
      if (dlg.open && detailUI.key === keyOf(full)) openDetail(full);
    }).catch(() => {
      // échec ou délai dépassé : « Cote en cours de chargement… » ne reste pas affiché indéfiniment
      card.priceFailed = true;
      if (dlg.open && detailUI.key === keyOf(card)) openDetail(card, { focus: '[data-retry]' });
      else if (retry.isConnected) { retry.disabled = false; retry.textContent = 'Réessayer'; }
    });
    return;
  }
  if (e.target.closest('[data-editions]')) { dlg.close(); showView('scan'); if (card.game !== state.game) setGame(card.game); runSearch(card.name.replace(/ \(.*\)$/, '')); return; }
  const q = e.target.closest('[data-qty]');
  if (q) {
    const it = findItem(card);
    if (!it) return;
    const d = Number(q.dataset.qty);
    if (it.qty + d <= 0) {
      // dernier exemplaire : ce qu'on a saisi (notes, prix d'achat, gradation, alerte) disparaît avec lui → on demande
      const saisi = [it.notes && 'vos notes', Number.isFinite(it.buyPrice) && 'le prix d\'achat', it.graded && 'la gradation',
        (it.alert?.above || it.alert?.below) && 'l\'alerte de prix'].filter(Boolean);
      if (saisi.length && !confirm(`Retirer ${mainName(card)} de votre collection ? ${saisi.join(', ').replace(/, ([^,]*)$/, ' et $1')} seront effacés.`)) return;
      state.collection = state.collection.filter((x) => x !== it);
      saveCollection();
      openDetail(card, { focus: '[data-add]' });
      toast('Retirée de votre collection', { action: 'Annuler', onAction: () => {
        if (findItem(card)) return;
        it.qty = 1; state.collection.unshift(it); saveCollection();
        if (dlg.open && detailUI.key === k) openDetail(card);
      } });
      return;
    }
    it.qty += d;
    saveCollection();
    openDetail(card, { focus: `[data-qty="${q.dataset.qty}"]` });
  }
}

/** Sections des modules : une ligne repliable (titre + résumé) qui s'ouvre à la demande. */
function detailSectionsHtml(card, item) {
  return [...hooks.detailSections].sort((a, b) => (a.order ?? 50) - (b.order ?? 50)).map((sec) => {
    let h;
    try { h = sec.render(card, item); } catch (e) { console.error(e); return ''; }
    if (!h) return '';
    // titre : `title` du module, sinon son premier intertitre ; sans titre, la section reste affichée telle quelle
    let title = typeof sec.title === 'function' ? sec.title(card, item) : sec.title;
    let titleHtml = false;
    if (!title) {
      const m = /<h[234][^>]*>([\s\S]*?)<\/h[234]>/i.exec(h);
      if (m) { title = m[1].replace(/<[^>]*>/g, '').trim(); titleHtml = true; } // déjà échappé par le module
    }
    const body = `<div class="detail-section dsec__body" data-section="${esc(sec.id)}">${h}</div>`;
    if (!title) return `<section class="detail-section" data-section="${esc(sec.id)}">${h}</section>`;
    let sum = '';
    try { sum = sec.summary?.(card, item) || ''; } catch (e) { console.error(e); }
    return dsecHtml(sec.id, title, sum, body, { titleHtml });
  }).join('');
}

/** Cote à jour d'une carte ou d'un produit : modules spécialisés d'abord (produits scellés…), puis les API. */
async function refreshCard(card) {
  const prov = hooks.priceProviders.find((p) => { try { return p.test(card); } catch { return false; } });
  const full = await (prov ? prov.fetch(card) : fetchCard(card.game, card.id, card.imageId));
  // nom français gardé quand la version actualisée n'en a pas (service des noms indisponible…)
  if (full && full.nameFr == null && card.nameFr) full.nameFr = card.nameFr;
  return full;
}

/* ---------------- Recherche ---------------- */

const setStatus = (msg) => { $('#scan-status').textContent = msg; };

/** Fait défiler un élément sous la barre du haut, sans qu'il passe sous la barre d'onglets. */
function revealTop(el) {
  if (!el) return;
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  el.scrollIntoView({ block: 'start', behavior: reduce ? 'auto' : 'smooth' });
}

async function runSearch(text) {
  text = text.trim();
  if (!text) return;
  if (text.length < 2) { setStatus('Tapez au moins 2 caractères.'); return; }
  $('#search-input').value = text;
  closePeek();
  const seq = ++state.searchSeq;
  setStatus(`Recherche de « ${text} »…`);
  $('#results').setAttribute('aria-busy', 'true');
  try {
    const results = await searchCards(state.game, text);
    if (seq !== state.searchSeq) return; // une recherche plus récente a été lancée
    state.results = results;
    state.resultsNotice = results.notice || ''; // Pokémon : base locale sans prix pendant une panne
    setStatus(state.results.length ? `${state.results.length} résultat${state.results.length > 1 ? 's' : ''} : touchez la bonne version.` : '');
    renderResults(text);
    if (state.results.length === 1) openDetail(state.results[0]);
    else revealTop($('#search-form')); // petits écrans : les résultats remontent sous le champ, au-dessus des onglets
  } catch (e) {
    if (seq !== state.searchSeq) return;
    console.error(e);
    state.results = []; state.resultsNotice = '';
    const busy = e.status === 429;
    const offline = navigator.onLine === false;
    $('#results').innerHTML = `<div class="empty"><p class="empty__title">${busy ? 'Trop de recherches d\'un coup' : offline ? 'Pas de connexion' : `Les cotes ${esc(GAME_LABEL[state.game])} ne répondent pas`}</p>
      <p class="empty__text">${esc(offline ? 'Vérifiez le Wi-Fi ou les données mobiles, puis réessayez.' : e.status !== undefined && e.message ? e.message : 'Le service des prix est momentanément indisponible ou la connexion est coupée.')}</p>
      <button type="button" class="btn" data-retry-search="${esc(text)}">Réessayer</button></div>`;
    setStatus(offline ? 'Pas de connexion : recherche impossible.' : 'Recherche impossible pour le moment.');
    revealTop($('#search-form'));
  } finally {
    if (seq === state.searchSeq) $('#results').removeAttribute('aria-busy');
  }
}

/** Ouvre la recherche par nom (depuis le scanner, la feuille de résultat ou l'accueil). */
function focusSearch(prefill) {
  closePeek();
  if (typeof prefill === 'string') $('#search-input').value = prefill;
  showView('scan');
  revealTop($('#search-form'));
  $('#search-input').focus({ preventScroll: true });
}

/* ---------------- Résultat d'un scan : feuille « peek » non modale ---------------- */
// Reconnaissance sûre : vignette, nom, extension/n°, prix vedette, versions, « + Ajouter » et « Détails ».
// Reconnaissance incertaine : carrousel de 2 à 4 candidates (extension + n°) et « Chercher par nom ».
// Le scan continue derrière ; dès que l'utilisateur touche la feuille, elle est « épinglée » (scan et démo en pause).
const peek = { cards: [], card: null, sure: false, byName: false, numberRead: '', numberOther: '', numberOtherKey: '', editions: false, noOtherArt: '',
  pending: 0, doubt: false, replace: null, // pending : n° de recherche dont la série se lit encore ; doubt : série non confirmée ; replace : exemplaire à corriger
  finish: null, pinned: false, touchedAt: 0, fail: false, ms: null, fresh: false, slamAt: 0, punch: false, punchAt: 0 };
// fail : false | { why: 'nocard' | 'unknown' | 'error', msg?, other?: { game, name } } (carte d'un autre jeu reconnue)
const PEEK_HOLD_MS = 3000; // pause du scan après un geste sur la feuille de résultat
// durées des mouvements de la feuille (css/style.css : peek-slam, price-punch ; js : countUp)
const SLAM_MS = 900, PUNCH_MS = 700;


function peekThumb(card, cls) {
  const src = safeImage(card.image), large = largeImage(card);
  // écrans denses : la grande image (la miniature Yu-Gi-Oh! ne fait que 100 px), la petite en secours
  const hd = src && large && large !== src ? ` srcset="${esc(src)} 1x, ${esc(large)} 2x" data-fallback="${esc(src)}"` : '';
  return src ? `<img class="${cls}" src="${esc(src)}"${hd} alt="" loading="lazy">` : `<span class="${cls} noimg" aria-hidden="true"></span>`;
}

function renderPeek() {
  const el = $('#scan-sheet');
  const fk = el.contains(document.activeElement) ? focusKeyPeek(document.activeElement) : null;
  if (!peek.cards.length && !peek.fail) {
    el.hidden = true; el.innerHTML = '';
    document.body.classList.remove('has-peek');
    return;
  }
  el.hidden = false;
  document.body.classList.add('has-peek');
  const close = `<button type="button" class="icon-btn icon-btn--round peek__close" data-peek-close aria-label="Fermer et reprendre le scan">${ICON.close}</button>`;
  // La feuille « claque » à l'arrivée d'une nouvelle carte. Elle est redessinée quand les prix ou le nom
  // français arrivent : le mouvement reprend alors là où il en était (délai négatif posé plus bas).
  const now = performance.now();
  const slam = now - peek.slamAt < SLAM_MS;
  if (peek.fail) {
    const f = typeof peek.fail === 'object' ? peek.fail : { why: 'unknown' };
    const cur = GAME_LABEL[state.game];
    if (f.other) {
      const o = GAME_LABEL[f.other.game];
      el.innerHTML = `<div class="peek peek--fail peek--other">${close}
        <p class="peek__q">Carte ${esc(o)}, pas ${esc(cur)} ?</p>
        <p class="peek__text">Cette carte ressemble à <b>${esc(f.other.name)}</b>, une carte ${esc(o)}. Le scanner cherche en ce moment dans les cartes ${esc(cur)}.</p>
        <div class="peek__actions">
          <button type="button" class="btn" data-peek-stay>Rester sur ${esc(cur)}</button>
          <button type="button" class="btn primary" data-peek-game="${esc(f.other.game)}">Passer à ${esc(o)}</button>
        </div>
      </div>`;
    } else {
      const text = f.why === 'don' ? (state.game === 'onepiece' ? 'Version de cette carte DON!! non trouvée : recadrez-la, sans reflet, ou cherchez « DON » par son nom.' : 'Carte DON!! de One Piece : choisissez le jeu One Piece pour la reconnaître.')
        : f.why === 'error' ? esc(f.msg || 'Une erreur est survenue, réessayez.')
        : f.why === 'nocard' ? `Aucune carte <b>${esc(cur)}</b> repérée. ${f.photo ? 'Photographiez la carte seule, en entier, bien éclairée.' : 'Remplissez le cadre avec la carte, bien éclairée.'}`
          : `Pas trouvée parmi les cartes <b>${esc(cur)}</b>. Autre jeu ? Changez de jeu. Sinon : carte à plat, sans reflet${f.photo ? ', photo recadrée sur la carte' : ', qui remplit le cadre'}. En sleeve ou top loader : inclinez un peu la carte pour chasser le reflet, sans la lampe du téléphone.`;
      const nameNote = !f.name || f.why === 'error' || f.why === 'nocard' ? '' : f.name === 'unread' ? ' Son nom n\'a pas pu être lu non plus.' : ` Lecture du nom impossible : ${esc(f.name)}`;
      el.innerHTML = `<div class="peek peek--fail">${close}
        <p class="peek__q">${f.why === 'error' ? 'Analyse impossible' : f.why === 'don' ? 'Carte DON!!' : 'Carte non reconnue'}</p>
        <p class="peek__text">${text}${nameNote}</p>
        <div class="peek__actions">
          <button type="button" class="btn" data-peek-pickgame>Changer de jeu</button>
          <button type="button" class="btn primary" data-peek-search>Chercher par nom</button>
        </div>
      </div>`;
    }
  } else if (peek.card) {
    const c = peek.card;
    const item = findItem(c);
    const fins = finishList(c);
    const chosenFin = peek.finish ?? defaultFinish(c);
    const f = fins.find((x) => x.id === chosenFin);
    const price = f ? f.price : c.mainPrice;
    const confirm = !peek.sure && peek.cards.length === 1; // une seule candidate, pas assez ressemblante pour être sûre
    const found = peek.sure && Number.isFinite(peek.ms)
      ? `<p class="peek__found${slam ? ' is-new' : ''}">Carte <b>trouvée</b></p>` : '';
    const wait = !!peek.pending; // série en cours de lecture : ni série ni prix provisoires affichés comme sûrs
    if (peek.punch && !wait && !c.light && Number.isFinite(price)) { peek.punch = false; peek.punchAt = now; } // le prix frappe dès qu'il est connu
    const punch = !wait && !c.light && Number.isFinite(price) && now - peek.punchAt < PUNCH_MS;
    el.innerHTML = `<div class="peek${slam ? ' is-new' : ''}">${close}${found}
      <div class="peek__main">
        <button type="button" class="peek__thumbbtn" data-peek-detail tabindex="-1" aria-hidden="true">${peekThumb(c, 'peek__thumb')}</button>
        <div class="peek__meta">
          <p class="peek__eyebrow">${wait ? 'Lecture de la série…' : peek.doubt ? 'Série à vérifier' : peek.sure ? (peek.byName ? 'Reconnue par son nom' : 'Carte reconnue') : confirm ? 'À confirmer' : 'Votre choix'}${item ? ` <span class="tag tag--up">×${item.qty} en collection</span>` : ''}</p>
          <h2 class="peek__name" id="peek-name">${esc(mainName(c)).replace(/([.\-/])(?=\S)/g, '$1<wbr>')}</h2>
          ${origLine(c, 'alt-name')}
          <p class="peek__set">${wait ? 'Cette illustration existe dans plusieurs séries' : setLine(c)}</p>
          ${peek.numberRead && keyOf(c) === peek.numberKey ? `<p class="peek__read">${ICON.check || ''}Série confirmée : n° ${esc(peek.numberRead)}</p>` : ''}
          ${peek.numberOther && keyOf(c) === peek.numberOtherKey ? `<p class="peek__read peek__read--warn">Le numéro imprimé sur la carte n'est pas le n° ${esc(c.number || '')} : même illustration, mais autre édition (promo, McDonald's, série récente…) pas encore dans notre base. Série et prix à vérifier.</p>` : ''}
          <p class="peek__price price price--lg price--gold${punch ? ' is-punch' : ''}">${c.priceFail ? '<span class="peek__loading">Prix indisponible</span> <button type="button" class="peek__retry" data-peek-retry>Réessayer</button>' : c.light || wait ? '<span class="peek__loading">Prix…</span>' : `${c.priceFrom ? '<small class="from">dès</small> ' : ''}${punch ? `<span class="peek__amount" data-v="${price}" aria-hidden="true">${eur(price)}</span><span class="visually-hidden">${eur(price)}</span>` : eur(price)}${staleTag(c)}`}</p>
          ${wait ? '' : serieLine(c, item)}
        </div>
      </div>
      ${fins.length >= 2 && !wait ? `<p class="visually-hidden" id="peek-vlabel">Version de la carte</p>${versionPicker(fins, chosenFin, 'data-peek-finish', 'peek-vlabel')}` : ''}
      <div class="peek__actions">
        <button type="button" class="btn" data-peek-detail aria-describedby="peek-name">Détails</button>
        <button type="button" class="btn primary" data-peek-add aria-describedby="peek-name">${peek.replace ? 'Corriger' : `${ICON.plus}Ajouter`}</button>
      </div>
      ${!peek.sure && peek.cards.length > 1 ? '<button type="button" class="peek__link" data-peek-back>‹ Autres possibilités</button>' : ''}
      ${peek.sure && peek.byName && peek.cards.length > 1 ? `<button type="button" class="peek__link" data-peek-back>Autre édition ? ${peek.cards.length === 2 ? 'Voir l\'autre' : `Voir les ${peek.cards.length - 1} autres`}</button>` : ''}
      ${confirm ? '<button type="button" class="peek__link" data-peek-search>Ce n\'est pas elle ? Chercher par nom</button>' : ''}
      ${c.game === 'yugioh' || peek.editions || wait ? '' : peek.noOtherArt === keyOf(c) ? `<p class="peek__text">Aucune autre série avec cette illustration dans notre base. <a href="${esc(safeUrl(c.cardmarketUrl, c))}" target="_blank" rel="noopener noreferrer">Voir toutes les éditions sur Cardmarket</a></p>` : '<button type="button" class="peek__link" data-peek-editions>Même illustration, autre série ?</button>'}
    </div>`;
  } else {
    el.innerHTML = `<div class="peek peek--pick${slam ? ' is-new' : ''}">${close}
      <p class="peek__q" id="peek-q">${peek.editions ? 'Quelle série ?' : peek.byName ? 'Quelle édition ?' : 'Laquelle est-ce ?'}</p>${peek.editions ? '<p class="peek__text">Même illustration, imprimée dans plusieurs séries : touchez celle de votre carte. Le numéro est imprimé en bas de la carte.</p>' : ''}
      <ul class="peek__carousel" aria-labelledby="peek-q">${peek.cards.map((c, i) => `<li><button type="button" class="cand" data-cand="${i}">
          ${peekThumb(c, 'cand__img')}
          <span class="cand__code">${esc(c.set || c.setCode || '')}</span>
          ${c.number ? `<span class="cand__num">${c.priceFrom ? '' : 'n° '}${esc(c.number)}</span>` : ''}
          <span class="cand__name">${esc(mainName(c))}</span>${peek.editions && peek.manual && i === 0 ? '<span class="cand__tag">Affichée</span>' : ''}
          <span class="cand__price price price--sm">${c.priceFail ? '—' : c.light ? '…' : eur(c.mainPrice)}</span>
        </button></li>`).join('')}</ul>
      ${peek.editions && peek.cards[0] ? `<a class="peek__link" href="${esc(safeUrl(peek.cards[0].cardmarketUrl, peek.cards[0]))}" target="_blank" rel="noopener noreferrer">Série absente ? Voir sur Cardmarket</a>` : '<button type="button" class="peek__link" data-peek-search>Aucune de ces cartes ? Chercher par nom</button>'}
    </div>`;
  }
  const t = fk && el.querySelector(fk);
  t?.focus({ preventScroll: true });
  if (slam) {
    el.querySelector('.peek').style.animationDelay = `${-(now - peek.slamAt)}ms`;
    const st = el.querySelector('.peek__found.is-new');
    if (st) st.style.animationDelay = `${120 - (now - peek.slamAt)}ms`;
  }
  const amount = el.querySelector('.is-punch .peek__amount');
  if (amount) {
    amount.closest('.peek__price').style.animationDelay = `${90 - (now - peek.punchAt)}ms`;
    countUp(amount, Number(amount.dataset.v), peek.punchAt);
  }
}

/** Le prix vedette « défile » de 0 à sa valeur (≈ 0,6 s, décélération forte) ; immédiat si l'utilisateur réduit les animations. */
function countUp(node, value, t0) {
  if (!Number.isFinite(value) || value <= 0 || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const final = node.textContent, dur = 620;
  const step = (now) => {
    if (!node.isConnected) return;
    const k = Math.min(1, (now - t0) / dur);
    node.textContent = k < 1 ? eur(value * (1 - (1 - k) ** 4)) : final;
    if (k < 1) requestAnimationFrame(step);
  };
  step(performance.now());
}

/** Éclair à la couleur du jeu sur la caméra au moment où une nouvelle carte est reconnue. */
function flashCamera() {
  const cam = $('.camera');
  if (!cam) return;
  cam.classList.remove('hit');
  void cam.offsetWidth; // relance l'animation
  cam.classList.add('hit');
  clearTimeout(flashCamera.t);
  flashCamera.t = setTimeout(() => cam.classList.remove('hit'), 900);
}
function focusKeyPeek(el) {
  for (const a of ['data-peek-add', 'data-peek-detail', 'data-peek-finish', 'data-cand', 'data-peek-close', 'data-peek-search', 'data-peek-back', 'data-peek-editions', 'data-peek-retry', 'data-peek-pickgame', 'data-peek-game', 'data-peek-stay']) {
    if (el.hasAttribute(a)) return `[${a}="${CSS.escape(el.getAttribute(a))}"]`;
  }
  return null;
}

function showPeek(cards, { sure, ms = null, byName = false, numberRead = '' }) {
  const prev = peek.card || peek.cards[0];
  peek.fresh = !(prev && cards[0] && keyOf(prev) === keyOf(cards[0]) && peek.sure === sure);
  peek.cards = cards; peek.sure = sure; peek.byName = byName; peek.numberRead = numberRead; peek.numberOther = ''; peek.numberOtherKey = ''; peek.editions = false; peek.pending = 0; peek.doubt = false; peek.replace = null; peek.fail = false; peek.finish = null; peek.ms = ms;
  peek.card = sure || cards.length === 1 ? cards[0] : null; // une seule candidate : affichée, marquée « À confirmer »
  if (WIDE.matches) renderScanKpis(); // base du jeu chargée : la série la plus avancée peut s'afficher
  if (peek.fresh) peek.slamAt = performance.now();
  if (peek.fresh && sure) { peek.punch = true; flashCamera(); }
  photoDone(!!sure);
  renderPeek();
}
function showPeekFail(fail = { why: 'unknown' }) {
  const same = JSON.stringify(peek.fail) === JSON.stringify(fail);
  peek.cards = []; peek.card = null; peek.fail = fail; peek.pending = 0; peek.doubt = false; peek.replace = null;
  if (!same) peek.slamAt = performance.now();
  photoDone(false);
  renderPeek();
}

/** Ferme la feuille ; `resume` : le scan et la démo reprennent. */
function closePeek({ restoreFocus = false } = {}) {
  const had = !$('#scan-sheet').hidden;
  const inside = $('#scan-sheet').contains(document.activeElement);
  peek.cards = []; peek.card = null; peek.fail = false; peek.finish = null; peek.pending = 0; peek.doubt = false; peek.replace = null;
  if (peek.pinned) { peek.pinned = false; if (!$('#detail').open) state.demoCtl?.resume(); }
  renderPeek();
  if (had && (inside || restoreFocus)) (shutterOff() ? $('#btn-find') : $('#btn-scan')).focus({ preventScroll: true });
}
function pinPeek(e) {
  if ($('#scan-sheet').hidden) return;
  // seul un vrai geste (toucher, touche, ou focus venu de l'utilisateur) prolonge la pause, pas le focus remis par le rendu
  if (e?.type !== 'focusin' || !peek.pinned) peek.touchedAt = performance.now();
  if (peek.pinned) return;
  peek.pinned = true;
  state.demoCtl?.pause();
}

/** Une carte complète (prix) remplace sa version légère partout où elle est affichée. */
// langue lue sur la carte scannée : clé -> impression française, ou null (anglaise). Les fiches rechargées (prix,
// série corrigée) gardent ainsi la bonne image. Vidé à chaque nouvelle carte.
const frChoice = new Map();
function withLang(card) {
  const k = keyOf(card);
  if (!frChoice.has(k)) return card;
  const fr = frChoice.get(k);
  return fr ? applyFr(card, fr) : applyEn(card);
}
/** Note l'impression française de ces cartes (clé -> image française ; { none } : pas d'image connue). */
async function chooseFr(game, cards) {
  const magic = game === 'magic' && cards.length ? await magicFrPrints(cards[0].name) : null;
  for (const c of cards) {
    const fr = magic ? magic.get(`${String(c.setCode || '').toLowerCase()}/${c.number}`) : game === 'pokemon' && !c.ja ? frenchPrint(c.id) : null;
    frChoice.set(keyOf(c), fr?.imageLarge ? fr : { none: true });
  }
}
/** Langue lue sur la carte : la fiche affichée, et l'exemplaire ajouté entre-temps, prennent la bonne image. */
async function applyLanguage(lang, { game, name, seq, since }) {
  const shown = () => (state.searchSeq - seq <= 1 ? peek.cards.filter((c) => c.game === game && c.name === name) : []); // +1 : « Quelle série ? »
  const mine = state.collection.filter((it) => it.card.game === game && it.card.name === name && it.qty === 1 && it.addedAt >= since);
  const cards = [...shown(), ...mine.map((it) => it.card)];
  if (!cards.length) return;
  if (lang === 'fr') await chooseFr(game, cards); else for (const c of cards) frChoice.set(keyOf(c), null);
  for (const c of shown()) replaceCard(c, { ...c });
  if (lang === 'fr' && peek.editions && !peek.card && shown().length > 1) { // « Quelle série ? » : séries imprimées en français d'abord
    const rank = (c) => (frChoice.get(keyOf(c))?.none ? 1 : 0);
    peek.cards = peek.cards.slice().sort((a, b) => rank(a) - rank(b)); state.results = peek.cards; renderPeek();
  }
  for (const it of mine) { it.card = withLang({ ...it.card }); it.lang = lang; }
  if (mine.length) { saveCollection(); renderCollection(); }
}

function replaceCard(old, full) {
  const k = keyOf(old);
  full = withLang(full);
  state.results = state.results.map((c) => (c === old || keyOf(c) === k ? full : c));
  const was = peek.cards.length;
  peek.cards = peek.cards.map((c) => (c === old || keyOf(c) === k ? full : c));
  if (peek.card && keyOf(peek.card) === k) peek.card = full;
  // ajoutée avant l'arrivée de son prix : l'exemplaire de la collection est complété
  const it = !full.light && !full.priceFail && findItem(full);
  if (it && it.card.light) { it.card = full; pushHistory(it, full.mainPrice); saveCollection(); }
  if (was) renderPeek();
}

/** Prix d'une carte reconnue (15 s au plus) ; en cas d'échec la carte est marquée « Prix indisponible » (bouton Réessayer). */
async function loadPrice(c, fr, game = c.game, seq = state.searchSeq) {
  try {
    const full = await withTimeout(game === c.game ? refreshCard(c) : fetchCard(game, c.id, c.imageId), 15000);
    if (seq !== state.searchSeq) return;
    if (full) replaceCard(c, applyFr(full, fr));
    else replaceCard(c, { ...c, priceFail: true, _fr: fr });
  } catch (e) {
    console.warn(e);
    if (seq === state.searchSeq) replaceCard(c, { ...c, priceFail: true, _fr: fr });
  }
}

// recherche -> exemplaire ajouté avant que sa série soit lue (corrigé ensuite, voir settleEdition)
const addedPending = new Map();
function peekAdd() {
  const c = peek.card;
  if (!c) return;
  const rep = peek.replace;
  if (rep) undoAdd(rep.card, false); // série corrigée après l'ajout : l'exemplaire provisoire est remplacé
  const wasNew = !findItem(c);
  const fin = peek.finish ?? defaultFinish(c);
  const extra = { ...(fin ? { finish: fin } : {}), ...(c.printLang ? { lang: c.printLang } : {}) }; // impression reconnue (ex. française)
  addToCollection(c, extra);
  emit('card:added', { card: c, extra, source: 'scan' });
  if (peek.pending) { addedPending.set(peek.pending, { card: c, extra: c.printLang ? { lang: c.printLang } : {} }); if (addedPending.size > 20) addedPending.delete(addedPending.keys().next().value); }
  if (!state.demo) navigator.vibrate?.(40);
  toast(`${rep ? 'Série corrigée' : peek.pending ? 'Ajoutée, série en cours de lecture' : 'Ajoutée'} : ${mainName(c)}`, { tone: 'success', action: 'Annuler', onAction: () => undoAdd(c, wasNew) });
  setStatus(`Ajoutée${state.demo ? ' (démo, rien n\'est enregistré)' : ' à la collection'} : ${mainName(c)}. Montrez la carte suivante.`);
  closePeek({ restoreFocus: true });
}

$('#scan-sheet').addEventListener('change', (e) => {
  const sel = e.target.closest('[data-peek-finish-select]');
  if (!sel || !peek.card) return;
  peek.finish = sel.value || null;
  renderPeek(); $('#scan-sheet [data-peek-finish-select]')?.focus();
});
$('#scan-sheet').addEventListener('pointerdown', pinPeek);
$('#scan-sheet').addEventListener('focusin', pinPeek);
$('#scan-sheet').addEventListener('keydown', (e) => { pinPeek(e); if (e.key === 'Escape') { e.preventDefault(); closePeek({ restoreFocus: true }); } });
$('#scan-sheet').addEventListener('click', (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.hasAttribute('data-peek-close')) return closePeek({ restoreFocus: true });
  if (t.hasAttribute('data-peek-add')) return peekAdd();
  if (t.hasAttribute('data-peek-detail')) { if (peek.card) openDetail(peek.card); return; }
  if (t.hasAttribute('data-peek-search')) return focusSearch(peek.cards[0]?.name.replace(/ \(.*\)$/, '') || $('#search-input').value);
  if (t.hasAttribute('data-peek-pickgame')) { closePeek(); $('#game-picker-btn').click(); return; }
  if (t.dataset.peekGame) { const g = t.dataset.peekGame; closePeek(); switchGame(g); return; }
  if (t.hasAttribute('data-peek-stay')) { scan.dismissed = peek.fail?.other?.game || null; closePeek({ restoreFocus: true }); return; }
  if (t.hasAttribute('data-peek-retry')) {
    const c = peek.card;
    if (c) { const { _fr, ...rest } = c; const light = { ...rest, priceFail: false }; replaceCard(c, light); loadPrice(light, _fr); }
    return;
  }
  if (t.hasAttribute('data-peek-editions')) { showEditions().catch((err) => console.warn(err)); return; }
  if (t.hasAttribute('data-peek-back')) { peek.card = null; peek.finish = null; renderPeek(); $('#scan-sheet [data-cand]')?.focus(); return; }
  if (t.dataset.peekFinish) { peek.finish = t.dataset.peekFinish; renderPeek(); $(`#scan-sheet [data-peek-finish="${CSS.escape(t.dataset.peekFinish)}"]`)?.focus(); return; }
  if (t.dataset.cand) {
    const c = peek.cards[Number(t.dataset.cand)];
    if (c) { peek.card = c; peek.finish = null; renderPeek(); $('#scan-sheet [data-peek-add]')?.focus(); }
  }
});

/**
 * Séries qui reprennent la même illustration que la carte affichée (promos, collections McDonald's, rééditions) :
 * choix de la bonne série, la carte affichée en tête. Aucune : on le dit, avec le lien Cardmarket.
 */
const EDITIONS_MAX = 24, MAGIC_MAX = 60;
/** Cartes de la base (ou de Scryfall pour Magic) qui ont la même illustration que `c`, sans `c`. */
async function sameArtCards(c) {
  const game = c.game || state.game;
  const fr = c.printLang === 'fr' ? { printLang: 'fr', nameFr: c.nameFr } : {};
  const list = game === 'magic' ? (await magicSameArt(c.name, c.id)).filter((x) => x.id !== c.id).slice(0, MAGIC_MAX)
    : (await editionsOf(game, c.name, c.id)).filter((e) => e.same && e.meta[0] !== c.id).slice(0, EDITIONS_MAX - 1).map((e) => Object.assign(cardFromMeta(game, e.meta), fr));
  if (c.printLang === 'fr') await chooseFr(game, list).catch((e) => console.warn(e));
  return list.map(withLang);
}
async function showEditions() {
  const c = peek.card;
  if (!c) return;
  let others;
  try { others = await sameArtCards(c); } catch (e) {
    console.warn(e);
    setStatus('Les autres séries n\'ont pas pu être chargées. Réessayez dans un instant.');
    return;
  }
  if (peek.card !== c) return;
  if (!others.length) {
    peek.noOtherArt = keyOf(c); renderPeek();
    setStatus('Aucune autre série avec cette illustration dans notre base : les éditions récentes ou promos sont sur Cardmarket.');
    return;
  }
  await chooseSeries([c, ...others], { manual: true });
}
/** « Quelle série ? » : choix de l'utilisateur parmi des cartes de même illustration ; va chercher les prix manquants. */
async function chooseSeries(list, { manual = false, replace = null, say = '' } = {}) {
  const seq = ++state.searchSeq;
  state.results = list;
  Object.assign(peek, { cards: list, card: null, finish: null, sure: false, byName: true, editions: true, manual, pending: 0, doubt: false, replace, fail: false, numberRead: '', numberOther: '', ms: null });
  renderPeek();
  if (manual) $('#scan-sheet [data-cand]')?.focus();
  setStatus(say || `${list.length} séries avec cette illustration : touchez celle de votre carte.`);
  await Promise.all(list.filter((c) => c.light).map((c) => loadPrice(c, c.fr0 || null, c.game, seq)));
}

/* ---------------- Caméra & scan ---------------- */

/** Coupe la caméra (mode démo, appli en arrière-plan, nouvelle demande). */
function stopCamera() {
  state.stream?.getTracks().forEach((t) => t.stop());
  state.stream = null;
  state.track = null;
  $('#video').srcObject = null;
  $('#btn-torch').hidden = true;
  $('#cam-pick').hidden = true;
}

/* ---------- Choix de la caméra (ordinateur avec webcam + caméra de documents, téléphone à plusieurs objectifs) ---------- */
// caméra choisie : { id, label }. L'identifiant peut changer (navigateur, données effacées) : le nom sert alors à la retrouver.
const CAM_KEY = 'cardscan.cam.v1';
const CAM_ID_RE = /^[\w+/=.-]{1,200}$/;
const savedCam = () => {
  try {
    const v = JSON.parse(localStorage.getItem(CAM_KEY) || 'null');
    return v && typeof v === 'object' && CAM_ID_RE.test(v.id) ? { id: v.id, label: typeof v.label === 'string' ? v.label.slice(0, 120) : '' } : null;
  } catch { return null; }
};
let camRelabel = false; // une seule tentative de bascule par le nom, par démarrage
/** Remplit le sélecteur une fois la caméra autorisée (les noms des caméras ne sont lisibles qu'après). */
async function refreshCams() {
  const pick = $('#cam-pick'), sel = $('#cam-select');
  let cams = [];
  try { cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput' && d.deviceId); } catch { /* refusé */ }
  // ordinateur seulement : sur téléphone, l'écran du scanner reste tel quel (caméra arrière par défaut)
  if (!FIXED_CAM || cams.length < 2 || !state.stream) { pick.hidden = true; return; }
  const cur = state.track?.getSettings?.().deviceId || '';
  const want = savedCam();
  if (want && !camRelabel && want.label && state.track?.label !== want.label) {
    const same = cams.find((d) => d.label === want.label && d.deviceId !== cur && CAM_ID_RE.test(d.deviceId));
    if (same) { camRelabel = true; store(CAM_KEY, { id: same.deviceId, label: same.label.slice(0, 120) }); startCamera(); return; }
  }
  sel.innerHTML = cams.map((d, i) => `<option value="${esc(d.deviceId)}" data-label="${esc(d.label.slice(0, 120))}"${d.deviceId === cur ? ' selected' : ''}>${esc((d.label || `Caméra ${i + 1}`).replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '').slice(0, 80))}</option>`).join('');
  pick.hidden = false;
}
$('#cam-select').addEventListener('change', (e) => {
  const id = e.target.value;
  if (!CAM_ID_RE.test(id)) return;
  const label = e.target.selectedOptions[0]?.dataset.label || '';
  store(CAM_KEY, { id, label });
  startCamera();
});
navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (state.stream) refreshCams(); });

/** Déclencheur : actif seulement avec une image à analyser. Inactif, il reste focalisable et dit pourquoi. */
const shutterOff = () => $('#btn-scan').getAttribute('aria-disabled') === 'true';
function setShutter(on) {
  const b = $('#btn-scan');
  b.disabled = false;
  b.setAttribute('aria-disabled', String(!on));
  if (on) b.removeAttribute('title'); else b.title = 'Activez la caméra ou la démo pour scanner';
}

/** Quitte la démo lancée par le bouton : la collection et la rafale réelles reviennent (rien n'a été écrit). */
function leaveDemo() {
  const was = state.demo;
  state.demoCtl?.stop(); state.demoCtl = null;
  state.demo = false; app.demo = DEMO_URL;
  $('.camera').classList.remove('demo');
  $('#demo-bar').hidden = true;
  if (was && !DEMO_URL) {
    state.collection = readList(STORE_KEY);
    state.batch = readList(BATCH_KEY);
    renderCollection(); renderBatch();
    emit('collection:change', { items: state.collection });
  }
  return was;
}

function startDemoMode() {
  leavePhoto();
  stopCamera();
  state.demoCtl?.stop();
  state.demo = true;
  app.demo = true; // la démo n'écrit rien sur le téléphone, même lancée par le bouton
  state.demoCtl = startDemo($('#demo-canvas'), state.game);
  $('.camera').classList.add('live', 'demo');
  $('#demo-bar').hidden = false;
  $('#btn-demo-quit').hidden = window.self !== window.top; // démo intégrée à la page « Découvrir » : pas de caméra à rejoindre
  setShutter(true);
  scan.shownId = null; resetUnsure();
  prepareBase().then(startAutoScan);
}

/** « Quitter la démo » : retour à l'écran de la caméra (rien n'a été enregistré). */
function stopDemoMode() {
  pauseAutoScan();
  closePeek();
  leaveDemo();
  drawQuad(null);
  $('.camera').classList.remove('live', 'found', 'unsure');
  setShutter(false);
  setStatus('Démo terminée : rien n\'a été enregistré. Activez la caméra pour scanner vos cartes.');
  $('#btn-start-cam').focus({ preventScroll: true });
}

const CAMERA_ERRORS = {
  NotAllowedError: "Accès à la caméra refusé. Autorisez la caméra pour ce site dans les réglages du navigateur, puis touchez « Activer la caméra ». Vous pouvez aussi importer une photo.",
  SecurityError: "Accès à la caméra refusé. Autorisez la caméra pour ce site dans les réglages du navigateur, ou importez une photo.",
  NotFoundError: "Aucune caméra trouvée sur cet appareil. Importez une photo à la place.",
  NotReadableError: "La caméra est déjà utilisée par une autre appli. Fermez-la, puis touchez « Activer la caméra ».",
  AbortError: "La caméra n'a pas pu démarrer. Touchez « Activer la caméra » pour réessayer.",
};

async function startCamera(user = false) {
  if (user) camRelabel = false;
  leavePhoto();
  leaveDemo();
  stopCamera();
  if (!navigator.mediaDevices?.getUserMedia) {
    setStatus("La caméra n'est pas disponible ici (il faut une page en HTTPS). Importez une photo à la place.");
    return;
  }
  setStatus('Ouverture de la caméra…');
  try {
    const ask = (video) => navigator.mediaDevices.getUserMedia({ video, audio: false });
    const cam = savedCam();
    if (cam) { // caméra choisie la dernière fois ; introuvable sous cet identifiant : caméra par défaut, puis recherche par le nom
      try { state.stream = await ask({ deviceId: { exact: cam.id }, width: { ideal: 1920 }, height: { ideal: 1080 } }); }
      catch (e) {
        if (!['OverconstrainedError', 'NotFoundError', 'NotReadableError', 'TypeError'].includes(e?.name)) throw e;
      }
    }
    if (!state.stream) try {
      state.stream = await ask({ facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } });
    } catch (e) { // contraintes refusées par certains téléphones : on redemande sans exigence de taille
      if (e?.name !== 'OverconstrainedError' && e?.name !== 'TypeError') throw e;
      state.stream = await ask({ facingMode: 'environment' });
    }
    const video = $('#video');
    video.muted = true; video.playsInline = true; // iOS : lecture en ligne, sans son, sinon pas d'image
    video.srcObject = state.stream;
    state.track = state.stream.getVideoTracks()[0];
    // mise au point continue (utile de près, dans le support) et lampe si le téléphone les propose
    const caps = state.track?.getCapabilities?.() || {};
    if (caps.focusMode?.includes('continuous')) state.track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => {});
    $('#btn-torch').hidden = !caps.torch;
    $('#btn-torch').setAttribute('aria-pressed', 'false');
    await video.play();
    // première image réellement disponible (getImageData sur une vidéo pas prête donne une image noire)
    if (video.readyState < 2 || !video.videoWidth) {
      await withTimeout(new Promise((ok) => video.addEventListener('loadeddata', ok, { once: true })), 6000)
        .catch(() => { throw Object.assign(new Error('no-frame'), { name: 'NoFrame' }); });
    }
    $('.camera').classList.add('live');
    refreshCams();
    setShutter(true);
    resetUnsure();
    await prepareBase();
    startAutoScan();
  } catch (e) {
    console.error(e);
    stopCamera();
    setStatus(e?.name === 'NoFrame' ? "La caméra ne renvoie aucune image. Fermez les autres applis qui l'utilisent, puis réessayez, ou importez une photo."
      : CAMERA_ERRORS[e?.name] || `La caméra n'a pas pu démarrer (${e?.name || 'erreur inconnue'}). Réessayez, ou importez une photo.`);
    dbg({ error: `caméra : ${e?.name || ''} ${e?.message || ''}` });
  }
}

/** Source d'image active : la caméra, ou la table virtuelle du mode démo. */
function source() {
  if (state.photo) { const c = $('#photo-canvas'); return { el: c, w: c.width, h: c.height }; }
  if (state.demo) { const c = $('#demo-canvas'); return { el: c, w: c.width, h: c.height }; }
  const v = $('#video');
  if (v.readyState < 2) return { el: v, w: 0, h: 0 }; // pas encore d'image décodée
  return { el: v, w: v.videoWidth, h: v.videoHeight };
}

/** Zone du cadre de visée en coordonnées de la source (gestion de object-fit: cover). */
function frameInVideo({ el, w: vw, h: vh }) {
  const vr = el.getBoundingClientRect();
  const fr = $('#frame').getBoundingClientRect();
  const scale = Math.max(vr.width / vw, vr.height / vh);
  const ox = (vr.width - vw * scale) / 2, oy = (vr.height - vh * scale) / 2;
  return [(fr.left - vr.left - ox) / scale, (fr.top - vr.top - oy) / scale, fr.width / scale, fr.height / scale];
}

/**
 * Dessine le contour de la carte détectée par-dessus la vidéo.
 * Plein vert : carte reconnue. Pointillés clairs : bords vus, carte pas (encore) reconnue. Pointillés dorés : zone mémorisée (rafale).
 */
function drawQuad(quad, { zone = false, ok = false } = {}) {
  const src = source(), cv = $('#overlay');
  const r = src.el.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(r.width * dpr)) { cv.width = Math.round(r.width * dpr); cv.height = Math.round(r.height * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, r.width, r.height);
  $('.camera').classList.toggle('found', !!quad && !zone && ok);
  $('.camera').classList.toggle('unsure', !!quad && !zone && !ok);
  if (!quad || !src.w) return;
  const scale = Math.max(r.width / src.w, r.height / src.h);
  const ox = (r.width - src.w * scale) / 2, oy = (r.height - src.h * scale) / 2;
  ctx.beginPath();
  quad.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](ox + x * scale, oy + y * scale));
  ctx.closePath();
  ctx.lineJoin = 'round';
  if (zone) { // zone mémorisée du mode support : contour discret en pointillés
    ctx.setLineDash([8, 6]); ctx.strokeStyle = 'rgba(242, 181, 68, 0.8)'; ctx.lineWidth = 2; ctx.stroke(); ctx.setLineDash([]);
    return;
  }
  if (!ok) { // bords vus, carte pas reconnue : pointillés blancs sur trait sombre (lisible sur tout fond)
    ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)'; ctx.stroke();
    ctx.setLineDash([10, 8]); ctx.lineWidth = 2.5; ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)'; ctx.stroke(); ctx.setLineDash([]);
    return;
  }
  ctx.fillStyle = 'rgba(92, 200, 160, 0.18)';
  ctx.strokeStyle = '#5cc8a0';
  ctx.lineWidth = 3;
  ctx.fill(); ctx.stroke();
}

/** Carte « légère » issue de la base, complétée ensuite par les prix. */
function cardFromMeta(game, [id, name, set, number, image]) {
  const imageId = game === 'yugioh' ? image.match(/(\d+)\.webp$/)?.[1] : undefined;
  if (game === 'yugioh') number = ''; // l'édition exacte n'est pas identifiable (même illustration)
  // carte japonaise (extensions japonaises) : grande image de la même source, langue japonaise
  const jp = game === 'pokemon' && typeof id === 'string' && id.startsWith('ja-');
  const large = jp ? image.replace(/\/low\.webp$/, '/high.webp').replace(/\/small$/, '/large') : image;
  return { id, game, name, set, number, image, imageLarge: large, imageId, prices: [], mainPrice: null, trend: [], light: true,
    ...(jp ? { ja: true, printLang: 'ja' } : {}),
    cardmarketUrl: `https://www.cardmarket.com/fr/${CM_GAME[game]}/Products/Search?searchString=${encodeURIComponent(name)}` };
}

const DEBUG = new URLSearchParams(location.search).has('debug');
/** Avance du meilleur résultat sur la première carte d'un autre nom (les réimpressions d'une même carte ne comptent pas). */
const GAP_OK = 30;
function nameGap(matches) {
  const b = matches[0];
  if (!b) return 0;
  const other = matches.find((m) => m.meta[1] !== b.meta[1]);
  return other ? other.score - b.score : 512 - b.score;
}
/** Reconnue avec assurance : score franc, ou score moyen mais nettement devant toute autre carte (photo réelle : reflets, flou, angle). */
const isConfident = (matches) => !!matches[0] && (matches[0].score <= SURE || (matches[0].score <= MAYBE && nameGap(matches) >= GAP_OK));
// scan continu : la même carte en tête sur STREAK_OK analyses d'affilée (contour de carte vu, score ≤ MAYBE) est
// retenue même si chaque image seule hésite (reflet, sleeve) ; aucune fausse carte ainsi retenue sur 360 photos à reflets
const STREAK_OK = 3;
const GLARE_HINT = 0.02, GLARE_HINT_MS = 800; // reflet sur 2 % de la carte, carte pas reconnue depuis 0,8 s : conseil

const scan = { timer: null, loop: 0, streak: { id: null, n: 0 }, glareSaid: false, busy: false, lastId: null, paused: false, shownId: null, missAt: 0, blackAt: 0, blackSaid: false, noQuadAt: 0,
  // carte vue mais pas reconnue : aide après 3 s, feuille d'échec après 6 s (ux C1)
  unsureSince: 0, noQuad: 0, hinted: false, failShown: false,
  // autre jeu : une base étrangère testée par image, à tour de rôle ; proposition après 2 images concordantes
  probeIdx: 0, otherLast: null, otherShown: null, dismissed: null, probeMs: null,
  lastPhoto: null, // empreintes de la dernière analyse manuelle (déclencheur, photo) : réutilisées après un changement de jeu
  // lecture du nom (js/ocr.js) en scan continu : une à la fois, après NAME_AFTER_MS de carte vue mais pas reconnue
  nameBusy: false, nameAt: 0, nameLastId: null, nameErr: '',
};
const UNSURE_HINT_MS = 3000, UNSURE_FAIL_MS = 6000, PROBE_AFTER_MS = 1200;
// scan continu : une analyse à peu près toutes les AUTO_PERIOD_MS (l'analyse se fait hors du fil de l'affichage,
// js/scan-worker.js), et au moins AUTO_GAP_MS de répit entre deux. Les délais suivants sont en temps, pas en images.
const AUTO_PERIOD_MS = 350, AUTO_GAP_MS = 60;
const GONE_MS = 2000;    // carte affichée plus reconnue depuis 2 s : elle est sortie du cadre (une nouvelle vue la rouvre)
const NO_CARD_MS = 2000; // plus de carte dans l'image depuis 2 s : l'aide repart de zéro
const BLACK_MS = 3000;   // image noire depuis 3 s : message

function resetUnsure() {
  scan.unsureSince = 0; scan.noQuadAt = 0; scan.hinted = false; scan.glareSaid = false; scan.failShown = false; scan.otherLast = null; scan.otherGame = null; scan.nameLastId = null;
  $('#batch-hud-msg') && ($('#batch-hud-msg').hidden = true);
}

/* ---------- Diagnostic à l'écran (?debug) : à envoyer en capture quand le scan ne marche pas ---------- */
const dbgState = {};
function dbg(info) {
  if (!DEBUG) return;
  Object.assign(dbgState, info);
  let el = $('#scan-debug');
  if (!el) {
    el = document.createElement('div');
    el.id = 'scan-debug'; el.className = 'scan-debug';
    el.innerHTML = '<canvas width="126" height="176" aria-label="Carte redressée vue par l\'analyse"></canvas><pre></pre><canvas class="scan-debug__name" width="252" height="48" aria-label="Zone du nom lue" hidden></canvas>';
    $('.scan-stage').prepend(el);
  }
  const d = dbgState, g = state.game;
  const base = baseSize(g) ? `${baseSize(g)} cartes` : baseError(g) ? `ERREUR : ${baseError(g)}` : 'en chargement…';
  el.querySelector('pre').textContent = [
    `Jeu : ${GAME_LABEL[g]} · base : ${base}`,
    `Source : ${d.src || '—'}`,
    `Luminosité : ${Number.isFinite(d.luma) ? Math.round(d.luma) : '—'}${d.black ? ' (IMAGE NOIRE)' : ''} · bords : ${d.quad == null ? '—' : d.quad ? 'oui' : 'non'}`,
    `Meilleure : ${d.best || '—'}`,
    `Analyse : ${Number.isFinite(d.ms) ? `${Math.round(d.ms)} ms` : '—'}${d.other ? ` · autre jeu : ${d.other}` : ''}`,
    d.ocr ? `Nom lu : «${(d.ocr.text || '').replace(/\s+/g, ' ').slice(0, 70) || '—'}»` : '',
    d.ocr ? `Nom retenu : ${d.ocr.ok ? `${d.ocr.matches[0].meta[1]} (« ${d.ocr.name} », ressemblance ${d.ocr.sim.toFixed(2)}, confiance ${Math.round(d.ocr.conf || 0)}, empreinte ${d.ocr.matches[0].score})`
      : d.ocr.foreign ? `autre jeu : ${GAME_LABEL[d.ocr.foreign.game]} ${d.ocr.foreign.name}` : d.ocr.special === 'don' ? 'carte DON!! (version non trouvée)' : d.ocr.why === 'error' ? `ERREUR ${d.ocr.error}` : 'aucun'} · ${Math.round(d.ocr.ms)} ms · ${d.ocr.passes || 0} lecture(s), ${d.ocr.mode || '—'}` : '',
    d.num || '',
    d.error ? `Erreur : ${d.error}` : '',
    `${navigator.userAgent.replace(/^Mozilla\/5\.0 /, '').slice(0, 90)}`,
  ].filter(Boolean).join('\n');
  if (info.view) {
    const cx = el.querySelector('canvas').getContext('2d');
    cx.drawImage(info.view, 0, 0, 126, 176);
  }
  const zone = info.ocr?.view;
  if (zone) {
    const c = el.querySelector('.scan-debug__name');
    c.hidden = false;
    c.height = Math.max(16, Math.round((252 * zone.height) / zone.width));
    c.getContext('2d').drawImage(zone, 0, 0, c.width, c.height);
  }
}
if (DEBUG) {
  window.addEventListener('error', (e) => dbg({ error: e.message }));
  window.addEventListener('unhandledrejection', (e) => dbg({ error: String(e.reason?.message || e.reason) }));
  queueMicrotask(() => dbg({}));
}
const dbgBest = (m) => (m[0] ? `${m[0].meta[1]} · score ${m[0].score} · écart ${nameGap(m)}${isConfident(m) ? ' · SÛRE' : ''}` : 'aucune');

/**
 * Cherche la carte dans les autres jeux (bases chargées à la demande, une seule fois).
 * all=false : une seule base étrangère par image, et seulement si elle est déjà chargée (sinon on lance le
 * chargement en tâche de fond) : le scan continu reste fluide. Renvoie { game, meta, score } ou null.
 */
async function probeOtherGames(hashes, cur, { all = false } = {}) {
  const others = GAMES.filter((g) => g !== state.game && g !== scan.dismissed);
  if (!others.length || !hashes.length || (!all && scan.probing)) return null;
  scan.probing = true;
  try { return await probeList(others, hashes, cur, all); } finally { scan.probing = false; }
}
async function probeList(others, hashes, cur, all) {
  let list = others;
  if (!all) {
    // bases pas encore chargées : téléchargées en tâche de fond ; on n'en teste qu'une par image, déjà prête,
    // de préférence celle qui a reconnu la carte à l'image précédente (confirmation)
    for (const g of others) if (!baseSize(g) && !baseError(g)) loadBase(g).catch(() => null);
    const loaded = others.filter((g) => baseSize(g));
    if (!loaded.length) return null;
    const focus = scan.otherGame && loaded.includes(scan.otherGame) ? scan.otherGame : loaded[scan.probeIdx++ % loaded.length];
    list = [focus];
  }
  const from = state.game;
  for (const g of list) {
    if (!baseSize(g)) {
      await loadBase(g).catch(() => null);
      if (!baseSize(g)) continue;
    }
    const t0 = performance.now();
    const ms = await recognize(g, hashes);
    scan.probeMs = performance.now() - t0;
    dbg({ other: `${GAME_LABEL[g]} ${ms[0] ? `${ms[0].meta[1]} ${ms[0].score}` : '—'} (${Math.round(scan.probeMs)} ms)` });
    if (from !== state.game) return null;
    // l'autre jeu doit reconnaître la carte avec assurance, et bien mieux que le jeu choisi
    if (isConfident(ms) && ms[0].score <= MAYBE - 10 && (!cur || ms[0].score <= cur.score - 25)) return { game: g, meta: ms[0].meta, score: ms[0].score };
  }
  return null;
}

/** Propose de passer au jeu reconnu (feuille en mode « Une carte », message à action en rafale). */
function proposeGame(other) {
  scan.otherShown = other.meta[0];
  const o = GAME_LABEL[other.game];
  setStatus(`Cette carte ressemble à une carte ${o} (${other.meta[1]}). Le scanner cherche dans les cartes ${GAME_LABEL[state.game]}.`);
  if (state.support) toast(`Carte ${o} repérée : ${other.meta[1]}`, { action: `Passer à ${o}`, onAction: () => switchGame(other.game) });
  else if (!peek.pinned || peek.fail) showPeekFail({ why: 'unknown', other: { game: other.game, name: other.meta[1] } });
}

/** Change de jeu depuis le scanner ; « Annuler » revient au jeu précédent (sans réanalyse). */
function switchGame(game) {
  const prev = state.game;
  setGame(game);
  toast(`Jeu choisi : ${GAME_LABEL[game]}`, { action: 'Annuler', onAction: () => { scan.lastPhoto = null; setGame(prev); scan.dismissed = game; } });
}
// nouveau jeu (sélecteur, feuille d'échec, accueil) : la dernière photo ou le dernier déclenchement est réanalysé
on('game:change', ({ game }) => {
  const photo = scan.lastPhoto;
  scan.lastPhoto = null; scan.otherShown = null; scan.dismissed = null; scan.shownId = null;
  resetUnsure();
  if (!photo || Date.now() - photo.t > 120000) return; // photo de plus de 2 min : sans rapport
  if (photo.photo) photoBusy('Analyse de la photo…');
  recognize(game, photo.hashes).then((matches) => {
    // le nom est relu dans le nouveau jeu si l'empreinte ne suffit pas (image gardée : photo, ou copie de la vidéo)
    if (state.game === game) return decide({ matches, ms: photo.ms, quad: photo.quad, hashes: photo.hashes, photo: photo.photo, src: photo.src, rect: photo.rect, game, foreign: false });
  }).catch((e) => { setStatus(e.message || 'Une erreur est survenue, réessayez.'); showPeekFail({ why: 'error', msg: e.message }); });
});

/** Reflet sur la carte qui gêne la reconnaissance : conseil immédiat (bouger un peu la carte suffit souvent). */
function glareHint(a) {
  if (scan.glareSaid || !a.quad || !(a.glare >= GLARE_HINT) || !scan.unsureSince || performance.now() - scan.unsureSince < GLARE_HINT_MS) return;
  scan.glareSaid = true;
  setStatus('Reflet sur la carte : inclinez-la un peu ou éloignez-la de la lampe, le reflet doit bouger.');
}

/** Carte vue (bords détectés) mais pas reconnue, en continu : aide progressive et recherche dans les autres jeux. */
function noteUnsure(quad, hashes, best) {
  const now = performance.now();
  if (!quad) { // plus de carte dans l'image depuis 2 s : on repart de zéro (un fond vide ne déclenche rien)
    scan.noQuadAt ||= now;
    if (now - scan.noQuadAt >= NO_CARD_MS) resetUnsure();
    return;
  }
  scan.noQuadAt = 0;
  scan.unsureSince ||= now;
  const t = now - scan.unsureSince, cur = GAME_LABEL[state.game];
  if (t >= PROBE_AFTER_MS && GAMES.length > 1) {
    probeOtherGames(hashes, best).then((o) => {
      if (!o) { scan.otherGame = null; return; }
      if (o.meta[0] !== scan.otherLast) { scan.otherLast = o.meta[0]; scan.otherGame = o.game; return; } // attendre une 2e image concordante
      if (o.meta[0] !== scan.otherShown) proposeGame(o);
    }).catch((e) => console.warn(e));
  }
  if (t >= UNSURE_HINT_MS && !scan.hinted && !scan.nameLastId && (!scan.otherLast || scan.otherLast !== scan.otherShown)) {
    scan.hinted = true;
    setStatus(`Carte repérée, mais pas reconnue parmi les cartes ${cur}. Cadrez-la en entier et bien droite, inclinez-la un peu pour chasser les reflets (sleeve, top loader), ou changez de jeu si ce n'est pas une carte ${cur}.`);
  }
  if (t >= UNSURE_FAIL_MS && !scan.failShown && !scan.otherShown && !scan.nameBusy && !scan.nameLastId) {
    scan.failShown = true;
    if (state.support) { const m = $('#batch-hud-msg'); if (m) m.hidden = false; }
    else if (!peek.cards.length && !peek.pinned) showPeekFail({ why: 'unknown' });
  }
}

/** Affiche le résultat d'un scan (feuille « peek ») et va chercher les prix des candidates. */
async function showMatches(matches, { auto, ms, confident = isConfident(matches), quad, hashes, photo = false, byName = null, named = null, src = null, alive = () => true } = {}) {
  const game = state.game;
  // on ne garde que les candidats crédibles et proches du meilleur ; reconnue par son nom : toutes les éditions
  // de ce nom, de la plus ressemblante à la moins ressemblante
  const { good, sure } = byName ? { good: matches, sure: true } : hashVerdict(matches, confident);
  if (!good.length || (!auto && !sure && hashes)) {
    // pas reconnue dans ce jeu : la carte vient peut-être d'un autre jeu (toutes les bases sont essayées)
    if (!auto && hashes) {
      if (!good.length) setStatus(`Recherche dans les autres jeux…`);
      const t0 = performance.now();
      const other = await probeOtherGames(hashes, good[0] || null, { all: true });
      dbg({ other: `${other ? `${GAME_LABEL[other.game]} : ${other.meta[1]} ${other.score}` : 'aucun'} (${Math.round(performance.now() - t0)} ms, toutes bases)` });
      if (game !== state.game || !alive()) return;
      if (other) { proposeGame(other); return; }
    }
    if (!good.length) {
      const cur = GAME_LABEL[game];
      // pas de contour trouvé, mais du texte lisible : il y a bien une carte (tenue en main, doigt sur un bord…)
      if (!quad && named?.letters >= 6) quad = 'texte';
      setStatus(!quad ? `Aucune carte repérée dans ${photo ? 'la photo' : 'l\'image'}. ${photo ? 'Photographiez la carte seule, en entier' : 'Remplissez le cadre avec la carte'}, ou cherchez-la par son nom.`
        : `Carte non reconnue parmi les cartes ${cur}. Changez de jeu si besoin, ou cherchez-la par son nom.`);
      if (named?.why === 'error') setStatus(`${$('#scan-status').textContent} La lecture du nom a échoué : ${named.error}`);
      if (!auto) showPeekFail({ why: quad ? 'unknown' : 'nocard', photo, name: named ? (named.why === 'error' ? named.error : 'unread') : '' });
      return;
    }
  }
  // une même illustration peut exister dans plusieurs extensions : on garde l'ordre des scores
  const seq = ++state.searchSeq;
  frChoice.clear();
  const cands = good.slice(0, byName ? 6 : 4).map((m) => applyFr(cardFromMeta(game, m.meta), m.fr)); // m.fr : impression française reconnue
  state.results = cands; state.resultsNotice = '';
  // une seule annonce (lecteur d'écran) : la feuille n'est pas une région live, le message d'état dit tout
  const where = WIDE.matches ? 'à droite' : 'en bas';
  setStatus(byName ? `Reconnue par son nom : ${mainName(cands[0])}.${cands.length > 1 ? ` Autre édition ? Voir la fiche ${where}.` : ` Ajouter ou Détails dans la fiche ${where}.`}`
    : sure ? `Reconnue : ${mainName(cands[0])}. Ajouter ou Détails dans la fiche ${where}.`
    : cands.length === 1 ? `À confirmer : ${mainName(cands[0])}. Vérifiez la carte dans la fiche ${where}.`
      : `${cands.length} cartes possibles : touchez la bonne dans la fiche ${where}.`);
  $('#search-input').value = cands[0].name;
  $('#results').innerHTML = '';
  showPeek(cands, { sure, ms, byName: !!byName });
  if (sure && !state.demo) navigator.vibrate?.(60);
  settleEdition({ good, cands, game, seq, src, quad, ms, byName: !!byName, sure, auto }).catch((e) => { console.warn(e); if (peek.pending === seq) { peek.pending = 0; peek.doubt = true; renderPeek(); } });
  // prix (en parallèle, 15 s au plus)
  await Promise.all(cands.map((c, i) => loadPrice(c, good[i].fr, game, seq)));
}

/** Magic : code d'extension (« C21 ») lu à côté du numéro, pour départager deux impressions de même numéro. */
const codeRead = (c, text) => !!c.setCode && c.setCode.length >= 3 && new RegExp(`(^|[^A-Z0-9])${c.setCode}([^A-Z0-9]|EN|FR|$)`).test(text);

/**
 * Série exacte d'une carte reconnue. La même illustration est souvent réimprimée : tant que le numéro imprimé n'a
 * pas désigné une seule édition, la fiche dit « Lecture de la série… » sans prix. Ensuite : série confirmée, ou
 * choix « Quelle série ? » (jamais une série devinée présentée comme sûre). Une carte ajoutée entre-temps est corrigée.
 */
async function settleEdition({ good, cands, game, seq, src, quad, ms, byName, sure, auto }) {
  if (state.demo || game === 'yugioh') return; // Yu-Gi-Oh! : une fiche par carte, l'édition se choisit dans la fiche
  const since = Date.now(), best = good[0], first = cands[0], canRead = !!src && Array.isArray(quad);
  const sameName = byName ? good.slice(0, 12) : good.filter((m) => m.meta[1] === best.meta[1]).slice(0, 12);
  const sib = game === 'magic' || !sure ? [] : (await editionsOf(game, best.meta[1], best.meta[0])).filter((e) => e.same && e.meta[0] !== best.meta[0]);
  const ids = new Set(sameName.map((m) => m.meta[0]));
  const pool = [...sameName, ...sib.filter((e) => !ids.has(e.meta[0])).slice(0, EDITIONS_MAX).map((e) => ({ meta: e.meta, score: best.score }))];
  // séries possibles : même illustration ; nom lu sur la carte : versions presque aussi ressemblantes
  const sibIds = new Set(sib.map((e) => e.meta[0]));
  const maybe = pool.filter((m) => m === best || sibIds.has(m.meta[0]) || (byName ? m.score <= best.score + GAP_OK : m.score <= best.score + 6));
  const unclear = game === 'magic' ? sure : sure && maybe.length > 1;
  const alive = () => seq === state.searchSeq && game === state.game && peek.cards.length > 0;
  if (seq !== state.searchSeq) return;
  if (unclear && peek.cards.length) { peek.pending = seq; renderPeek(); setStatus(`${mainName(first)} reconnue. Lecture de la série imprimée sur la carte…`); }
  // langue imprimée : lue quand l'empreinte ne la donne pas nettement (Pokémon), toujours pour Magic (base anglaise)
  const unsureLang = game === 'magic' || (game === 'pokemon' && !String(best.meta[0]).startsWith('ja-') && !(Math.abs(best.diff) >= FR_CLEAR));
  const readLang = () => {
    if (!canRead || !sure || !unsureLang) return;
    const k = src.k || 1;
    ocrLib().then((lib) => lib.readLanguage({ source: src.el, w: src.w, h: src.h, quad: quad.map(([x, y]) => [x * k, y * k]) })).then((lang) => {
      dbg({ num: `Langue lue : ${lang || '—'}` });
      if (DEBUG) console.log('[langue]', lang, best.diff);
      if (lang) return applyLanguage(lang, { game, name: best.meta[1], seq, since });
    }).catch((e) => console.warn(e));
  };
  if (!unclear && pool.length < 2 && !(game === 'pokemon' && !auto)) { readLang(); return; }

  const prints = game === 'magic' && sure ? magicSameArt(best.meta[1], sameName.filter((m) => m.score <= best.score + GAP_OK).map((m) => m.meta[0])).catch((e) => (console.warn(e), null)) : null;
  let printed = null; // numéros des séries possibles, dès que Scryfall a répondu
  const headOf = (c) => String(c.number || '').toUpperCase().replace(/^0+(?=\d)/, '');
  prints?.then((l) => { if (l?.length) printed = new Set(l.map(headOf)); });
  const metas = pool.map((m) => m.meta);
  let numbers = [], text = '', hit = [];
  if (canRead) {
    let lib = null;
    try { lib = await ocrLib(); } catch { /* module de lecture indisponible : choix à la main */ }
    if (lib?.readsNumber(game)) {
      const k = src.k || 1;
      // Magic : un nombre qui n'est celui d'aucune série possible est du bruit, on relit
      const done = (nums) => (game === 'magic' ? nums.some((n) => !n.startsWith('~') && printed?.has(n.split('/')[0])) : lib.pickByNumber(game, metas, nums).length === 1);
      const r = await lib.readNumber({ source: src.el, w: src.w, h: src.h, quad: quad.map(([x, y]) => [x * k, y * k]), game, done, ...(pool.length === 1 && game === 'pokemon' ? { passes: 3 } : {}) })
        .catch((e) => (console.warn(e), { numbers: [], text: '', ms: 0 }));
      numbers = r.numbers; text = r.text;
      hit = game === 'magic' ? [] : lib.pickByNumber(game, metas, numbers);
      dbg({ num: `Numéro lu : ${numbers.slice(0, 6).join(', ') || '—'} → ${hit.length ? hit.map((i) => `${metas[i][2]} ${metas[i][3]}`).join(' / ') : 'aucune édition'} · ${Math.round(r.ms)} ms` });
      if (DEBUG) console.log('[numéro]', numbers, `«${text}»`, hit);
    }
  }
  readLang();
  const label = (n) => String(n || '').replace(/\s*\(.*\)$/, '');
  const cardOf = (m) => {
    const had = cands.find((c) => c.id === m.meta[0]);
    const now = had && peek.cards.find((c) => keyOf(c) === keyOf(had));
    if (now || had) return now || had;
    const fr = m.fr || (first.printLang === 'fr' && game === 'pokemon' ? frenchPrint(m.meta[0]) : null); // autre série : son image française aussi
    const c = applyFr(cardFromMeta(game, m.meta), fr);
    if (fr) frChoice.set(keyOf(c), fr);
    else if (first.printLang === 'fr') Object.assign(c, { printLang: 'fr', nameFr: first.nameFr });
    return c;
  };

  let read = hit.length > 0; // le numéro imprimé désigne bien une des séries possibles
  let list, one = null; // séries encore possibles, ou la seule qui convient
  if (game === 'magic') {
    const all = (await prints) || [];
    const heads = new Set(numbers.filter((n) => !n.startsWith('~')).map((n) => n.split('/')[0]));
    let m = all.filter((c) => heads.has(headOf(c)));
    if (m.length > 1) { const w = m.filter((c) => codeRead(c, text)); if (w.length) m = w; }
    read = m.length > 0;
    if (m.length === 1) [one] = m;
    else if (all.length === 1) [one] = all;
    list = m.length ? m : all;
  } else {
    if (hit.length === 1) one = cardOf(pool[hit[0]]);
    list = (hit.length ? hit.map((i) => pool[i]) : maybe).map(cardOf);
  }

  const added = addedPending.get(seq);
  if (added) { // déjà dans la collection : l'exemplaire provisoire est corrigé, ou la série est demandée
    addedPending.delete(seq);
    if (!findItem(added.card)) return; // ajout annulé entre-temps
    if (one) {
      if (keyOf(one) === keyOf(added.card)) return;
      const full = one.light ? await withTimeout(refreshCard(one), 15000).catch(() => null) : one;
      const card = withLang(full || one);
      undoAdd(added.card, false);
      addToCollection(card, added.extra);
      emit('card:added', { card, extra: added.extra, source: 'scan' });
      toast(`Série corrigée : ${mainName(card)}, ${card.set}${card.number ? ` n° ${card.number}` : ''}`, { tone: 'success' });
    } else if (list.length > 1) {
      toast(`${mainName(added.card)} : série à vérifier`, { action: 'Choisir', onAction: () => chooseSeries([added.card, ...list.filter((c) => keyOf(c) !== keyOf(added.card))].slice(0, MAGIC_MAX), { replace: added }).catch((e) => console.warn(e)) });
    }
    return;
  }
  if (!alive()) return; // fiche fermée, ou carte suivante déjà affichée

  if (one) {
    const was = keyOf(first), same = keyOf(one) === was;
    const cardsNow = [one, ...peek.cards.filter((c) => keyOf(c) !== keyOf(one))].slice(0, Math.max(cands.length, 1));
    state.results = cardsNow;
    showPeek(cardsNow, { sure: true, ms, byName, numberRead: read ? label(one.number) || ' ' : '' });
    peek.numberKey = keyOf(one); renderPeek();
    setStatus(`${same ? (read ? 'Série confirmée' : 'Reconnue') : 'Série corrigée'} : ${mainName(one)}, ${one.set}${one.number ? ` n° ${one.number}` : ''}.`);
    if (one.light && !same) await loadPrice(one, null, game, seq);
    return;
  }
  if (game === 'pokemon' && !hit.length) {
    const other = foreignNumber(metas, text);
    if (other && peek.cards[0] && keyOf(peek.cards[0]) === keyOf(first)) {
      peek.numberOther = other; peek.numberOtherKey = keyOf(first); peek.sure = false; peek.doubt = true; peek.pending = 0;
      peek.card = peek.cards[0]; renderPeek();
      setStatus(`Le numéro imprimé n'est pas celui de ${first.set} n° ${first.number} : cette édition n'est pas encore dans notre base, vérifiez la série et le prix avant d'ajouter.`);
      return;
    }
  }
  if (!unclear) return;
  if (list.length > 1) { await chooseSeries(list.slice(0, MAGIC_MAX), { say: `${mainName(first)} : ${list.length} séries possibles, le numéro n'a pas pu les départager. Touchez la vôtre.` }); return; }
  peek.pending = 0; peek.doubt = true; renderPeek(); // impressions introuvables (hors ligne…) : dit clairement
  setStatus(`${mainName(first)} reconnue, mais la série n'a pas pu être vérifiée.`);
}

/**
 * Numéro moderne complet « 003/018 » (ou « 003018 », barre non lue) lu sur la carte et qui ne ressemble à aucun des
 * numéros des éditions candidates (au moins 3 chiffres sur 6 différents : une erreur de lecture n'est pas une autre
 * édition). text : lectures séparées par « | ». Renvoie '' sinon.
 */
function foreignNumber(metas, text) {
  const six = (n) => { const m = String(n || '').replace(/\s*\(.*\)$/, '').match(/^(\d{1,3})\/(\d{2,3})$/); return m ? m[1].padStart(3, '0') + m[2].padStart(3, '0') : null; };
  if (metas.some((m) => !six(m[3]))) return ''; // numéros spéciaux (TG12/TG30, SWSH046…) : on ne compare pas
  const own = metas.map((m) => six(m[3]));
  const far = (a, b) => [...a].filter((ch, i) => ch !== b[i]).length >= 3;
  const seen = new Map();
  for (const pass of String(text || '').split(' | ')) {
    const reads = [...pass.matchAll(/(?<!\d)(\d{3})\s?\/\s?(\d{3})(?!\d)/g)].map((m) => m[1] + m[2]).concat([...pass.matchAll(/(?<!\d)(0(?!20[0-2])\d{5})(?!\d)/g)].map((m) => m[1])); // « ©2021 » n'est pas un numéro
    if (reads.some((x) => own.some((o) => !far(x, o)))) return '';
    for (const x of new Set(reads.filter((r) => Number(r.slice(0, 3)) > 0 && Number(r.slice(3)) >= 10).map((r) => r.slice(0, 3)))) seen.set(x, (seen.get(x) || 0) + 1);
  }
  return [...seen].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
}

/* ---------- Lecture du nom imprimé (2e méthode de reconnaissance, js/ocr.js) ---------- */

/** Verdict de l'empreinte : candidats crédibles (good) et carte « sûre ». */
function hashVerdict(matches, confident = isConfident(matches)) {
  const good = matches.length ? matches.filter((m) => m.score <= MAYBE && m.score <= matches[0].score + 35) : [];
  // une seule candidate ne suffit pas à être « sûre » (ux E1 : un Yu-Gi-Oh! annoncé comme Porygon-Z)
  const sure = !!good.length && (good[0].score <= SURE || (confident && good[0].score <= MAYBE));
  return { good, sure };
}

// module chargé à la première lecture (le moteur Tesseract, ~3 Mo, encore plus tard : à la première image lue)
let ocrModule = null;
const ocrLib = () => (ocrModule ||= import('./ocr.js').catch(() => {
  ocrModule = null;
  throw new Error('le module n\'a pas pu être chargé. Réessayez une fois en ligne.');
}));
const NAME_AFTER_MS = 1500, NAME_EVERY_MS = 2000; // scan continu : carte vue depuis 1,5 s, une lecture toutes les 2 s au plus

/** Copie fixe de l'image (la vidéo avance) pour relire le nom après un changement de jeu. */
function frozen(src) {
  if (src.el instanceof HTMLCanvasElement && !state.demo) return src;
  const c = document.createElement('canvas');
  const k = Math.min(1, 1600 / Math.max(src.w, src.h));
  c.width = Math.round(src.w * k); c.height = Math.round(src.h * k);
  c.getContext('2d').drawImage(src.el, 0, 0, c.width, c.height);
  return { el: c, w: c.width, h: c.height, k };
}

/** Lit le nom imprimé sur la carte. Ne lève jamais d'exception : { ok, matches, foreign, why, error, … }. */
async function readCardName({ src, quad, rect, game, hashes, auto = false, foreign = true }) {
  let lib;
  try { lib = await ocrLib(); } catch (e) { const n = { ok: false, why: 'error', error: e.message, ms: 0, text: '', matches: [] }; dbg({ ocr: n }); return n; }
  if (!auto || (!state.support && !scan.nameLastId)) setStatus(lib.ocrState() === 'ready' ? 'Lecture du nom de la carte…' : 'Lecture du nom de la carte… (préparation de la lecture, une seule fois)');
  if (!auto) photoBusy('Lecture du nom…');
  const k = src.k || 1; // copie réduite : coordonnées ramenées à son échelle
  const sc = (q) => q && q.map(([x, y]) => [x * k, y * k]);
  const n = await lib.identifyByName({ source: src.el, w: src.w, h: src.h, quad: sc(quad), rect: rect && rect.map((v) => v * k), game, hashes,
    foreign: !foreign ? false : auto ? true : 'all', games: GAMES, maxPasses: auto ? 4 : 8 });
  dbg({ ocr: n });
  if (DEBUG) console.log('[nom]', n.ok ? n.matches[0].meta[1] : n.foreign ? `autre jeu ${n.foreign.game}` : n.special || n.why, `«${n.text}»`, Math.round(n.ms), 'ms');
  if (n.why === 'error') console.warn('[lecture du nom]', n.error);
  return n;
}

/** Coins d'un rectangle [x, y, w, h] (cadre de visée pris comme contour de la carte). */
const rectQuad = ([x, y, w, h]) => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];

/**
 * Analyse manuelle (déclencheur, photo, changement de jeu) : l'empreinte d'abord ; si elle n'est pas sûre,
 * lecture du nom ; sinon, résultat de l'empreinte (candidates, autre jeu, ou échec expliqué).
 */
async function decide({ matches, confident = isConfident(matches), hashes, quad, src, rect, game, ms, photo = false, foreign = true, alive = () => true }) {
  if (!hashVerdict(matches, confident).sure && hashes?.length && src) {
    // sans contour trouvé : le cadre de visée (caméra) sert de contour, la photo entière est lue sinon
    const n = await readCardName({ src, quad: quad || (!photo && rect ? rectQuad(rect) : null), rect, game, hashes, foreign });
    if (game !== state.game || !alive()) return;
    if (n.ok) return showMatches(n.matches, { ms: (ms || 0) + n.ms, quad, hashes, photo, byName: n, src, alive });
    if (n.special === 'don') return showDon();
    if (n.foreign && n.foreign.game !== scan.dismissed) { proposeGame({ game: n.foreign.game, meta: n.foreign.meta, score: 0 }); return; }
    return showMatches(matches, { ms, confident, quad, hashes, photo, named: n, src, alive });
  }
  return showMatches(matches, { ms, confident, quad, hashes, photo, src, alive });
}

/** Carte DON!! lue par son texte mais version non trouvée (ou jeu autre que One Piece) : on le dit clairement. */
function showDon({ auto = false } = {}) {
  const msg = state.game === 'onepiece' ? 'Carte DON!! : version non trouvée, recadrez la carte.' : 'Carte DON!! de One Piece : choisissez le jeu One Piece.';
  setStatus(msg);
  if (state.support) { toast(msg); return; }
  if (auto && ($('#detail').open || (peek.pinned && performance.now() - peek.touchedAt < PEEK_HOLD_MS))) return;
  showPeekFail({ why: 'don' });
}

/** Scan continu : la carte est vue mais l'empreinte hésite depuis un moment -> lecture du nom en arrière-plan. */
function maybeReadName(src, a, game) {
  const now = performance.now();
  if (scan.nameBusy || !a.quad || !scan.unsureSince || now - scan.unsureSince < NAME_AFTER_MS || now - scan.nameAt < NAME_EVERY_MS) return;
  scan.nameBusy = true; scan.nameAt = now;
  const shownBefore = scan.shownId;
  const still = frozen(src);
  readCardName({ src: still, quad: a.quad, game, hashes: a.hashes, auto: true }).then((n) => {
    if (game !== state.game || scan.paused || (!state.stream && !state.demo)) return;
    if (scan.shownId !== shownBefore && scan.shownId) return; // l'empreinte a reconnu une carte entre-temps
    if (n.ok) {
      const best = n.matches[0];
      scan.nameAt = performance.now() + 2000; // carte lue : on attend plus longtemps avant de relire
      if (best.meta[0] === scan.nameLastId || best.meta[0] === scan.shownId) return; // déjà affichée
      scan.nameLastId = best.meta[0]; scan.shownId = best.meta[0]; scan.missAt = 0;
      if (state.support) { state.zone = a.quad; addToBatch(best.meta, best.fr); return; }
      if ($('#detail').open || (peek.pinned && performance.now() - peek.touchedAt < PEEK_HOLD_MS)) return;
      drawQuad(a.quad, { ok: true });
      showMatches(n.matches, { auto: true, ms: n.ms, quad: a.quad, byName: n, src: still }).catch((e) => console.warn(e));
    } else if (n.special === 'don') {
      scan.nameAt = performance.now() + 2000;
      if (scan.nameLastId !== 'don') { scan.nameLastId = 'don'; showDon({ auto: true }); }
    } else if (n.foreign) {
      if (n.foreign.game !== scan.dismissed && n.foreign.meta[0] !== scan.otherShown) proposeGame({ game: n.foreign.game, meta: n.foreign.meta, score: 0 });
    } else if (n.why === 'error') {
      if (scan.nameErr !== n.error) { scan.nameErr = n.error; setStatus(`Lecture du nom impossible : ${n.error}`); }
    } else if (!state.support) setStatus('Carte repérée, nom pas encore lu : rapprochez-la, évitez les reflets sur le nom.');
  }).catch((e) => console.warn(e)).finally(() => { scan.nameBusy = false; });
}

async function scanOnce({ auto = false } = {}) {
  const src = source();
  if (scan.busy) return;
  if (!src.w) {
    if (!auto) setStatus("L'image de la caméra n'est pas encore prête : réessayez dans un instant.");
    return;
  }
  scan.busy = true;
  try {
    const game = state.game;
    await loadBase(game, auto ? undefined : setStatus);
    const zone = auto && state.support ? state.zone : null;
    const t0 = performance.now();
    const a = await analyze(src.el, src.w, src.h, frameInVideo(src), zone, { debug: DEBUG, now: performance.now() }); // now : images successives (reflets)
    const srcTxt = `${state.demo ? 'démo' : 'caméra'} ${src.w}×${src.h}`;
    if (a.black) {
      drawQuad(null);
      dbg({ src: srcTxt, luma: a.luma, black: true, quad: null, best: '', ms: performance.now() - t0 });
      scan.blackAt ||= performance.now();
      const say = !auto || (!scan.blackSaid && performance.now() - scan.blackAt >= BLACK_MS);
      if (auto && say) scan.blackSaid = true;
      if (say) setStatus("L'image de la caméra est noire. Vérifiez que rien ne cache l'objectif, ou touchez « Activer la caméra » pour la relancer.");
      return;
    }
    scan.blackAt = 0; scan.blackSaid = false;
    const matches = await recognize(game, a.hashes);
    const ms = performance.now() - t0; // temps réel de reconnaissance de cette image
    if (matches[0]?.score <= MAYBE && a.quad) a.quad = await fitQuad(game, a, matches[0].meta[0]);
    if (game !== state.game) return; // jeu changé pendant l'analyse
    const best = matches[0];
    const gap = nameGap(matches);
    let confident = isConfident(matches);
    if (auto) {
      const st = scan.streak;
      if (a.quad && best && best.score <= MAYBE) { if (best.meta[0] === st.id) st.n++; else { st.id = best.meta[0]; st.n = 1; } } else { st.id = null; st.n = 0; }
      if (!confident && st.n >= STREAK_OK) confident = true;
    }
    drawQuad(a.quad || zone, { zone: !a.quad, ok: confident });
    dbg({ src: srcTxt, luma: a.luma, black: false, quad: !!a.quad, best: dbgBest(matches), ms, view: a.view, error: '' });
    if (DEBUG) console.log('[scan]', a.quad ? 'bords' : 'cadre', best?.meta[1], best?.score, 'écart:', gap, confident ? 'OK' : '', 'affichée:', scan.shownId, 'ratée depuis:', scan.missAt ? Math.round(performance.now() - scan.missAt) : 0);
    if (auto) {
      if (confident) resetUnsure(); else { noteUnsure(a.quad, a.hashes, best); maybeReadName(src, a, game); glareHint(a); }
      // la carte déjà affichée est encore devant la caméra : on attend qu'elle sorte du cadre
      if (!confident) { scan.missAt ||= performance.now(); if (performance.now() - scan.missAt >= GONE_MS) scan.shownId = null; }
      else scan.missAt = 0;
      if (best && best.meta[0] === scan.shownId) return;
      // en continu : on n'ouvre que si la même carte est vue deux fois de suite (ou très sûre)
      const stable = confident && (best.meta[0] === scan.lastId || best.score <= SURE - 30 || scan.streak.n >= STREAK_OK);
      scan.lastId = confident ? best.meta[0] : null;
      if (!stable) return;
      scan.lastId = null;
      scan.shownId = best.meta[0];
      if (state.support) { // rafale : pas de fiche, la carte rejoint la pile et le scan continue
        if (a.quad) state.zone = a.quad;
        addToBatch(best.meta, best.fr);
        return;
      }
      // une carte : la feuille de résultat s'affiche (ou se met à jour) et le scan continue derrière, sans attendre
      // les prix (jusqu'à 15 s si un service répond mal : la carte suivante doit pouvoir être reconnue entre-temps)
      showMatches(matches, { auto, ms, confident, quad: a.quad, src: a.quad ? frozen(src) : null }).catch((e) => console.warn(e));
      return;
    }
    // déclencheur : empreinte, puis lecture du nom si besoin (image figée : la vidéo continue pendant la lecture)
    state.searchSeq++; // déclencheur : une lecture en cours pour la carte précédente ne doit plus rien afficher
    const still = frozen(src), rect = frameInVideo(src);
    scan.lastPhoto = { hashes: a.hashes, quad: a.quad, ms, t: Date.now(), src: still, rect };
    await decide({ matches, confident, hashes: a.hashes, quad: a.quad, src: still, rect, game, ms });
  } catch (e) {
    console.error(e);
    dbg({ error: e.message || String(e) });
    setStatus(e.message || 'Une erreur est survenue, réessayez.');
    if (!auto) showPeekFail({ why: 'error', msg: e.message });
  } finally {
    scan.busy = false;
  }
}

/* ---------------- Mode « Rafale avec support » : pile de cartes ---------------- */

const BATCH_OPTS_KEY = 'cardscan.batch-opts.v1';
const batchOpts = (() => { // réglages appliqués à « Tout ajouter » (état, langue, prix d'achat)
  try {
    const v = JSON.parse(localStorage.getItem(BATCH_OPTS_KEY) || '{}') || {};
    return { condition: CONDITIONS.some((c) => c.id === v.condition) ? v.condition : '',
      lang: LANGS.some(([k]) => k === v.lang) ? v.lang : '', buyPrice: Number.isFinite(v.buyPrice) && v.buyPrice >= 0 ? v.buyPrice : undefined };
  } catch { return { condition: '', lang: '' }; }
})();
let batchBump = null; // clé de la ligne qui vient d'être re-scannée (signal visuel)

function saveBatch() { if (!state.demo && !DEMO_URL) store(BATCH_KEY, state.batch); renderBatch(); }

function batchRow(it) {
  const c = it.card;
  const unit = c.light ? null : c.mainPrice;
  const n = esc(mainName(c));
  return `<li class="brow${batchBump === it.key ? ' is-bumped' : ''}" data-key="${esc(it.key)}">
    <button type="button" class="brow__open" data-batch-open aria-label="Fiche : ${n}">${peekThumb(c, 'brow__img')}</button>
    <span class="brow__meta"><span class="brow__name">${n}</span>${origLine(c, 'brow__orig')}<span class="brow__set">${setLine(c)}</span>
      ${batchBump === it.key ? `<span class="brow__dup tag tag--gold">Scannée à nouveau · ×${it.qty}</span>` : ''}</span>
    <span class="brow__price">${c.priceFail ? '<button type="button" class="brow__retry" data-batch-retry>Prix indisponible · Réessayer</button>' : `<span class="price price--sm">${c.light ? '…' : eur(unit)}</span>`}${it.qty > 1 && Number.isFinite(unit) ? `<small>×${it.qty} = ${eur(unit * it.qty)}</small>` : ''}</span>
    <span class="brow__ctrl">
      <span class="stepper" role="group" aria-label="Quantité : ${n}">
        <button type="button" class="stepper__btn" data-batch-qty="-1" aria-label="Un exemplaire de moins : ${n}"${it.qty <= 1 ? ' disabled' : ''}>−</button>
        <span class="stepper__val" aria-live="polite">${it.qty}</span>
        <button type="button" class="stepper__btn" data-batch-qty="1" aria-label="Un exemplaire de plus : ${n}">+</button>
      </span>
      <button type="button" class="icon-btn brow__rm" data-batch-rm aria-label="Retirer de la rafale : ${n}">${ICON.close}</button>
    </span>
  </li>`;
}

function renderBatch() {
  const total = state.batch.reduce((s, it) => s + (it.card.mainPrice || 0) * it.qty, 0);
  const count = state.batch.reduce((s, it) => s + it.qty, 0);
  const countTxt = `${count} carte${count > 1 ? 's' : ''}`;
  $('#batch-total').textContent = eur(total);
  $('#batch-count').textContent = countTxt;
  $('#batch-hud-count').textContent = countTxt;
  $('#batch-hud-total').textContent = eur(total);
  $('#btn-batch-add').disabled = !count;
  $('#btn-batch-clear').disabled = !count;
  const list = $('#batch-list');
  const fk = list.contains(document.activeElement) ? document.activeElement : null;
  const fa = fk && fk.closest('.brow') && [...fk.attributes].find((a) => a.name.startsWith('data-batch'));
  const fkSel = fa ? [fk.closest('.brow').dataset.key, `${fa.name}="${CSS.escape(fa.value)}"`] : null;
  list.innerHTML = count ? state.batch.map(batchRow).join('')
    : '<li class="empty">Posez le téléphone sur un support et glissez les cartes une à une sous l\'objectif : chacune est reconnue et s\'ajoute ici avec son prix.</li>';
  if (fkSel) {
    const row = list.querySelector(`.brow[data-key="${CSS.escape(fkSel[0])}"]`);
    const t = row && (row.querySelector(`[${fkSel[1]}]:not(:disabled)`) || row.querySelector('[data-batch-qty="1"]'));
    (t || $('#btn-batch-add')).focus({ preventScroll: true });
  }
  $('#batch-opts-sum').textContent = batchOptsSummary();
}

function batchOptsSummary() {
  const parts = [];
  if (batchOpts.condition) parts.push(conditionOf(batchOpts.condition).short);
  if (batchOpts.lang) parts.push(LANGS.find(([k]) => k === batchOpts.lang)?.[1]);
  if (Number.isFinite(batchOpts.buyPrice)) parts.push(`${eur(batchOpts.buyPrice)} pièce`);
  return parts.length ? parts.join(' · ') : 'État, langue, prix d\'achat';
}

function initBatchOpts() {
  $('#batch-condition').innerHTML = '<option value="">Non précisé</option>' + conditionOptions();
  $('#batch-opts-hint').textContent += ` ${CONDITION_HINT}`;
  $('#batch-lang').innerHTML = '<option value="">Non précisée</option>' + LANGS.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('');
  $('#batch-condition').value = batchOpts.condition;
  $('#batch-lang').value = batchOpts.lang;
  $('#batch-buy').value = Number.isFinite(batchOpts.buyPrice) ? String(batchOpts.buyPrice).replace('.', ',') : '';
  const save = () => { store(BATCH_OPTS_KEY, batchOpts); $('#batch-opts-sum').textContent = batchOptsSummary(); };
  $('#batch-condition').addEventListener('change', (e) => { batchOpts.condition = e.target.value; save(); });
  $('#batch-lang').addEventListener('change', (e) => { batchOpts.lang = e.target.value; save(); });
  $('#batch-buy').addEventListener('change', (e) => {
    const raw = e.target.value.replace(/[\s\u00a0€]/g, '').replace(',', '.');
    const v = raw ? Number(raw) : undefined;
    if (raw && (!/^\d+(\.\d{0,2})?$/.test(raw) || !Number.isFinite(v))) { e.target.setAttribute('aria-invalid', 'true'); return; }
    e.target.removeAttribute('aria-invalid');
    batchOpts.buyPrice = v;
    save();
  });
}

async function addToBatch(meta, fr) {
  const game = state.game;
  const card = applyFr(cardFromMeta(game, meta), fr);
  let it = state.batch.find((x) => x.key === keyOf(card));
  const dup = !!it;
  if (it) { it.qty += 1; state.batch = [it, ...state.batch.filter((x) => x !== it)]; } // remonte en tête
  else { it = { key: keyOf(card), card, qty: 1 }; state.batch.unshift(it); }
  batchBump = dup ? it.key : null;
  saveBatch();
  if (!state.demo) navigator.vibrate?.(dup ? [40, 60, 40] : 40);
  const cam = $('.camera');
  cam.classList.remove('added', 'added--dup'); void cam.offsetWidth; cam.classList.add('added');
  if (dup) {
    cam.classList.add('added--dup');
    setStatus(`Déjà dans la rafale : ${mainName(card)}, maintenant ×${it.qty}.`);
    const ref = it;
    toast(`${mainName(card)} scannée à nouveau : ×${it.qty}`, { action: 'Annuler', onAction: () => {
      if (!state.batch.includes(ref)) return;
      ref.qty -= 1;
      if (ref.qty <= 0) state.batch = state.batch.filter((x) => x !== ref);
      batchBump = null; saveBatch();
    } });
  } else setStatus(`Ajoutée à la rafale : ${mainName(card)}`);
  if (it.card.light) batchPrice(it, fr, !dup);
}

/** Prix d'une carte de la rafale (15 s au plus), sinon « Prix indisponible · Réessayer ». */
async function batchPrice(it, fr, announce = false) {
  const c = it.card;
  try {
    const full = await withTimeout(refreshCard(c), 15000);
    if (!full) throw new Error('introuvable');
    it.card = applyFr(full, fr); saveBatch();
    if (announce) setStatus(`Ajoutée à la rafale : ${mainName(it.card)} · ${eur(it.card.mainPrice)}`);
  } catch (e) {
    console.warn(e);
    it.card = { ...c, priceFail: true, _fr: fr }; saveBatch();
  }
}

// Ordinateur (souris) : la rafale sert surtout avec une caméra fixe au-dessus du comptoir (webcam, caméra de documents)
const FIXED_CAM = matchMedia('(hover: hover) and (pointer: fine)').matches;
const MODE_HELP = {
  one: 'Une fiche courte s\'affiche pour chaque carte reconnue.',
  batch: FIXED_CAM
    ? 'Caméra fixe au-dessus du comptoir (ou téléphone sur un support) : posez les cartes une à une, chacune rejoint la liste sans ouvrir de fiche.'
    : 'Téléphone posé sur un support : glissez les cartes une à une, chacune rejoint la liste sans ouvrir de fiche.',
};
if (FIXED_CAM) $('#btn-support').textContent = 'Rafale · caméra fixe';
function setSupport(on) {
  state.support = on;
  if (!state.demo && !DEMO_URL) store('cardscan.support', on ? '1' : '0');
  state.zone = null;
  scan.shownId = null;
  $('#btn-support').setAttribute('aria-checked', String(on));
  $('#btn-mode-one').setAttribute('aria-checked', String(!on));
  $('#btn-support').tabIndex = on ? 0 : -1;
  $('#btn-mode-one').tabIndex = on ? -1 : 0;
  $('#mode-help').textContent = on ? MODE_HELP.batch : MODE_HELP.one;
  document.body.classList.toggle('support', on);
  $('#batch').hidden = !on;
  $('#batch-hud').hidden = !on;
  $('.hint').textContent = on ? (FIXED_CAM ? 'Posez les cartes une à une sous la caméra' : 'Glissez les cartes une à une dans le cadre') : 'Montrez la carte, même de travers';
  if (on) { closePeek(); renderBatch(); }
  if (state.stream || state.demo) setStatus(on ? 'Rafale : chaque carte reconnue rejoint la liste ci-dessous.' : '');
}

function startAutoScan() {
  clearTimeout(scan.timer);
  scan.paused = false;
  const loop = ++scan.loop;
  drawQuad(null);
  // en pause tant qu'une fiche est ouverte ou que l'utilisateur manipule la feuille de résultat
  // feuille touchée : pause le temps du geste, puis le scan reprend (la carte suivante remplace la feuille)
  const canScan = () => !$('#detail').open && (!peek.pinned || performance.now() - peek.touchedAt > PEEK_HOLD_MS)
    && document.visibilityState === 'visible' && $('#view-scan').classList.contains('active');
  // l'analyse suivante part dès que la précédente est finie (au plus une toutes les AUTO_PERIOD_MS)
  const tick = async () => {
    if (loop !== scan.loop) return;
    const t0 = performance.now();
    if (canScan()) await scanOnce({ auto: true }).catch((e) => console.warn(e));
    if (loop !== scan.loop) return;
    scan.timer = setTimeout(tick, Math.max(AUTO_GAP_MS, AUTO_PERIOD_MS - (performance.now() - t0)));
  };
  scan.timer = setTimeout(tick, AUTO_GAP_MS);
}
function pauseAutoScan() { clearTimeout(scan.timer); scan.loop++; scan.paused = true; }

function scanVideo() {
  if (shutterOff()) { setStatus('Activez la caméra ou la démo pour scanner : le déclencheur analyse l\'image de la caméra.'); return; }
  $('#btn-scan').classList.add('busy');
  scanOnce().finally(() => $('#btn-scan').classList.remove('busy'));
}

/* ---------- Photo importée : affichée dans la zone caméra, à la place de l'accueil ---------- */
let photoSeq = 0;
/** Affiche la photo (copie dans #photo-canvas) ; la caméra et la démo sont coupées. */
function showPhoto(src) {
  pauseAutoScan(); leaveDemo(); stopCamera(); closePeek();
  const c = $('#photo-canvas');
  c.width = src.w; c.height = src.h;
  c.getContext('2d').drawImage(src.el, 0, 0);
  state.photo = { quad: null };
  const cam = $('.camera');
  cam.classList.remove('found', 'unsure');
  cam.classList.add('live', 'photo');
  $('#photo-bar').hidden = false;
  setShutter(false);
  drawQuad(null);
  // le bouton « Importer une photo » vient de disparaître : le focus passe aux actions de la photo
  if ($('#camera-off').contains(document.activeElement)) $('#btn-photo-close').focus({ preventScroll: true });
}
/** Message et animation d'analyse sur la photo ('' : terminé). */
function photoBusy(msg) {
  if (!state.photo) return;
  $('#photo-msg').textContent = msg;
  $('.camera').classList.toggle('scanning', !!msg);
}
/** Résultat affiché : fin de l'animation, contour plein (reconnue) ou en pointillés. */
function photoDone(ok) {
  if (!state.photo) return;
  photoBusy('');
  state.photo.ok = ok;
  drawQuad(state.photo.quad, { ok });
}
/** Ferme la photo (×, caméra, démo) : retour à l'accueil du scanner. */
function leavePhoto({ focus = false } = {}) {
  if (!state.photo) return false;
  photoSeq++;
  photoBusy('');
  state.photo = null;
  if (scan.lastPhoto?.photo) scan.lastPhoto = null;
  closePeek();
  $('.camera').classList.remove('photo', 'live', 'scanning');
  $('#photo-bar').hidden = true;
  drawQuad(null);
  const c = $('#photo-canvas'); c.width = 1; c.height = 1; // libère la mémoire de la photo
  if (focus) { setStatus(''); $('#btn-start-cam').focus({ preventScroll: true }); }
  return true;
}

async function scanFile(file) {
  if (!file) return;
  setStatus('Analyse de la photo…');
  closePeek();
  state.searchSeq++; // une lecture en cours pour la photo précédente ne doit plus rien afficher
  const seq = ++photoSeq, alive = () => seq === photoSeq;
  try {
    // décodage sûr sur mobile : orientation EXIF, HEIC illisible signalé, photo réduite (limite des canvas iOS)
    const src = await photoSource(file);
    if (!alive()) return;
    showPhoto(src);
    photoBusy('Analyse de la photo…');
    await loadBase(state.game, setStatus);
    if (!alive()) return;
    const t0 = performance.now();
    // bords détectés automatiquement, plus toute la photo (scan, image du web : la carte remplit l'image)
    const a = await analyze(src.el, src.w, src.h, [0, 0, src.w, src.h], null, { debug: DEBUG });
    const size = `photo ${src.origW}×${src.origH}${src.origW !== src.w ? ` → ${src.w}×${src.h}` : ''}`;
    if (a.black) {
      dbg({ src: size, luma: a.luma, black: true, quad: null, best: '', ms: performance.now() - t0 });
      throw new Error('La photo semble entièrement noire : le téléphone ne l\'a pas transmise correctement. Réessayez, ou choisissez-la depuis la galerie.');
    }
    const matches = await recognize(state.game, a.hashes);
    if (matches[0]?.score <= MAYBE) a.quad = await fitQuad(state.game, a, matches[0].meta[0]);
    if (!alive()) return;
    const ms = performance.now() - t0;
    dbg({ src: size, luma: a.luma, black: false, quad: !!a.quad, best: dbgBest(matches), ms, view: a.view, error: '' });
    const rect = [0, 0, src.w, src.h];
    state.photo.quad = a.quad;
    if (a.quad) drawQuad(a.quad); // bords trouvés : contour en pointillés pendant la suite de l'analyse
    scan.lastPhoto = { hashes: a.hashes, quad: a.quad, ms, photo: true, t: Date.now(), src, rect };
    await decide({ matches, hashes: a.hashes, quad: a.quad, src, rect, game: state.game, ms, photo: true, alive });
  } catch (e) {
    if (!alive()) return;
    console.warn(e);
    dbg({ error: `photo : ${e.message || e}` });
    setStatus(e.message || 'La photo n\'a pas pu être analysée, réessayez.');
    showPeekFail({ why: 'error', msg: e.message || 'La photo n\'a pas pu être analysée, réessayez.' });
  }
}

async function prepareBase() {
  try {
    await loadBase(state.game, setStatus);
    if (state.stream || state.demo) setStatus(state.demo ? 'Démo : les cartes sont détectées et reconnues en direct. Rien n\'est enregistré.'
      : state.support ? `Rafale : glissez les cartes ${GAME_LABEL[state.game]} une à une, chacune rejoint la liste ci-dessous.`
        : `Montrez une carte ${GAME_LABEL[state.game]} : elle est reconnue automatiquement.`);
    else setStatus('');
  } catch (e) { setStatus(e.message || 'Une erreur est survenue, réessayez.'); }
}

/* ---------------- Actualisation des cotes ---------------- */

async function refreshPrices() {
  const btn = $('#btn-refresh');
  const prog = $('#refresh-progress');
  if (!state.collection.length || refreshing) return;
  if (navigator.onLine === false) { toast('Pas de connexion : les cotes n\'ont pas été actualisées.', { tone: 'error' }); return; }
  refreshing = true;
  btn.disabled = true; btn.setAttribute('aria-busy', 'true'); btn.classList.add('is-busy');
  let done = 0, failed = 0, updated = 0;
  const n = state.collection.length;
  for (const item of [...state.collection]) {
    if (navigator.onLine === false) { failed += n - done; break; } // connexion perdue en route : inutile d'insister
    prog.textContent = `${++done}/${n}`;
    btn.setAttribute('aria-label', `Actualisation des cotes : ${done} sur ${n}`);
    try {
      const fresh = await refreshCard(item.card);
      if (fresh) { item.card = fresh; pushHistory(item, fresh.mainPrice); updated++; } else failed++; // introuvable (produit retiré…)
    } catch { failed++; }
    await new Promise((r) => setTimeout(r, 120)); // politesse envers les API
  }
  refreshing = false;
  if (updated) store(PRICES_AT_KEY, String(Date.now()));
  prog.textContent = '';
  btn.removeAttribute('aria-busy'); btn.classList.remove('is-busy');
  btn.setAttribute('aria-label', 'Actualiser les cotes');
  saveCollection();
  emit('prices:refreshed', { updated, failed });
  const pl = (k, w) => `${k} ${w}${k > 1 ? 's' : ''}`;
  toast(!updated ? (navigator.onLine === false ? 'Pas de connexion : les cotes n\'ont pas été actualisées.'
      : 'Cotes non actualisées : service des prix injoignable. Réessayez plus tard.')
    : failed ? `Cotes actualisées : ${pl(updated, 'carte')} à jour, ${failed} introuvable${failed > 1 ? 's' : ''} ou injoignable${failed > 1 ? 's' : ''}.`
    : `Cotes à jour (${pl(updated, 'carte')}).`, { tone: updated ? 'success' : 'error' });
}

/* ---------------- Navigation & évènements ---------------- */

const gamePicker = initGamePicker($('#game-picker'), (g) => setGame(g));
function setGame(game) {
  if (!isGame(game) || (game === state.game && state.results.length)) return;
  state.game = game;
  if (!state.demo && !DEMO_URL) store('cardscan.game', game); // la démo ne touche pas au choix de l'utilisateur
  state.zone = null;
  state.searchSeq++; // les réponses en cours pour l'ancien jeu seront ignorées
  document.body.dataset.game = game; // couleur du jeu (--game) pour toute l'interface
  syncThemeColor();
  gamePicker.update(game);
  emit('game:change', { game });
  state.results = []; state.resultsNotice = '';
  renderResults('');
  closePeek();
  $('#search-input').value = '';
  setStatus(''); // « 60 résultats : touchez la bonne version » concernait l'ancien jeu
  if (state.stream || state.demo) prepareBase();
  if (state.demo) startDemoMode(); // relance la table virtuelle avec les cartes du jeu choisi
}

/** Barre d'état du téléphone : couleur du jeu sur Scanner / Explorer (barre du haut colorée), encre ailleurs. */
function syncThemeColor() {
  const meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) return;
  const colored = ['scan', 'explore'].includes(document.body.dataset.view);
  meta.content = (colored && getComputedStyle(document.body).getPropertyValue('--game').trim()) || '#15110c';
}

function showView(name) {
  document.querySelectorAll('main > .view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  document.querySelectorAll('.tabbar [data-view]').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === name);
    b.setAttribute('aria-current', b.dataset.view === name ? 'page' : 'false');
  });
  // body[data-view] : le sélecteur de jeu n'est visible que sur Scanner / Explorer (css/style.css)
  document.body.dataset.view = name;
  syncThemeColor();
  const v = hooks.views.find((x) => x.id === name);
  if (v) try { v.show?.($(`#view-${name}`)); } catch (e) { console.error(e); }
  emit('view:show', { id: name });
  window.scrollTo(0, 0);
}

/** Onglets ajoutés par les modules : une section dans <main> et un bouton dans la barre du bas. */
function mountViews() {
  for (const v of hooks.views) {
    const sec = document.createElement('section');
    sec.id = `view-${v.id}`; sec.className = 'view'; sec.setAttribute('aria-label', v.label);
    $('main').appendChild(sec);
    const b = document.createElement('button');
    b.type = 'button'; b.dataset.view = v.id;
    b.innerHTML = `${v.icon || ''}<span>${esc(v.label)}</span>`;
    $('.tabbar').appendChild(b);
    try { v.mount(sec); } catch (e) { console.error(e); }
  }
}

$('.tabbar').addEventListener('click', (e) => { const b = e.target.closest('[data-view]'); if (b) showView(b.dataset.view); });
$('#btn-start-cam').addEventListener('click', startCamera);
$('#btn-demo').addEventListener('click', startDemoMode);
$('#btn-demo-quit').addEventListener('click', stopDemoMode);
$('#btn-batch-find').addEventListener('click', () => focusSearch());
$('#btn-batch-game').addEventListener('click', () => $('#game-picker-btn').click());
$('#btn-scan').addEventListener('click', scanVideo);
// même fichier réimportable ; « Nouvelle photo » (sur la photo affichée) utilise son propre champ
['#file-input', '#file-input-2'].forEach((id) => $(id).addEventListener('change', (e) => { scanFile(e.target.files[0]); e.target.value = ''; }));
$('#btn-photo-close').addEventListener('click', () => { leavePhoto({ focus: true }); });
// rotation, fenêtre redimensionnée : le contour suit la photo
window.addEventListener('resize', () => { if (state.photo && !$('.camera').classList.contains('scanning')) drawQuad(state.photo.quad, { ok: !!state.photo.ok }); });
$('#search-form').addEventListener('submit', (e) => { e.preventDefault(); runSearch($('#search-input').value); });
$('#btn-refresh').addEventListener('click', refreshPrices);
$('#detail').addEventListener('close', () => {
  if (!peek.pinned) state.demoCtl?.resume();
  if ((state.stream || state.demo) && scan.paused) setTimeout(startAutoScan, state.demo ? 400 : 1200);
  // focus rendu à la commande qui a ouvert la fiche (ou à son équivalent si la liste a été redessinée)
  const o = detailUI.opener;
  detailUI.opener = null;
  if (document.activeElement && document.activeElement !== document.body && !$('#detail').contains(document.activeElement)) return;
  const k = detailUI.key && CSS.escape(detailUI.key);
  const alt = o?.isConnected ? o : k && ($(`.view.active [data-key="${k}"]`) || $(`.view.active .brow[data-key="${k}"] [data-batch-open]`));
  (alt || ($('#scan-sheet [data-peek-detail]:not([tabindex])')) || $('.tabbar .active'))?.focus({ preventScroll: true });
});
/* Grand écran : dernières cartes ajoutées du jeu courant (Scanner, à droite de la caméra) */
const WIDE = matchMedia('(min-width: 1100px)');
/** Grand écran : chiffres clés du jeu choisi en tête du scanner (valeur, ajouts de la semaine, séries entamées). */
function renderScanKpis() {
  const box = $('#scan-kpis');
  if (!WIDE.matches) { box.hidden = true; return; }
  const g = state.game;
  const items = state.collection.filter((it) => it.card?.game === g);
  const value = items.reduce((a, it) => a + itemValue(it), 0);
  const copies = items.reduce((a, it) => a + it.qty, 0);
  const week = Date.now() - 7 * 86400000, day = new Date().setHours(0, 0, 0, 0);
  const fresh = items.filter((it) => (it.addedAt || 0) >= week);
  const today = fresh.filter((it) => (it.addedAt || 0) >= day).length;
  const sets = new Map();
  for (const it of items) if (it.card.set && it.card.kind !== 'sealed') sets.set(it.card.set, (sets.get(it.card.set) || 0) + 1);
  let best = null;
  if (g !== 'yugioh' && g !== 'magic') for (const [set, have] of sets) { const t = setSize(g, set); if (t && (!best || have / t > best.have / best.total)) best = { set, have, total: t }; }
  const top = items.filter((it) => Number.isFinite(unitValue(it))).sort((a, b) => unitValue(b) - unitValue(a))[0];
  const kpi = (k, v, small, cls = '') => `<div class="pf-kpi"><span class="pf-k">${k}</span><span class="pf-kpi__v${cls}">${v}</span>${small ? `<small>${small}</small>` : ''}</div>`;
  const pl = (n, w) => `${n} ${w}${n > 1 ? 's' : ''}`;
  box.innerHTML = `<h3 class="visually-hidden">Votre collection ${esc(GAME_LABEL[g])}</h3>
    ${kpi(`Collection ${esc(GAME_LABEL[g])}`, eur(value), copies ? pl(copies, 'exemplaire') : 'Aucune carte pour l\'instant')}
    ${kpi('Ajoutées cette semaine', String(fresh.length), today ? `dont ${today} aujourd'hui` : fresh.length ? 'aucune aujourd\'hui' : 'Scannez une carte pour commencer')}
    ${g === 'yugioh' ? kpi('Cartes différentes', String(new Set(items.map((it) => it.card.id)).size), '') // pas de série connue : l'édition n'est pas lisible sur l'illustration
    : kpi('Séries entamées', String(sets.size), best ? `la plus avancée : ${esc(best.set)}, ${best.have} / ${best.total}` : sets.size ? `la plus fournie : ${esc([...sets].sort((x, y) => y[1] - x[1])[0][0])}` : '—')}
    ${kpi('La plus chère', top ? eur(unitValue(top)) : '—', top ? esc(mainName(top.card)) : '')}`;
  box.hidden = false;
}

function renderRecent() {
  renderScanKpis();
  const box = $('#scan-recent');
  $('#scan-placeholder').hidden = !WIDE.matches;
  if (!WIDE.matches) { box.hidden = true; return; }
  const items = state.collection.filter((it) => it.card?.game === state.game && it.card.kind !== 'sealed')
    .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)).slice(0, 5);
  $('#scan-recent-list').innerHTML = items.length ? items.map((it) => cardRow(it.card, { qty: it.qty, item: it })).join('')
    : `<p class="scan-recent__empty">Les cartes ${esc(GAME_LABEL[state.game] || '')} que vous ajoutez s'afficheront ici.</p>`;
  box.hidden = false;
}
on('collection:change', renderRecent);
on('game:change', renderRecent);
WIDE.addEventListener?.('change', renderRecent);
$('#scan-recent').addEventListener('click', (e) => {
  if (e.target.closest('[data-view-go]')) { showView('collection'); return; }
  const row = e.target.closest('.card-row');
  const it = row && state.collection.find((x) => x.key === row.dataset.key);
  if (it) openDetail(it.card);
});
$('#results').addEventListener('click', (e) => {
  const row = e.target.closest('.card-row');
  const card = row && state.results.find((c) => keyOf(c) === row.dataset.key);
  if (card) openDetail(card);
});
$('#btn-support').addEventListener('click', () => setSupport(true));
$('#btn-mode-one').addEventListener('click', () => setSupport(false));
$('#scan-mode').addEventListener('keydown', (e) => { // groupe radio : flèches pour changer de mode
  if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
  e.preventDefault();
  setSupport(!state.support);
  (state.support ? $('#btn-support') : $('#btn-mode-one')).focus();
});
$('#btn-find').addEventListener('click', () => focusSearch());
$('#btn-batch-review').addEventListener('click', () => { revealTop($('#batch')); $('#btn-batch-add').focus({ preventScroll: true }); });
$('#results').addEventListener('click', (e) => {
  const b = e.target.closest('[data-retry-search]');
  if (b) { runSearch(b.dataset.retrySearch); return; }
  const m = e.target.closest('[data-results-more]');
  if (m) { // page suivante : le focus passe sur la première nouvelle ligne
    const from = Number(m.dataset.resultsMore);
    renderResults($('#results').dataset.query, null, from + RESULTS_PAGE);
    $('#results').querySelectorAll('.card-row')[from]?.focus();
  }
});
on('collection:change', () => { if (peek.card) renderPeek(); });
$('#btn-torch').addEventListener('click', () => {
  const on = $('#btn-torch').getAttribute('aria-pressed') !== 'true';
  state.track?.applyConstraints({ advanced: [{ torch: on }] })
    .then(() => $('#btn-torch').setAttribute('aria-pressed', String(on))).catch(() => {});
});
$('#btn-batch-add').addEventListener('click', () => {
  let n = 0;
  // réglages de lot : appliqués aux cartes qui entrent dans la collection
  const extra = {};
  if (batchOpts.condition) extra.condition = batchOpts.condition;
  if (batchOpts.lang) extra.lang = batchOpts.lang;
  if (Number.isFinite(batchOpts.buyPrice)) extra.buyPrice = batchOpts.buyPrice;
  for (const it of state.batch) {
    const ex = { ...(it.card.printLang ? { lang: it.card.printLang } : {}), ...extra };
    for (let i = 0; i < it.qty; i++, n++) addToCollection(it.card, ex);
    emit('card:added', { card: it.card, extra: ex, qty: it.qty, source: 'batch' });
  }
  batchBump = null;
  state.batch = []; saveBatch();
  toast(`${n} carte${n > 1 ? 's' : ''} ajoutée${n > 1 ? 's' : ''} à la collection`, { tone: 'success', action: 'Voir', onAction: () => showView('collection') });
});
$('#btn-batch-clear').addEventListener('click', () => {
  if (state.batch.length && !confirm('Vider la rafale ?')) return;
  state.batch = []; saveBatch();
});
$('#batch-list').addEventListener('click', (e) => {
  const row = e.target.closest('.brow');
  const it = row && state.batch.find((x) => x.key === row.dataset.key);
  if (!it) return;
  if (e.target.closest('[data-batch-open]')) { openDetail(it.card); return; }
  if (e.target.closest('[data-batch-retry]')) { const { _fr, ...rest } = it.card; it.card = { ...rest, priceFail: false }; saveBatch(); batchPrice(it, _fr); return; }
  const q = e.target.closest('[data-batch-qty]');
  if (q) { it.qty = Math.max(1, it.qty + Number(q.dataset.batchQty)); batchBump = null; saveBatch(); return; }
  if (e.target.closest('[data-batch-rm]')) {
    const i = state.batch.indexOf(it);
    state.batch = state.batch.filter((x) => x !== it);
    batchBump = null; saveBatch();
    const next = $('#batch-list .brow:nth-child(' + (Math.min(i, state.batch.length - 1) + 1) + ') [data-batch-rm]');
    (next || $('#btn-mode-one'))?.focus({ preventScroll: true });
    toast(`Retirée de la rafale : ${it.card.name}`, { action: 'Annuler', onAction: () => {
      if (state.batch.includes(it)) return;
      state.batch.splice(Math.min(i, state.batch.length), 0, it); saveBatch();
    } });
  }
});
// caméra coupée quand l'appli passe en arrière-plan, relancée au retour
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && state.stream) { stopCamera(); state.resumeCamera = true; }
  else if (document.visibilityState === 'visible' && state.resumeCamera) { state.resumeCamera = false; startCamera(); }
});
$('#collection-list').addEventListener('click', (e) => {
  if (onCollHead(e)) return;
  const act = e.target.closest('[data-coll-act]')?.dataset.collAct;
  if (act === 'scan') { showView('scan'); return; }
  if (act === 'search') { focusSearch(); return; }
  if (act === 'import') { openCollectionSheet('pf-import'); return; }
  if (act === 'restore') { openCollectionSheet('pf-backup'); $('#collection-panels [data-panel="pf-backup"] input[type="file"]')?.click(); return; }
  if (act === 'reset') { hooks.collectionView?.resetFilters?.(); return; }
  const row = e.target.closest('.coll-row, .coll-tile');
  const item = row && state.collection.find((it) => it.key === row.dataset.key);
  if (item) openDetail(item.card);
});
$('#btn-coll-menu').addEventListener('click', () => openCollectionSheet());
$('#collection-banners').addEventListener('click', (e) => {
  const b = e.target.closest('[data-open-panel]');
  if (b) openCollectionSheet(b.dataset.openPanel);
});
$('#coll-sheet').addEventListener('click', (e) => {
  // bouton Fermer, ou toucher le fond (hors de la feuille)
  if (e.target.closest('[data-sheet-close]') || e.target === e.currentTarget) e.currentTarget.close();
});
$('#coll-sheet').addEventListener('close', () => { renderCollection(); $('#btn-coll-menu').focus({ preventScroll: true }); });

Object.assign(app, {
  state, openDetail, addToCollection, findItem, saveCollection, removeItem, refreshCard, searchCards,
  showView, setStatus: (m) => setStatus(m), setGame, toast, focusSearch, startCamera, startDemoMode, showScanResult: (cards, { sure = cards.length === 1 } = {}) => { showView('scan'); showPeek(cards, { sure }); }, cardRow, lineChart, loadBase, pushHistory, renderCollection, renderCollectionList, openCollectionSheet,
});
initFeatures(app);
mountViews();

if (isGame(params.get('game'))) state.game = params.get('game');
setGame(state.game);
renderCollection();
initBatchOpts();
setSupport(state.support);
if (DEMO_URL) startDemoMode();
initOnboarding(app);

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
