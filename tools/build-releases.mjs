// Calendrier des sorties (extensions à venir et récentes) des 5 jeux, pour Explorer > Sorties.
//   NODE_USE_ENV_PROXY=1 node build-releases.mjs
// Sources publiques (sans clé) :
//   Magic     api.scryfall.com/sets                       (sorties annoncées comprises)
//   Yu-Gi-Oh! db.ygoprodeck.com/api/v7/cardsets.php        (date TCG, sorties annoncées comprises)
//   Pokémon   api.tcgdex.net/v2/fr/sets (+ détail par série : date de sortie, nom français)
//   Lorcana   api.lorcast.com/v0/sets                      (séries principales : code numérique)
//   One Piece optcgapi.com/api/allSets/                   (pas de date publiée : codes et noms seulement, non retenus)
// Sortie : ../data/releases.json
//   { date: 'AAAA-MM-JJ' (jour du relevé), games: { <jeu>: [[nom, code, 'AAAA-MM-JJ', type, nbCartes|null]] } }
//   Séries sorties depuis WINDOW_DAYS jours, et toutes les sorties annoncées ; triées par date.
// Les nouveaux produits scellés (exclusifs, précommandes…) viennent des fichiers data/sealed-<jeu>.json (build-sealed.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, '..', 'data', 'releases.json');
const UA = { 'User-Agent': 'CardScanIndexer/1.0', Accept: 'application/json' };
const WINDOW_DAYS = 120;
const MAGIC_TYPES = new Set(['expansion', 'core', 'masters', 'draft_innovation', 'commander', 'funny', 'eternal']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const today = new Date().toISOString().slice(0, 10);
const since = new Date(Date.now() - WINDOW_DAYS * 864e5).toISOString().slice(0, 10);
const keep = (d) => DATE_RE.test(d) && d >= since;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s, n = 90) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

async function get(url, tries = 4) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { headers: UA });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (e) {
      if (i >= tries) throw new Error(`${url} : ${e.message}`);
      await sleep(1500 * i);
    }
  }
}

async function magic() {
  const { data } = await get('https://api.scryfall.com/sets');
  return data.filter((s) => MAGIC_TYPES.has(s.set_type) && keep(s.released_at) && !s.digital)
    .map((s) => [clean(s.name), clean(s.code, 10).toUpperCase(), s.released_at, s.set_type, s.card_count || null]);
}

async function yugioh() {
  const sets = await get('https://db.ygoprodeck.com/api/v7/cardsets.php');
  const seen = new Set();
  return sets.filter((s) => keep(s.tcg_date) && !seen.has(s.set_name) && seen.add(s.set_name))
    .map((s) => [clean(s.set_name), clean(s.set_code, 10), s.tcg_date, 'set', s.num_of_cards || null]);
}

async function pokemon() {
  const list = await get('https://api.tcgdex.net/v2/fr/sets');
  const out = [];
  // les séries les plus récentes sont en fin de liste : on remonte jusqu'à sortir de la fenêtre
  for (const s of list.slice(-14).reverse()) {
    const d = await get(`https://api.tcgdex.net/v2/fr/sets/${encodeURIComponent(s.id)}`);
    const date = clean(d.releaseDate, 10);
    if (DATE_RE.test(date) && date < since) break;
    if (keep(date)) out.push([clean(d.name), clean(d.abbreviation?.official || d.id, 10), date, clean(d.serie?.name, 40) || 'set', d.cardCount?.official || null]);
    await sleep(150);
  }
  return out;
}

async function lorcana() {
  const raw = await get('https://api.lorcast.com/v0/sets');
  const sets = Array.isArray(raw) ? raw : raw.results || [];
  return sets.filter((s) => /^\d+$/.test(String(s.code)) && keep(String(s.released_at || '').slice(0, 10)))
    .map((s) => [clean(s.name), `S${s.code}`, String(s.released_at).slice(0, 10), 'set', null]);
}

const games = {};
for (const [g, f] of Object.entries({ magic, yugioh, pokemon, lorcana })) {
  try {
    games[g] = (await f()).sort((a, b) => (a[2] < b[2] ? -1 : a[2] > b[2] ? 1 : 0));
    const next = games[g].filter((r) => r[2] > today).length;
    console.log(`${g} : ${games[g].length} séries (${next} à venir)`);
  } catch (e) {
    console.error(`${g} : ${e.message}`);
    // on garde l'ancien relevé de ce jeu plutôt que de le vider
    try { games[g] = JSON.parse(fs.readFileSync(OUT, 'utf8')).games?.[g] || []; } catch { games[g] = []; }
  }
}
games.onepiece = [];
fs.writeFileSync(OUT, JSON.stringify({ date: today, games }));
console.log(`→ ${path.relative(process.cwd(), OUT)}`);
