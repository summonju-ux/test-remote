// Socle partagé entre l'appli et ses modules de fonctionnalités (js/features/*).
// Chaque module exporte `init(app)` et ne touche à l'interface que par les points d'accroche ci-dessous :
// il n'a pas besoin de modifier app.js, index.html ni css/style.css.

export const $ = (s, root = document) => root.querySelector(s);
export const $$ = (s, root = document) => [...root.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const eur = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '—'
  : new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(v));
export const pct = (v) => (Number.isFinite(v) ? `${v > 0 ? '+' : ''}${v.toFixed(1).replace('.', ',')} %` : '—');
export const today = () => new Date().toISOString().slice(0, 10);

export const GAME_LABEL = { pokemon: 'Pokémon', magic: 'Magic', yugioh: 'Yu-Gi-Oh!', onepiece: 'One Piece', lorcana: 'Lorcana' };
export const GAMES = Object.keys(GAME_LABEL);
export const CM_GAME = { pokemon: 'Pokemon', magic: 'Magic', yugioh: 'YuGiOh', onepiece: 'OnePiece', lorcana: 'Lorcana' };
export const isGame = (g) => typeof g === 'string' && Object.hasOwn(GAME_LABEL, g);
export const keyOf = (card) => `${card.game}:${card.id}`;

/* ---------- Stockage local sûr ---------- */

/** Lit une valeur JSON ; renvoie `fallback` si absente, abîmée ou refusée par `check`. */
export function load(key, fallback, check = () => true) {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const v = JSON.parse(raw);
    return check(v) ? v : fallback;
  } catch { return fallback; }
}
/** Écrit une valeur ; renvoie false si le stockage est plein ou refusé (mode démo : ne rien écrire). */
export function store(key, value) {
  if (app.demo) return true;
  try { localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value)); return true; } catch { return false; }
}

/* ---------- État de chaque exemplaire possédé ---------- */
// Champs d'un élément de collection : { key, card, qty, addedAt, history: [{d, v}],
//   condition?: 'NM'|'EX'|'GD'|'LP'|'PL'|'PO', lang?: string, finish?: string (id d'une card.finishes),
//   buyPrice?: number (prix d'achat unitaire), notes?: string, alert?: { above?: number, below?: number } }
// `card.kind` vaut 'sealed' pour un produit scellé (coffret, display, booster…).

/** États (barème Cardmarket) et coefficient indicatif appliqué au prix tendance (proche du Near Mint). */
export const CONDITIONS = [
  { id: 'NM', label: 'Near Mint', short: 'NM', factor: 1 },
  { id: 'EX', label: 'Excellent', short: 'EX', factor: 0.85 },
  { id: 'GD', label: 'Good', short: 'GD', factor: 0.7 },
  { id: 'LP', label: 'Light Played', short: 'LP', factor: 0.55 },
  { id: 'PL', label: 'Played', short: 'PL', factor: 0.4 },
  { id: 'PO', label: 'Poor', short: 'PO', factor: 0.25 },
];
export const conditionOf = (id) => CONDITIONS.find((c) => c.id === id) || CONDITIONS[0];
export const LANGS = [['fr', 'Français'], ['en', 'Anglais'], ['ja', 'Japonais'], ['de', 'Allemand'], ['it', 'Italien'], ['es', 'Espagnol'], ['pt', 'Portugais'], ['zh', 'Chinois'], ['ko', 'Coréen']];

/** Prix unitaire de référence d'un exemplaire : version choisie, puis état. null si inconnu. */
export function unitValue(item) {
  const c = item.card;
  let p = c.mainPrice;
  if (item.finish && Array.isArray(c.finishes)) {
    const f = c.finishes.find((x) => x.id === item.finish);
    if (f && Number.isFinite(f.price)) p = f.price;
  }
  if (!Number.isFinite(p)) return null;
  return c.kind === 'sealed' ? p : p * conditionOf(item.condition).factor;
}
/** Valeur totale d'un élément (quantité comprise). */
export const itemValue = (item) => (unitValue(item) ?? 0) * item.qty;

/* ---------- Évènements ---------- */
// 'collection:change' (après toute modification et enregistrement de la collection)
// 'prices:refreshed'  ({ updated, failed } après « Actualiser les cotes »)
// 'view:show'         ({ id } quand un onglet s'affiche)
// 'game:change'       ({ game })
const bus = new EventTarget();
export const on = (type, fn) => bus.addEventListener(type, (e) => fn(e.detail));
export const emit = (type, detail) => bus.dispatchEvent(new CustomEvent(type, { detail }));

/* ---------- Points d'accroche ---------- */

export const hooks = {
  views: [],              // { id, label, icon (SVG en texte), mount(el), show?(el) } -> onglet + section
  detailSections: [],     // { id, order, render(card, item) -> html|'', bind?(root, card, item, rerender) }
  collectionPanels: [],   // { id, order, render(items) -> html|'', bind?(root) } au-dessus de la liste
  collectionTransform: null, // (items) -> items affichés (tri, filtres) ; un seul module en a la charge
  rowBadges: [],          // (item) -> html court affiché sous le prix d'une ligne de collection
  priceProviders: [],     // { test(card) -> bool, fetch(card) -> Promise<card|null> } pour actualiser une cote
};

/**
 * Objet partagé, complété par app.js au démarrage :
 *   app.state (game, collection, results…), app.demo,
 *   app.openDetail(card), app.addToCollection(card, extra?) -> item, app.findItem(card),
 *   app.saveCollection(), app.removeItem(item), app.refreshCard(card) -> Promise<card|null>,
 *   app.searchCards(game, text), app.showView(id), app.setStatus(msg), app.setGame(game),
 *   app.cardRow(card, opts) -> html, app.lineChart(points) -> svg, app.loadBase(game)
 *   app.renderCollection() (panneaux + liste), app.renderCollectionList() (liste seule, ex. après un filtre)
 */
export const app = { demo: false };
