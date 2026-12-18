// Module « decks » : créer des decks, voir ce qu'il manque dans la collection et ce que coûte le compléter.
// Stockage : 'cardscan.decks.v1' = [{ id, name, game, format?, createdAt, updatedAt, pricedAt?, cards: [{ card, qty }] }]
// `card` est un instantané léger de la carte (id, game, name, set, number, image, imageId, mainPrice, cardmarketUrl,
// supertype?, type?) pris à l'ajout ; « Actualiser les prix du deck » le met à jour.
import { esc, eur, GAME_LABEL, GAMES, isGame, keyOf, load, store, on, hooks } from '../core.js';
import { safeImage } from '../api.js';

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
const ui = { deckId: null, newOpen: false, renaming: null, results: [], resultsFor: '', busy: false, msg: '' };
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
    if (typeof l.card.id !== 'string' || !l.card.id || typeof l.card.name !== 'string') continue;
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
  if (Number.isFinite(d.pricedAt)) deck.pricedAt = d.pricedAt;
  return deck;
}

function readDecks() {
  const raw = load(KEY, [], Array.isArray);
  const ids = new Set();
  return raw.map(cleanDeck).filter((d) => d && !ids.has(d.id) && ids.add(d.id)).slice(0, MAX_DECKS);
}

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

function owned() {
  const byKey = new Map();
  const byName = new Map();
  for (const it of app.state.collection || []) {
    if (!it?.card || !Number.isInteger(it.qty)) continue;
    byKey.set(it.key, (byKey.get(it.key) || 0) + it.qty);
    const n = `${it.card.game}|${fold(baseName(it.card))}`;
    byName.set(n, (byName.get(n) || 0) + it.qty);
  }
  return { byKey, byName };
}

function lineState(line, own) {
  const k = keyOf(line.card);
  const have = own.byKey.get(k) || 0;
  const sameName = own.byName.get(`${line.card.game}|${fold(baseName(line.card))}`) || 0;
  return { have, other: Math.max(0, sameName - have), missing: Math.max(0, line.qty - have) };
}

function stats(deck, own = owned()) {
  const s = { count: 0, total: 0, unpriced: 0, missing: 0, missingCost: 0, missingUnpriced: 0, lines: deck.cards.length };
  for (const l of deck.cards) {
    const p = l.card.mainPrice;
    const { missing } = lineState(l, own);
    s.count += l.qty;
    s.missing += missing;
    if (Number.isFinite(p)) { s.total += p * l.qty; s.missingCost += p * missing; } else {
      s.unpriced += l.qty;
      s.missingUnpriced += missing;
    }
  }
  return s;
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
    prices: Number.isFinite(s.mainPrice) ? [{ label: s.priceFrom ? 'Cardmarket, à partir de (enregistré dans le deck)' : 'Prix tendance (enregistré dans le deck)', value: s.mainPrice, main: true }] : [],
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
  if (searchCache.size > 60) searchCache.delete(searchCache.keys().next().value);
  searchCache.set(k, res);
  return res;
}

/* ---------------- Rendu : liste des decks ---------------- */

function thumb(c, cls = 'dk-thumb') {
  const src = safeImage(c.image);
  return src ? `<img class="${cls}" src="${esc(src)}" alt="" loading="lazy">` : `<span class="${cls} dk-noimg" aria-hidden="true"></span>`;
}

function gameOptions(sel) {
  return GAMES.map((g) => `<option value="${g}"${g === sel ? ' selected' : ''}>${esc(GAME_LABEL[g])}</option>`).join('');
}

function costText(value, unpriced) {
  if (!unpriced) return eur(value);
  return value > 0 ? `${eur(value)} <span class="dk-q">+ ${unpriced} sans prix</span>` : `<span class="dk-q">${unpriced} sans prix</span>`;
}

function renderList() {
  const own = owned();
  const game = isGame(app.state.game) ? app.state.game : 'pokemon';
  const open = ui.newOpen || !decks.length;
  const items = [...decks].sort((a, b) => b.updatedAt - a.updatedAt).map((d) => {
    const s = stats(d, own);
    const fmt = d.game === 'magic' ? (d.format === 'commander' ? ' · Commander' : ' · Constructé') : '';
    const head = ui.renaming === d.id
      ? `<form class="dk-rename" data-rename-form="${esc(d.id)}">
          <label class="visually-hidden" for="dk-rn-${esc(d.id)}">Nouveau nom du deck</label>
          <input id="dk-rn-${esc(d.id)}" name="name" maxlength="60" required value="${esc(d.name)}" autocomplete="off">
          <button type="submit" class="btn primary">Enregistrer</button>
          <button type="button" class="btn ghost" data-rename-cancel>Annuler</button>
        </form>`
      : `<button type="button" class="dk-open" data-open="${esc(d.id)}">
          <span class="dk-name">${esc(d.name)}</span>
          <span class="dk-meta">${esc(GAME_LABEL[d.game])}${fmt} · ${plural(s.count, 'carte', 'cartes')}</span>
          <span class="dk-figs">
            <span><small>Coût estimé</small><strong>${costText(s.total, s.unpriced)}</strong></span>
            <span><small>Manquantes</small><strong class="${s.missing ? '' : 'up'}">${s.missing ? `${s.missing} · ${costText(s.missingCost, s.missingUnpriced)}` : (s.count ? 'Aucune' : '—')}</strong></span>
          </span>
        </button>`;
    return `<li class="dk-item">
      ${head}
      <div class="dk-actions">
        <button type="button" class="btn ghost" data-rename="${esc(d.id)}" aria-label="Renommer ${esc(d.name)}">Renommer</button>
        <button type="button" class="btn ghost" data-dup="${esc(d.id)}" aria-label="Dupliquer ${esc(d.name)}">Dupliquer</button>
        <button type="button" class="btn danger" data-del="${esc(d.id)}" aria-label="Supprimer ${esc(d.name)}">Supprimer</button>
      </div>
    </li>`;
  }).join('');

  root.innerHTML = `<div class="dk">
    <div class="dk-listhead">
      <div><h2>Mes decks</h2><p>${decks.length ? plural(decks.length, 'deck', 'decks') : 'Préparez vos decks et voyez ce qu\'il vous manque.'}</p></div>
      ${decks.length ? `<button type="button" class="btn primary" data-new aria-expanded="${open}" aria-controls="dk-new">Nouveau deck</button>` : ''}
    </div>
    <form class="panel dk-new" id="dk-new"${open ? '' : ' hidden'}>
      <h3>Nouveau deck</h3>
      <div class="dk-field"><label for="dk-new-name">Nom</label><input id="dk-new-name" name="name" maxlength="60" required autocomplete="off" placeholder="Ex. : Dracaufeu ex"></div>
      <div class="dk-row">
        <div class="dk-field"><label for="dk-new-game">Jeu</label><select id="dk-new-game" name="game">${gameOptions(game)}</select></div>
        <div class="dk-field" data-format${game === 'magic' ? '' : ' hidden'}><label for="dk-new-format">Format</label>
          <select id="dk-new-format" name="format"><option value="constructed">Constructé (60+)</option><option value="commander">Commander (100)</option></select></div>
      </div>
      <button type="submit" class="btn primary">Créer le deck</button>
    </form>
    <p class="dk-msg" role="status" aria-live="polite">${esc(ui.msg)}</p>
    ${decks.length ? `<ul class="dk-items">${items}</ul>` : ''}
    <p class="note">Coûts estimés avec le prix tendance Cardmarket enregistré pour chaque carte ; « manquantes » compare le deck à votre collection (même version de carte).</p>
  </div>`;
  ui.msg = '';
  if (ui.renaming) root.querySelector('.dk-rename input')?.focus();
}

/* ---------------- Rendu : écran d'un deck ---------------- */

function renderDeck(deck) {
  root.innerHTML = `<div class="dk dk-deck">
    <button type="button" class="btn ghost dk-back" data-back>${ICON_BACK}<span>Mes decks</span></button>
    <div data-part="summary"></div>
    <div class="dk-tools">
      <button type="button" class="btn" data-refresh>Actualiser les prix du deck</button>
      <button type="button" class="btn ghost" data-toggle="export" aria-expanded="false" aria-controls="dk-export">Exporter</button>
      <button type="button" class="btn ghost" data-toggle="import" aria-expanded="false" aria-controls="dk-import">Importer</button>
    </div>
    <div class="dk-progress" data-part="progress" role="status" aria-live="polite"></div>
    <div class="panel dk-panel" id="dk-export" data-part="export" hidden>
      <label for="dk-export-text">Liste du deck (une ligne par carte)</label>
      <textarea id="dk-export-text" rows="8" readonly></textarea>
      <div class="dk-panel-actions"><button type="button" class="btn primary" data-copy>Copier la liste</button><span class="dk-copied" role="status" aria-live="polite"></span></div>
    </div>
    <form class="panel dk-panel" id="dk-import" data-part="import" hidden>
      <label for="dk-import-text">Collez une liste : « 4 Nom de la carte » par ligne</label>
      <p class="dk-hint">Pour chaque nom, la version la moins chère (prix tendance) est retenue ; vous pourrez la changer en cherchant la carte.</p>
      <textarea id="dk-import-text" name="list" rows="8" spellcheck="false" placeholder="4 Lightning Bolt&#10;2 Counterspell&#10;20 Island"></textarea>
      <div class="dk-panel-actions"><button type="submit" class="btn primary">Importer dans ce deck</button></div>
      <div data-part="importlog"></div>
    </form>
    <section class="dk-block" aria-labelledby="dk-search-h">
      <h3 id="dk-search-h">Ajouter des cartes</h3>
      <form class="search dk-search" data-search>
        <label class="visually-hidden" for="dk-q">Nom d'une carte ${esc(GAME_LABEL[deck.game])}</label>
        <input id="dk-q" name="q" type="search" maxlength="80" autocomplete="off" enterkeyhint="search" placeholder="Nom d'une carte ${esc(GAME_LABEL[deck.game])}">
        <button type="submit" class="btn">Chercher</button>
      </form>
      <p class="dk-msg" data-part="searchmsg" role="status" aria-live="polite"></p>
      <ul class="dk-results" data-part="results"></ul>
    </section>
    <section class="dk-block" aria-labelledby="dk-cards-h">
      <h3 id="dk-cards-h" tabindex="-1">Cartes du deck</h3>
      <div data-part="cards"></div>
    </section>
  </div>`;
  ui.results = [];
  updateDeck(deck);
}

function part(name) { return root.querySelector(`[data-part="${name}"]`); }

function updateDeck(deck) {
  const own = owned();
  const s = stats(deck, own);
  const ws = warnings(deck);
  const r = rulesOf(deck);
  const ownedCount = s.count - s.missing;
  const when = deck.pricedAt ? new Date(deck.pricedAt).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
  part('summary').innerHTML = `<div class="dk-sum">
    <div class="dk-sum-top">
      <div class="dk-sum-title"><h2>${esc(deck.name)}</h2><p>${esc(GAME_LABEL[deck.game])}</p></div>
      ${deck.game === 'magic' ? `<div class="dk-field dk-fmt"><label for="dk-fmt">Format</label><select id="dk-fmt" data-format-select>
        <option value="constructed"${deck.format === 'commander' ? '' : ' selected'}>Constructé</option>
        <option value="commander"${deck.format === 'commander' ? ' selected' : ''}>Commander</option></select></div>` : ''}
    </div>
    <dl class="dk-figs dk-figs-big">
      <div><dt>Coût total estimé</dt><dd>${costText(s.total, s.unpriced)}</dd></div>
      <div><dt>Cartes</dt><dd>${s.count}</dd></div>
      <div><dt>Pour compléter</dt><dd class="${s.missing ? '' : 'up'}">${s.count ? (s.missing ? costText(s.missingCost, s.missingUnpriced) : 'Complet') : '—'}</dd></div>
    </dl>
    ${s.count ? `<div class="dk-own-bar"><progress max="${s.count}" value="${ownedCount}" aria-label="Cartes possédées">${ownedCount} sur ${s.count}</progress>
      <span>${ownedCount} / ${s.count} possédées${s.missing ? ` · ${plural(s.missing, 'manquante', 'manquantes')}` : ''}</span></div>` : ''}
    <p class="dk-rule">${esc(r.text)}</p>
    ${ws.length ? `<ul class="dk-warn" aria-label="Avertissements de format">${ws.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
    <p class="note">Prix ${when ? `enregistrés le ${esc(when)}` : 'enregistrés à l\'ajout de chaque carte'} (prix tendance Cardmarket). Avertissements indicatifs : rien n'est bloqué.</p>
  </div>`;

  const box = part('cards');
  if (!deck.cards.length) {
    box.innerHTML = '<p class="empty">Ce deck est vide.<br>Cherchez une carte ci-dessus, importez une liste, ou ajoutez une carte depuis sa fiche.</p>';
  } else {
    box.innerHTML = groups(deck).map(([title, lines]) => {
      const n = lines.reduce((a, l) => a + l.qty, 0);
      return `<h4 class="dk-group">${esc(title)} <span>${n}</span></h4><ul class="dk-lines">${lines.map((l) => lineHtml(l, own)).join('')}</ul>`;
    }).join('');
  }
  renderResults(deck);
  updateExport(deck);
}

function lineHtml(l, own) {
  const c = l.card;
  const k = keyOf(c);
  const st = lineState(l, own);
  const status = st.missing
    ? `<span class="dk-own miss">Manque ${st.missing}${st.have ? ` (${st.have} possédée${st.have > 1 ? 's' : ''})` : ''}${st.other ? ` · ${st.other} d'une autre version` : ''}</span>`
    : `<span class="dk-own ok">${ICON_CHECK}Possédée${st.have > 1 ? ` (${st.have})` : ''}</span>`;
  return `<li class="dk-line">
    ${thumb(c)}
    <div class="dk-line-meta">
      <button type="button" class="dk-link" data-card="${esc(k)}">${esc(c.name)}</button>
      <span class="dk-line-sub">${esc(c.set || '')}${c.number ? ' · ' + esc(c.number) : ''}</span>
      <span class="dk-line-price">${c.priceFrom && Number.isFinite(c.mainPrice) ? 'dès ' : ''}${Number.isFinite(c.mainPrice) ? eur(c.mainPrice) : 'Prix inconnu'}${l.qty > 1 && Number.isFinite(c.mainPrice) ? ` <span class="dk-q">· ${eur(c.mainPrice * l.qty)}</span>` : ''}</span>
      ${status}
    </div>
    <div class="qty-ctrl dk-qty">
      <button type="button" data-dec="${esc(k)}" aria-label="${l.qty > 1 ? 'Retirer un exemplaire de' : 'Retirer du deck'} ${esc(c.name)}">−</button>
      <strong aria-label="Quantité">${l.qty}</strong>
      <button type="button" data-inc="${esc(k)}" aria-label="Ajouter un exemplaire de ${esc(c.name)}"${l.qty >= MAX_QTY ? ' disabled' : ''}>+</button>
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
          <span class="dk-line-sub">${esc(c.set || '')}${c.number ? ' · ' + esc(c.number) : ''}</span></span>
        <span class="dk-res-price">${c.priceFrom && Number.isFinite(c.mainPrice) ? '<small>dès</small> ' : ''}${eur(c.mainPrice)}${q ? `<small class="dk-indeck">×${q} dans le deck</small>` : ''}</span>
      </button>
      <button type="button" class="dk-plus" data-add-res="${i}" aria-label="Ajouter ${esc(c.name)} (${esc(c.set || '')}${c.number ? ' ' + esc(c.number) : ''}) au deck">+</button>
    </li>`;
  }).join('') + (more > 0 ? `<li><button type="button" class="btn ghost dk-more" data-more>Afficher ${plural(more, 'autre résultat', 'autres résultats')}</button></li>` : '');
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
    const m = raw.match(/^(\d{1,3})\s*[x×]?\s+(.+)$/i);
    if (m) { qty = Number(m[1]); name = m[2]; }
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
  const exact = results.filter((c) => fold(baseName(c)) === fold(line.name) || fold(c.name) === fold(line.name));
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
  let done = 0, cards = 0;
  for (const line of lines) {
    log.innerHTML = `<p class="dk-msg" role="status" aria-live="polite">Import : ${done + 1} / ${lines.length} — ${esc(line.name)}</p>
      <progress class="dk-bar" max="${lines.length}" value="${done}">${done} sur ${lines.length}</progress>`;
    try {
      // une seule nouvelle tentative après une erreur passagère (service saturé, réseau)
      const res = await search(deck.game, line.name).catch(() => sleep(1200).then(() => search(deck.game, line.name)));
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
  const out = part('importlog');
  if (!out) return;
  out.innerHTML = `<p class="dk-msg" role="status" aria-live="polite"><strong>${plural(ok, 'ligne importée', 'lignes importées')}</strong> (${plural(cards, 'carte', 'cartes')}) sur ${lines.length}.</p>
    ${approx.length ? `<p class="dk-sub">À vérifier (nom différent, premier résultat retenu) :</p><ul class="dk-log">${approx.map(([l, c]) => `<li>« ${esc(l.name)} » → ${esc(c.name)}</li>`).join('')}</ul>` : ''}
    ${missing.length ? `<p class="dk-sub">Non trouvées :</p><ul class="dk-log dk-log-miss">${missing.map((l) => `<li>${esc(l.raw)}${l.why ? ` <span class="dk-q">(${esc(l.why)})</span>` : ''}</li>`).join('')}</ul>` : ''}`;
}

async function refreshDeck(deck) {
  if (!deck.cards.length) { setProgress('<p class="dk-msg">Le deck est vide.</p>'); return; }
  setBusy(true);
  let ok = 0, failed = 0, i = 0;
  const lines = [...deck.cards];
  for (const l of lines) {
    i++;
    setProgress(`<p class="dk-msg">Actualisation des prix : ${i} / ${lines.length}</p><progress class="dk-bar" max="${lines.length}" value="${i - 1}">${i - 1} sur ${lines.length}</progress>`);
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

async function copyText(text, ta, out) {
  try {
    await navigator.clipboard.writeText(text);
    out.textContent = 'Liste copiée.';
  } catch {
    ta.focus(); ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch { /* refusé */ }
    out.textContent = ok ? 'Liste copiée.' : 'Copie impossible ici : le texte est sélectionné, copiez-le à la main.';
  }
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
      ui.newOpen = !ui.newOpen || !decks.length;
      renderList();
      if (ui.newOpen) root.querySelector('#dk-new-name')?.focus();
      return;
    }
    if (ds.open) { ui.deckId = ds.open; ui.renaming = null; render(); window.scrollTo(0, 0); root.querySelector('.dk-back')?.focus(); return; }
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
      ui.msg = `Deck « ${copy.name} » créé.`;
      renderList();
      return;
    }
    if (ds.del) {
      const d = deckById(ds.del);
      if (!d || !confirm(`Supprimer le deck « ${d.name} » ? Cette action est définitive.`)) return;
      decks = decks.filter((x) => x !== d);
      save();
      ui.msg = `Deck « ${d.name} » supprimé.`;
      renderList();
      return;
    }
    const deck = ui.deckId && deckById(ui.deckId);
    if (!deck) return;
    if ('back' in ds) { ui.deckId = null; renderList(); window.scrollTo(0, 0); return; }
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
      part('searchmsg').textContent = q ? `${c.name} ajoutée (×${q} dans le deck).` : `Le deck contient déjà ${MAX_LINES} cartes différentes.`;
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
      copyText(ta.value, ta, root.querySelector('.dk-copied'));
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
      root.querySelector('#dk-q')?.focus();
      return;
    }
    if (f.dataset.renameForm) {
      const d = deckById(f.dataset.renameForm);
      const name = fv(f, 'name').trim().slice(0, 60);
      if (d && name) { d.name = name; save(d); ui.msg = 'Deck renommé.'; }
      ui.renaming = null;
      renderList();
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
        ui.results = (res || []).slice(0, 60);
        ui.showAll = false;
        msg.textContent = ui.results.length ? `${plural(ui.results.length, 'résultat', 'résultats')} pour « ${text} ». Touchez + pour ajouter.` : `Aucune carte trouvée pour « ${text} ».`;
      } catch (err) {
        if (seq !== ui.seq) return;
        ui.results = [];
        msg.textContent = err?.message || 'Recherche impossible pour le moment.';
      }
      renderResults(deck);
      return;
    }
    if (f.id === 'dk-import') {
      if (ui.busy) return;
      runImport(deck, fv(f, 'list'));
    }
  });

  root.addEventListener('change', (e) => {
    if (e.target.id === 'dk-new-game') {
      const fmt = root.querySelector('[data-format]');
      if (fmt) fmt.hidden = e.target.value !== 'magic';
    }
    if ('formatSelect' in e.target.dataset) {
      const deck = ui.deckId && deckById(ui.deckId);
      if (!deck) return;
      if (e.target.value === 'commander') deck.format = 'commander'; else delete deck.format;
      save(deck);
      updateDeck(deck);
      root.querySelector('#dk-fmt')?.focus();
    }
  });

  // Échap annule le renommage et rend le focus au bouton « Renommer »
  root.addEventListener('keydown', (e) => {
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
  return `<h3 class="dk-sec-h">Ajouter à un deck</h3>
    ${inDecks.length ? `<p class="dk-sec-in">Dans : ${inDecks.map(([d, l]) => `${esc(d.name)} <span class="dk-q">×${l.qty}</span>`).join(', ')}</p>` : ''}
    ${list.length ? `<form class="dk-sec-form" data-sec-add>
        <label class="visually-hidden" for="${uid}">Deck ${esc(GAME_LABEL[card.game])}</label>
        <select id="${uid}" name="deck">${list.map((d) => `<option value="${esc(d.id)}"${d.id === sel ? ' selected' : ''}>${esc(d.name)}</option>`).join('')}</select>
        <button type="submit" class="btn primary">Ajouter</button>
      </form>`
    : `<form class="dk-sec-form" data-sec-new>
        <label class="visually-hidden" for="${uid}">Nom du nouveau deck ${esc(GAME_LABEL[card.game])}</label>
        <input id="${uid}" name="name" maxlength="60" required autocomplete="off" placeholder="Nouveau deck ${esc(GAME_LABEL[card.game])}">
        <button type="submit" class="btn">Créer et ajouter</button>
      </form>`}
    <p class="dk-sec-msg" role="status" aria-live="polite">${msg}</p>`;
}

const detailSection = {
  id: 'decks',
  order: 30,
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
      el.innerHTML = sectionHtml(card, q ? `<span class="up">${ICON_CHECK}Ajoutée à « ${esc(deck.name)} » (×${q} dans le deck).</span>`
        : `Le deck contient déjà ${MAX_LINES} cartes différentes.`);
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
