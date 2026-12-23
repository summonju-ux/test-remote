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
/** Rejette la promesse si elle n'a pas abouti en `ms` millisecondes (prix qui n'arrive pas : on le dit au lieu d'attendre). */
export const withTimeout = (promise, ms = 12000) => new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(Object.assign(new Error('délai dépassé'), { timeout: true })), ms);
  Promise.resolve(promise).then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
});

export const GAME_LABEL = { pokemon: 'Pokémon', magic: 'Magic', yugioh: 'Yu-Gi-Oh!', onepiece: 'One Piece', lorcana: 'Lorcana', riftbound: 'Riftbound' };
export const GAMES = Object.keys(GAME_LABEL);
export const CM_GAME = { pokemon: 'Pokemon', magic: 'Magic', yugioh: 'YuGiOh', onepiece: 'OnePiece', lorcana: 'Lorcana', riftbound: 'Riftbound' };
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
//   buyPrice?: number (prix d'achat unitaire), notes?: string, alert?: { above?: number, below?: number },
//   graded?: { co, grade, cert?, value? } (carte gradée, voir js/features/grading.js) }
// `card.kind` vaut 'sealed' pour un produit scellé (coffret, display, booster…).

/** États (barème Cardmarket) et coefficient indicatif appliqué au prix tendance (proche du Near Mint). */
// Échelle Cardmarket. `id` est stocké dans la collection (ne pas renommer) ; `factor` : coefficient
// appliqué au prix tendance, qui correspond en pratique à une carte NM (référence ×1).
export const CONDITIONS = [
  { id: 'MT', label: 'Mint', short: 'MT', fr: 'parfaite', factor: 1, desc: 'parfaite, comme sortie du booster' },
  { id: 'NM', label: 'Near Mint', short: 'NM', fr: 'quasi neuve', factor: 1, desc: 'quasi neuve, aucun défaut visible' },
  { id: 'EX', label: 'Excellent', short: 'EX', fr: 'légers défauts', factor: 0.85, desc: 'légers défauts (coins, bords)' },
  { id: 'GD', label: 'Good', short: 'GD', fr: 'usure visible', factor: 0.7, desc: 'usure visible' },
  { id: 'LP', label: 'Light Played', short: 'LP', fr: 'bien jouée', factor: 0.55, desc: 'bien jouée, rayures et bords usés' },
  { id: 'PL', label: 'Played', short: 'PL', fr: 'très jouée', factor: 0.4, desc: 'très jouée, pliures légères possibles' },
  { id: 'PO', label: 'Poor', short: 'PO', fr: 'très abîmée', factor: 0.25, desc: 'très abîmée' },
].map((c) => ({ ...c, name: `${c.label} (${c.short})` })); // « Near Mint (NM) » (nom Cardmarket, gardé tel quel)
const NM = CONDITIONS.find((c) => c.id === 'NM');
/** État d'un exemplaire ; non précisé ou inconnu : NM (la référence des prix). */
export const conditionOf = (id) => CONDITIONS.find((c) => c.id === id) || NM;
/** <option> d'un sélecteur d'état : nom Cardmarket suivi de son sens en français (« Near Mint (NM) · quasi neuve »). */
export const conditionOptions = (selected) => CONDITIONS.map((c) =>
  `<option value="${c.id}" title="${esc(c.desc)}"${c.id === selected ? ' selected' : ''}>${esc(c.name)} · ${esc(c.fr)}</option>`).join('');
/** Rappel affiché sous les sélecteurs d'état. */
export const CONDITION_HINT = 'Les cotes Cardmarket correspondent à une carte Near Mint (NM) : les états inférieurs appliquent une décote.';
export const LANGS = [['fr', 'Français'], ['en', 'Anglais'], ['ja', 'Japonais'], ['de', 'Allemand'], ['it', 'Italien'], ['es', 'Espagnol'], ['pt', 'Portugais'], ['zh', 'Chinois'], ['ko', 'Coréen']];

/* ---------- Décote par langue (réglée par l'utilisateur, js/features/lang-adj.js) ---------- */
// Cardmarket ne publie pas de cote par langue : chacun règle, par jeu, l'écart qu'il constate
// (ex. Pokémon VF −20 %). { jeu: { langue: pourcentage } } ; absent = 0 (la cote telle quelle).
export const LANG_ADJ_KEY = 'cardscan.langadj.v1';
export const LANG_ADJ_MIN = -90, LANG_ADJ_MAX = 200;
let langAdj = null;
const validAdj = (v) => v && typeof v === 'object' && !Array.isArray(v);
export function langAdjAll() {
  langAdj ||= load(LANG_ADJ_KEY, {}, validAdj);
  return langAdj;
}
/** Ajustement en % pour un jeu et une langue (0 si non réglé ou langue non précisée). */
export function langAdjOf(game, lang) {
  const v = lang ? langAdjAll()[game]?.[lang] : 0;
  return Number.isFinite(v) && v >= LANG_ADJ_MIN && v <= LANG_ADJ_MAX ? v : 0;
}
export function setLangAdj(game, lang, pctValue) {
  const all = { ...langAdjAll() };
  const g = { ...(all[game] || {}) };
  if (!pctValue) delete g[lang]; else g[lang] = Math.max(LANG_ADJ_MIN, Math.min(LANG_ADJ_MAX, Math.round(pctValue)));
  if (Object.keys(g).length) all[game] = g; else delete all[game];
  langAdj = all;
  store(LANG_ADJ_KEY, all);
}
export const langFactor = (game, lang) => 1 + langAdjOf(game, lang) / 100;

/** Prix unitaire de référence d'un exemplaire : version choisie, puis état et langue. null si inconnu. */
export function unitValue(item) {
  // carte gradée (js/features/grading.js) : la valeur saisie à la main remplace la cote calculée
  const gv = item.graded?.value;
  if (Number.isFinite(gv) && gv >= 0) return gv;
  const c = item.card;
  let p = c.mainPrice;
  if (item.finish && Array.isArray(c.finishes)) {
    const f = c.finishes.find((x) => x.id === item.finish);
    if (f && Number.isFinite(f.price)) p = f.price;
  }
  if (!Number.isFinite(p)) return null;
  // carte du catalogue japonais (c.ja) : sa cote est déjà celle de la version japonaise, pas de décote de langue
  return c.kind === 'sealed' ? p : p * conditionOf(item.condition).factor * (c.ja ? 1 : langFactor(c.game, item.lang));
}
/** Valeur totale d'un élément (quantité comprise). */
export const itemValue = (item) => (unitValue(item) ?? 0) * item.qty;

/* ---------- Évènements ---------- */
// 'collection:change' (après toute modification et enregistrement de la collection)
// 'prices:refreshed'  ({ updated, failed } après « Actualiser les cotes »)
// 'view:show'         ({ id } quand un onglet s'affiche)
// 'game:change'       ({ game })
// 'card:added'        ({ card, extra, qty?, source: 'scan'|'detail'|'batch' } : carte ajoutée à la collection depuis le
//                      scanner, la fiche ou la rafale ; extra = { finish?, condition?, lang? }) -> js/features/session.js
// 'card:add-undone'   ({ card } : « Annuler » d'un ajout)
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
  detailMedia: [],        // { render(card, item) -> html sous l'image de la fiche, bind?(root, card, item, rerender) }
  priceLines: [],         // (card, finish) -> html : lignes de prix complémentaires sous le prix vedette (ex. TCGplayer)
};

/* ---------- Toast (retour transitoire) ---------- */
/**
 * Affiche un message bref au-dessus de la barre d'onglets. Un seul à la fois : un nouveau remplace l'ancien.
 *   toast('Ajoutée à la collection', { action: 'Annuler', onAction: () => …, timeout: 4000, tone: 'success' })
 * Options : action (libellé d'un bouton), onAction(), actions: [{ label, onClick }] (plusieurs boutons),
 *           timeout en ms (4000 par défaut, 10000 s'il y a une action ; 0 = reste jusqu'à close()),
 *           tone : 'success' | 'error' | undefined (icône).
 * Renvoie { close() }. Zone aria-live unique (role="status"), créée au premier appel ; si une fiche
 * <dialog> modale est ouverte, le toast s'affiche dedans pour rester visible et cliquable.
 * Le minuteur se met en pause tant que le toast a le focus ou est survolé.
 * Clavier : Ctrl+Z (⌘Z sur Mac) déclenche « Annuler » du toast affiché, où que soit le focus
 * (sauf dans un champ de saisie) ; Échap ferme le toast quand il a le focus.
 */
let toastRegion = null;
let toastCurrent = null;
let toastUndo = null; // action « Annuler » du toast affiché (raccourci Ctrl/⌘+Z)
const UNDO_RE = /^annuler/i;
document.addEventListener('keydown', (e) => {
  if (!toastUndo || e.key.toLowerCase() !== 'z' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
  if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]')) return; // annulation de la saisie
  e.preventDefault();
  toastUndo();
});
const TOAST_ICON = {
  success: '<svg class="toast__icon" aria-hidden="true" viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>',
  error: '<svg class="toast__icon" aria-hidden="true" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5M12 16.5v.01"/></svg>',
};
export function toast(message, { action, onAction, actions, timeout, tone } = {}) {
  if (!toastRegion) {
    toastRegion = document.createElement('div');
    toastRegion.className = 'toast-region';
    toastRegion.setAttribute('role', 'status');
    toastRegion.setAttribute('aria-live', 'polite');
    toastRegion.setAttribute('aria-atomic', 'true');
  }
  const host = [...document.querySelectorAll('dialog[open]')].filter((d) => d.matches(':modal')).pop() || document.body;
  if (toastRegion.parentNode !== host) host.appendChild(toastRegion);
  toastCurrent?.(true);

  const btns = [...(action ? [{ label: action, onClick: onAction }] : []), ...(actions || [])];
  const el = document.createElement('div');
  el.className = `toast${tone ? ` toast--${tone}` : ''}`;
  el.innerHTML = `${TOAST_ICON[tone] || ''}<p class="toast__msg">${esc(message)}</p>`
    + btns.map((b, i) => `<button type="button" class="toast__action" data-i="${i}"${UNDO_RE.test(b.label) ? ' aria-keyshortcuts="Control+Z Meta+Z"' : ''}>${esc(b.label)}</button>`).join('');
  let timer = 0;
  let closed = false;
  const ms = timeout ?? (btns.length ? 10000 : 4000); // une action doit laisser le temps de l'atteindre (WCAG 2.2.1)
  const close = (instant = false) => {
    if (closed) return;
    closed = true; clearTimeout(timer);
    if (toastCurrent === close) { toastCurrent = null; toastUndo = null; }
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (instant || reduce) { el.remove(); return; }
    el.classList.add('toast--leaving');
    setTimeout(() => el.remove(), 220);
  };
  const arm = () => { clearTimeout(timer); if (ms > 0) timer = setTimeout(() => close(), ms); };
  el.addEventListener('click', (e) => {
    const b = e.target.closest('.toast__action');
    if (!b) return;
    close();
    try { btns[+b.dataset.i]?.onClick?.(); } catch (err) { console.error(err); }
  });
  el.addEventListener('pointerenter', () => clearTimeout(timer));
  el.addEventListener('pointerleave', arm);
  el.addEventListener('focusin', () => clearTimeout(timer));
  el.addEventListener('focusout', arm);
  el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } });
  toastCurrent = close;
  const undo = btns.findIndex((b) => UNDO_RE.test(b.label));
  toastUndo = undo < 0 ? null : () => { close(); try { btns[undo].onClick?.(); } catch (err) { console.error(err); } };
  toastRegion.appendChild(el);
  arm();
  return { close: () => close() };
}

/* ---------- Sélecteur de jeu global (topbar) ---------- */
/**
 * Branche le menu « <jeu> ▾ » d'index.html (#game-picker) : bouton + listbox (flèches, Début/Fin,
 * Entrée/Espace pour choisir, Échap pour fermer, lettre = saut au jeu). Appelle onSelect(game) au choix.
 * Renvoie { update(game) } pour refléter le jeu courant (app.js l'appelle depuis setGame).
 */
export function initGamePicker(root, onSelect) {
  const btn = root.querySelector('.game-picker__btn');
  const list = root.querySelector('[role="listbox"]');
  const value = root.querySelector('.game-picker__value');
  const opts = () => [...list.querySelectorAll('[role="option"]')];
  let active = 0;
  const setActive = (i) => {
    const o = opts();
    active = (i + o.length) % o.length;
    o.forEach((x, k) => x.classList.toggle('is-active', k === active));
    list.setAttribute('aria-activedescendant', o[active].id);
    o[active].scrollIntoView({ block: 'nearest' });
  };
  const isOpen = () => !list.hidden;
  const open = () => {
    list.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    setActive(Math.max(0, opts().findIndex((o) => o.getAttribute('aria-selected') === 'true')));
    list.focus();
  };
  const close = (focusBtn = true) => {
    if (!isOpen()) return;
    list.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    if (focusBtn) btn.focus();
  };
  const choose = (i) => { const g = opts()[i]?.dataset.game; close(); if (g) onSelect(g); };

  btn.addEventListener('click', () => (isOpen() ? close() : open()));
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); open(); }
  });
  list.addEventListener('keydown', (e) => {
    const n = opts().length;
    if (e.key === 'ArrowDown') setActive(active + 1);
    else if (e.key === 'ArrowUp') setActive(active - 1);
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(n - 1);
    else if (e.key === 'Enter' || e.key === ' ') choose(active);
    else if (e.key === 'Escape') close();
    else if (e.key === 'Tab') { close(false); return; }
    else if (/^\w$/.test(e.key)) {
      const k = opts().findIndex((o, j) => j !== active && o.textContent.trim().toLowerCase().startsWith(e.key.toLowerCase()));
      if (k >= 0) setActive(k);
      return;
    } else return;
    e.preventDefault();
  });
  list.addEventListener('click', (e) => {
    const o = e.target.closest('[role="option"]');
    if (o) choose(opts().indexOf(o));
  });
  list.addEventListener('pointermove', (e) => {
    const o = e.target.closest('[role="option"]');
    if (o) setActive(opts().indexOf(o));
  });
  document.addEventListener('pointerdown', (e) => { if (isOpen() && !root.contains(e.target)) close(false); });
  list.addEventListener('focusout', (e) => { if (isOpen() && !root.contains(e.relatedTarget)) close(false); });

  return {
    update(game) {
      opts().forEach((o) => o.setAttribute('aria-selected', String(o.dataset.game === game)));
      value.textContent = GAME_LABEL[game] || game;
    },
  };
}

/**
 * Objet partagé, complété par app.js au démarrage :
 *   app.state (game, collection, results…), app.demo,
 *   app.openDetail(card), app.addToCollection(card, extra?) -> item, app.findItem(card),
 *   app.saveCollection(), app.removeItem(item), app.refreshCard(card) -> Promise<card|null>,
 *   app.searchCards(game, text), app.showView(id), app.setStatus(msg), app.setGame(game),
 *   app.cardRow(card, opts) -> html, app.lineChart(points) -> svg, app.loadBase(game)
 *   app.renderCollection() (panneaux + liste), app.renderCollectionList() (liste seule, ex. après un filtre)
 *   app.toast(message, opts) -> { close } (voir toast() ci-dessus)
 */
export const app = { demo: false };
