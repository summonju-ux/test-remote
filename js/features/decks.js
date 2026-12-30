// Module « decks » : créer des decks, voir ce qu'il manque dans la collection et ce que coûte le compléter.
// Stockage : 'cardscan.decks.v1' = [{ id, name, game, format?, exact?, createdAt, updatedAt, pricedAt?, cards: [{ card, qty }] }]
// `exact` : la possession se compte à la version exacte (sinon, par défaut, au nom de la carte, toutes versions).
// `card` est un instantané léger de la carte (id, game, name, set, number, image, imageId, mainPrice, cardmarketUrl,
// supertype?, type?) pris à l'ajout ; « Actualiser les prix du deck » le met à jour.
import { esc, eur, GAME_LABEL, GAMES, isGame, keyOf, load, store, on, hooks, toast } from '../core.js';
import { safeImage, largeImage } from '../api.js';
import { renderBuyPanel, copyText, ICON_CART } from './cm-export.js';

const KEY = 'cardscan.decks.v1';
const MAX_DECKS = 100;
const MAX_LINES = 300;   // cartes différentes par deck
const MAX_QTY = 99;
const MAX_IMPORT = 150;  // lignes d'une liste importée
const GAP = 150;         // ms minimum entre deux appels aux API
const RESULTS_SHOWN = 8; // résultats affichés avant « Afficher les autres »

let app;
let decks = [];
let root = null;                 // <section> de l'onglet
const ui = { deckId: null, newOpen: false, renaming: null, results: [], resultsFor: '', busy: false, msg: '', buyOpen: false };
const lastDeck = {};             // dernier deck choisi par jeu (fiche)
const fresh = new Map();         // key -> carte complète récupérée pendant la session
const searchCache = new Map();   // `${game}|${texte}` -> résultats
let lastCall = 0;

/* ---------------- Outils ---------------- */

const str = (v, n = 120) => (typeof v === 'string' ? v.slice(0, n) : typeof v === 'number' ? String(v) : '');
const fin = (v) => (Number.isFinite(v) ? v : null);
const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** Nom de jeu de la carte (Magic : « Lightning Bolt (Foudre) » -> « Lightning Bolt »). */
const baseName = (c) => (c.game === 'magic' ? String(c.name).replace(/ \([^)]*\)$/, '') : String(c.name));
/** Valeur d'un champ de formulaire (sans passer par form.name, qui est aussi une propriété du formulaire). */
const fv = (f, n) => f.elements.namedItem(n)?.value ?? '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
async function throttle() {
  const wait = lastCall + GAP - Date.now();
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
}
const newId = () => `d${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

const ICON_CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const ICON_BACK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>';
const ICON_PLUS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>';
const ICON_COPY = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
const ICON_DECKS = '<svg class="empty__icon" viewBox="0 0 48 48" aria-hidden="true"><rect x="16" y="6" width="24" height="32" rx="3"/><path d="M10 13v25a4 4 0 0 0 4 4h18"/><path d="M28 16v12M22 22h12"/></svg>';

/** Exemples adaptés au jeu du deck (jamais « Dracaufeu » dans un deck Magic). */
const EXAMPLES = {
  pokemon: { deck: 'Ex. : Dracaufeu ex', search: 'Ex. : Pikachu ex', list: '4 Pikachu ex\n2 Professor\'s Research\n10 Basic Lightning Energy' },
  magic: { deck: 'Ex. : Burn Modern', search: 'Ex. : Lightning Bolt, Foudre, MH2', list: '4 Lightning Bolt\n2 Counterspell\n20 Island' },
  yugioh: { deck: 'Ex. : Magicien Sombre', search: 'Ex. : Dark Magician', list: '3 Ash Blossom & Joyous Spring\n2 Dark Magician\n1 Pot of Greed' },
  onepiece: { deck: 'Ex. : Luffy rouge', search: 'Ex. : Luffy ou OP05-119', list: '1 OP05-060\n4 Nami\n4 OP01-016' },
  lorcana: { deck: 'Ex. : Ambre-Améthyste', search: 'Ex. : Stitch ou TFC 23', list: '4 Stitch - Rock Star\n4 Mickey Mouse - True Friend' },
  riftbound: { deck: 'Ex. : Jinx Fureur', search: 'Ex. : Jinx ou OGN-12', list: '1 Jinx, Loose Cannon\n3 Blazing Scorcher\n6 Fury Rune' },
};
const ex = (game, k) => (EXAMPLES[game] || EXAMPLES.magic)[k];

/** Instantané léger d'une carte (aussi utilisé pour valider ce qu'on relit du stockage). */
function snapshot(card) {
  const s = {
    id: str(card.id, 80), game: card.game, name: str(card.name), set: str(card.set), number: str(card.number, 40),
    image: safeImage(card.image), imageLarge: safeImage(card.imageLarge),
    mainPrice: fin(card.mainPrice), cardmarketUrl: str(card.cardmarketUrl, 400),
  };
  if (card.imageId !== undefined && card.imageId !== null) s.imageId = str(String(card.imageId), 40);
  if (card.priceFrom) s.priceFrom = true;
  if (typeof card.supertype === 'string' && card.supertype) s.supertype = card.supertype.slice(0, 30);
  // base de secours Pokémon sans catégorie : un nom d'espèce traduit (« Dracaufeu ») désigne une carte Pokémon
  else if (card.game === 'pokemon' && typeof card.nameFr === 'string' && card.nameFr) s.supertype = 'Pokémon';
  // type : type_line Magic, type Yu-Gi-Oh! (api.js le range dans `set` pour Yu-Gi-Oh!)
  const type = [card.typeLine, card.type_line, card.type].find((t) => typeof t === 'string' && t)
    || (card.game === 'yugioh' && typeof card.set === 'string' ? card.set : '');
  if (type) s.type = type.slice(0, 80);
  return s;
}

function cleanDeck(d) {
  if (!d || typeof d !== 'object' || typeof d.id !== 'string' || !/^[\w-]{1,40}$/.test(d.id) || !isGame(d.game)) return null;
  const cards = [];
  const seen = new Set();
  for (const l of Array.isArray(d.cards) ? d.cards : []) {
    if (!l || !l.card || typeof l.card !== 'object' || l.card.game !== d.game) continue;
    if (typeof l.card.id !== 'string' || !l.card.id || /^\.+$/.test(l.card.id) || typeof l.card.name !== 'string') continue;
    if (!Number.isInteger(l.qty) || l.qty < 1) continue;
    const card = snapshot(l.card);
    const k = keyOf(card);
    if (seen.has(k)) continue;
    seen.add(k);
    cards.push({ card, qty: Math.min(MAX_QTY, l.qty) });
    if (cards.length >= MAX_LINES) break;
  }
  const now = Date.now();
  const deck = {
    id: d.id, name: str(d.name, 60).trim() || 'Deck sans nom', game: d.game,
    createdAt: Number.isFinite(d.createdAt) ? d.createdAt : now, updatedAt: Number.isFinite(d.updatedAt) ? d.updatedAt : now, cards,
  };
  if (d.game === 'magic' && d.format === 'commander') deck.format = 'commander';
  if (d.exact === true) deck.exact = true;
  if (Number.isFinite(d.pricedAt)) deck.pricedAt = d.pricedAt;
  return deck;
}

/** Decks valides d'une liste brute (stockage ou sauvegarde restaurée), sans doublon, MAX_DECKS au plus. */
export function cleanDecks(raw) {
  if (!Array.isArray(raw)) return [];
  const ids = new Set();
  return raw.slice(0, MAX_DECKS * 4).map(cleanDeck).filter((d) => d && !ids.has(d.id) && ids.add(d.id)).slice(0, MAX_DECKS);
}

function readDecks() { return cleanDecks(load(KEY, [], Array.isArray)); }

function save(deck) {
  if (deck) deck.updatedAt = Date.now();
  const ok = store(KEY, decks);
  if (!ok) ui.msg = 'Stockage du téléphone plein : les decks n\'ont pas pu être enregistrés.';
  return ok;
}

const deckById = (id) => decks.find((d) => d.id === id) || null;

/** Ajoute `qty` exemplaires d'une carte ; renvoie la nouvelle quantité (0 si refusé). */
function addCard(deck, card, qty = 1) {
  const k = keyOf(card);
  let line = deck.cards.find((l) => keyOf(l.card) === k);
  if (!line) {
    if (deck.cards.length >= MAX_LINES) return 0;
    line = { card: snapshot(card), qty: 0 };
    deck.cards.push(line);
  } else if (Number.isFinite(card.mainPrice)) {
    line.card.mainPrice = card.mainPrice; // instantané plus récent
  }
  line.qty = Math.min(MAX_QTY, line.qty + qty);
  return line.qty;
}

/* ---------------- Possession et chiffres ---------------- */

/**
 * Identité « joueur » d'une carte : son nom (toutes versions confondues), sauf One Piece où plusieurs
 * cartes portent le même nom : on y compare le code (OP01-016), parallèles comprises.
 */
function identity(c) {
  if (c.game === 'onepiece') {
    const code = String(c.number || '').split(' ')[0];
    if (code) return `onepiece|${code.toUpperCase()}`;
  }
  return `${c.game}|${fold(baseName(c))}`;
}

function owned() {
  const byKey = new Map();
  const byName = new Map();
  for (const it of app.state.collection || []) {
    if (!it?.card || !Number.isInteger(it.qty) || it.card.kind === 'sealed') continue;
    byKey.set(it.key, (byKey.get(it.key) || 0) + it.qty);
    const n = identity(it.card);
    byName.set(n, (byName.get(n) || 0) + it.qty);
  }
  return { byKey, byName };
}

/**
 * État de chaque ligne du deck : { have, other, missing }.
 * Par nom (défaut) : les exemplaires possédés d'un nom couvrent d'abord la même version, puis les autres
 * lignes de ce nom (une carte possédée n'est jamais comptée deux fois). Version exacte : même carte seulement.
 */
function deckState(deck, own = owned()) {
  const out = new Map();
  const pool = new Map(own.byName);
  const keyLeft = new Map(own.byKey);
  for (const l of deck.cards) {
    const k = keyOf(l.card), n = identity(l.card);
    const h = Math.min(l.qty, keyLeft.get(k) || 0, deck.exact ? Infinity : pool.get(n) || 0);
    keyLeft.set(k, (keyLeft.get(k) || 0) - h);
    if (!deck.exact) pool.set(n, (pool.get(n) || 0) - h);
    out.set(l, { have: h, other: 0, missing: l.qty - h });
  }
  if (!deck.exact) {
    for (const l of deck.cards) {
      const st = out.get(l), n = identity(l.card);
      const extra = Math.min(st.missing, Math.max(0, pool.get(n) || 0));
      if (!extra) continue;
      pool.set(n, pool.get(n) - extra);
      st.have += extra; st.other = extra; st.missing -= extra;
    }
  }
  return out;
}

function stats(deck, own = owned(), state = deckState(deck, own)) {
  const s = { count: 0, total: 0, unpriced: 0, missing: 0, missingCost: 0, missingUnpriced: 0, lines: deck.cards.length };
  for (const l of deck.cards) {
    const p = l.card.mainPrice;
    const { missing } = state.get(l);
    s.count += l.qty;
    s.missing += missing;
    if (Number.isFinite(p)) { s.total += p * l.qty; s.missingCost += p * missing; } else {
      s.unpriced += l.qty;
      s.missingUnpriced += missing;
    }
  }
  return s;
}

/** Liste des cartes manquantes (« 4 Lightning Bolt »), additionnées par nom. */
function missingText(deck, own = owned()) {
  const state = deckState(deck, own);
  const m = new Map();
  for (const l of deck.cards) {
    const miss = state.get(l).missing;
    if (!miss) continue;
    const code = deck.game === 'onepiece' ? String(l.card.number || '').split(' ')[0] : '';
    const label = code ? `${baseName(l.card)} (${code})` : baseName(l.card);
    m.set(label, (m.get(label) || 0) + miss);
  }
  return [...m].map(([n, q]) => `${q} ${n}`).join('\n');
}

/* ---------------- Types et groupes ---------------- */

const YGO_EXTRA = /fusion|synchro|xyz|link/i;

function groupOf(card) {
  const t = card.type || '';
  if (card.game === 'pokemon') {
    const sup = card.supertype || '';
    if (/pok/i.test(sup)) return 'Pokémon';
    if (/trainer|dresseur/i.test(sup)) return 'Dresseur';
    if (/energ/i.test(sup)) return 'Énergie';
    if (BASIC_ENERGY.test(card.name)) return 'Énergie'; // nom sans ambiguïté
    return null;
  }
  if (card.game === 'magic' && t) {
    const main = t.split('—')[0];
    for (const [re, label] of [[/Creature/, 'Créatures'], [/Land/, 'Terrains'], [/Planeswalker/, 'Planeswalkers'], [/Instant/, 'Éphémères'],
      [/Sorcery/, 'Rituels'], [/Artifact/, 'Artefacts'], [/Enchantment/, 'Enchantements'], [/Battle/, 'Batailles']]) if (re.test(main)) return label;
    return 'Autres';
  }
  if (card.game === 'yugioh' && t) {
    if (YGO_EXTRA.test(t)) return 'Extra Deck';
    if (/monster/i.test(t)) return 'Monstres';
    if (/spell/i.test(t)) return 'Magies';
    if (/trap/i.test(t)) return 'Pièges';
    return 'Autres';
  }
  return null;
}
const GROUP_ORDER = ['Pokémon', 'Dresseur', 'Énergie', 'Créatures', 'Planeswalkers', 'Batailles', 'Éphémères', 'Rituels', 'Artefacts',
  'Enchantements', 'Monstres', 'Magies', 'Pièges', 'Extra Deck', 'Terrains', 'Autres', 'Type inconnu'];

/** [[titre, lignes]] ; une seule liste (ordre d'ajout) si aucune carte n'a d'information de type. */
function groups(deck) {
  const typed = deck.cards.map((l) => [groupOf(l.card), l]);
  if (!typed.some(([g]) => g)) return [['Cartes', deck.cards]];
  const m = new Map();
  for (const [g, l] of typed) { const k = g || 'Type inconnu'; if (!m.has(k)) m.set(k, []); m.get(k).push(l); }
  return [...m].sort((a, b) => GROUP_ORDER.indexOf(a[0]) - GROUP_ORDER.indexOf(b[0]));
}

/* ---------------- Règles de format (indicatives) ---------------- */

const BASIC_ENERGY = /^(basic )?(grass|fire|water|lightning|psychic|fighting|darkness|metal|fairy) energy$/i;
const RIFT_RUNE = /^(fury|calm|mind|body|chaos|order) rune$/i;
const BASIC_LAND = /^(snow-covered )?(plains|island|swamp|mountain|forest|wastes)$/i;

function rulesOf(deck) {
  switch (deck.game) {
    case 'pokemon': return { text: '60 cartes exactement, 4 exemplaires maximum d\'un même nom (sauf Énergies de base).', exact: 60, max: 4, free: BASIC_ENERGY };
    case 'magic': return deck.format === 'commander'
      ? { text: 'Commander : 100 cartes exactement (commandant compris), 1 exemplaire par nom (sauf terrains de base).', exact: 100, max: 1, free: BASIC_LAND }
      : { text: 'Constructé : 60 cartes minimum, 4 exemplaires maximum d\'un même nom (sauf terrains de base).', min: 60, max: 4, free: BASIC_LAND };
    case 'yugioh': return { text: 'Deck principal de 40 à 60 cartes, Extra Deck de 15 cartes maximum, 3 exemplaires maximum d\'un même nom.', min: 40, maxCount: 60, max: 3, extra: 15 };
    case 'onepiece': return { text: '50 cartes plus 1 Leader, 4 exemplaires maximum d\'un même numéro de carte.', min: 50, maxCount: 51, max: 4, onepiece: true };
    case 'lorcana': return { text: '60 cartes minimum, 4 exemplaires maximum d\'un même nom.', min: 60, max: 4 };
    case 'riftbound': return { text: 'Deck principal de 40 cartes minimum, plus 1 Légende, 12 runes et 3 champs de bataille ; 3 exemplaires maximum d\'un même nom (sauf runes).', max: 3, free: RIFT_RUNE };
    default: return { text: '' };
  }
}

function warnings(deck) {
  const r = rulesOf(deck);
  const out = [];
  let main = 0, extra = 0;
  const names = new Map();
  for (const l of deck.cards) {
    if (deck.game === 'yugioh' && YGO_EXTRA.test(l.card.type || '')) extra += l.qty; else main += l.qty;
    const nm = r.onepiece ? (l.card.number || '').split(' ')[0] || baseName(l.card) : baseName(l.card);
    const k = fold(nm);
    const prev = names.get(k);
    names.set(k, { name: r.onepiece ? baseName(l.card) : nm, q: (prev?.q || 0) + l.qty });
  }
  if (!deck.cards.length) return out;
  const n = main;
  if (r.exact && n !== r.exact) out.push(`Le deck compte ${plural(n, 'carte', 'cartes')} ; il en faut ${r.exact}.`);
  if (r.onepiece && (n < r.min || n > r.maxCount)) out.push(`Le deck compte ${plural(n, 'carte', 'cartes')} ; un deck One Piece compte 50 cartes plus 1 Leader.`);
  else if (r.min && n < r.min) out.push(`Le deck compte ${plural(n, 'carte', 'cartes')} ; il en faut au moins ${r.min}.`);
  else if (r.maxCount && !r.onepiece && n > r.maxCount) out.push(`Le deck principal compte ${n} cartes ; ${r.maxCount} au maximum.`);
  if (r.extra && extra > r.extra) out.push(`L'Extra Deck compte ${extra} cartes ; ${r.extra} au maximum.`);
  if (r.max) {
    for (const { name, q } of names.values()) {
      if (q > r.max && !(r.free && r.free.test(name))) out.push(`${name} : ${q} exemplaires (${r.max} maximum).`);
    }
  }
  return out;
}

/* ---------------- Cartes : fiche et prix ---------------- */

/** Carte affichable dans la fiche à partir d'un instantané. */
function asCard(s) {
  return {
    ...s, setCode: '', imageLarge: s.imageLarge || s.image, trend: [],
    prices: Number.isFinite(s.mainPrice) ? [{ label: s.priceFrom ? 'Cardmarket, à partir de (enregistré dans le deck)' : 'Cote (enregistrée dans le deck)', value: s.mainPrice, main: true }] : [],
  };
}

function applyFresh(full) {
  const k = keyOf(full);
  fresh.set(k, full);
  let changed = false;
  for (const d of decks) for (const l of d.cards) {
    if (keyOf(l.card) === k && Number.isFinite(full.mainPrice) && l.card.mainPrice !== full.mainPrice) {
      l.card.mainPrice = full.mainPrice; changed = true;
    }
  }
  return changed;
}

function openCard(snap) {
  const k = keyOf(snap);
  const item = (app.state.collection || []).find((it) => it.key === k);
  const shown = fresh.get(k) || item?.card || asCard(snap);
  app.openDetail(shown);
  if (fresh.has(k) || item) return;
  // prix complets en arrière-plan, puis fiche rafraîchie si elle est toujours ouverte
  app.refreshCard(asCard(snap)).then((full) => {
    if (!full) return;
    if (applyFresh(full)) { save(); render(); }
    const dlg = document.getElementById('detail');
    if (dlg?.open && dlg.getAttribute('aria-label') === `Fiche : ${shown.name}`) app.openDetail(full);
  }).catch(() => {});
}

async function search(game, text) {
  const k = `${game}|${fold(text)}`;
  if (searchCache.has(k)) return searchCache.get(k);
  await throttle();
  const res = await app.searchCards(game, text);
  if (res?.offline) return res; // repli sans prix (service en panne) : on retentera la prochaine fois
  if (searchCache.size > 60) searchCache.delete(searchCache.keys().next().value);
  searchCache.set(k, res);
  return res;
}

/* ---------------- Rendu : liste des decks ---------------- */

function thumb(c, cls = 'dk-thumb') {
  // petite image, grande en 2x (écrans denses) ; data-fallback : repli géré par js/app.js
  const small = safeImage(c.image), large = largeImage(c);
  const src = small || large;
  const hd = small && large && large !== small ? ` srcset="${esc(small)} 1x, ${esc(large)} 2x" data-fallback="${esc(small)}"` : '';
  return src ? `<img class="${cls}" src="${esc(src)}"${hd} alt="" loading="lazy" decoding="async">` : `<span class="${cls} dk-noimg" aria-hidden="true"></span>`;
}

function gameOptions(sel) {
  return GAMES.map((g) => `<option value="${g}"${g === sel ? ' selected' : ''}>${esc(GAME_LABEL[g])}</option>`).join('');
}

/** Montant + mention des cartes sans prix. */
function costText(value, unpriced) {
  if (!unpriced) return eur(value);
  return value > 0 ? `${eur(value)} <small class="dk-q">+ ${unpriced} sans prix</small>` : `<small class="dk-q">${unpriced} sans prix</small>`;
}

const formatLabel = (d) => (d.game === 'magic' ? (d.format === 'commander' ? 'Commander' : 'Constructé') : '');

function bar(have, count, label) {
  const pctDone = count ? Math.round((have / count) * 100) : 0;
  return `<progress class="dk-progressbar" max="${Math.max(count, 1)}" value="${have}" aria-label="${esc(label)}">${pctDone} %</progress>`;
}

function newDeckForm(open, game) {
  return `<form class="panel dk-new" id="dk-new"${open ? '' : ' hidden'} data-game="${game}">
      <h3 class="eyebrow">Nouveau deck</h3>
      <label class="field"><span class="field__label">Nom</span>
        <input id="dk-new-name" name="name" maxlength="60" required autocomplete="off" placeholder="${esc(ex(game, 'deck'))}"></label>
      <div class="dk-row">
        <label class="field"><span class="field__label">Jeu</span><select id="dk-new-game" name="game">${gameOptions(game)}</select></label>
        <label class="field" data-format${game === 'magic' ? '' : ' hidden'}><span class="field__label">Format</span>
          <select id="dk-new-format" name="format"><option value="constructed">Constructé (60+)</option><option value="commander">Commander (100)</option></select></label>
      </div>
      <div class="dk-new-actions">
        <button type="submit" class="btn btn--primary">Créer le deck</button>
        ${decks.length ? '<button type="button" class="btn btn--ghost" data-new-cancel>Annuler</button>' : ''}
      </div>
    </form>`;
}

function renderList() {
  const own = owned();
  const game = isGame(app.state.game) ? app.state.game : 'pokemon';
  const open = !!ui.newOpen;
  const items = [...decks].sort((a, b) => b.updatedAt - a.updatedAt).map((d) => {
    const s = stats(d, own);
    const have = s.count - s.missing;
    const fmt = formatLabel(d);
    const head = ui.renaming === d.id
      ? `<form class="dk-rename" data-rename-form="${esc(d.id)}">
          <label class="visually-hidden" for="dk-rn-${esc(d.id)}">Nouveau nom du deck</label>
          <input class="input" id="dk-rn-${esc(d.id)}" name="name" maxlength="60" required value="${esc(d.name)}" autocomplete="off">
          <button type="submit" class="btn btn--primary">Enregistrer</button>
          <button type="button" class="btn btn--ghost" data-rename-cancel>Annuler</button>
        </form>`
      : `<button type="button" class="dk-open" data-open="${esc(d.id)}">
          <span class="dk-open-top">
            <span class="dk-meta"><span class="game-dot"></span>${esc(GAME_LABEL[d.game])}${fmt ? ` · ${fmt}` : ''}</span>
            <span class="price price--md">${s.count ? costText(s.total, s.unpriced) : ''}</span>
          </span>
          <span class="dk-name">${esc(d.name)}</span>
          ${s.count ? `${bar(have, s.count, `Cartes possédées de ${d.name}`)}
          <span class="dk-open-sub"><span>${have} / ${s.count} possédées</span>${s.missing
            ? `<span class="dk-tocomplete">Pour compléter <span class="price price--sm">${costText(s.missingCost, s.missingUnpriced)}</span></span>`
            : '<span class="tag tag--up">Complet</span>'}</span>`
          : '<span class="dk-open-sub"><span>Deck vide</span></span>'}
        </button>`;
    return `<li class="dk-item" data-game="${d.game}">
      ${head}
      <div class="dk-actions">
        <button type="button" class="btn btn--ghost" data-rename="${esc(d.id)}" aria-label="Renommer ${esc(d.name)}">Renommer</button>
        <button type="button" class="btn btn--ghost" data-dup="${esc(d.id)}" aria-label="Dupliquer ${esc(d.name)}">Dupliquer</button>
        <button type="button" class="btn btn--ghost dk-del" data-del="${esc(d.id)}" aria-label="Supprimer ${esc(d.name)}">Supprimer</button>
      </div>
    </li>`;
  }).join('');

  root.innerHTML = `<div class="dk">
    <header class="dk-head">
      <div><h2 class="screen-title">Decks</h2>${decks.length ? `<p class="screen-sub">${plural(decks.length, 'deck', 'decks')}</p>` : ''}</div>
      ${decks.length && !open ? `<button type="button" class="btn btn--primary" data-new aria-expanded="false" aria-controls="dk-new">${ICON_PLUS}Nouveau deck</button>` : ''}
    </header>
    ${!decks.length && !open ? `<div class="empty dk-empty">
      ${ICON_DECKS}
      <p class="empty__title">Aucun deck pour l'instant</p>
      <p class="empty__text">Créez un deck et collez sa liste : vous verrez les cartes que vous avez déjà et ce que coûte le reste.</p>
      <button type="button" class="btn btn--primary" data-new aria-expanded="false" aria-controls="dk-new">${ICON_PLUS}Créer un deck</button>
    </div>` : ''}
    ${newDeckForm(open, game)}
    <p class="dk-msg" role="status" aria-live="polite">${esc(ui.msg)}</p>
    ${decks.length ? `<ul class="dk-items">${items}</ul>
    <p class="dk-note">Valeurs calculées sur la cote Cardmarket enregistrée pour chaque carte. Une carte compte comme possédée quelle que soit sa version (réglable dans chaque deck).</p>` : ''}
  </div>`;
  ui.msg = '';
  if (ui.renaming) root.querySelector('.dk-rename input')?.focus();
}

/* ---------------- Rendu : écran d'un deck ---------------- */

function renderDeck(deck) {
  root.innerHTML = `<div class="dk dk-deck" data-game="${deck.game}">
    <header class="dk-dhead">
      <button type="button" class="icon-btn dk-back" data-back aria-label="Retour à mes decks">${ICON_BACK}</button>
      <div class="dk-dtitle" data-part="title"></div>
    </header>
    <div class="dk-side">
    <div data-part="summary"></div>
    <div class="dk-buy" id="dk-buy" data-part="buy" hidden></div>
    <div class="dk-tools">
      <button type="button" class="btn" data-refresh aria-label="Actualiser les prix du deck">Actualiser</button>
      <button type="button" class="btn" data-toggle="import" aria-expanded="false" aria-controls="dk-import">Importer</button>
      <button type="button" class="btn" data-toggle="export" aria-expanded="false" aria-controls="dk-export">Exporter</button>
    </div>
    <div class="dk-progress" data-part="progress" role="status" aria-live="polite"></div>
    <div class="panel dk-panel" id="dk-export" data-part="export" hidden>
      <label class="field"><span class="field__label">Liste du deck (une ligne par carte)</span>
        <textarea id="dk-export-text" rows="8" readonly></textarea></label>
      <div class="dk-panel-actions"><button type="button" class="btn" data-copy>${ICON_COPY}Copier la liste</button></div>
    </div>
    <form class="panel dk-panel" id="dk-import" data-part="import" hidden>
      <label class="field"><span class="field__label">Collez une liste : « 4 Nom de la carte » par ligne</span>
        <textarea id="dk-import-text" name="list" rows="8" spellcheck="false" placeholder="${esc(ex(deck.game, 'list'))}"></textarea></label>
      <p class="dk-hint">Pour chaque nom, la version la moins chère est retenue ; vous pourrez la changer en cherchant la carte.</p>
      <div class="dk-panel-actions"><button type="submit" class="btn btn--primary">Importer dans ce deck</button></div>
      <div data-part="importlog"></div>
    </form>
    <section class="dk-block" aria-labelledby="dk-search-h">
      <h3 class="eyebrow" id="dk-search-h">Ajouter des cartes</h3>
      <form class="dk-search" data-search role="search">
        <label class="visually-hidden" for="dk-q">Nom d'une carte ${esc(GAME_LABEL[deck.game])}</label>
        <input class="input" id="dk-q" name="q" type="search" maxlength="80" autocomplete="off" enterkeyhint="search" placeholder="${esc(ex(deck.game, 'search'))}">
        <button type="submit" class="btn">Chercher</button>
      </form>
      <p class="dk-msg" data-part="searchmsg" role="status" aria-live="polite"></p>
      <ul class="dk-results" data-part="results"></ul>
    </section>
    </div>
    <section class="dk-block dk-main" aria-labelledby="dk-cards-h">
      <h3 class="eyebrow" id="dk-cards-h" tabindex="-1">Cartes du deck</h3>
      <div data-part="cards"></div>
    </section>
  </div>`;
  ui.results = [];
  updateDeck(deck);
}

function part(name) { return root.querySelector(`[data-part="${name}"]`); }

function updateDeck(deck) {
  const own = owned();
  const state = deckState(deck, own);
  const s = stats(deck, own, state);
  const ws = warnings(deck);
  const r = rulesOf(deck);
  const have = s.count - s.missing;
  const when = deck.pricedAt ? new Date(deck.pricedAt).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  const fmt = formatLabel(deck);
  part('title').innerHTML = `<h2 class="screen-title">${esc(deck.name)}</h2>
    <p class="screen-sub"><span class="game-dot"></span>${esc(GAME_LABEL[deck.game])}${fmt ? ` · ${fmt}` : ''} · ${plural(s.count, 'carte', 'cartes')}</p>`;

  const seg = (name, label, opts, cur) => `<div class="seg seg--block dk-seg" role="radiogroup" aria-label="${esc(label)}">${opts.map(([v, t]) =>
    `<button type="button" role="radio" aria-checked="${v === cur}" data-${name}="${v}">${esc(t)}</button>`).join('')}</div>`;

  part('summary').innerHTML = `<section class="panel dk-sum" aria-label="Résumé du deck">
    <dl class="dk-figs">
      <div><dt>Valeur du deck</dt><dd class="price price--md">${s.count ? costText(s.total, s.unpriced) : '—'}</dd></div>
      <div><dt>Pour compléter</dt><dd class="price price--md${s.count && s.missing ? ' price--gold' : ''}">${s.count ? (s.missing ? costText(s.missingCost, s.missingUnpriced) : '<span class="tag tag--up">Complet</span>') : '—'}</dd></div>
    </dl>
    ${s.count ? `<div class="dk-own-bar">${bar(have, s.count, 'Cartes possédées')}
      <p><strong>${have} / ${s.count}</strong> possédées${s.missing ? ` · ${plural(s.missing, 'manquante', 'manquantes')}` : ''}</p></div>` : ''}
    <div class="dk-own-mode"><span class="dk-own-label" id="dk-own-label">Compter comme possédée</span>
      ${seg('own-mode', 'Compter comme possédée', [['name', 'Toute version'], ['exact', 'Version exacte']], deck.exact ? 'exact' : 'name')}</div>
    ${s.missing ? `<div class="dk-buy-actions">
      <button type="button" class="btn btn--primary" data-buy-toggle aria-expanded="${ui.buyOpen}" aria-controls="dk-buy">${ICON_CART}<span>Acheter sur Cardmarket</span></button>
      <button type="button" class="btn" data-copy-missing>${ICON_COPY}<span>Copier la liste des manquantes</span></button></div>` : ''}
    <details class="dk-rules"${ui.rulesOpen ? ' open' : ''}>
      <summary>Règles du format${ws.length ? ` <span class="tag tag--down">${plural(ws.length, 'alerte', 'alertes')}</span>` : ''}</summary>
      ${deck.game === 'magic' ? `<div class="dk-own-mode"><span class="dk-own-label">Format</span>
        ${seg('fmt', 'Format du deck', [['constructed', 'Constructé'], ['commander', 'Commander']], deck.format === 'commander' ? 'commander' : 'constructed')}</div>` : ''}
      <p>${esc(r.text)}</p>
      ${ws.length ? `<ul class="dk-warn" aria-label="Avertissements de format">${ws.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
      <p class="dk-note">Prix ${when ? `actualisés le ${esc(when)}` : 'enregistrés à l\'ajout de chaque carte'} (cotes Cardmarket). Avertissements indicatifs : rien n'est bloqué.</p>
    </details>
  </section>`;

  const box = part('cards');
  if (!deck.cards.length) {
    box.innerHTML = `<div class="empty dk-empty-deck"><p class="empty__title">Ce deck est vide</p>
      <p class="empty__text">Cherchez une carte ci-dessus, importez une liste ou ajoutez une carte depuis sa fiche.</p>
      <button type="button" class="btn" data-focus-search>Chercher une carte</button></div>`;
  } else {
    box.innerHTML = groups(deck).map(([title, lines]) => {
      const n = lines.reduce((a, l) => a + l.qty, 0);
      return `<h4 class="dk-group">${esc(title)} <span>${n}</span></h4><ul class="dk-lines">${lines.map((l) => lineHtml(l, state.get(l))).join('')}</ul>`;
    }).join('');
  }
  renderResults(deck);
  updateExport(deck);
  updateBuy(deck, own, state, s);
}

/** Panneau « Acheter sur Cardmarket » (cartes manquantes du deck), ouvert par le bouton du résumé. */
function updateBuy(deck, own, state, s) {
  const box = part('buy');
  if (!box) return;
  const show = ui.buyOpen && s.missing > 0;
  box.hidden = !show;
  if (!show) { box.innerHTML = ''; box.dataset.sig = ''; return; }
  const lines = deck.cards.filter((l) => state.get(l).missing).map((l) => ({ qty: state.get(l).missing, name: baseName(l.card), number: l.card.number }));
  const sig = JSON.stringify([lines, s.missingCost, s.missingUnpriced]);
  if (box.dataset.sig === sig) return;
  box.dataset.sig = sig;
  renderBuyPanel(box, {
    game: deck.game, title: deck.name, count: s.missing, lines, plain: missingText(deck, own),
    cost: costText(s.missingCost, s.missingUnpriced),
  });
}

function lineHtml(l, st) {
  const c = l.card;
  const k = keyOf(c);
  const price = Number.isFinite(c.mainPrice);
  let status;
  if (!st.missing) status = `<span class="tag tag--up">${ICON_CHECK}${st.other ? (st.other === l.qty ? 'Possédée · autre version' : 'Possédée · dont autre version') : 'Possédée'}</span>`;
  else status = `<span class="tag tag--down">Manque ${st.missing}</span>${st.have ? ` <span class="dk-q">${st.have} possédée${st.have > 1 ? 's' : ''}${st.other ? ' (autre version)' : ''}</span>` : ''}`;
  return `<li class="dk-line${st.missing ? ' is-missing' : ''}">
    ${thumb(c)}
    <div class="dk-line-meta">
      <button type="button" class="dk-link" data-card="${esc(k)}">${esc(c.name)}</button>
      <span class="dk-line-sub">${esc(c.set || '')}${c.number ? ' · ' + esc(c.number) : ''}</span>
      <span class="dk-line-status">${status}</span>
    </div>
    <div class="dk-line-end">
      <span class="price price--sm">${price ? `${c.priceFrom ? '<span class="from">dès</span>' : ''}${eur(c.mainPrice)}` : '<span class="dk-q">Sans prix</span>'}</span>
      <div class="dk-qty">
        <button type="button" class="icon-btn" data-dec="${esc(k)}" aria-label="${l.qty > 1 ? 'Retirer un exemplaire de' : 'Retirer du deck'} ${esc(c.name)}">−</button>
        <strong aria-label="Quantité">${l.qty}</strong>
        <button type="button" class="icon-btn" data-inc="${esc(k)}" aria-label="Ajouter un exemplaire de ${esc(c.name)}"${l.qty >= MAX_QTY ? ' disabled' : ''}>+</button>
      </div>
    </div>
  </li>`;
}

function renderResults(deck) {
  const box = part('results');
  if (!box) return;
  const inDeck = new Map(deck.cards.map((l) => [keyOf(l.card), l.qty]));
  const shown = ui.showAll ? ui.results : ui.results.slice(0, RESULTS_SHOWN);
  const more = ui.results.length - shown.length;
  box.innerHTML = shown.map((c, i) => {
    const q = inDeck.get(keyOf(c));
    return `<li class="dk-res">
      <button type="button" class="dk-res-main" data-res="${i}" aria-label="Fiche de ${esc(c.name)}">
        ${thumb(c)}
        <span class="dk-res-meta"><span class="dk-res-name">${esc(c.name)}</span>
          <span class="dk-line-sub">${esc(c.set || '')}${c.number ? ' · ' + esc(c.number) : ''}</span>
          ${q ? `<span class="dk-indeck">×${q} dans le deck</span>` : ''}</span>
        <span class="price price--sm">${Number.isFinite(c.mainPrice) ? `${c.priceFrom ? '<span class="from">dès</span>' : ''}${eur(c.mainPrice)}` : '<span class="dk-q">—</span>'}</span>
      </button>
      <button type="button" class="icon-btn dk-plus" data-add-res="${i}" aria-label="Ajouter ${esc(c.name)} (${esc(c.set || '')}${c.number ? ' ' + esc(c.number) : ''}) au deck">${ICON_PLUS}</button>
    </li>`;
  }).join('') + (more > 0 ? `<li><button type="button" class="btn btn--ghost btn--block dk-more" data-more>Afficher ${plural(more, 'autre résultat', 'autres résultats')}</button></li>` : '');
}

function exportText(deck) {
  // une ligne par nom (plusieurs versions d'une même carte sont additionnées)
  const m = new Map();
  for (const l of groups(deck).flatMap(([, lines]) => lines)) {
    const n = baseName(l.card);
    m.set(n, (m.get(n) || 0) + l.qty);
  }
  return [...m].map(([n, q]) => `${q} ${n}`).join('\n');
}
function updateExport(deck) {
  const ta = root.querySelector('#dk-export-text');
  if (ta) ta.value = exportText(deck);
}

function render() {
  if (!root) return;
  const deck = ui.deckId && deckById(ui.deckId);
  if (deck && root.querySelector('.dk-deck')) updateDeck(deck);
  else if (deck) renderDeck(deck);
  else { ui.deckId = null; renderList(); }
}

/* ---------------- Import / actualisation ---------------- */

const HEADER = /^(deck|main ?deck|sideboard|side ?deck|commander|companion|maybeboard|extra ?deck|main|pok[eé]mon|trainer|dresseur|energy|[ée]nergie|cartes?)\s*:?\s*(\(?\d+\)?)?$/i;

function parseList(text, game) {
  const lines = [];
  for (let raw of String(text).split(/\r?\n/)) {
    raw = raw.trim();
    if (!raw || raw.startsWith('//') || raw.startsWith('#') || HEADER.test(raw)) continue;
    let qty = 1, name = raw, setCode = '', num = '';
    const m = raw.match(/^(\d{1,3})\s*[x×]?\s+(.+)$/i) || raw.match(/^(\d{1,3})\s*[x×]([^\s].+)$/i); // « 4 Nami », « 4x Nami », « 4xOP03-122 »
    const after = !m && raw.match(/^(.+?)\s+[x×]\s?(\d{1,3})$/i); // « OP01-016 x4 »
    if (m) { qty = Number(m[1]); name = m[2]; } else if (after) { qty = Number(after[2]); name = after[1]; }
    if (game === 'onepiece') name = name.match(/\b((?:OP|ST|EB|PRB)\d{2}-\d{3}|P-\d{3})\b/i)?.[1].toUpperCase() || name; // le code désigne la carte : « Nami (OP01-016) »
    name = name.replace(/\s+\*[A-Z]+\*\s*$/, '').trim(); // marqueurs « *F* » (foil)
    const arena = name.match(/^(.+?)\s+\(([A-Za-z0-9]{2,6})\)\s+([\w-]+)$/);
    const ptcgl = game === 'pokemon' && name.match(/^(.+?)\s+([A-Z][A-Z0-9]{1,4}(?:-[A-Z]{1,3})?)\s+(\d+[a-z]?)$/);
    if (arena) [, name, setCode, num] = arena;
    else if (ptcgl) [, name, setCode, num] = ptcgl;
    if (qty < 1 || name.length < 2) continue;
    const prev = lines.find((l) => fold(l.name) === fold(name) && l.setCode === setCode && l.num === num);
    if (prev) prev.qty = Math.min(MAX_QTY, prev.qty + qty);
    else lines.push({ raw, qty: Math.min(MAX_QTY, qty), name: name.slice(0, 80), setCode: setCode.toUpperCase(), num });
  }
  return lines;
}

function pick(results, line, game) {
  const want = fold(line.name);
  const exact = results.filter((c) => fold(baseName(c)) === want || fold(c.name) === want
    // nom français (« 4 Dracaufeu ») : même règle « version la moins chère » que pour le nom anglais
    || (c.nameFr && fold(c.nameFr) === want)
    // One Piece / Lorcana : une ligne peut donner le code de la carte (« 4 OP01-016 »)
    || (game === 'onepiece' && fold(String(c.number || '').split(' ')[0]) === want));
  if (line.setCode) {
    const p = exact.find((c) => String(c.setCode || '').toUpperCase() === line.setCode
      && (!line.num || String(c.number || '').split('/')[0].replace(/^0+/, '') === line.num.replace(/^0+/, '')));
    if (p) return { card: p, exact: true };
  }
  if (exact.length) {
    // version la moins chère qui a un prix : le coût estimé du deck reste réaliste (sinon la première trouvée)
    const priced = exact.filter((c) => Number.isFinite(c.mainPrice) && c.mainPrice > 0);
    return { card: priced.length ? priced.reduce((a, c) => (c.mainPrice < a.mainPrice ? c : a)) : exact[0], exact: true };
  }
  return results[0] ? { card: results[0], exact: false } : null;
}

function setProgress(html) { const p = part('progress'); if (p) p.innerHTML = html; }

function setBusy(on) {
  ui.busy = on;
  for (const b of root.querySelectorAll('[data-refresh], #dk-import [type="submit"]')) b.disabled = on;
}

async function runImport(deck, text) {
  const lines = parseList(text, deck.game).slice(0, MAX_IMPORT);
  const log = part('importlog');
  if (!lines.length) { log.innerHTML = '<p class="dk-msg">Aucune ligne reconnue. Format attendu : « 4 Nom de la carte » par ligne.</p>'; return; }
  setBusy(true);
  const missing = [], approx = [];
  let done = 0, cards = 0, offline = false;
  for (const line of lines) {
    log.innerHTML = `<p class="dk-msg" role="status" aria-live="polite">Import : ${done + 1} / ${lines.length} — ${esc(line.name)}</p>
      <progress class="dk-progressbar dk-bar" max="${lines.length}" value="${done}">${done} sur ${lines.length}</progress>`;
    try {
      // une seule nouvelle tentative après une erreur passagère (service saturé, réseau)
      const res = await search(deck.game, line.name).catch(() => sleep(1200).then(() => search(deck.game, line.name)));
      if (res?.offline) offline = true;
      const hit = pick(res || [], line, deck.game);
      if (!hit) missing.push(line);
      else {
        if (!deckById(deck.id)) break; // deck supprimé pendant l'import
        if (!addCard(deck, hit.card, line.qty)) { missing.push({ ...line, why: 'deck plein' }); continue; }
        cards += line.qty;
        if (!hit.exact) approx.push([line, hit.card]);
        save(deck);
        if (ui.deckId === deck.id) updateDeck(deck);
      }
    } catch (e) {
      missing.push({ ...line, why: e?.message || 'erreur' });
    }
    done++;
  }
  setBusy(false);
  const ok = done - missing.length;
  if (ui.deckId === deck.id) toast(`${plural(cards, 'carte importée', 'cartes importées')}${missing.length ? ` · ${missing.length} non trouvée${missing.length > 1 ? 's' : ''}` : ''}`, { tone: missing.length ? undefined : 'success' });
  const out = part('importlog');
  if (!out) return;
  out.innerHTML = `<p class="dk-msg" role="status" aria-live="polite"><strong>${plural(ok, 'ligne importée', 'lignes importées')}</strong> (${plural(cards, 'carte', 'cartes')}) sur ${lines.length}.</p>
    ${approx.length ? `<p class="dk-sub">À vérifier (nom différent, premier résultat retenu) :</p><ul class="dk-log">${approx.map(([l, c]) => `<li>« ${esc(l.name)} » → ${esc(c.name)}</li>`).join('')}</ul>` : ''}
    ${offline ? '<p class="dk-sub">Service des prix indisponible : cartes ajoutées sans prix. Utilisez « Actualiser les prix » plus tard.</p>' : ''}
    ${missing.length ? `<p class="dk-sub">Non trouvées :</p><ul class="dk-log dk-log-miss">${missing.map((l) => `<li>${esc(l.raw)}${l.why ? ` <span class="dk-q">(${esc(l.why)})</span>` : ''}</li>`).join('')}</ul>` : ''}`;
}

async function refreshDeck(deck) {
  if (!deck.cards.length) { setProgress('<p class="dk-msg">Le deck est vide.</p>'); return; }
  setBusy(true);
  let ok = 0, failed = 0, i = 0;
  const lines = [...deck.cards];
  for (const l of lines) {
    i++;
    setProgress(`<p class="dk-msg">Actualisation des prix : ${i} / ${lines.length}</p><progress class="dk-progressbar dk-bar" max="${lines.length}" value="${i - 1}">${i - 1} sur ${lines.length}</progress>`);
    try {
      await throttle();
      const full = await app.refreshCard(asCard(l.card));
      if (full) {
        fresh.set(keyOf(full), full);
        l.card.mainPrice = fin(full.mainPrice);
        if (full.image) l.card.image = safeImage(full.image);
        const t = snapshot(full);
        if (t.supertype) l.card.supertype = t.supertype;
        if (t.type) l.card.type = t.type;
        ok++;
      } else failed++;
    } catch { failed++; }
  }
  if (!deckById(deck.id)) { setBusy(false); return; }
  deck.pricedAt = Date.now();
  save(deck);
  setBusy(false);
  if (ui.deckId === deck.id) {
    updateDeck(deck);
    setProgress(`<p class="dk-msg">Prix actualisés : ${ok} / ${lines.length}${failed ? ` (${plural(failed, 'échec', 'échecs')} : service de prix indisponible, réessayez plus tard)` : ''}.</p>`);
  }
}

/** Copie + toast ; si la copie est refusée, montre le texte sélectionné pour une copie à la main. */
async function copyWithToast(text, okMsg, deck) {
  if (await copyText(text)) { toast(okMsg, { tone: 'success' }); return; }
  const panel = root.querySelector('#dk-export');
  const ta = root.querySelector('#dk-export-text');
  if (panel && ta) {
    ta.value = text; panel.hidden = false;
    root.querySelector('[data-toggle="export"]')?.setAttribute('aria-expanded', 'true');
    ta.focus(); ta.select();
    if (deck) setTimeout(() => updateExport(deck), 60000);
  }
  toast('Copie impossible ici : le texte est sélectionné, copiez-le à la main.', { tone: 'error' });
}

/* ---------------- Évènements de l'onglet ---------------- */

function createDeck(name, game, format) {
  if (decks.length >= MAX_DECKS) { ui.msg = `${MAX_DECKS} decks au maximum.`; return null; }
  const now = Date.now();
  const d = { id: newId(), name: String(name).trim().slice(0, 60) || 'Deck sans nom', game, createdAt: now, updatedAt: now, cards: [] };
  if (game === 'magic' && format === 'commander') d.format = 'commander';
  decks.push(d);
  save(d);
  return d;
}

function bindView() {
  root.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t || !root.contains(t)) return;
    const ds = t.dataset;
    if ('new' in ds) {
      ui.newOpen = true;
      renderList();
      root.querySelector('#dk-new-name')?.focus();
      return;
    }
    if ('newCancel' in ds) { ui.newOpen = false; renderList(); root.querySelector('[data-new]')?.focus(); return; }
    if (ds.open) { ui.deckId = ds.open; ui.renaming = null; ui.buyOpen = false; render(); window.scrollTo(0, 0); root.querySelector('.dk-back')?.focus(); return; }
    if (ds.rename) { ui.renaming = ds.rename; renderList(); return; }
    if ('renameCancel' in ds) {
      const id = ui.renaming;
      ui.renaming = null; renderList();
      root.querySelector(`[data-rename="${CSS.escape(id || '')}"]`)?.focus();
      return;
    }
    if (ds.dup) {
      const d = deckById(ds.dup);
      if (!d) return;
      if (decks.length >= MAX_DECKS) { ui.msg = `${MAX_DECKS} decks au maximum.`; renderList(); return; }
      const now = Date.now();
      const copy = { ...JSON.parse(JSON.stringify(d)), id: newId(), name: `${d.name} (copie)`.slice(0, 60), createdAt: now, updatedAt: now };
      decks.push(copy);
      save(copy);
      renderList();
      toast(`Deck « ${copy.name} » créé.`, { tone: 'success' });
      return;
    }
    if (ds.del) {
      const d = deckById(ds.del);
      if (!d) return;
      const at = decks.indexOf(d);
      decks = decks.filter((x) => x !== d);
      save();
      renderList();
      root.querySelector('[data-new]')?.focus();
      // pas de boîte de confirmation : suppression immédiate, annulable depuis le toast
      toast(`Deck « ${d.name} » supprimé.`, {
        action: 'Annuler',
        onAction: () => {
          if (deckById(d.id)) return;
          decks.splice(Math.min(at, decks.length), 0, d);
          save();
          if (!ui.deckId) renderList();
          toast(`Deck « ${d.name} » rétabli.`, { tone: 'success' });
        },
      });
      return;
    }
    const deck = ui.deckId && deckById(ui.deckId);
    if (!deck) return;
    if ('back' in ds) {
      const id = ui.deckId;
      ui.deckId = null; renderList(); window.scrollTo(0, 0);
      root.querySelector(`[data-open="${CSS.escape(id)}"]`)?.focus();
      return;
    }
    if (ds.ownMode) {
      if (ds.ownMode === 'exact') deck.exact = true; else delete deck.exact;
      save(deck); updateDeck(deck);
      root.querySelector(`[data-own-mode="${ds.ownMode}"]`)?.focus();
      return;
    }
    if (ds.fmt) {
      if (ds.fmt === 'commander') deck.format = 'commander'; else delete deck.format;
      save(deck); updateDeck(deck);
      root.querySelector(`[data-fmt="${ds.fmt}"]`)?.focus();
      return;
    }
    if ('buyToggle' in ds) {
      ui.buyOpen = !ui.buyOpen;
      updateDeck(deck);
      root.querySelector('[data-buy-toggle]')?.focus();
      if (ui.buyOpen) part('buy')?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      return;
    }
    if ('copyMissing' in ds) {
      const own = owned();
      const text = missingText(deck, own);
      const n = stats(deck, own).missing;
      copyWithToast(text, `Liste des manquantes copiée (${plural(n, 'carte', 'cartes')}).`, deck);
      return;
    }
    if ('focusSearch' in ds) { root.querySelector('#dk-q')?.focus(); return; }
    if (ds.card) { const l = deck.cards.find((x) => keyOf(x.card) === ds.card); if (l) openCard(l.card); return; }
    if (ds.inc || ds.dec) {
      const k = ds.inc || ds.dec;
      const l = deck.cards.find((x) => keyOf(x.card) === k);
      if (!l) return;
      l.qty = Math.min(MAX_QTY, l.qty + (ds.inc ? 1 : -1));
      if (l.qty <= 0) deck.cards = deck.cards.filter((x) => x !== l);
      save(deck);
      updateDeck(deck);
      const again = root.querySelector(`[data-${ds.inc ? 'inc' : 'dec'}="${CSS.escape(k)}"]`);
      (again || root.querySelector('#dk-cards-h'))?.focus?.();
      return;
    }
    if ('more' in ds) { ui.showAll = true; renderResults(deck); root.querySelector(`[data-add-res="${RESULTS_SHOWN}"]`)?.focus(); return; }
    if (ds.res !== undefined) { const c = ui.results[Number(ds.res)]; if (c) app.openDetail(c); return; }
    if (ds.addRes !== undefined) {
      const c = ui.results[Number(ds.addRes)];
      if (!c) return;
      const q = addCard(deck, c, 1);
      save(deck);
      updateDeck(deck);
      part('searchmsg').textContent = '';
      toast(q ? `${baseName(c)} ajoutée (×${q} dans le deck).` : `Le deck contient déjà ${MAX_LINES} cartes différentes.`, { tone: q ? 'success' : 'error' });
      root.querySelector(`[data-add-res="${Number(ds.addRes)}"]`)?.focus();
      return;
    }
    if ('refresh' in ds) { if (!ui.busy) refreshDeck(deck); return; }
    if (ds.toggle) {
      const panel = root.querySelector(`#dk-${ds.toggle}`);
      const show = panel.hidden;
      panel.hidden = !show;
      t.setAttribute('aria-expanded', String(show));
      if (show) panel.querySelector('textarea')?.focus();
      return;
    }
    if ('copy' in ds) {
      const ta = root.querySelector('#dk-export-text');
      copyWithToast(ta.value, 'Liste du deck copiée.', deck);
    }
  });

  root.addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.id === 'dk-new') {
      const game = isGame(fv(f, 'game')) ? fv(f, 'game') : 'pokemon';
      const d = createDeck(fv(f, 'name'), game, fv(f, 'format'));
      if (!d) { renderList(); return; }
      ui.newOpen = false;
      ui.deckId = d.id;
      render();
      window.scrollTo(0, 0);
      root.querySelector('#dk-q')?.focus();
      toast(`Deck « ${d.name} » créé.`, { tone: 'success' });
      return;
    }
    if (f.dataset.renameForm) {
      const d = deckById(f.dataset.renameForm);
      const name = fv(f, 'name').trim().slice(0, 60);
      ui.renaming = null;
      if (d && name && name !== d.name) { d.name = name; save(d); renderList(); toast('Deck renommé.', { tone: 'success' }); } else renderList();
      root.querySelector(`[data-rename="${CSS.escape(d?.id || '')}"]`)?.focus();
      return;
    }
    const deck = ui.deckId && deckById(ui.deckId);
    if (!deck) return;
    if ('search' in f.dataset) {
      const text = fv(f, 'q').trim();
      const msg = part('searchmsg');
      if (text.length < 2) { msg.textContent = 'Tapez au moins 2 caractères.'; return; }
      const seq = (ui.seq = (ui.seq || 0) + 1);
      msg.textContent = `Recherche de « ${text} »…`;
      try {
        const res = await search(deck.game, text);
        if (seq !== ui.seq || ui.deckId !== deck.id) return;
        ui.results = (res || []).slice(0, 300);
        ui.showAll = false;
        msg.textContent = (res?.notice ? `${res.notice} ` : '')
          + (ui.results.length ? `${plural(ui.results.length, 'résultat', 'résultats')} pour « ${text} ». Touchez + pour ajouter.` : `Aucune carte trouvée pour « ${text} ».`);
      } catch (err) {
        if (seq !== ui.seq) return;
        ui.results = [];
        msg.textContent = err?.message || 'Recherche impossible pour le moment, réessayez.';
      }
      renderResults(deck);
      return;
    }
    if (f.id === 'dk-import') {
      if (ui.busy) return;
      runImport(deck, fv(f, 'list'));
    }
  });

  root.addEventListener('toggle', (e) => { if (e.target.classList?.contains('dk-rules')) ui.rulesOpen = e.target.open; }, true);

  root.addEventListener('change', (e) => {
    if (e.target.id === 'dk-new-game') {
      const g = isGame(e.target.value) ? e.target.value : 'pokemon';
      const fmt = root.querySelector('[data-format]');
      if (fmt) fmt.hidden = g !== 'magic';
      const form = root.querySelector('#dk-new');
      if (form) form.dataset.game = g;
      const nm = root.querySelector('#dk-new-name');
      if (nm) nm.placeholder = ex(g, 'deck');
    }
  });

  // Échap annule le renommage et rend le focus au bouton « Renommer »
  root.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && e.target.closest('#dk-new') && decks.length) {
      e.preventDefault(); ui.newOpen = false; renderList(); root.querySelector('[data-new]')?.focus(); return;
    }
    const f = e.key === 'Escape' && e.target.closest('[data-rename-form]');
    if (!f) return;
    e.preventDefault();
    const id = f.dataset.renameForm;
    ui.renaming = null;
    renderList();
    root.querySelector(`[data-rename="${CSS.escape(id)}"]`)?.focus();
  });
}

/* ---------------- Section de la fiche ---------------- */

function sectionHtml(card, msg = '') {
  const list = decks.filter((d) => d.game === card.game).sort((a, b) => b.updatedAt - a.updatedAt);
  const k = keyOf(card);
  const inDecks = list.map((d) => [d, d.cards.find((l) => keyOf(l.card) === k)]).filter(([, l]) => l);
  const sel = lastDeck[card.game] && list.some((d) => d.id === lastDeck[card.game]) ? lastDeck[card.game] : list[0]?.id;
  const uid = `dk-s-${Math.random().toString(36).slice(2, 7)}`;
  return `${inDecks.length ? `<p class="dk-sec-in">Déjà dans : ${inDecks.map(([d, l]) => `${esc(d.name)} <span class="dk-q">×${l.qty}</span>`).join(', ')}</p>` : ''}
    ${list.length ? `<form class="dk-sec-form" data-sec-add>
        <label class="visually-hidden" for="${uid}">Deck ${esc(GAME_LABEL[card.game])}</label>
        <select class="select" id="${uid}" name="deck">${list.map((d) => `<option value="${esc(d.id)}"${d.id === sel ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
        <button type="submit" class="btn">Ajouter</button>
      </form>`
    : `<form class="dk-sec-form" data-sec-new>
        <label class="visually-hidden" for="${uid}">Nom du nouveau deck ${esc(GAME_LABEL[card.game])}</label>
        <input class="input" id="${uid}" name="name" maxlength="60" required autocomplete="off" placeholder="Nom du nouveau deck">
        <button type="submit" class="btn">Créer et ajouter</button>
      </form>`}
    <p class="dk-sec-msg" role="status" aria-live="polite">${msg}</p>`;
}

const detailSection = {
  id: 'decks',
  order: 30,
  title: 'Ajouter à un deck',
  /** Résumé de la ligne repliée de la fiche : « Dans 2 decks » / « Aucun deck ». */
  summary(card) {
    if (!card || !isGame(card.game)) return '';
    const k = keyOf(card);
    const n = decks.filter((d) => d.game === card.game && d.cards.some((l) => keyOf(l.card) === k)).length;
    return n ? `Dans ${plural(n, 'deck', 'decks')}` : 'Aucun deck';
  },
  render(card) {
    if (!card || card.kind === 'sealed' || !isGame(card.game) || typeof card.id !== 'string') return '';
    return sectionHtml(card);
  },
  bind(el, card) {
    el.classList.add('dk-sec');
    el.addEventListener('submit', (e) => {
      e.preventDefault();
      const f = e.target;
      let deck = null;
      if ('secAdd' in f.dataset) deck = deckById(fv(f, 'deck'));
      else if ('secNew' in f.dataset) deck = createDeck(fv(f, 'name'), card.game);
      if (!deck) { el.innerHTML = sectionHtml(card, esc(ui.msg || 'Deck introuvable.')); ui.msg = ''; return; }
      const q = addCard(deck, card, 1);
      save(deck);
      lastDeck[card.game] = deck.id;
      el.innerHTML = sectionHtml(card, q ? '' : `Le deck contient déjà ${MAX_LINES} cartes différentes.`);
      const sum = el.closest('details')?.querySelector('.dsec__val'); // résumé de la ligne repliée (« Dans 1 deck »)
      if (sum) sum.textContent = detailSection.summary(card);
      if (q) toast(`Ajoutée à « ${deck.name} » (×${q} dans le deck).`, { tone: 'success' });
      el.classList.remove('dk-flash'); void el.offsetWidth; el.classList.add('dk-flash');
      el.querySelector('[type="submit"]')?.focus();
      render();
    });
  },
};

/* ---------------- Initialisation ---------------- */

export function init(a) {
  app = a;
  decks = readDecks();
  hooks.views.push({
    id: 'decks',
    label: 'Decks',
    icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="3" width="12" height="16" rx="2"/><path d="M5 7.5V19a2 2 0 0 0 2 2h9"/></svg>',
    mount(el) { root = el; bindView(); render(); },
    show() { render(); },
  });
  hooks.detailSections.push(detailSection);
  on('collection:change', () => { if (root?.classList.contains('active')) render(); });
  // un autre onglet de l'appli a modifié les decks
  window.addEventListener('storage', (e) => { if (e.key === KEY) { decks = readDecks(); render(); } });
}
