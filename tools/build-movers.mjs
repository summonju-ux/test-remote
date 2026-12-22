// Tendances du marché : plus fortes hausses et baisses de cote Cardmarket sur 7 et 30 jours, par jeu.
//   NODE_USE_ENV_PROXY=1 node build-movers.mjs [pokemon|magic|yugioh|onepiece|lorcana|riftbound …]   (sans argument : les 6 jeux)
//   npm run movers   (`npm run prices` l'enchaîne après l'historique)
// Sorties : ../data/movers-<jeu>.json (< 60 Ko) et ../data/fx.json (taux de change BCE, facultatif).
//
// ── Calcul ───────────────────────────────────────────────────────────────────────────────────────────
//   Cote actuelle  = prix tendance du price guide du jour (version normale, ou reverse holo / foil).
//   Référence J−P  = cote réelle de l'archive data/history (tools/build-history.mjs) au plus tard à J−P,
//                    si l'archive suivait déjà la série à cette date ; sinon la moyenne des ventes publiée par
//                    Cardmarket sur la période (avg7 pour 7 j, avg30 pour 30 j). Tant que l'archive est jeune
//                    (relevés depuis le 18/12/2026), c'est donc surtout « tendance vs moyenne 7 / 30 j ».
//   Scellés        = Cardmarket ne publie pas de moyennes 7 / 30 j : référence tirée de l'archive seule ; si elle
//                    ne remonte pas jusqu'à J−P, on compare au plus ancien relevé réel (date notée « from »).
// ── Filtres anti-bruit ───────────────────────────────────────────────────────────────────────────────
//   cote actuelle et référence ≥ 2 € ; variation entre 5 % et +200 % / −75 % ; écart ≥ 0,50 € ;
//   cartes : ventes sur 1, 7 et 30 jours (avg1, avg7, avg30 publiés) ; la moyenne d'1 jour (7 j) ou de 7 jours
//   (30 j) doit varier dans le même sens que la tendance, d'au moins la moitié (variation confirmée par les
//   ventes, pas une tendance en retard ou une vente isolée) et rester à moins de 50 % de la tendance ; la tendance
//   ne doit pas s'écarter de plus de ×4 du prix de vente moyen (cote isolée, annonce farfelue).
// ── Format ───────────────────────────────────────────────────────────────────────────────────────────
//   { v: 1, game, date (price guide), since (1er relevé réel de l'archive), built,
//     cards:  { "7": { up: [e…], down: [e…] }, "30": {…} },   (absent pour Yu-Gi-Oh! : cartes non reliées)
//     sealed: { "7": {…}, "30": {…} } }
//   e = { id, n (nom), s (extension / catégorie), no (numéro), im (image, facultatif), f (version : reverse|foil),
//         p (cote actuelle), r (référence), v (variation en %), src ("h" archive | "g" moyenne du price guide),
//         from (date de la référence, si l'archive ne remonte pas jusqu'à J−P) }
//   id : id de la carte dans l'appli (pokemontcg.io, Scryfall, base locale) ; scellés : idProduct.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getGuide, guideDate, CM_GAME } from './cm-guide.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data');
const HIST = process.env.CARDSCAN_HISTORY_DIR || path.join(DATA, 'history');
const UA = { 'User-Agent': 'CardScanIndexer/1.0', Accept: 'application/json' };
const TOP = 30;
const MAX_BYTES = 60 * 1024;
const PERIODS = [7, 30];
const ALT = { pokemon: ['holo', 'reverse'], magic: ['foil', 'foil'], onepiece: ['foil', 'foil'], lorcana: ['foil', 'foil'], riftbound: ['foil', 'foil'] };
const RULES = { min: 2, minPct: 5, maxUp: 200, maxDown: -75, minAbs: 0.5, maxVsAvg: 4, maxGap: 0.5 };

const args = process.argv.slice(2);
const games = args.length ? args : Object.keys(CM_GAME);
for (const g of games) if (!CM_GAME[g]) { console.error(`Usage : node build-movers.mjs [${Object.keys(CM_GAME).join('|')} …]`); process.exit(1); }

const readIf = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const pos = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v < 1e7 ? v : 0);
const minusDays = (d, k) => new Date(Date.parse(`${d}T00:00:00Z`) - k * 864e5).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round1 = (x) => Math.round(x * 10) / 10;
const round2 = (x) => Math.round(x * 100) / 100;

/** Price guide du jour ; en cas d'échec réseau, la copie locale de la veille (déjà publiée) suffit pour ce calcul. */
async function guideOf(game) {
  try { return await getGuide(CM_GAME[game]); } catch (e) {
    const cached = readIf(path.join(DATA, `.cache-guide-${CM_GAME[game]}.json`));
    if (cached?.priceGuides) { console.warn(`  ! ${game} : ${e.message}, copie locale du ${guideDate(cached)}`); return cached; }
    throw e;
  }
}

/* ---------------- Archive data/history : cote réelle d'une série à une date ---------------- */

/** Map(série -> [[date, centimes]…]) des relevés réels (pas les estimations), pour les séries voulues. */
function loadHistory(game, wanted) {
  const idx = readIf(path.join(HIST, 'index.json'));
  const conf = idx?.games?.[game];
  const out = new Map();
  if (!conf) return { out, since: '' };
  for (const y of conf.years || []) {
    const dir = path.join(HIST, game, String(y));
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const json = readIf(path.join(dir, f));
      if (!Array.isArray(json?.ids) || !Array.isArray(json.days)) continue;
      const cols = [];
      json.ids.forEach((id, c) => { if (wanted.has(id)) cols.push(c); });
      if (!cols.length) continue;
      const colSet = new Set(cols);
      const state = new Map();
      for (const [date, payload, flag] of json.days) {
        let i = -1;
        if (payload) {
          for (const tok of payload.split(',')) {
            const k = tok.indexOf(':');
            i += k >= 0 ? parseInt(tok.slice(0, k), 36) : 1;
            if (!colSet.has(i)) continue;
            const v = k >= 0 ? tok.slice(k + 1) : tok;
            if (v === '-') state.set(i, 0);
            else if (v[0] !== '~') state.set(i, parseInt(v, 36));
          }
        }
        if (flag === 1) continue; // ligne d'estimations seulement
        for (const c of cols) {
          const v = state.get(c) || 0;
          if (!v) continue;
          const id = json.ids[c];
          if (!out.has(id)) out.set(id, []);
          out.get(id).push([date, v]);
        }
      }
    }
  }
  for (const pts of out.values()) pts.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return { out, since: conf.since || '' };
}

/** Référence d'archive à `target` : dernier relevé réel au plus tard ce jour-là ; sinon (fallbackFirst) le plus ancien. */
function histRef(pts, target, today, fallbackFirst) {
  if (!pts?.length) return null;
  let best = null;
  for (const p of pts) { if (p[0] <= target) best = p; else break; }
  if (best) return { r: best[1] / 100, d: best[0], exact: true };
  if (!fallbackFirst) return null;
  const first = pts[0];
  return first[0] < today ? { r: first[1] / 100, d: first[0], exact: false } : null;
}

/* ---------------- Sélection ---------------- */

function variation(p, r) {
  if (!(p >= RULES.min) || !(r >= RULES.min)) return null;
  const v = ((p - r) / r) * 100;
  if (Math.abs(v) < RULES.minPct || v > RULES.maxUp || v < RULES.maxDown || Math.abs(p - r) < RULES.minAbs) return null;
  return v;
}

function topLists(rows) {
  const up = rows.filter((x) => x.v > 0).sort((a, b) => b.v - a.v || b.p - a.p);
  const down = rows.filter((x) => x.v < 0).sort((a, b) => a.v - b.v || b.p - a.p);
  return { up, down };
}

/** Candidats « cartes » d'un jeu : [{ key (série), idProduct, alt, p, refs: {7: {r, src, from}, 30: …} }] */
function cardCandidates(game, guide, cardIds, sealedIds, hist, date) {
  const alt = ALT[game];
  const out = [];
  for (const g of guide.priceGuides) {
    const id = g?.idProduct;
    if (!Number.isInteger(id) || sealedIds.has(id)) continue;
    if (cardIds ? !cardIds.has(id) : g.idCategory !== 1) continue; // Magic : toutes les cartes à l'unité
    for (const [suffix, finish] of [['', ''], [`-${alt[0]}`, alt[1]]]) {
      if (finish && cardIds?.altOk && !cardIds.altOk(id)) continue;
      const p = pos(g[`trend${suffix}`]);
      const a1 = pos(g[`avg1${suffix}`]), a7 = pos(g[`avg7${suffix}`]), a30 = pos(g[`avg30${suffix}`]), avg = pos(g[`avg${suffix}`]);
      if (!p || !a1 || !a7 || !a30) continue; // pas de ventes sur l'une des périodes : cote peu fiable
      if (avg && (p > RULES.maxVsAvg * avg || p * RULES.maxVsAvg < avg)) continue;
      const key = finish ? -id : id;
      const refs = {};
      for (const P of PERIODS) {
        const h = histRef(hist.get(key), minusDays(date, P), date, false);
        const r = h ? h.r : P === 7 ? a7 : a30;
        const v = variation(p, r);
        if (v === null) continue;
        // la variation doit se voir dans les ventes récentes, au moins pour moitié : sinon la tendance traîne
        // (cote d'il y a quelques semaines encore dans son calcul) ou repose sur une vente isolée
        const recent = P === 7 ? a1 : a7;
        const c = ((recent - r) / r) * 100;
        if (Math.sign(c) !== Math.sign(v) || Math.abs(c) < Math.abs(v) / 2) continue;
        if (Math.abs(recent - p) > RULES.maxGap * p) continue; // ventes récentes loin de la tendance : cote instable
        refs[P] = { r, v, src: h ? 'h' : 'g' };
      }
      if (Object.keys(refs).length) out.push({ key, idProduct: id, finish, p, refs });
    }
  }
  return out;
}

function sealedCandidates(sealed, guide, hist, date) {
  const byId = new Map(guide.priceGuides.filter((g) => Number.isInteger(g?.idProduct)).map((g) => [g.idProduct, g]));
  const out = [];
  for (const row of sealed?.products || []) {
    const [id, name, cat] = row;
    const g = byId.get(id);
    const p = pos(g?.trend);
    if (!p) continue;
    const avg = pos(g.avg);
    if (avg && (p > RULES.maxVsAvg * avg || p * RULES.maxVsAvg < avg)) continue;
    const refs = {};
    for (const P of PERIODS) {
      const h = histRef(hist.get(id), minusDays(date, P), date, true);
      if (!h) continue;
      const v = variation(p, h.r);
      if (v === null) continue;
      refs[P] = { r: h.r, v, src: 'h', from: h.exact ? undefined : h.d };
    }
    if (Object.keys(refs).length) out.push({ key: id, idProduct: id, p, refs, n: name, s: sealed.categories?.[cat] || '' });
  }
  return out;
}

/* ---------------- Fiches des cartes (nom, extension, numéro, image) ---------------- */

function pokemonInfo() {
  const cm = read('pokemon-cm.json');
  const base = read('pokemon.json');
  const byId = new Map(base.cards.map(([id, name, set, number, img]) => [id, { name, set: base.sets[set], number, img }]));
  const map = new Map(); // idProduct -> { id, … }
  for (const [setId, nums] of Object.entries(cm.sets)) {
    for (const [num, idProduct] of Object.entries(nums)) {
      if (map.has(idProduct)) continue;
      const id = `${setId}-${num}`;
      const c = byId.get(id);
      if (!c) continue;
      const image = c.img === 1 ? `https://images.scrydex.com/pokemon/${id}/small`
        : typeof c.img === 'string' && /^https:\/\//.test(c.img) ? c.img
          : `https://images.pokemontcg.io/${setId}/${encodeURIComponent(num)}.png`;
      map.set(idProduct, { id, n: c.name, s: c.set, no: String(c.number), im: image });
    }
  }
  const reverse = new Set(cm.reverse || []);
  const ids = new Set(map.keys());
  ids.altOk = (id) => reverse.has(id);
  return { ids, get: async (list) => list.map((x) => map.get(x.idProduct) || null) };
}

function localInfo(game) {
  const base = read(`${game}.json`);
  const map = new Map();
  for (const [id, name, set, number, idProduct] of base.cards) {
    if (idProduct && !map.has(idProduct)) map.set(idProduct, { id, n: name, s: base.sets[set], no: String(number) });
  }
  return { ids: new Set(map.keys()), get: async (list) => list.map((x) => map.get(x.idProduct) || null) };
}

/** Magic : idProduct Cardmarket -> carte Scryfall (GET /cards/cardmarket/:id), mise en cache d'un jour à l'autre. */
function magicInfo() {
  const cacheFile = path.join(DATA, '.cache-scryfall-cm.json');
  const cache = readIf(cacheFile) || {};
  return {
    ids: null,
    async get(list) {
      const out = [];
      let calls = 0;
      for (const x of list) {
        const k = String(x.idProduct);
        if (!(k in cache)) {
          calls++;
          await sleep(110); // Scryfall : 10 requêtes/s au plus
          try {
            const res = await fetch(`https://api.scryfall.com/cards/cardmarket/${x.idProduct}`, { headers: UA });
            if (res.status === 404) cache[k] = null;
            else if (res.ok) {
              const c = await res.json();
              const face = c.image_uris ? c : c.card_faces?.[0] || {};
              const im = face.image_uris?.small || '';
              cache[k] = c.digital ? null : { id: c.id, n: c.name, s: c.set_name, no: String(c.collector_number || ''), im };
            } else { out.push(null); continue; }
          } catch { out.push(null); continue; }
        }
        out.push(cache[k] || null);
      }
      try { fs.writeFileSync(cacheFile, JSON.stringify(cache)); } catch { /* cache facultatif */ }
      if (calls) console.log(`  magic : ${calls} carte(s) demandée(s) à Scryfall`);
      return out;
    },
  };
}

/* ---------------- Un jeu ---------------- */

const entry = (info, x, P, extra = {}) => {
  const ref = x.refs[P];
  const e = { ...info, ...extra, p: round2(x.p), r: round2(ref.r), v: round1(ref.v), src: ref.src };
  if (x.finish) e.f = x.finish;
  if (ref.from) e.from = ref.from;
  if (!e.im) delete e.im;
  return e;
};

async function build(game) {
  const guide = await guideOf(game);
  const date = guideDate(guide);
  if (!date) throw new Error(`${game} : date du price guide illisible`);
  const sealed = readIf(path.join(DATA, `sealed-${game}.json`));
  const sealedIds = new Set((sealed?.products || []).map((r) => r[0]));
  const info = game === 'pokemon' ? pokemonInfo() : game === 'magic' ? magicInfo() : game === 'yugioh' ? null : localInfo(game);

  // séries de l'archive utiles : scellés + cartes suivies (Magic : toutes celles de l'archive)
  const wanted = new Set(sealedIds);
  if (info) {
    for (const g of guide.priceGuides) {
      const id = g?.idProduct;
      if (!Number.isInteger(id) || sealedIds.has(id)) continue;
      if (info.ids ? info.ids.has(id) : g.idCategory === 1) { wanted.add(id); wanted.add(-id); }
    }
  }
  const { out: hist, since } = loadHistory(game, wanted);

  const res = { v: 1, game, date, since, built: new Date().toISOString().slice(0, 10) };
  if (info) {
    const cands = cardCandidates(game, guide, info.ids, sealedIds, hist, date);
    res.cards = {};
    for (const P of PERIODS) {
      const { up, down } = topLists(cands.filter((x) => x.refs[P]).map((x) => ({ ...x, v: x.refs[P].v })));
      res.cards[P] = {};
      for (const [dir, list] of [['up', up], ['down', down]]) {
        // marge : certaines cartes Magic n'ont pas de fiche Scryfall (produits Cardmarket hors Scryfall)
        const pool = list.slice(0, TOP + 15);
        const infos = await info.get(pool);
        res.cards[P][dir] = pool.map((x, i) => (infos[i] ? entry(infos[i], x, P) : null)).filter(Boolean).slice(0, TOP);
      }
    }
  }
  const sc = sealedCandidates(sealed, guide, hist, date);
  res.sealed = {};
  for (const P of PERIODS) {
    const { up, down } = topLists(sc.filter((x) => x.refs[P]).map((x) => ({ ...x, v: x.refs[P].v })));
    res.sealed[P] = {};
    for (const [dir, list] of [['up', up], ['down', down]]) {
      res.sealed[P][dir] = list.slice(0, TOP).map((x) => entry({ id: x.idProduct, n: x.n, s: x.s }, x, P));
    }
  }
  let text = JSON.stringify(res);
  // garde-fou de taille : raccourcit les listes plutôt que de dépasser 60 Ko
  for (let n = TOP - 5; text.length > MAX_BYTES && n >= 10; n -= 5) {
    for (const k of ['cards', 'sealed']) for (const P of PERIODS) for (const d of ['up', 'down']) if (res[k]?.[P]?.[d]) res[k][P][d] = res[k][P][d].slice(0, n);
    text = JSON.stringify(res);
  }
  fs.writeFileSync(path.join(DATA, `movers-${game}.json`), text);
  const count = (k) => (res[k] ? PERIODS.map((P) => `${P} j ${res[k][P].up.length}↑ ${res[k][P].down.length}↓`).join(', ') : '—');
  console.log(`${game} : price guide du ${date}, cartes ${count('cards')} ; scellés ${count('sealed')} ; ${(text.length / 1024).toFixed(1)} Ko`);
}

/* ---------------- Taux de change BCE (USD -> EUR) pour les prix TCGplayer affichés en option ---------------- */
// Taux de référence de la Banque centrale européenne, publics et réutilisables en citant la source.
// En cas d'échec, l'ancien fichier est gardé (l'appli n'affiche plus de conversion au-delà de 10 jours) ;
// s'il n'existe pas, un fichier sans taux est écrit.
async function buildFx() {
  try {
    const res = await fetch('https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml', { headers: { 'User-Agent': UA['User-Agent'] } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const xml = await res.text();
    const date = /time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
    const usd = Number(/currency=['"]USD['"]\s+rate=['"]([\d.]+)['"]/.exec(xml)?.[1]);
    if (!date || !(usd > 0.5 && usd < 3)) throw new Error('taux illisible');
    fs.writeFileSync(path.join(DATA, 'fx.json'), JSON.stringify({ date, usdPerEur: usd, source: 'Banque centrale européenne (taux de référence)' }));
    console.log(`Taux BCE du ${date} : 1 € = ${usd} $`);
  } catch (e) {
    console.warn(`! Taux de change BCE non mis à jour : ${e.message}`);
    // fichier toujours présent (l'appli le lit sans erreur 404) : sans taux, elle affiche les dollars seuls
    const f = path.join(DATA, 'fx.json');
    if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ date: null, usdPerEur: null, source: 'Banque centrale européenne (taux de référence)' }));
  }
}

let failed = 0;
for (const g of games) {
  try { await build(g); } catch (e) { failed++; console.error(`! ${g} : ${e.message}`); }
}
if (!args.length) await buildFx();
// pas d'échec de la chaîne `npm run prices` (les prix du jour doivent être publiés) : avertissement seulement
if (failed) console.warn(`::warning::Tendances non mises à jour pour ${failed} jeu(x) : voir ci-dessus.`);
