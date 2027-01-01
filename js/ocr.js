// Lecture du nom imprimé sur la carte (OCR, sur l'appareil) : 2e méthode de reconnaissance, quand l'empreinte
// d'image ne suffit pas (reflets, pochette, doigts, couleurs d'impression). Le nom lu donne la liste des cartes
// de ce nom (toutes éditions) ; l'empreinte d'image, déjà calculée, choisit ensuite la bonne édition.
//
// Moteur : Tesseract (tesseract.js), hébergé avec l'appli dans vendor/tesseract/ et chargé seulement à la
// première lecture (≈ 4 Mo compressés). Rien n'est envoyé : l'image reste sur l'appareil.
import { homography } from './detect.js';
import { buildIndex, findName, minSim } from './names.js';
import { cardNames, rankIndices, baseSize, loadBase } from './recognizer.js';

const VENDOR = new URL('../vendor/tesseract/', import.meta.url).href;
const LANGS = 'eng';

/* ---------- Moteur (chargé à la demande, gardé ensuite) ---------- */

let engine = null; // Promise<worker tesseract>
let engineState = 'idle'; // idle | loading | ready | error
let engineError = '';

// SIMD WebAssembly (presque tous les téléphones depuis 2021) : moteur plus rapide ; sinon variante simple
const SIMD_TEST = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);
const hasSimd = () => { try { return WebAssembly.validate(SIMD_TEST); } catch { return false; } };

/** État du moteur de lecture : 'idle' (pas encore chargé), 'loading', 'ready' ou 'error'. */
export const ocrState = () => engineState;
export const ocrError = () => engineError;

function getEngine() {
  if (!engine) {
    engineState = 'loading';
    engine = (async () => {
      if (typeof WebAssembly !== 'object' || typeof Worker !== 'function') throw new Error('Ce navigateur ne sait pas lire le nom des cartes (WebAssembly indisponible).');
      const mod = await import('../vendor/tesseract/tesseract.esm.min.js');
      const T = mod.default || mod;
      const w = await T.createWorker(LANGS, T.OEM?.LSTM_ONLY ?? 1, {
        workerPath: `${VENDOR}ocr-worker.js`,
        corePath: `${VENDOR}${hasSimd() ? 'tesseract-core-simd-lstm.js' : 'tesseract-core-lstm.js'}`,
        langPath: `${VENDOR}lang`,
        workerBlobURL: false, // worker servi par le site (CSP worker-src 'self', pas de blob:)
        cacheMethod: 'none', // le cache HTTP / service worker garde les fichiers ; rien dans IndexedDB
        gzip: true,
        errorHandler: (e) => console.warn('[lecture du nom]', e),
      });
      await w.setParameters({ preserve_interword_spaces: '1', user_defined_dpi: '300' });
      engineState = 'ready'; engineError = '';
      return w;
    })().catch((e) => {
      engine = null; engineState = 'error';
      engineError = /fetch|network|load|import/i.test(String(e?.message || e)) ? 'Lecture du nom indisponible : le module n\'a pas pu être téléchargé. Réessayez une fois en ligne.'
        : (e?.message || String(e));
      throw new Error(engineError);
    });
  }
  return engine;
}

/** Précharge le moteur en tâche de fond (sans attendre). */
export function warmUp() { getEngine().catch(() => {}); }

/* ---------- Préparation de l'image ---------- */

const VW = 1000, VH = 1397; // carte « virtuelle » redressée (63 × 88 mm)
// Zone du nom selon le jeu, en fraction de la carte (marges larges : le contour trouvé peut être approximatif)
const NAME_ZONE = {
  pokemon: [0.02, 0.0, 0.98, 0.14],
  magic: [0.02, 0.01, 0.98, 0.125],
  yugioh: [0.02, 0.01, 0.98, 0.13],
  onepiece: [0.1, 0.83, 0.9, 0.945],
  lorcana: [0.0, 0.5, 0.8, 0.7],
  riftbound: [0.02, 0.45, 0.92, 0.7], // nom sous l'illustration ; plus haut sur les cartes « showcase »
};

const grab = document.createElement('canvas');
const gctx = grab.getContext('2d', { willReadFrequently: true });
const GRAB_MAX = 1600;

/** Copie la source (vidéo, image, canvas) dans un tampon RGBA, réduite à GRAB_MAX px de côté. */
function snapshot(source, sw, sh, max = GRAB_MAX) {
  const k = Math.min(1, max / Math.max(sw, sh));
  const W = Math.max(1, Math.round(sw * k)), H = Math.max(1, Math.round(sh * k));
  if (grab.width !== W || grab.height !== H) { grab.width = W; grab.height = H; }
  gctx.drawImage(source, 0, 0, W, H);
  return { px: gctx.getImageData(0, 0, W, H).data, W, H, k };
}

/**
 * Traitements avant lecture (le texte des cartes est petit, souvent sur un fond dégradé ou un reflet) :
 * 'gray' : gris, contraste étiré (1 % – 99 %) ;
 * 'dark' : seuil adaptatif, texte plus sombre que son voisinage (lettres noires sur bandeau clair) ;
 * 'light' : seuil adaptatif inversé (lettres blanches sur bandeau sombre) ;
 * 'fine' : seuil adaptatif sur un voisinage plus petit (petites lettres, éclairage inégal).
 * Mesures (photos simulées difficiles) : le seuil adaptatif lit deux fois plus de noms que le gris seul.
 */
const PASSES = [['dark', 30, 12], ['light', 30, 12], ['fine', 15, 10], ['gray']];

/** Applique un traitement à une image grise (Uint8Array w×h) et la pose dans un canvas prêt pour la lecture. */
function prepared(gray, w, h, [kind, r = 0, C = 0]) {
  const n = w * h;
  const out = new Uint8ClampedArray(n);
  if (kind === 'gray') {
    const hist = new Uint32Array(256);
    for (let i = 0; i < n; i++) hist[gray[i]]++;
    let lo = 0, hi = 255, acc = 0;
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc > n * 0.01) { lo = v; break; } }
    acc = 0;
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc > n * 0.01) { hi = v; break; } }
    const span = Math.max(24, hi - lo);
    for (let i = 0; i < n; i++) out[i] = ((gray[i] - lo) * 255) / span;
  } else {
    // moyenne locale par image intégrale
    const W1 = w + 1, I = new Float64Array(W1 * (h + 1));
    for (let y = 0; y < h; y++) {
      let row = 0;
      for (let x = 0; x < w; x++) { row += gray[y * w + x]; I[(y + 1) * W1 + x + 1] = I[y * W1 + x + 1] + row; }
    }
    for (let y = 0; y < h; y++) {
      const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) {
        const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
        const m = (I[y1 * W1 + x1] - I[y0 * W1 + x1] - I[y1 * W1 + x0] + I[y0 * W1 + x0]) / ((x1 - x0) * (y1 - y0));
        const v = gray[y * w + x];
        out[y * w + x] = kind === 'light' ? (v > m + C ? 0 : 255) : (v < m - C ? 0 : 255);
      }
    }
  }
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const cx = c.getContext('2d');
  const img = cx.createImageData(w, h);
  for (let i = 0, o = 0; i < n; i++, o += 4) { img.data[o] = img.data[o + 1] = img.data[o + 2] = out[i]; img.data[o + 3] = 255; }
  cx.putImageData(img, 0, 0);
  return c;
}

/** Zone [x0, y0, x1, y1] (fractions) de la carte de coins `quad` (TL, TR, BR, BL), redressée, en gris. */
function cardZone(snap, quad, [x0, y0, x1, y1], flip = false, scale = 1) {
  const m = homography(quad.map(([x, y]) => [x * snap.k, y * snap.k]), VW, VH);
  const u0 = Math.round(x0 * VW), v0 = Math.round(y0 * VH), w = Math.round((x1 - x0) * VW * scale), h = Math.round((y1 - y0) * VH * scale);
  const { px, W, H } = snap;
  const out = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    // carte à l'envers : on lit le pixel symétrique (rotation de 180°)
    const uu = flip ? VW - (u0 + (i + 0.5) / scale) : u0 + (i + 0.5) / scale, vv = flip ? VH - (v0 + (j + 0.5) / scale) : v0 + (j + 0.5) / scale;
    const z = m[6] * uu + m[7] * vv + 1;
    const x = (m[0] * uu + m[1] * vv + m[2]) / z - 0.5, y = (m[3] * uu + m[4] * vv + m[5]) / z - 0.5;
    const xa = Math.max(0, Math.min(W - 2, Math.floor(x))), ya = Math.max(0, Math.min(H - 2, Math.floor(y)));
    const fx = Math.max(0, Math.min(1, x - xa)), fy = Math.max(0, Math.min(1, y - ya));
    const p = (ya * W + xa) * 4, q = p + W * 4;
    const L = (o) => 0.299 * px[o] + 0.587 * px[o + 1] + 0.114 * px[o + 2];
    out[j * w + i] = (L(p) * (1 - fx) + L(p + 4) * fx) * (1 - fy) + (L(q) * (1 - fx) + L(q + 4) * fx) * fy;
  }
  return { gray: out, w, h };
}

/** Toute la zone (sans contour de carte trouvé), réduite à ~1400 px de côté, éventuellement tournée de 180°. */
function wholeZone(snap, rect, flip = false) {
  const [rx, ry, rw, rh] = rect.map((v) => v * snap.k);
  const s = Math.min(1.6, WHOLE_MAX / Math.max(rw, rh));
  const w = Math.max(1, Math.round(rw * s)), h = Math.max(1, Math.round(rh * s));
  const { px, W, H } = snap;
  const out = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const ii = flip ? w - 1 - i : i, jj = flip ? h - 1 - j : j;
    const x = Math.min(W - 1, Math.max(0, Math.round(rx + (ii + 0.5) / s))), y = Math.min(H - 1, Math.max(0, Math.round(ry + (jj + 0.5) / s)));
    const o = (y * W + x) * 4;
    out[j * w + i] = 0.299 * px[o] + 0.587 * px[o + 1] + 0.114 * px[o + 2];
  }
  return { gray: out, w, h };
}
const WHOLE_MAX = 1400;

/* ---------- Lecture ---------- */

/** Lignes lues dans une image : [{ text, h, conf }] (h : hauteur médiane des mots, conf : confiance 0..100). */
let ocrTurn = Promise.resolve(); // une lecture à la fois : les réglages (lettres permises) ne se mélangent pas
export async function ocrLines(canvas, psm, params = {}) {
  const w = await getEngine();
  const job = ocrTurn.then(async () => {
    await w.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: '', ...params });
    return w.recognize(canvas, {}, { text: true, blocks: true });
  });
  ocrTurn = job.catch(() => {});
  const { data } = await job;
  const lines = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) {
    const words = (l.words || []).filter((x) => x.text && x.text.trim());
    if (!words.length) continue;
    const hs = words.map((x) => x.bbox.y1 - x.bbox.y0).sort((a, c) => a - c);
    lines.push({ text: words.map((x) => x.text).join(' '), h: hs[hs.length >> 1], conf: words.reduce((s, x) => s + x.confidence, 0) / words.length });
  }
  return lines;
}

/**
 * Lectures successives de la zone du nom d'une carte (traitements d'image, puis carte tournée de 180°).
 * source : vidéo, image ou canvas de taille sw×sh ; quad : coins de la carte détectée (coordonnées de la source)
 * ou null ; rect : zone à lire sans contour (cadre de visée, ou toute la photo).
 * Générateur : donne { lines, text, mode, pass, flip, canvas } après chaque lecture ; l'appelant s'arrête dès
 * qu'un nom correspond. maxPasses : nombre de lectures au plus (scan continu : moins, pour rester fluide).
 */
export async function* readName(source, sw, sh, game, { quad = null, rect = null, maxPasses = 8, snap = null } = {}) {
  snap ||= snapshot(source, sw, sh);
  // carte trouvée : la zone du nom seulement ; sinon toute la zone (le nom est cherché parmi tous les mots)
  const plan = quad
    ? [[false, 0], [false, 1], [true, 0], [true, 1], [false, 2], [false, 3], [true, 2], [true, 3]]
    : [[false, 0], [false, 3], [true, 0], [false, 1]];
  const zones = {};
  let done = 0;
  for (const [flip, pi] of plan) {
    if (done++ >= maxPasses) return;
    const z = zones[flip] ||= quad ? cardZone(snap, quad, NAME_ZONE[game] || NAME_ZONE.pokemon, flip) : wholeZone(snap, rect || [0, 0, sw, sh], flip);
    const canvas = prepared(z.gray, z.w, z.h, PASSES[pi]);
    const lines = await ocrLines(canvas, quad ? 6 : 11);
    yield { lines, text: lines.map((l) => l.text).join(' / '), mode: quad ? 'zone du nom' : 'image entière', pass: PASSES[pi][0], flip, canvas };
  }
}

/* ---------- Index des noms ---------- */

const indexes = {}; // jeu -> Promise<{ main, fr? }>
let frSpecies = null; // Promise<Map nom anglais -> nom français> (data/pokemon-fr.json)

function speciesMap() {
  if (!frSpecies) {
    frSpecies = fetch('data/pokemon-fr.json').then((r) => (r.ok ? r.json() : {})).catch(() => ({}))
      .then((o) => new Map(Object.entries(o).map(([frName, en]) => [en, frName])));
  }
  return frSpecies;
}

/** Nom anglais -> nom français, espèce par espèce (« Charizard ex » -> « Dracaufeu ex »), ou null. */
function translate(name, species, re) {
  let hit = false;
  const out = name.replace(re, (m) => { hit = true; return species.get(m) || m; });
  return hit && out !== name ? out : null;
}

/** Index des noms d'un jeu (construit une fois). Pokémon : index anglais + index français (indices FR négatifs). */
export function nameIndex(game) {
  if (!indexes[game]) {
    indexes[game] = (async () => {
      const names = await cardNames(game);
      const main = buildIndex(names.en.map((n, i) => [n, i]), game);
      if (game !== 'pokemon') return { main };
      const species = await speciesMap();
      const list = [...species.keys()].filter((k) => k.length >= 3).sort((a, b) => b.length - a.length)
        .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
      const re = list.length ? new RegExp(`\\b(${list.join('|')})\\b`, 'g') : null;
      const entries = [];
      if (re) names.en.forEach((n, i) => { const t = translate(n, species, re); if (t) entries.push([t, i]); });
      if (names.fr) names.fr.forEach((n, j) => entries.push([n, -(j + 1)]));
      return { main, fr: buildIndex(entries, game), frLoaded: !!names.fr };
    })().catch((e) => { delete indexes[game]; throw e; });
  }
  return indexes[game];
}

/* ---------- Reconnaissance par le nom ---------- */

/**
 * Cherche le nom de la carte dans les lignes lues, pour un jeu. Renvoie { hit, en: [indices], fr: [indices], lang } ou null.
 */
async function matchGame(game, lines, strict = false) {
  const idx = await nameIndex(game);
  const en = findName(idx.main, lines, { strict });
  const fr = idx.fr ? findName(idx.fr, lines, { strict }) : null;
  if (!en && !fr) return null;
  // le nom anglais lu tel quel, ou sa version française (traduction de l'espèce, ou impression française)
  const pick = !fr || (en && en.score >= fr.score + 0.02) ? 'en' : !en || fr.score >= en.score + 0.02 ? 'fr' : 'both';
  const hit = pick === 'fr' ? fr : en;
  const enIdx = [], frIdx = [];
  const take = (h) => { for (const i of h.cards) (i >= 0 ? enIdx : frIdx).push(i >= 0 ? i : -i - 1); };
  if (pick !== 'fr') take(en);
  if (pick !== 'en') take(fr);
  return { hit, en: enIdx, fr: frIdx, lang: pick };
}

/**
 * Reconnaissance par le nom : lit le nom, retrouve les cartes de ce nom, classe leurs éditions par l'empreinte.
 * opts : { source, w, h, quad, rect, game, hashes, foreign } — foreign : chercher aussi le nom dans les autres
 * jeux (bases déjà chargées seulement, sauf foreign === 'all').
 * Renvoie {
 *   ok, matches (même forme que recognize(), meilleure édition en tête), name, sim, text, ms, mode,
 *   foreign: { game, name, sim } | null (nom d'un autre jeu), why ('noname' | 'error'), error
 * }.
 */
export async function identifyByName({ source, w, h, quad = null, rect = null, game, hashes = [], foreign = false, games = [], maxPasses = 8 }) {
  const t0 = performance.now();
  const res = { ok: false, matches: [], name: '', sim: 0, text: '', ms: 0, mode: '', passes: 0, foreign: null, why: 'noname', error: '', special: '', letters: 0 };
  try {
    const snap = snapshot(source, w, h); // l'image est copiée tout de suite : la vidéo peut avancer pendant la lecture
    let found = null, other = null;
    const texts = [];
    for await (const r of readName(source, w, h, game, { quad, rect, maxPasses, snap })) {
      res.passes++;
      if (r.text) texts.push(r.text);
      res.mode = r.mode;
      (res.views ||= []).push(r.canvas); // zones lues (panneau ?debug)
      if (!r.lines.length) continue;
      for (const l of r.lines) if (l.conf >= 60) res.letters += l.text.replace(/[^A-Za-zÀ-ÿ]/g, '').length;
      if (isDonCard(r.text)) { res.special = 'don'; res.view = r.canvas; break; }
      const m = await matchGame(game, r.lines, !quad);
      if (m && m.hit.sim >= minSim(m.hit.key.length)) {
        // lecture approximative : le nom d'un autre jeu lu, lui, sans faute l'emporte (« Magmar » Pokémon, pas « Magmaw » Magic)
        const o = foreign && m.hit.sim < 1 ? await foreignName(game, r.lines, foreign === 'all', games, !quad, true) : null;
        if (o && o.sim >= Math.max(m.hit.sim, m.hit.maxSim || 0) + 0.05) { other = o; res.view = r.canvas; break; }
        found = m; res.view = r.canvas; break;
      }
      if (foreign && !other) other = await foreignName(game, r.lines, foreign === 'all', games, !quad);
      if (other) { res.view = r.canvas; break; }
    }
    res.text = texts.join(' | ');
    res.view ||= res.views?.[0] || null;
    if (found) {
      res.name = found.hit.key; res.sim = found.hit.sim; res.conf = found.hit.conf; res.cover = found.hit.cover;
      res.matches = (await rankIndices(game, hashes, found.en, found.fr, 8, { preferFr: found.lang === 'fr' })).map((m) => Object.assign(m, { byName: true }));
      res.ok = res.matches.length > 0;
      if (!res.ok) res.why = 'noname';
    } else if (other) res.foreign = other;
    else if (res.special === 'don' && game === 'onepiece') {
      // DON!! : le texte dit « DON!! », l'empreinte choisit la version (illustration, extension, dorée…)
      const idx = await donIndices();
      if (idx.length) {
        res.matches = (await rankIndices(game, hashes, idx, [], 8)).map((m) => Object.assign(m, { byName: true }));
        res.ok = res.matches.length > 0;
        if (res.ok) { res.name = 'DON!!'; res.sim = 1; res.special = ''; }
      }
    }
  } catch (e) {
    res.why = 'error'; res.error = e?.message || String(e);
  }
  res.ms = performance.now() - t0;
  return res;
}

let donIdx = null;
/** Indices des cartes DON!! dans la base One Piece (vide si la base n'en contient pas). */
async function donIndices() {
  if (!donIdx) {
    const { cards } = await loadBase('onepiece');
    donIdx = cards.reduce((a, m, i) => (m[3] === 'DON!!' ? (a.push(i), a) : a), []);
  }
  return donIdx;
}

/**
 * Carte DON!! de One Piece (« CARTE DON!! », « Votre tour +1000 » / « Your Turn +1000 ») : leur texte est le même
 * pour toutes ; identifyByName cherche alors la version parmi les DON!! de la base, par l'empreinte.
 * Lecture tolérante : « Votreltourg+1000 », « ‘otre tour +1000 », « CARTE DON!! », « DON!! CARD ».
 */
export function isDonCard(text) {
  const t = String(text || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9!+]/g, '');
  return /(tre|our).{0,2}(tour|turn).{0,3}1000/.test(t) || /cartedo[nm]|do[nm]!!card/.test(t);
}

/** Le nom lu est-il celui d'une carte d'un autre jeu ? (exigences plus strictes : noms longs, bien lus) */
async function foreignName(cur, lines, all, games, strict, override = false) {
  for (const g of games.filter((x) => x !== cur)) {
    if (!baseSize(g)) { if (!all) continue; await loadBase(g).catch(() => null); if (!baseSize(g)) continue; }
    const m = await matchGame(g, lines, strict).catch(() => null);
    // override : le nom lu ressemble seulement à peu près à un nom du jeu choisi, mais exactement à celui d'un autre jeu
    const ok = m && m.hit.weight >= 0.85 && m.hit.cover >= 0.5 && (override ? m.hit.sim === 1 && m.hit.key.length >= 5
      : m.hit.key.length >= 6 && m.hit.sim >= 0.9 && !(m.hit.conf < 65));
    if (ok) {
      const { cards } = await loadBase(g);
      const meta = m.en.length ? cards[m.en[0]] : null;
      if (!meta) continue;
      return { game: g, name: meta[1], meta, sim: m.hit.sim };
    }
  }
  return null;
}

/* ---------- Numéro de la carte (édition exacte) ---------- */

// Zone du numéro imprimé en bas de la carte (fractions) : Pokémon « 215/193 » en bas à gauche (récentes) ou à
// droite (anciennes) ; Magic « 0160 » / « 123/249 » en bas à gauche ; Lorcana « 74/204 » en bas à gauche ;
// One Piece « OP01-001 » en bas à droite. Yu-Gi-Oh! : une fiche par carte, toutes éditions confondues.
const NUM_ZONE = {
  pokemon: [0.0, 0.88, 1.0, 0.99],
  magic: [0.0, 0.9, 0.66, 0.995],
  lorcana: [0.0, 0.925, 0.62, 1.0],
  onepiece: [0.45, 0.89, 1.0, 1.0],
  riftbound: [0.0, 0.95, 0.45, 1.0], // « OGN • 001/298 » en bas à gauche
};
const NUM_CHARS = '0123456789/-ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const NUM_SCALE = 2.5; // petits caractères : zone agrandie avant lecture

/** Le jeu imprime-t-il un numéro qui distingue les éditions d'une même illustration ? */
export const readsNumber = (game) => !!NUM_ZONE[game];

const unz = (s) => s.replace(/^0+(?=\d)/, '');
/** Forme comparable d'un numéro : « 065/097 » -> « 65/97 », « OP01-001 (parallèle) » -> « OP01-001 », « 0160 » -> « 160 ». */
export function numberKey(game, n) {
  const t = String(n || '').toUpperCase().replace(/\s+/g, '');
  if (game === 'onepiece') { const m = t.match(/([A-Z]{1,3}\d{0,2})-(\d{3})/); return m ? `${m[1]}-${m[2]}` : ''; }
  if (game === 'riftbound') { const m = t.match(/([A-Z]{3})\W?(\d{3}|SP\d|[RT]\d{2})(A?)/); return m ? `${m[1]}-${m[2]}${m[3]}` : ''; } // « * » (signée) illisible : non distinguée
  const m = t.match(/^([A-Z]*)(\d+)([A-Z]?)(?:\/([A-Z]*)(\d+))?/);
  if (!m) return t;
  return `${m[1]}${unz(m[2])}${m[3]}${m[5] ? `/${m[4]}${unz(m[5])}` : ''}`;
}

/**
 * Numéros plausibles dans un texte lu (O/I/L/S/B lus à la place de chiffres corrigés là où un chiffre est attendu).
 * Formes comparables (voir numberKey) ; « ~4102 » : suite de chiffres sans barre (« 4/102 » dont la barre n'a pas
 * été lue), comparée aux numéros sans leur barre.
 */
export function numbersIn(game, text) {
  const out = new Set();
  const T = String(text || '').toUpperCase();
  const digits = (s) => s.replace(/O/g, '0').replace(/[IL]/g, '1').replace(/S/g, '5').replace(/B/g, '8');
  const year = (n) => /^(19|20)\d\d$/.test(n);
  if (game === 'onepiece') {
    for (const m of T.matchAll(/(OP|ST|EB|PRB|P)\s?([0-9OIL]{0,2})\s?-\s?([0-9OILSB]{3})(?![0-9])/g)) out.add(`${m[1]}${digits(m[2])}-${digits(m[3])}`);
    return [...out];
  }
  if (game === 'riftbound') { // « OGN • 001/298 », « SFD • 045a/221 »
    for (const m of T.matchAll(/([A-Z]{3})[^A-Z0-9]{0,4}([0-9OILSB]{3})(A?)\s?\//g)) out.add(`${m[1]}-${digits(m[2])}${m[3]}`);
    // runes, cartes spéciales, jetons : « VEN • R05 », « RAD • SP4 », « UNL • T06 », souvent collés à la langue (« RADRO3EN »)
    for (const m of T.matchAll(/([A-Z]{3})[^A-Z0-9]{0,4}(SP|[RT])([0-9OILSB]{1,2})(A?)(?![0-9])/g)) {
      const n = digits(m[3]);
      if (m[2] === 'SP' ? n.length === 1 : n.length === 2) out.add(`${m[1]}-${m[2]}${n}${m[4]}`);
    }
    return [...out];
  }
  if (game === 'lorcana') { // « 84/204 · EN · 9 », « 15/P1 · EN · 1 » : total et chiffre de la série après la langue
    for (const m of T.matchAll(/(?:EN|FR|DE|IT|JA|JP|ZH)[^A-Z0-9]{0,4}([0-9]{1,2})(?![0-9])/g)) out.add(`~#${Number(m[1])}`);
    if (/\/\s?20[0-9]/.test(T)) out.add('~/20x');
    for (const m of T.matchAll(/([0-9]{1,3})\s?\/\s?P([0-9])/g)) out.add(`~P${m[2]}:${Number(m[1])}`);
  }
  // « 215/193 », « SWSH046/307 », « TG12/TG30 »
  for (const m of T.matchAll(/(?:^|[^A-Z0-9])([A-Z]{0,4})([0-9OILSB]{1,4})\s?\/\s?([A-Z]{0,4})([0-9OILSB]{1,4})(?![0-9])/g)) {
    out.add(numberKey(game, `${m[1]}${digits(m[2])}/${m[3]}${digits(m[4])}`));
  }
  // barre précédée d'une lettre collée (« W54/130 ») : chiffres de part et d'autre, gardés aussi sans la barre
  for (const m of T.matchAll(/(?<![0-9])([0-9OILSB]{1,4})\s?\/\s?([0-9OILSB]{1,4})(?![0-9])/g)) {
    out.add(numberKey(game, `${digits(m[1])}/${digits(m[2])}`));
    out.add(`~${digits(m[1])}${digits(m[2])}`);
  }
  // promos Pokémon « SWSH046 », « SVP 085 »
  if (game === 'pokemon') for (const m of T.matchAll(/(SWSH|SVP|SM|XY|BW|DP|HGSS)\s?([0-9]{2,3})(?![0-9])/g)) out.add(numberKey(game, `${m[1]}${m[2]}`));
  // numéro seul (Magic récentes : « 0160 C ») : 1 à 4 chiffres, hors années de copyright
  if (game === 'magic') for (const m of T.matchAll(/(?:^|[^0-9\/])([0-9]{3,4})(?![0-9\/])/g)) if (!year(m[1])) out.add(unz(m[1]));
  for (const m of T.matchAll(/[0-9]{3,8}/g)) {
    if (year(m[0])) continue;
    out.add(`~${m[0]}`);
    // Magic (anciens cadres « 146/249 ») : barre lue 1 ou 7 -> « 1461249 » ; on essaie chaque coupure plausible
    if (game === 'magic' && m[0].length >= 5) {
      for (let i = 1; i < m[0].length - 2; i++) {
        if (m[0][i] !== '1' && m[0][i] !== '7') continue;
        const head = m[0].slice(0, i), tot = m[0].slice(i + 1);
        if (tot.length >= 2 && tot.length <= 3 && Number(head) > 0 && Number(head) <= Number(tot) + 30) out.add(`${unz(head)}/${unz(tot)}`);
      }
    }
  }
  return [...out];
}
/** Un numéro sûr (avec barre, code d'extension, ou numéro Magic) a-t-il été lu ? */
const strong = (nums) => nums.some((n) => !n.startsWith('~'));

/**
 * Lit le numéro imprimé en bas de la carte de coins `quad`. Renvoie { numbers, text, ms } (numbers : formes
 * comparables, voir numberKey). passes : lectures au plus (traitements d'image, carte tournée de 180°).
 */
export async function readNumber({ source, w, h, quad, game, passes = 6, done = strong }) {
  const t0 = performance.now();
  const res = { numbers: [], text: '', ms: 0, views: [] };
  const zone = NUM_ZONE[game];
  if (!zone || !quad) return res;
  const snap = snapshot(source, w, h, 2400); // pleine définition : les chiffres font quelques pixels
  const plan = [[false, 0], [false, 1], [false, 3], [true, 0], [true, 1], [false, 2]];
  const zones = {};
  const texts = [];
  for (const [flip, pi] of plan.slice(0, passes)) {
    const z = zones[flip] ||= cardZone(snap, quad, zone, flip, NUM_SCALE);
    const canvas = prepared(z.gray, z.w, z.h, PASSES[pi]);
    res.views.push(canvas);
    const lines = await ocrLines(canvas, 11, { tessedit_char_whitelist: NUM_CHARS });
    const text = lines.map((l) => l.text).join(' ');
    texts.push(text);
    for (const n of numbersIn(game, text)) if (!res.numbers.includes(n)) res.numbers.push(n);
    if (done(res.numbers)) break;
  }
  res.text = texts.join(' | ');
  res.ms = performance.now() - t0;
  return res;
}

/* ---------- Langue du texte imprimé (française ou anglaise) ---------- */

// mots courants des textes de cartes, sans accents, propres à une seule des deux langues
const WORDS_FR = new Set('votre vos vous adversaire adverse degats attaque attaques cette ces une des les est sont avec sans pour dans par sur faiblesse retraite energie energies carte cartes main joueur pokemons actif banc piochez lancez choisissez ajoutez pouvez tour jusqu talent dresseur cible ciblee controle detruisez exilez inflige quand chaque lorsque rituel ephemere sort sorts contrecarrez terrain champ bataille cimetiere bibliotheque blessures artefact enchantement legendaire legendaires vol et du au'.split(' '));
const WORDS_EN = new Set('your you yours opponent opponents damage attack attacks this these the with without for from weakness resistance retreat energy card cards hand player active bench draw flip choose may turn until ability trainer target control destroy exile deals when whenever each and sorcery instant spell spells counter land basic battlefield graveyard library artifact enchantment legendary flying put add of is are has that it its'.split(' '));
const LANG_ZONE = [0.04, 0.5, 0.96, 0.94]; // texte de règles, attaques, faiblesse / retraite
/** Langue du texte de la carte : 'fr', 'en', ou '' si trop peu de mots sont lisibles. */
export async function readLanguage({ source, w, h, quad }) {
  if (!quad) return '';
  const snap = snapshot(source, w, h, 1800), zones = {};
  let f = 0, e = 0;
  for (const [flip, pi] of [[false, 0], [false, 1], [true, 0], [false, 2]]) {
    const z = zones[flip] ||= cardZone(snap, quad, LANG_ZONE, flip, 1.4);
    const lines = await ocrLines(prepared(z.gray, z.w, z.h, PASSES[pi]), 11);
    for (const t of lines.map((l) => l.text).join(' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().split(/[^a-z]+/)) {
      if (t.length > 2 && WORDS_FR.has(t)) f++; // mots de 2 lettres : trop souvent du bruit
      if (t.length > 2 && WORDS_EN.has(t)) e++;
    }
    if (Math.max(f, e) >= 3 && Math.max(f, e) >= 3 * Math.min(f, e)) return f > e ? 'fr' : 'en';
  }
  return Math.max(f, e) >= 2 && Math.min(f, e) === 0 ? (f > e ? 'fr' : 'en') : '';
}

// séries principales Lorcana, dans l'ordre du chiffre imprimé après la langue (« EN · 9 » = Fabled)
const LORCANA_SETS = ['The First Chapter', 'Rise of the Floodborn', 'Into the Inklands', 'Ursula\'s Return', 'Shimmering Skies', 'Azurite Sea',
  'Archazia\'s Island', 'Reign of Jafar', 'Fabled', 'Whispers in the Well', 'Winterspell', 'Wilds Unknown'];
/** Lorcana : le même numéro existe dans plusieurs séries ; le total (/204 ou /P1) et le chiffre de la série départagent. */
function pickLorcana(metas, numbers, read, keyOf) {
  const all = metas.map((_, i) => i);
  const heads = new Set(numbers.filter((n) => !n.startsWith('~')).map((n) => n.split('/')[0]));
  const promo = (i) => (metas[i][2].match(/^Promo Set (\d)$/) || [])[1];
  const p = all.filter((i) => promo(i) && read.has(`~P${promo(i)}:${Number.parseInt(metas[i][3], 10)}`));
  if (p.length) return p;
  const main = (i) => LORCANA_SETS.indexOf(metas[i][2]) + 1;
  let hit = all.filter((i) => heads.has(keyOf(metas[i])));
  if (read.has('~/20x')) { // numérotée sur 20x : jamais une promo
    const h = hit.filter(main);
    hit = h.length ? h : all.filter(main);
  }
  if (hit.length > 1) { const d = hit.filter((i) => main(i) && read.has(`~#${main(i)}`)); if (d.length) return d; }
  return hit;
}

/**
 * Parmi des candidates (meta [id, nom, extension, numéro, …]), celles dont le numéro est lu sur la carte.
 * Renvoie les indices concernés, ou [] si aucun numéro ne correspond.
 */
export function pickByNumber(game, metas, numbers) {
  if (!numbers.length) return [];
  const read = new Set(numbers);
  const keyOf = (m) => numberKey(game, m[3]);
  const full = metas.map((m, i) => (read.has(keyOf(m)) ? i : -1)).filter((i) => i >= 0);
  if (game === 'lorcana') return pickLorcana(metas, numbers, read, keyOf);
  if (full.length || game === 'onepiece' || game === 'riftbound') return full;
  // « 4102 » pour « 4/102 » : barre non lue
  // « 4102 » pour « 4/102 », « 2157193 » pour « 215/193 » (barre non lue, ou lue 7 / 1), au milieu d'autres chiffres
  const runs = numbers.filter((n) => n.startsWith('~')).map((n) => n.slice(1));
  const loose = metas.map((m, i) => {
    const k = keyOf(m);
    if (!k.includes('/') || /[A-Z]/.test(k)) return -1;
    const [a, b] = k.split('/');
    return ['', '7', '1'].some((x) => runs.some((r) => r.includes(`${a}${x}${b}`))) ? i : -1;
  }).filter((i) => i >= 0);
  if (loose.length) return loose;
  // numéro lu sans le total (« 215 » pour « 215/193 ») ou total mal lu : on compare la partie avant la barre
  const heads = new Set(numbers.filter((n) => !n.startsWith('~')).map((n) => n.split('/')[0]));
  return metas.map((m, i) => (heads.has(numberKey(game, m[3]).split('/')[0]) ? i : -1)).filter((i) => i >= 0);
}
