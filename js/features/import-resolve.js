// Import : recherche des cartes lues (import-parse.js) avec les fonctions d'api.js, en file d'attente polie.
//  - Magic : Scryfall /cards/collection par lots de 75 identifiants (une requête pour 75 lignes) quand api.js
//    exporte normalizeMagic ; sinon recherche carte par carte (searchCards / fetchCard).
//  - Autres jeux : searchCards(jeu, nom) une fois par nom distinct (cache), puis choix de la version
//    d'après le numéro et l'extension.
// Annulable entre deux requêtes ; une réponse « trop de requêtes » (429) fait patienter puis réessayer une fois.

import * as api from '../api.js';
import { fold, nameRank } from '../api.js';
import { normNumber } from './import-parse.js';

const SCRYFALL_COLLECTION = 'https://api.scryfall.com/cards/collection';
const BATCH = 75;
// pause entre deux requêtes, par service (règles des API : Scryfall 10/s, YGOPRODeck 20/s, pokemontcg.io sans clé : prudence)
const GAP = { magic: 150, pokemon: 350, yugioh: 120, onepiece: 0, lorcana: 0, riftbound: 0 };
const BUSY_WAIT = 4000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export class Cancelled extends Error {}

/** Exécute fn ; sur 429, patiente puis réessaie une fois. */
async function polite(fn, ctl) {
  try { return await fn(); } catch (e) {
    if (e?.status !== 429) throw e;
    ctl.onNote?.('Service saturé : courte pause avant de reprendre…');
    await sleep(BUSY_WAIT);
    if (ctl.cancelled) throw new Cancelled();
    return fn();
  }
}

/* ---------------- Choix d'une version parmi des résultats ---------------- */

// mots qui ne distinguent pas une extension (« Base » = « Base Set », mais pas « Base Set 2 »)
const SET_FILLER = new Set(['set', 'edition', 'expansion', 'extension', 'serie', 'series', 'the', 'tcg', 'pokemon', 'collection', 'jcc', 'de', 'la', 'le', 'l']);
/**
 * Deux noms d'extension (déjà « fold ») désignent-ils la même ? Égaux, ou l'un contient l'autre et le reste
 * ne compte que des mots de remplissage (« set », « edition »…) ou des nombres du numéro de la ligne.
 */
function sameSet(a, b, numberWords = new Set()) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const at = ` ${long} `.indexOf(` ${short} `); // mots entiers seulement
  if (at < 0) return false;
  const rest = `${long.slice(0, at)} ${long.slice(at + short.length)}`.split(' ').filter(Boolean);
  return rest.every((w) => SET_FILLER.has(w) || numberWords.has(w));
}

/** Extension de la carte reconnue dans le texte de la ligne (nom d'extension, code ou texte libre). */
function setMatches(card, row) {
  const code = fold(card.setCode || ''), name = fold(card.set || '');
  if (row.setCode && code && fold(row.setCode) === code) return true;
  if (row.setName && sameSet(fold(row.setName), name)) return true;
  if (row.setHint && row.setText) {
    // texte libre après le nom (« Base Set 4/102 ») : les nombres du numéro ne désignent pas l'extension
    const nums = new Set(fold(row.number || '').split(' ').filter((w) => /^\d+$/.test(w)).flatMap((w) => [w, w.replace(/^0+/, '')]));
    if (sameSet(fold(row.setText), name, nums)) return true;
  }
  return false;
}
const hasSetInfo = (row) => !!(row.setCode || row.setName || (row.setHint && row.setText));

/**
 * Meilleure carte pour une ligne : { card, approx } ou null.
 * approx = true quand la version n'a pas pu être confirmée (numéro ou extension absents ou différents).
 */
export function pickCard(cards, row, game) {
  const name = row.searchName || row.name;
  const want = row.number ? normNumber(row.number) : '';
  const scored = [];
  for (const c of cards || []) {
    if (!c || c.kind === 'sealed') continue;
    const rank = Math.min(nameRank(c.name, name), c.nameFr ? nameRank(c.nameFr, name) : 4);
    const numOk = !!want && normNumber(c.number) === want;
    // « 125/197 » identique (numéro et total imprimé) : l'extension est sûre, même nommée dans une autre langue
    const fullOk = numOk && /\//.test(row.number) && String(c.number).replace(/\s/g, '').replace(/^0+/, '') === String(row.number).replace(/\s/g, '').replace(/^0+/, '');
    const setOk = fullOk || setMatches(c, row);
    if (rank > 1 && !(numOk && rank <= 3)) continue;
    scored.push({ c, rank, numOk, setOk, score: rank * 10 - (numOk ? 6 : 0) - (setOk ? 4 : 0) });
  }
  if (!scored.length) return null;
  scored.sort((a, b) => a.score - b.score);
  const best = scored[0];
  let approx;
  if (game === 'yugioh') approx = best.rank > 0;              // une fiche par carte (toutes éditions)
  else if (want || hasSetInfo(row)) approx = !((!want || best.numOk) && (!hasSetInfo(row) || best.setOk || (best.numOk && row.setHint)));
  else approx = scored.filter((x) => x.rank === best.rank).length > 1; // plusieurs versions possibles
  return { card: best.c, approx };
}

/* ---------------- Recherche par nom (tous les jeux) ---------------- */

function makeSearcher(ctl) {
  const cache = new Map();
  const last = {};
  return async (game, q) => {
    const key = `${game}|${fold(q)}`;
    if (cache.has(key)) return cache.get(key);
    if (ctl.cancelled) throw new Cancelled();
    const wait = (last[game] || 0) + (GAP[game] ?? 200) - Date.now();
    if (wait > 0) await sleep(wait);
    if (ctl.cancelled) throw new Cancelled();
    let res = [];
    try { res = await polite(() => api.searchCards(game, q), ctl); }
    catch (e) {
      if (e instanceof Cancelled || e?.status === 429) throw e;
      if (e?.status !== undefined) throw e; // service indisponible : on arrête proprement (lignes non recherchées)
      res = [];
    } finally { last[game] = Date.now(); }
    cache.set(key, res || []);
    return res || [];
  };
}

/* Noms français des Pokémon (data/pokemon-fr.json, { « Dracaufeu » : « Charizard » }) : les services ne connaissent
   que l'anglais. api.js traduit déjà la recherche, mais pas toujours (nom suivi d'autres mots, liste pas encore
   chargée…) : on ajoute donc nous-mêmes le nom anglais aux textes essayés. */
let frTable = null;
function loadFrTable() {
  if (!frTable) {
    frTable = fetch('data/pokemon-fr.json').then((r) => (r.ok ? r.json() : null)).then((m) => {
      const map = new Map();
      if (m && typeof m === 'object') for (const [f, e] of Object.entries(m)) if (typeof e === 'string') map.set(fold(f), e);
      return map;
    }).catch(() => { frTable = null; return new Map(); });
  }
  return frTable;
}
/** « Dracaufeu ex » -> « Charizard ex » ; '' si le début du nom n'est pas un nom français connu. */
function frToEnName(name, table) {
  const words = fold(name).split(' ').filter(Boolean);
  for (let n = words.length; n >= 1; n--) {
    const en = table.get(words.slice(0, n).join(' '));
    if (en) return [en, ...words.slice(n)].join(' ');
  }
  return '';
}

/** Textes à essayer pour une ligne : code One Piece, nom, puis nom raccourci (« Charizard Base Set » -> « Charizard »). */
function queriesFor(row, game, fr) {
  const out = [];
  if (game === 'onepiece' && row.number && /^(OP|ST|EB|PRB)\d{2}-\d{3}|^P-\d{3}/i.test(row.number)) out.push(row.number.toUpperCase());
  if (game === 'magic' && row.setCode) out.push(`${row.name} (${row.setCode})`); // api.js privilégie cette extension
  out.push(row.name);
  const en = game === 'pokemon' && fr ? frToEnName(row.name, fr) : '';
  if (en) out.push(en);
  if (row.setHint) {
    const words = row.name.split(' ');
    for (let k = words.length - 1; k >= 1 && out.length < 6; k--) out.push(words.slice(0, k).join(' '));
  }
  return [...new Set(out.filter((q) => q && q.trim().length >= 2))];
}

/** Carte de l'extension nommée sur la ligne, au même numéro (« Charizard, Base, 4/102 » parmi 60 Charizard). */
async function bySetAndNumber(row, game, search) {
  const setName = row.setName || '';
  if (!setName || !row.number || game === 'magic' || game === 'yugioh') return null;
  const want = normNumber(row.number);
  if (!want) return null;
  let cards = [];
  try { cards = await search(game, setName); } catch (e) { if (e instanceof Cancelled || e?.status === 429) throw e; return null; }
  const name = row.searchName || row.name;
  const hit = cards.find((c) => c && c.kind !== 'sealed' && normNumber(c.number) === want && setMatches(c, row)
    && Math.min(nameRank(c.name, name), c.nameFr ? nameRank(c.nameFr, name) : 4) <= 3);
  return hit ? { card: hit, approx: false } : null;
}

async function resolveBySearch(row, game, search) {
  const fr = game === 'pokemon' ? await loadFrTable() : null;
  const qs = queriesFor(row, game, fr);
  const en = fr ? frToEnName(row.name, fr) : '';
  let approx = null; // meilleure version « à vérifier » trouvée en chemin
  const done = async (p) => {
    if (!p.approx) return p;
    // version non confirmée : on cherche la carte dans l'extension nommée, au même numéro
    return (await bySetAndNumber(row, game, search)) || p;
  };
  for (const q of qs) {
    const cards = await search(game, q);
    if (!cards.length) continue;
    const byCode = q === row.number?.toUpperCase();
    if (row.setHint && !byCode) {
      // « Charizard Base Set 4/102 » : le nom est le début du texte, la suite désigne l'extension
      for (const name of qs) {
        if (!row.name.startsWith(name)) continue;
        const p = pickCard(cards, { ...row, searchName: name, setText: row.name.slice(name.length).trim() }, game);
        if (p && !p.approx) return p;
        if (p && !approx) approx = p;
      }
      continue;
    }
    const r = { ...row, searchName: byCode ? '' : q === en ? en : row.name };
    if (!r.searchName) { // recherche par code (One Piece) : le numéro suffit
      const want = normNumber(row.number);
      const hit = cards.find((c) => normNumber(c.number) === want && nameRank(c.name, row.name) <= 3)
        || cards.find((c) => normNumber(c.number) === want);
      if (hit) return { card: hit, approx: nameRank(hit.name, row.name) > 1 };
      continue;
    }
    const p = pickCard(cards, r, game);
    if (p && !p.approx) return p;
    if (p && !approx) approx = p;
  }
  if (approx) return done(approx);
  return bySetAndNumber(row, game, search);
}

/* ---------------- Magic par lots (Scryfall /cards/collection) ---------------- */

function magicIdentifier(row) {
  if (row.scryfallId) return { id: row.scryfallId };
  if (row.setCode && row.number) return { set: row.setCode.toLowerCase(), collector_number: String(row.number).toLowerCase() };
  if (row.setCode) return { name: row.name, set: row.setCode.toLowerCase() };
  return { name: row.name };
}
const idKey = (x) => (x.id ? `id:${x.id}` : x.collector_number ? `cn:${x.set}|${x.collector_number}` : x.set ? `ns:${fold(x.name)}|${x.set}` : `n:${fold(x.name)}`);

/** Clés sous lesquelles une carte Scryfall répond aux identifiants envoyés. */
function rawKeys(c) {
  const set = String(c.set || '').toLowerCase();
  const names = [c.name, ...(c.card_faces || []).map((f) => f.name)].filter(Boolean).map(fold);
  const keys = [`id:${c.id}`, `cn:${set}|${String(c.collector_number || '').toLowerCase()}`];
  for (const n of names) keys.push(`ns:${n}|${set}`, `n:${n}`);
  return keys;
}

async function postCollection(identifiers) {
  let res;
  try {
    res = await fetch(SCRYFALL_COLLECTION, { method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: JSON.stringify({ identifiers }) });
  } catch { const e = new Error('réseau'); e.status = 0; throw e; }
  if (res.status === 429) { const e = new Error('saturé'); e.status = 429; throw e; }
  if (!res.ok) { const e = new Error('service'); e.status = res.status; throw e; }
  const d = await res.json();
  return Array.isArray(d?.data) ? d.data : [];
}

async function resolveMagicBatch(rows, ctl, report) {
  const normalize = typeof api.normalizeMagic === 'function' ? api.normalizeMagic : null;
  const done = new Map(); // ligne -> { card, approx }
  if (!normalize) return done; // api.js n'expose pas la normalisation : recherche carte par carte
  const ids = new Map();
  for (const r of rows) { const x = magicIdentifier(r); ids.set(idKey(x), x); }
  const list = [...ids.values()];
  const found = new Map();
  for (let i = 0; i < list.length; i += BATCH) {
    if (ctl.cancelled) throw new Cancelled();
    const part = list.slice(i, i + BATCH);
    const data = await polite(() => postCollection(part), ctl);
    for (const c of data) {
      if (!c || c.object !== 'card') continue;
      let card;
      try { card = normalize(c); } catch { continue; }
      for (const k of rawKeys(c)) if (!found.has(k)) found.set(k, card);
    }
    report(Math.min(i + BATCH, list.length), list.length);
    if (i + BATCH < list.length) await sleep(GAP.magic);
  }
  for (const r of rows) {
    const card = found.get(idKey(magicIdentifier(r)));
    if (!card) continue;
    // nom seul : Scryfall choisit une impression ; numéro ou extension différents : à vérifier
    done.set(r, { card, approx: !(r.scryfallId || r.setCode) }); // nom seul : Scryfall choisit l'impression
  }
  return done;
}

/* ---------------- Point d'entrée ---------------- */

/**
 * Cherche chaque ligne. ctl : { cancelled: boolean, onProgress(done, total, label), onNote(text) }.
 * Renvoie { results: [{ row, card, approx }], missing: [{ row, reason }], stopped: string|'' }.
 */
export async function resolveRows(rows, ctl) {
  const results = [], missing = [];
  let stopped = '';
  const byGame = new Map();
  for (const r of rows) { if (!byGame.has(r.game)) byGame.set(r.game, []); byGame.get(r.game).push(r); }
  const total = rows.length;
  let doneCount = 0;
  const tick = (label) => ctl.onProgress?.(doneCount, total, label);
  const search = makeSearcher(ctl);
  const handled = new Set();
  try {
    for (const [game, list] of byGame) {
      if (game === 'magic') {
        let batch = new Map();
        try {
          batch = await resolveMagicBatch(list, ctl, (i, n) => ctl.onProgress?.(doneCount, total, `Magic : lot ${Math.ceil(i / BATCH)} sur ${Math.ceil(n / BATCH)}`));
        } catch (e) { if (e instanceof Cancelled || e?.status === 429) throw e; batch = new Map(); }
        for (const r of list) {
          const hit = batch.get(r);
          if (hit) { results.push({ row: r, ...hit }); handled.add(r); doneCount++; }
        }
        tick();
      }
      for (const r of list) {
        if (handled.has(r)) continue;
        if (ctl.cancelled) throw new Cancelled();
        let hit = null;
        if (game === 'magic' && r.scryfallId && !api.normalizeMagic) {
          try { const c = await polite(() => api.fetchCard('magic', r.scryfallId), ctl); if (c) hit = { card: c, approx: false }; } catch (e) { if (e?.status === 429) throw e; }
          await sleep(GAP.magic);
        }
        if (!hit) hit = await resolveBySearch(r, game, search);
        if (hit) results.push({ row: r, ...hit });
        else missing.push({ row: r, reason: 'carte introuvable' });
        handled.add(r);
        doneCount++;
        tick(r.name);
      }
    }
  } catch (e) {
    stopped = e instanceof Cancelled ? 'Recherche interrompue.'
      : e?.status === 429 ? 'Service des cartes saturé : recherche arrêtée. Réessayez dans quelques minutes pour les lignes restantes.'
        : 'Service des cartes indisponible : recherche arrêtée. Réessayez plus tard pour les lignes restantes.';
    for (const r of rows) if (!handled.has(r)) missing.push({ row: r, reason: 'non recherchée' });
  }
  return { results, missing, stopped };
}

/**
 * Versions possibles d'une ligne « à vérifier », pour que l'utilisateur choisisse la bonne : cartes du même nom
 * (nom français compris), celles de l'extension et du numéro de la ligne d'abord. Lève l'erreur du service s'il échoue.
 */
export async function versionsFor(row, game, max = 24) {
  const ctl = { cancelled: false };
  const search = makeSearcher(ctl);
  const fr = game === 'pokemon' ? await loadFrTable() : null;
  const name = row.searchName || row.name;
  const seen = new Map();
  const qs = queriesFor({ ...row, setHint: false }, game, fr);
  if (row.setName && row.number && game !== 'magic' && game !== 'yugioh') qs.push(row.setName);
  for (const q of qs) {
    let cards = [];
    try { cards = await search(game, q); } catch (e) { if (!seen.size) throw e; break; }
    for (const c of cards) {
      if (!c || c.kind === 'sealed' || seen.has(c.id)) continue;
      const rank = Math.min(nameRank(c.name, name), c.nameFr ? nameRank(c.nameFr, name) : 4, fr ? nameRank(c.name, frToEnName(name, fr) || name) : 4);
      if (rank > 2) continue;
      seen.set(c.id, c);
    }
  }
  const want = row.number ? normNumber(row.number) : '';
  const score = (c) => (want && normNumber(c.number) === want ? 0 : 2) + (setMatches(c, row) ? 0 : 1);
  return [...seen.values()].sort((a, b) => score(a) - score(b)).slice(0, max);
}
