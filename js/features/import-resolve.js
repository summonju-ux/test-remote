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
const GAP = { magic: 150, pokemon: 350, yugioh: 120, onepiece: 0, lorcana: 0 };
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

/** Extension de la carte reconnue dans le texte de la ligne (nom d'extension, code ou texte libre). */
function setMatches(card, row) {
  const code = fold(card.setCode || ''), name = fold(card.set || '');
  if (row.setCode && code && fold(row.setCode) === code) return true;
  if (row.setName) {
    const s = fold(row.setName);
    if (s && name && (s === name || name.includes(s) || s.includes(name))) return true;
  }
  if (row.setHint && row.setText) {
    const s = fold(row.setText);
    if (s && name && (s === name || s.includes(name) || name.includes(s))) return true;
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

/** Textes à essayer pour une ligne : code One Piece, nom, puis nom raccourci (« Charizard Base Set » -> « Charizard »). */
function queriesFor(row, game) {
  const out = [];
  if (game === 'onepiece' && row.number && /^(OP|ST|EB|PRB)\d{2}-\d{3}|^P-\d{3}/i.test(row.number)) out.push(row.number.toUpperCase());
  if (game === 'magic' && row.setCode) out.push(`${row.name} (${row.setCode})`); // api.js privilégie cette extension
  out.push(row.name);
  if (row.setHint) {
    const words = row.name.split(' ');
    for (let k = words.length - 1; k >= 1 && out.length < 5; k--) out.push(words.slice(0, k).join(' '));
  }
  return [...new Set(out.filter((q) => q && q.trim().length >= 2))];
}

async function resolveBySearch(row, game, search) {
  for (const q of queriesFor(row, game)) {
    const cards = await search(game, q);
    if (!cards.length) continue;
    const byCode = q === row.number?.toUpperCase();
    if (row.setHint && !byCode) {
      // « Charizard Base Set 4/102 » : le nom est le début du texte, la suite désigne l'extension
      for (const name of queriesFor(row, game)) {
        const p = pickCard(cards, { ...row, searchName: name, setText: row.name.slice(name.length).trim() }, game);
        if (p) return p;
      }
      continue;
    }
    const r = { ...row, searchName: byCode ? '' : row.name };
    if (!r.searchName) { // recherche par code (One Piece) : le numéro suffit
      const want = normNumber(row.number);
      const hit = cards.find((c) => normNumber(c.number) === want && nameRank(c.name, row.name) <= 3)
        || cards.find((c) => normNumber(c.number) === want);
      if (hit) return { card: hit, approx: nameRank(hit.name, row.name) > 1 };
      continue;
    }
    const p = pickCard(cards, r, game);
    if (p) return p;
  }
  return null;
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
