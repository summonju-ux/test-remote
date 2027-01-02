// Import de collections venues d'autres applis : lecture des fichiers (CSV, liste texte), détection du format,
// lignes normalisées. Aucune requête réseau ici (voir import-resolve.js), aucun HTML produit.
//
// Formats reconnus par leurs en-têtes (noms de colonnes lus de façon tolérante : casse, accents, ponctuation) :
//   ManaBox            Name, Set code, Set name, Collector number, Foil, Rarity, Quantity, ManaBox ID, Scryfall ID,
//                      Purchase price, Misprint, Altered, Condition, Language, Purchase price currency
//   Dragon Shield      (ligne « sep=, ») Folder Name, Quantity, Trade Quantity, Card Name, Set Code, Set Name,
//                      Card Number, Condition, Printing, Language, Price Bought, Date Bought, LOW, MID, MARKET
//   Moxfield           Count, Tradelist Count, Name, Edition, Condition, Language, Foil, Tags, Last Modified,
//                      Collector Number, Alter, Proxy, Purchase Price
//   Delver Lens        export Deckbox (Count, Tradelist Count, Name, Edition, Card Number, Condition, Language, Foil…)
//                      ou export « CSV » réglable (Name, Edition, Edition code, Collector's number, Quantity, Foil…)
//   Archidekt          Quantity, Name, Finish, Condition, Date Added, Language, Purchase Price, Tags, Edition Name,
//                      Edition Code, Multiverse Id, Scryfall ID, MTGO ID, Collector Number
//   Collectr           Portfolio Name, Category, Set, Product Name, Card Number, Rarity, Variance, Grade,
//                      Card Condition, Average Cost Paid, Quantity, Market Price…, Price Override, Watchlist, Date Added, Notes
//   TCG Collector      Card name / Name, Set / Set name, Card number, Variant, Quantity, Condition, Language… (Pokémon)
//   CardScan (export)  Jeu, Nom, Extension, Numéro, Version, État, Langue, Quantité…
// Toute autre table qui a au moins une colonne « nom » est lue comme CSV générique.

import { CONDITIONS, LANGS, isGame, GAME_LABEL } from '../core.js';
import { parseGradeText } from './grading.js';

export const MAX_FILE = 5 * 1024 * 1024;   // 5 Mo
export const MAX_TEXT = 200 * 1024;        // liste collée : 200 Ko
export const MAX_ROWS = 10000;
const MAX_COLS = 80;
const MAX_CELL = 300;
const QTY_MAX = 9999;
const PRICE_MAX = 1e6;

/** Texte « plié » pour comparer des en-têtes ou des valeurs : sans accents, casse ni ponctuation. */
export const foldKey = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

/* ---------------- CSV ---------------- */

/** Séparateur le plus probable (« , » « ; » ou tabulation) d'après la 1re ligne, hors guillemets. */
function sniffDelimiter(line) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let q = false;
  for (const ch of line) {
    if (ch === '"') q = !q;
    else if (!q && ch in counts) counts[ch]++;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ',';
}

/** Lit un CSV (RFC 4180 : guillemets, guillemets doublés, retours à la ligne dans un champ). Bornes de taille. */
export function parseCsv(text) {
  let s = String(text ?? '').replace(/^\uFEFF/, '');
  let delim = null;
  const sep = s.match(/^sep=(.)\r?\n/i); // indication Excel (Dragon Shield)
  if (sep) { delim = sep[1]; s = s.slice(sep[0].length); }
  if (!delim) delim = sniffDelimiter(s.slice(0, s.search(/\r?\n/) >>> 0 || 2000).slice(0, 2000));
  const rows = [];
  let row = [], cell = '', q = false, i = 0, truncated = false;
  const pushCell = () => { row.push(cell.length > MAX_CELL ? cell.slice(0, MAX_CELL) : cell); cell = ''; };
  const pushRow = () => {
    pushCell();
    if (row.length > MAX_COLS) row.length = MAX_COLS;
    if (row.some((c) => c.trim() !== '')) rows.push(row);
    row = [];
  };
  const n = s.length;
  while (i < n) {
    const ch = s[i];
    if (q) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i += 2; continue; }
        q = false; i++; continue;
      }
      if (cell.length <= MAX_CELL) cell += ch;
      i++; continue;
    }
    if (ch === '"' && cell.trim() === '') { q = true; cell = ''; i++; continue; }
    if (ch === delim) { pushCell(); i++; continue; }
    if (ch === '\r' || ch === '\n') {
      pushRow();
      if (ch === '\r' && s[i + 1] === '\n') i++;
      i++;
      if (rows.length > MAX_ROWS) { truncated = true; break; }
      continue;
    }
    if (cell.length <= MAX_CELL) cell += ch;
    i++;
  }
  if (!truncated && (cell !== '' || row.length)) pushRow();
  if (rows.length > MAX_ROWS + 1) { rows.length = MAX_ROWS + 1; truncated = true; }
  return { rows, delim, truncated };
}

/* ---------------- Colonnes ---------------- */

// Noms de colonnes (pliés) -> champ. L'ordre compte : le premier trouvé l'emporte.
const ALIASES = {
  name: ['name', 'card name', 'cardname', 'card', 'product name', 'nom', 'nom de la carte', 'carte', 'card title', 'title'],
  qty: ['quantity', 'qty', 'count', 'quantite', 'amount', 'copies', 'nombre', 'nb', 'have', 'owned'],
  setCode: ['set code', 'setcode', 'edition code', 'expansion code', 'code extension', 'set id', 'code'],
  setName: ['set name', 'edition name', 'expansion', 'expansion name', 'extension', 'serie', 'set name en'],
  setAny: ['set', 'edition'],
  number: ['collector number', 'card number', 'collectors number', 'collector s number', 'number', 'numero', 'no', 'cn', 'card no', 'card nr', 'nr'],
  finish: ['foil', 'finish', 'printing', 'variant', 'variance', 'version', 'foil variant', 'finition', 'is foil'],
  condition: ['condition', 'card condition', 'etat', 'cond'],
  lang: ['language', 'lang', 'langue', 'card language'],
  price: ['purchase price', 'price bought', 'average cost paid', 'buy price', 'prix dachat', 'prix dachat unitaire', 'prix dachat unitaire eur', 'cost', 'paid', 'acquisition price', 'purchaseprice'],
  currency: ['purchase price currency', 'currency', 'devise'],
  scryfallId: ['scryfall id', 'scryfallid', 'scryfall uuid'],
  game: ['category', 'game', 'jeu', 'product line', 'tcg'],
  grade: ['grade', 'graded', 'grading'],
  grader: ['grading company', 'grader', 'grade company'],
};

function mapColumns(header) {
  const keys = header.map(foldKey);
  const cols = {};
  for (const [field, names] of Object.entries(ALIASES)) {
    for (const n of names) {
      const i = keys.indexOf(n);
      if (i >= 0 && !Object.values(cols).includes(i)) { cols[field] = i; break; }
    }
  }
  return { cols, keys };
}

/* ---------------- Formats ---------------- */
// scale : barème des états. 'eu' = Cardmarket (LP = Light Played), 'us' = TCGplayer (LP = Lightly Played ≈ Excellent).
export const FORMATS = {
  manabox: { label: 'ManaBox', game: 'magic', scale: 'eu' },
  dragonshield: { label: 'Dragon Shield Card Manager', game: 'magic', scale: 'eu' },
  moxfield: { label: 'Moxfield (collection)', game: 'magic', scale: 'us' },
  delver: { label: 'Delver Lens', game: 'magic', scale: 'us' },
  archidekt: { label: 'Archidekt (collection)', game: 'magic', scale: 'us' },
  collectr: { label: 'Collectr', game: null, scale: 'us' },
  tcgcollector: { label: 'TCG Collector', game: 'pokemon', scale: 'eu' },
  cardscan: { label: 'CardScan (export CSV)', game: null, scale: 'eu' },
  csv: { label: 'CSV (colonnes reconnues)', game: null, scale: 'eu' },
  text: { label: 'Liste de cartes', game: null, scale: 'eu' },
};

export function detectFormat(keys) {
  const has = (k) => keys.includes(k);
  const any = (...k) => k.some(has);
  if (has('manabox id') || (has('scryfall id') && has('purchase price currency'))) return 'manabox';
  if (has('folder name') && any('trade quantity', 'printing', 'price bought')) return 'dragonshield';
  if (has('portfolio name') || (has('product name') && any('variance', 'category', 'average cost paid', 'price override', 'watchlist'))) return 'collectr';
  if (has('edition code') && any('finish', 'edition name', 'mtgo id', 'multiverse id')) return 'archidekt';
  if (has('tradelist count') && has('collector number') && any('alter', 'proxy', 'last modified', 'tags')) return 'moxfield';
  if (has('tradelist count') || has('collectors number') || has('collector s number') || keys.some((k) => k.includes('delver'))) return 'delver';
  if (has('jeu') && has('nom') && any('extension', 'numero')) return 'cardscan';
  if (keys.some((k) => k.includes('tcg collector') || k.includes('tcgcollector'))) return 'tcgcollector';
  if (any('card name', 'name') && has('variant') && any('set name', 'set', 'expansion') && any('card number', 'number')) return 'tcgcollector';
  return 'csv';
}

/* ---------------- Valeurs ---------------- */

const COND = {
  common: {
    'mint': 'MT', 'mt': 'MT', 'm': 'MT', 'gem mint': 'MT', 'neuf': 'MT',
    'near mint': 'NM', 'nearmint': 'NM', 'near mint mint': 'NM', 'nm': 'NM', 'nm m': 'NM', 'nm mt': 'NM', 'quasi neuf': 'NM', 'near_mint': 'NM',
    'excellent': 'EX', 'ex': 'EX', 'very fine': 'EX',
    'good lightly played': 'EX', 'lightly played good': 'EX', // Deckbox / Delver Lens
    'good': 'GD', 'gd': 'GD', 'bon': 'GD', 'bon etat': 'GD', 'moderately played': 'GD', 'mp': 'GD',
    'played': 'PL', 'pl': 'PL', 'joue': 'PL', 'heavily played': 'PL', 'hp': 'PL',
    'poor': 'PO', 'po': 'PO', 'damaged': 'PO', 'dmg': 'PO', 'd': 'PO', 'abime': 'PO', 'mauvais etat': 'PO',
  },
  // « LP » : Light Played chez Cardmarket ; Lightly Played (≈ Excellent Cardmarket) chez les applis américaines
  eu: { 'light played': 'LP', 'lightplayed': 'LP', 'light_played': 'LP', 'lp': 'LP', 'lightly played': 'LP', 'legerement joue': 'LP' },
  us: { 'light played': 'EX', 'lightplayed': 'EX', 'lp': 'EX', 'lightly played': 'EX', 'slightly played': 'EX', 'sp': 'EX', 'legerement joue': 'LP' },
};
/** État d'une autre appli -> id de CONDITIONS (core.js) ; undefined si vide ou inconnu. */
export function mapCondition(raw, scale = 'eu') {
  const s = String(raw ?? '').trim();
  if (!s) return undefined;
  const direct = CONDITIONS.find((c) => c.id === s.toUpperCase() && s.length === 2);
  const k = foldKey(s.replace(/_/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2'));
  const m = (scale === 'us' ? COND.us : COND.eu)[k] || COND.common[k] || COND.common[k.replace(/ /g, '')];
  if (m) return m;
  if (direct) return direct.id;
  return undefined;
}

const LANG_MAP = {
  en: 'en', eng: 'en', english: 'en', anglais: 'en', us: 'en', gb: 'en',
  fr: 'fr', fra: 'fr', fre: 'fr', french: 'fr', francais: 'fr',
  ja: 'ja', jp: 'ja', jpn: 'ja', japanese: 'ja', japonais: 'ja',
  de: 'de', ger: 'de', deu: 'de', german: 'de', allemand: 'de', deutsch: 'de',
  it: 'it', ita: 'it', italian: 'it', italien: 'it',
  es: 'es', sp: 'es', spa: 'es', spanish: 'es', espagnol: 'es',
  pt: 'pt', por: 'pt', portuguese: 'pt', portugais: 'pt',
  zh: 'zh', zhs: 'zh', zht: 'zh', cs: 'zh', ct: 'zh', chinese: 'zh', chinois: 'zh', 'simplified chinese': 'zh', 'traditional chinese': 'zh', 'chinese simplified': 'zh', 'chinese traditional': 'zh',
  ko: 'ko', kr: 'ko', kor: 'ko', korean: 'ko', coreen: 'ko',
};
export function mapLang(raw) {
  const k = foldKey(raw);
  if (!k) return undefined;
  const id = LANG_MAP[k] || LANG_MAP[k.split(' ')[0]];
  return id && LANGS.some(([x]) => x === id) ? id : undefined;
}

/** Finition : 'foil' | 'reverse' | '' (normale ou inconnue). */
export function mapFinish(raw) {
  const k = foldKey(raw);
  if (!k || ['no', 'non', 'false', '0', 'normal', 'normale', 'nonfoil', 'non foil', 'regular', 'unlimited', '1st edition'].includes(k)) return '';
  if (/reverse/.test(k)) return 'reverse';
  if (['yes', 'oui', 'true', '1', 'x', 'foil', 'etched', 'etched foil', 'holo foil', 'premium foil', 'cold foil', 'rainbow foil', 'surge foil'].includes(k) || /\bfoil\b|\betched\b/.test(k)) return 'foil';
  return '';
}

/** Montant (« 1,50 », « $1.50 », « 1 234,56 € ») ; undefined si vide ou invalide. */
export function parsePrice(raw) {
  let s = String(raw ?? '').replace(/[\s\u00a0\u202f€$£¥]|eur|usd/gi, '');
  if (!s) return undefined;
  if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s)) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) s = s.replace(/,/g, '');
  else s = s.replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return undefined;
  const v = Number(s);
  return Number.isFinite(v) && v >= 0 && v <= PRICE_MAX ? Math.round(v * 100) / 100 : undefined;
}

function parseQty(raw, hasCol) {
  const s = String(raw ?? '').trim().replace(/^x/i, '').replace(/x$/i, '');
  if (!s) return hasCol ? NaN : 1;
  if (!/^\d{1,5}$/.test(s)) return NaN;
  const n = Number(s);
  return n >= 1 && n <= QTY_MAX ? n : NaN;
}

/** Jeu d'après une colonne « Category » (Collectr) ou « Jeu » (CardScan). null si non pris en charge. */
export function mapGame(raw) {
  const k = foldKey(raw);
  if (!k) return null;
  if (/pokemon/.test(k)) return 'pokemon';
  if (/magic|mtg/.test(k)) return 'magic';
  if (/yu ?gi ?oh|ygo/.test(k)) return 'yugioh';
  if (/one piece/.test(k)) return 'onepiece';
  if (/lorcana/.test(k)) return 'lorcana';
  if (/riftbound|rift bound/.test(k)) return 'riftbound';
  for (const [g, label] of Object.entries(GAME_LABEL)) if (foldKey(label) === k) return g;
  return null;
}

const SET_CODE_RE = /^[a-z0-9]{2,6}$/i;
const clean = (v, max = 120) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
/** Numéro de collection comparable : « 004/102 » -> « 4 », « 146 » -> « 146 », « OP01-077 » inchangé. */
export const normNumber = (v) => {
  let s = clean(v, 40).replace(/^#/, '');
  if (/^\d+[a-z]?\s*\/\s*\w+$/i.test(s)) s = s.split('/')[0].trim();
  return /^\d+[a-z]?$/i.test(s) ? s.replace(/^0+(?=\d)/, '').toLowerCase() : s.toUpperCase();
};

/* ---------------- Lecture d'un fichier ou d'un texte ---------------- */

/**
 * Lit le contenu d'un fichier : CSV (format détecté par ses en-têtes) ou, à défaut, liste texte.
 * Renvoie { format, label, game (jeu imposé par le format ou null), rows, issues, total, truncated }.
 *   rows   : lignes exploitables { line, name, qty, setCode, setName, number, finish, condition, lang, buyPrice,
 *            scryfallId, game, graded, raw }
 *   issues : lignes à vérifier (ignorées) { line, raw, reason }
 */
export function parseImport(text, { forceText = false } = {}) {
  const src = String(text ?? '');
  if (!forceText) {
    const { rows, truncated } = parseCsv(src);
    if (rows.length >= 2) {
      const header = rows[0];
      const { cols, keys } = mapColumns(header);
      if (cols.name !== undefined && header.length >= 2) return readTable(rows, cols, keys, truncated);
    }
  }
  return parseTextList(src);
}

function readTable(rows, cols, keys, truncated) {
  const format = detectFormat(keys);
  const fmt = FORMATS[format];
  // « Set » / « Edition » : code d'extension (Moxfield : « m10 ») ou nom (Collectr, Deckbox : « Magic 2010 ») selon les valeurs
  if (cols.setAny !== undefined) {
    const vals = rows.slice(1, 200).map((r) => clean(r[cols.setAny])).filter(Boolean);
    const isCode = vals.length > 0 && vals.every((v) => SET_CODE_RE.test(v));
    if (isCode && cols.setCode === undefined) cols.setCode = cols.setAny;
    else if (!isCode && cols.setName === undefined) cols.setName = cols.setAny;
  }
  const get = (r, f) => (cols[f] === undefined ? '' : clean(r[cols[f]]));
  const out = [], issues = [];
  let skippedSealed = 0;
  rows.slice(1).forEach((r, idx) => {
    const line = idx + 2;
    const raw = clean(r.join(' · '), 160);
    const name = get(r, 'name').replace(/^'(?=[=+\-@])/, '');
    if (!name) { issues.push({ line, raw, reason: 'nom de carte absent' }); return; }
    const qty = parseQty(get(r, 'qty'), cols.qty !== undefined);
    if (!Number.isFinite(qty)) { issues.push({ line, raw, reason: 'quantité invalide' }); return; }
    let game = fmt.game;
    if (cols.game !== undefined) {
      const g = mapGame(get(r, 'game'));
      if (!g) { issues.push({ line, raw, reason: `jeu non pris en charge (${get(r, 'game') || 'non précisé'})` }); return; }
      game = g;
    }
    if (format === 'collectr' && /\b(booster|display|box|bundle|tin|deck|pack|etb|collection)\b/i.test(name) && !get(r, 'number')) {
      skippedSealed++; issues.push({ line, raw, reason: 'produit scellé : à ajouter depuis Explorer > Scellés' }); return;
    }
    const row = { line, raw, name: name.slice(0, 120), qty, game };
    const sc = get(r, 'setCode'); if (sc && SET_CODE_RE.test(sc)) row.setCode = sc.toUpperCase();
    const sn = get(r, 'setName'); if (sn) row.setName = sn;
    const num = get(r, 'number'); if (num) row.number = num.slice(0, 40);
    const fin = mapFinish(get(r, 'finish')); if (fin) row.finish = fin;
    const cond = mapCondition(get(r, 'condition'), fmt.scale); if (cond) row.condition = cond;
    const lang = mapLang(get(r, 'lang')); if (lang) row.lang = lang;
    const cur = foldKey(get(r, 'currency'));
    const price = parsePrice(get(r, 'price'));
    if (price !== undefined) {
      if (!cur || cur === 'eur' || cur === 'euro') row.buyPrice = price;
      else row.priceOtherCurrency = true;
    }
    const sid = get(r, 'scryfallId');
    if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(sid)) row.scryfallId = sid.toLowerCase();
    const gt = [get(r, 'grader'), get(r, 'grade')].filter(Boolean).join(' ');
    const graded = parseGradeText(gt);
    if (graded) row.graded = graded;
    out.push(row);
  });
  return { format, label: fmt.label, game: fmt.game, multiGame: cols.game !== undefined, rows: out, issues,
    total: rows.length - 1, truncated, skippedSealed };
}

/* ---------------- Liste texte ---------------- */
// « 4 Lightning Bolt (M10) 146 », « 1x Sol Ring [C21] 263 *F* », « 2x Charizard Base Set 4/102 »,
// « Dracaufeu », « 3 Monkey.D.Luffy OP01-024 », « Pikachu x2 ».

const SECTION_RE = /^(deck|main ?deck|sideboard|commander|companion|maybeboard|tokens?|about|name |pok[eé]mon:|trainer:|energy:|dresseur|[eé]nergie)\b.*:?$/i;

export function parseTextList(text) {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const rows = [], issues = [];
  let truncated = false, total = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = i + 1;
    let s = clean(lines[i], 200);
    if (!s || /^(#|\/\/)/.test(s)) continue;
    if (SECTION_RE.test(s) && !/\d/.test(s)) continue;
    if (++total > MAX_ROWS) { truncated = true; break; }
    const raw = s;
    let qty = 1;
    let m = s.match(/^(\d{1,5})\s*x?\s+(.+)$/i) || s.match(/^(\d{1,3})\s*x((?:OP|ST|EB|PRB|P)\d{0,2}-\d{3}.*)$/i); // « 4xOP03-122 »
    if (m) { qty = Number(m[1]); s = m[2]; }
    else if ((m = s.match(/^(.+?)\s+x\s?(\d{1,5})$/i))) { qty = Number(m[2]); s = m[1]; }
    if (!(qty >= 1 && qty <= QTY_MAX)) { issues.push({ line, raw, reason: 'quantité invalide' }); continue; }
    const row = { line, raw, qty };
    // finition : *F* (Moxfield, Archidekt), *E* (gravée), « (foil) », « foil » en fin de ligne, « reverse »
    if (/\s\*[FE]\*\s*$|\s\(?foil\)?\s*$|\s\(?etched\)?\s*$/i.test(s)) { row.finish = 'foil'; s = s.replace(/\s\*[FE]\*\s*$|\s\(?(foil|etched)\)?\s*$/i, ''); }
    if (/\s\(?reverse( holo)?\)?\s*$/i.test(s)) { row.finish = 'reverse'; s = s.replace(/\s\(?reverse( holo)?\)?\s*$/i, ''); }
    s = s.replace(/\s*\(((?:OP|ST|EB|PRB)\d{2}-\d{3}|P-\d{3})\)\s*$/i, ' $1'); // « Nami (OP01-016) »
    // Magic : « Nom (SET) 146 » ou « Nom [SET] 146 »
    if ((m = s.match(/^(.+?)\s+[([]([A-Za-z0-9]{2,6})[)\]]\s*([\w★-]{1,10})?\s*$/))) {
      row.name = m[1]; row.setCode = m[2].toUpperCase(); if (m[3]) row.number = m[3];
    } else if ((m = s.match(/^(.+?)\s+((?:OP|ST|EB|PRB)\d{2}-\d{3}|P-\d{3})\b.*$/i))) {
      row.name = m[1]; row.number = m[2].toUpperCase(); // One Piece
    } else if ((m = s.match(/^(.+?)\s+#?(\d{1,4}[a-z]?)\s*\/\s*([A-Za-z]*\d{1,4})\s*$/))) {
      row.name = m[1]; row.number = m[2]; row.setHint = true; // Pokémon : le nom peut contenir l'extension
    } else if ((m = s.match(/^(.+?)\s+([A-Z][A-Z0-9]{1,4})\s+(\d{1,4}[a-z]?)\s*$/))) {
      row.name = m[1]; row.setCode = m[2]; row.number = m[3]; // « Charizard BS 4 » (code + numéro)
    } else row.name = s;
    row.name = clean(row.name, 120);
    if (!row.name || row.name.length < 2) { issues.push({ line, raw, reason: 'nom de carte absent' }); continue; }
    rows.push(row);
  }
  return { format: 'text', label: FORMATS.text.label, game: null, multiGame: false, rows, issues, total, truncated, skippedSealed: 0 };
}

/** Jeu le plus probable d'une liste sans jeu précisé (format de numéros) ; null si rien de net. */
export function guessGame(rows) {
  let pkm = 0, mtg = 0, op = 0;
  for (const r of rows.slice(0, 200)) {
    if (/^\d+[a-z]?\s*\/\s*\w+$/i.test(r.number || '') || r.setHint) pkm++;
    else if (/^(OP|ST|EB|PRB)\d{2}-\d{3}|^P-\d{3}/.test(r.number || '')) op++;
    else if (r.setCode && r.number) mtg++;
  }
  const best = [['pokemon', pkm], ['magic', mtg], ['onepiece', op]].sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 && isGame(best[0]) ? best[0] : null;
}
