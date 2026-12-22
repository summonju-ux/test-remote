// Historique des prix Cardmarket : ajoute chaque jour la cote « tendance » du price guide à une archive
// compacte, pour tracer le cours d'une carte sur 7 j, 30 j, 6 mois, 1 an… (Cardmarket ne publie pas le passé :
// l'archive se construit jour après jour à partir de sa mise en place, le 20/12/2026).
//   NODE_USE_ENV_PROXY=1 node build-history.mjs [jeu…] [--import <dossier>…] [--no-today]
//   npm run history          (les 5 jeux ; `npm run prices` l'enchaîne après les prix du jour)
//   --import <dossier> : relevés anciens à verser dans l'archive (copies de data/<jeu>-prices.json et
//                        data/sealed-<jeu>.json d'un commit passé, par ex. `git show <commit>:data/…`).
//                        Un relevé ne couvre que ses produits : les autres séries n'ont pas de point ce jour-là.
//   --no-today         : n'ajoute pas le price guide du jour (avec --import seulement).
//
// ── Contenu ──────────────────────────────────────────────────────────────────────────────────────────
//   Pokémon       cartes reliées (data/pokemon-cm.json) + leur reverse holo (« trend-holo ») + produits scellés
//   One Piece,    cartes de la base (5e colonne de data/<jeu>.json) + version foil (« trend-foil ») + scellés
//   Lorcana
//   Magic         cartes à l'unité (catégorie « Magic Single ») dont la cote normale ou foil atteint 5 €
//                 (une série suivie le reste) + produits scellés ; ids = cardmarket_id de Scryfall
//   Yu-Gi-Oh!     produits scellés seulement (YGOPRODeck ne donne pas l'idProduct Cardmarket des cartes)
//
// ── Format ───────────────────────────────────────────────────────────────────────────────────────────
// data/history/index.json : { v: 1, updated: 'AAAA-MM-JJ', games: { <jeu>: { shards, years: [2026…], first, since } } }
//   first = plus ancien point (estimations comprises), since = plus ancien relevé réel.
// data/history/<jeu>/<année>/<idProduct % shards>.json : une « tranche » de produits pour une année civile
//   { "v": 1, "ids": [série…], "days": [[ "AAAA-MM-JJ", "<valeurs>" (, 1) ], …] }
//   série   : idProduct (cote normale) ou −idProduct (reverse holo Pokémon / foil) ; ajoutées au fil de l'eau
//             (une série garde sa place : les lignes passées ne changent pas, git ne stocke que l'ajout).
//   ligne   : un relevé, dans l'ordre des dates ; 3e élément 1 = ligne d'estimations seulement.
//   valeurs : changements depuis la ligne précédente, séparés par des virgules ; chaque élément est
//             [écart en base 36 « : »]valeur — écart = rang dans ids depuis l'élément précédent (omis s'il
//             vaut 1 ; le premier part de −1) ; valeur = centimes en base 36, « - » = pas de cote,
//             « ~centimes » = point estimé (ne se reporte pas).
//   Lecture : la cote d'une série se reporte de ligne en ligne tant qu'elle ne change pas (sauf sur une ligne
//             d'estimations). Chaque fichier annuel se lit seul (sa 1re ligne repart de zéro).
//   Tolérance : un écart d'au plus 1 centime ou de moins de 2 % par rapport à la dernière valeur notée n'est
//             pas noté : la courbe reste à moins de 2 % de la cote réelle et l'archive grossit 2 fois moins vite.
//   Estimations : à la 1re apparition d'une série, les moyennes de ventes du price guide (avg30, avg7, avg1)
//             sont notées comme points estimés à J−30, J−7 et J−1, sauf si l'archive a déjà un point à ces dates.
// ── Taille (mesurée sur le relevé du 19 → 20/12/2026) ─────────────────────────────────────────────────
//   Pokémon : ~6 000 changements/jour (37 000 séries), ~31 Ko de lignes/jour → ~30 Ko/jour dans le dépôt git
//   après compression (≈ 11 Mo/an) ; un fichier annuel ≈ 90 Ko en fin d'année, ≈ 45 Ko transférés (gzip).
//   One Piece ≈ 3 Mo/an, Lorcana ≈ 1,5 Mo/an, Yu-Gi-Oh! (scellés) < 0,5 Mo/an. Magic (31 000 séries ≥ 5 €) :
//   à mesurer sur les premiers jours (estimé 8 à 12 Mo/an) ; leviers : seuil `min`, tolérance, `shards`.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getGuide, guideDate, CM_GAME } from './cm-guide.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data');
const HIST = process.env.CARDSCAN_HISTORY_DIR || path.join(DATA, 'history'); // variable : essais hors du dépôt
const INDEX = path.join(HIST, 'index.json');

/** shards : fichiers par année (fixé à la création, relu ensuite dans index.json). min : seuil Magic (€). */
const GAMES = {
  pokemon: { shards: 128 },
  magic: { shards: 128, min: 5 },
  yugioh: { shards: 8 },
  onepiece: { shards: 32 },
  lorcana: { shards: 16 },
  riftbound: { shards: 8 },
};
const ALT_KEY = { pokemon: 'holo', magic: 'foil', yugioh: 'foil', onepiece: 'foil', lorcana: 'foil', riftbound: 'foil' };

const args = process.argv.slice(2);
const imports = [];
const games = [];
let today = true;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--import' && args[i + 1]) imports.push(args[++i]);
  else if (args[i] === '--no-today') today = false;
  else if (GAMES[args[i]]) games.push(args[i]);
  else { console.error(`Usage : node build-history.mjs [${Object.keys(GAMES).join('|')} …] [--import <dossier>…] [--no-today]`); process.exit(1); }
}
if (!games.length) games.push(...Object.keys(GAMES));
if (!today && !imports.length) { console.error('--no-today sans --import : rien à faire'); process.exit(1); }

const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const readIf = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const cents = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e7 ? Math.round(v * 100) : 0);
const isoDay = (s) => (/^\d{4}-\d{2}-\d{2}/.test(String(s || '')) ? String(s).slice(0, 10) : '');
const minusDays = (d, k) => new Date(Date.parse(`${d}T00:00:00Z`) - k * 864e5).toISOString().slice(0, 10);
const within = (prev, cur) => Math.abs(cur - prev) <= 1 || Math.abs(cur - prev) < 0.02 * prev;

/* ---------------- Fichier d'une tranche pour une année ---------------- */

function decode(json) {
  const ids = Array.isArray(json?.ids) ? json.ids.slice() : [];
  const rows = [];
  let cur = new Array(ids.length).fill(0);
  for (const [date, payload, flag] of json?.days || []) {
    const state = cur.slice();
    const est = new Map();
    let i = -1;
    if (payload) {
      for (const tok of payload.split(',')) {
        const k = tok.indexOf(':');
        i += k >= 0 ? parseInt(tok.slice(0, k), 36) : 1;
        const v = k >= 0 ? tok.slice(k + 1) : tok;
        if (v === '-') state[i] = 0;
        else if (v[0] === '~') est.set(i, parseInt(v.slice(1), 36));
        else state[i] = parseInt(v, 36);
      }
    }
    rows.push({ date, estOnly: flag === 1, state, est });
    cur = state;
  }
  return { ids, col: new Map(ids.map((id, i) => [id, i])), rows };
}

function encode(f) {
  const lines = [];
  let prev = [];
  for (const r of f.rows) {
    const toks = [];
    let last = -1;
    const push = (i, v) => { const g = i - last; last = i; toks.push(g === 1 ? v : `${g.toString(36)}:${v}`); };
    for (let i = 0; i < f.ids.length; i++) {
      const s = r.state[i] || 0;
      if (s !== (prev[i] || 0)) push(i, s ? s.toString(36) : '-');
      if (r.est.has(i)) push(i, `~${r.est.get(i).toString(36)}`);
    }
    lines.push(JSON.stringify(r.estOnly ? [r.date, toks.join(','), 1] : [r.date, toks.join(',')]));
    prev = r.state;
  }
  return `{"v":1,"ids":${JSON.stringify(f.ids)},"days":[\n${lines.join(',\n')}\n]}\n`;
}

function colOf(f, id) {
  let c = f.col.get(id);
  if (c === undefined) { c = f.ids.length; f.ids.push(id); f.col.set(id, c); }
  return c;
}
/** Ligne d'une date (créée à sa place en reprenant la cote reportée de la ligne précédente). */
function rowOf(f, date, estOnly) {
  let i = f.rows.findIndex((r) => r.date >= date);
  if (i >= 0 && f.rows[i].date === date) {
    if (!estOnly) f.rows[i].estOnly = false;
    return f.rows[i];
  }
  if (i < 0) i = f.rows.length;
  const row = { date, estOnly, state: i ? f.rows[i - 1].state.slice() : [], est: new Map() };
  f.rows.splice(i, 0, row);
  return row;
}

/* ---------------- Relevés ---------------- */

/** Price guide du jour : { date, values: Map(série → centimes), est: Map(série → [avg30, avg7, avg1]) }. */
function fromGuide(game, guide, sealedIds) {
  const alt = ALT_KEY[game];
  const values = new Map(), est = new Map();
  let want = new Set(), wantAlt = new Set(); // Magic : toutes les cartes à l'unité (seuil appliqué plus loin)
  if (game === 'pokemon') {
    const cm = read('pokemon-cm.json');
    want = new Set(Object.values(cm.sets).flatMap((m) => Object.values(m)));
    wantAlt = new Set(cm.reverse);
  } else if (game === 'onepiece' || game === 'lorcana' || game === 'riftbound') {
    want = new Set(read(`${game}.json`).cards.map((c) => c[4]).filter(Boolean));
    wantAlt = want;
  }
  const single = (p) => game === 'magic' && p.idCategory === 1;
  for (const p of guide.priceGuides) {
    const id = p?.idProduct;
    if (!Number.isInteger(id) || id <= 0) continue;
    const isSealed = sealedIds.has(id);
    if (want.has(id) || isSealed || single(p)) {
      values.set(id, cents(p.trend));
      est.set(id, [p.avg30, p.avg7, p.avg1].map(cents));
    }
    if (!isSealed && (wantAlt.has(id) || single(p))) {
      const v = cents(p[`trend-${alt}`]);
      if (v || wantAlt.has(id)) {
        values.set(-id, v);
        est.set(-id, [p[`avg30-${alt}`], p[`avg7-${alt}`], p[`avg1-${alt}`]].map(cents));
      }
    }
  }
  return { date: guideDate(guide), values, est };
}

/** Relevés anciens d'un dossier (copies de <jeu>-prices.json / sealed-<jeu>.json) : into = Map(date → Map(série → centimes)). */
function fromDir(game, dir, into) {
  const add = (date, id, v) => { if (!date) return; if (!into.has(date)) into.set(date, new Map()); into.get(date).set(id, v); };
  const pr = readIf(path.join(dir, `${game}-prices.json`));
  if (pr?.prices) {
    const d = isoDay(pr.date);
    for (const [k, row] of Object.entries(pr.prices)) {
      const id = Number(k);
      if (!Number.isInteger(id) || !Array.isArray(row)) continue;
      add(d, id, cents(row[2]));
      if (cents(row[6])) add(d, -id, cents(row[6])); // Pokémon : tendance reverse holo ; One Piece / Lorcana : foil
    }
  }
  const se = readIf(path.join(dir, `sealed-${game}.json`));
  if (Array.isArray(se?.products)) {
    const d = isoDay(se.date);
    for (const row of se.products) add(d, row[0], cents(row[3]));
  }
}

/* ---------------- Mise à jour de l'archive d'un jeu ---------------- */

async function run(game, idx) {
  const conf = (idx.games[game] ||= { shards: GAMES[game].shards, years: [] });
  const N = conf.shards;
  const sealedIds = new Set((readIf(path.join(DATA, `sealed-${game}.json`))?.products || []).map((r) => r[0]));

  const snaps = new Map(); // relevés importés : date -> Map(série -> centimes)
  for (const dir of imports) fromDir(game, dir, snaps);
  let todaySnap = null;
  if (today) {
    todaySnap = fromGuide(game, await getGuide(CM_GAME[game]), sealedIds);
    if (!todaySnap.date) throw new Error(`${game} : date du price guide illisible`);
    snaps.delete(todaySnap.date); // le price guide du jour l'emporte sur un relevé importé de même date
  }
  const dates = [...snaps.keys()].sort();
  const years = new Set(conf.years);
  for (const d of dates) years.add(Number(d.slice(0, 4)));
  if (todaySnap) { years.add(Number(todaySnap.date.slice(0, 4))); years.add(Number(minusDays(todaySnap.date, 30).slice(0, 4))); }
  const yearList = [...years].sort((a, b) => a - b);

  const byShard = Array.from({ length: N }, () => new Set());
  for (const s of snaps.values()) for (const id of s.keys()) byShard[Math.abs(id) % N].add(id);
  if (todaySnap) for (const id of todaySnap.values.keys()) byShard[Math.abs(id) % N].add(id);
  const minC = (GAMES[game].min || 0) * 100;

  let changed = 0, bytes = 0, added = 0, maxFile = 0, estPts = 0, first = null, since = null;
  for (let s = 0; s < N; s++) {
    const files = new Map(); // année -> fichier
    const fileOf = (y) => {
      if (!files.has(y)) {
        const p = path.join(HIST, game, String(y), `${s}.json`);
        const text = fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null;
        files.set(y, { ...(text ? decode(JSON.parse(text)) : { ids: [], col: new Map(), rows: [] }), path: p, text });
      }
      return files.get(y);
    };
    for (const y of yearList) fileOf(y);
    const known = new Set([...files.values()].flatMap((f) => f.ids));
    const series = [...byShard[s]].filter((id) => {
      if (known.has(id) || !minC || sealedIds.has(Math.abs(id))) return true;
      // Magic, cartes à l'unité : suivies à partir de 5 € (cote du jour ou d'un relevé importé)
      if (todaySnap && (todaySnap.values.get(id) || 0) >= minC) return true;
      return [...snaps.values()].some((m) => (m.get(id) || 0) >= minC);
    }).sort((a, b) => Math.abs(a) - Math.abs(b) || b - a);
    for (const id of known) if (!byShard[s].has(id)) series.push(id); // disparue du price guide : « - »

    /** Cote reportée d'une série juste avant `date` (années précédentes comprises). */
    const before = (id, date) => {
      for (let y = Number(date.slice(0, 4)); y >= yearList[0]; y--) {
        const f = files.get(y);
        if (!f) continue;
        const c = f.col.get(id);
        for (let i = f.rows.length - 1; i >= 0; i--) {
          if (f.rows[i].date < date) return c === undefined ? 0 : (f.rows[i].state[c] || 0);
        }
      }
      return 0;
    };
    const applyDay = (date, values) => {
      const f = fileOf(Number(date.slice(0, 4)));
      const row = rowOf(f, date, false);
      for (const id of series) {
        let v = values.get(id) || 0;
        if (!v && !f.col.has(id)) continue;
        const p = before(id, date);
        if (v && p && within(p, v)) v = p;
        row.state[colOf(f, id)] = v;
      }
    };
    for (const d of dates) applyDay(d, snaps.get(d));
    if (todaySnap) {
      // estimations : seulement pour une série sans aucun point à ces dates (décidé avant d'ajouter le jour)
      const firstPoint = new Map();
      const seen = (id, d) => { if (!firstPoint.has(id) || d < firstPoint.get(id)) firstPoint.set(id, d); };
      for (const f of files.values()) {
        for (const r of f.rows) {
          for (const c of r.est.keys()) seen(f.ids[c], r.date);
          if (!r.estOnly) r.state.forEach((v, c) => { if (v) seen(f.ids[c], r.date); });
        }
      }
      applyDay(todaySnap.date, todaySnap.values);
      for (const id of series) {
        const e = todaySnap.est.get(id);
        if (!e || !todaySnap.values.get(id)) continue;
        [30, 7, 1].forEach((k, j) => {
          const x = minusDays(todaySnap.date, k);
          if (!e[j] || (firstPoint.has(id) && firstPoint.get(id) <= x)) return;
          const f = fileOf(Number(x.slice(0, 4)));
          rowOf(f, x, true).est.set(colOf(f, id), e[j]);
        });
      }
    }
    for (const f of files.values()) {
      if (!f.rows.length) continue;
      for (const r of f.rows) {
        if (!first || r.date < first) first = r.date;
        if (!r.estOnly && r.state.some(Boolean) && (!since || r.date < since)) since = r.date;
        estPts += r.est.size;
      }
      const out = encode(f);
      bytes += out.length;
      maxFile = Math.max(maxFile, out.length);
      if (out !== f.text) {
        fs.mkdirSync(path.dirname(f.path), { recursive: true });
        fs.writeFileSync(f.path, out);
        changed++;
        added += out.length - (f.text?.length || 0);
      }
    }
  }
  conf.years = yearList.filter((y) => fs.existsSync(path.join(HIST, game, String(y))));
  if (first) conf.first = first;
  if (since) conf.since = since;
  console.log(`${game} : ${changed} fichier(s) écrit(s) (${added >= 0 ? '+' : ''}${(added / 1024).toFixed(1)} Ko), archive ${(bytes / 1024).toFixed(0)} Ko`
    + ` (${conf.years.join(', ')} × ${N} tranches, plus gros fichier ${(maxFile / 1024).toFixed(1)} Ko), ${estPts} points estimés,`
    + ` relevés depuis le ${conf.since || '—'}${todaySnap ? `, price guide du ${todaySnap.date}` : ''}`);
  return todaySnap?.date;
}

const idx = readIf(INDEX) || { v: 1, games: {} };
let last = idx.updated || '';
for (const g of games) {
  const d = await run(g, idx);
  if (d && d > last) last = d;
}
if (last) idx.updated = last;
fs.mkdirSync(HIST, { recursive: true });
fs.writeFileSync(INDEX, `${JSON.stringify(idx)}\n`);
