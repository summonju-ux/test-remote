// Reconnaissance visuelle : charge la base d'empreintes d'un jeu et cherche la carte filmée.
import { bestMatches, scoreIndices, popcount, CARD_W, CARD_H, WORDS } from './hash.js';
import { warpCard } from './detect.js';
import { analyzeFrame } from './scan-core.js';
import { FR_BASE, FR_MARGIN, expandFr, mergeFr, frPrint, LangVote } from './fr-cards.js';

const bases = {}; // jeu -> Promise<{ db, cards, built }>
const ready = {};  // jeu -> nombre de cartes, une fois la base chargée (diagnostic, détection du jeu)
const failed = {}; // jeu -> message de la dernière erreur de chargement

/** Nombre de cartes de la base d'un jeu si elle est chargée, sinon 0. */
export const baseSize = (game) => ready[game] || 0;
const setCounts = {}; // jeu -> Map(nom d'extension -> nombre de cartes), une fois la base chargée
/** Nombre de cartes d'une extension dans la base du jeu (0 si inconnue ou base pas encore chargée). */
export const setSize = (game, set) => setCounts[game]?.get(set) || 0;
/** Message de la dernière erreur de chargement de la base d'un jeu (ou ''). */
export const baseError = (game) => failed[game] || '';

async function fetchWithProgress(url, onProgress, label) {
  const res = await fetch(url).catch(() => { throw new Error('Pas de connexion : la base de cartes n\'a pas pu être téléchargée. Réessayez une fois en ligne.'); });
  if (!res.ok) throw new Error(`Base de cartes introuvable (${res.status}).`);
  const total = Number(res.headers.get('Content-Length')) || 0;
  if (!res.body || !onProgress) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    onProgress(`${label} ${(got / 1e6).toFixed(1)} Mo${total ? ` / ${(total / 1e6).toFixed(1)} Mo` : ''}`);
  }
  const out = new Uint8Array(got); let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}

/** Ligne compacte de la base -> [id, nom, extension, numéro, image] (voir tools/build-index.mjs). */
function expandCard(game, sets, [id, name, set, number, img]) {
  let image;
  if (game === 'yugioh') image = `data/yugioh/${img || id}.webp`; // miniatures hébergées avec l'appli
  else if (game === 'onepiece' || game === 'lorcana' || game === 'riftbound') image = `data/${game}/${id}.webp`; // img = idProduct Cardmarket
  else if (typeof img === 'string') image = img;
  else if (img === 1) image = `https://images.scrydex.com/pokemon/${id}/small`;
  else if (game === 'magic') image = `https://cards.scryfall.io/small/front/${id[0]}/${id[1]}/${id}.jpg`;
  else { const cut = id.lastIndexOf('-'); image = `https://images.pokemontcg.io/${id.slice(0, cut)}/${encodeURIComponent(id.slice(cut + 1))}.png`; }
  return [id, name, sets[set], number, image];
}

/** Charge (une seule fois) la base d'un jeu. */
export function loadBase(game, onProgress) {
  if (!bases[game]) {
    bases[game] = (async () => {
      const [bin, json] = await Promise.all([
        fetchWithProgress(`data/${game}.bin`, onProgress, 'Téléchargement de la base de cartes…'),
        fetch(`data/${game}.json`).catch(() => { throw new Error('Pas de connexion : la base de cartes n\'a pas pu être téléchargée.'); }).then((r) => { if (!r.ok) throw new Error('Base de cartes introuvable.'); return r.json(); }),
      ]);
      if (bin.byteLength % 4) throw new Error('Base de cartes abîmée : rechargez la page.');
      // copie alignée : certains navigateurs mobiles renvoient un tampon décalé (Uint32Array refusé)
      const buf = bin.byteOffset % 4 ? bin.slice() : bin;
      const db = new Uint32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
      if (db.length !== json.cards.length * WORDS) throw new Error('Base de cartes incohérente : rechargez la page.');
      ready[game] = json.cards.length; delete failed[game];
      const counts = new Map();
      for (const row of json.cards) { const n = json.sets[row[2]]; counts.set(n, (counts.get(n) || 0) + 1); }
      setCounts[game] = counts;
      return { db, cards: json.cards.map((row) => expandCard(game, json.sets, row)), built: json.built };
    })().catch((e) => { delete bases[game]; failed[game] = e.message || String(e); throw e; });
  }
  // Pokémon : les bases des cartes françaises et japonaises suivent en arrière-plan (ne retardent pas le premier scan)
  if (game === 'pokemon' && fr.wanted) bases[game].then(() => loadFrBase()).catch(() => {});
  if (game === 'pokemon') bases[game].then(() => loadJaBase()).catch(() => {});
  return bases[game];
}

/* ---------- Cartes Pokémon imprimées en français (base complémentaire, js/fr-cards.js) ---------- */

// wanted : base chargée et utilisée (réglage « Cartes françaises ») ; margin : écart exigé pour dire « française »
// (négatif = on préfère le français à score presque égal, utile si l'utilisateur scanne surtout des cartes FR)
const fr = { wanted: true, margin: FR_MARGIN, base: null, ready: null, vote: new LangVote() };

/** Active ou coupe la reconnaissance des impressions françaises ; prefer : favoriser le français à score égal. */
export function setFrenchCards(on, { prefer = false } = {}) {
  fr.wanted = !!on;
  fr.margin = prefer ? -FR_MARGIN : FR_MARGIN;
  fr.vote.reset();
  if (fr.wanted && bases.pokemon) loadFrBase().catch(() => {});
}
/** Vrai quand la base française est chargée et utilisée par recognize(). */
export const frenchCardsReady = () => fr.wanted && !!fr.ready;

/** Impression française (avec image si possible) de la carte anglaise `id`, ou null. */
export function frenchPrint(id) {
  const f = fr.ready;
  if (!f) return null;
  if (!f.byEn) { f.byEn = new Map(); for (const c of f.cards) if (!f.byEn.has(c.enId) || (!f.byEn.get(c.enId).imageLarge && c.imageLarge)) f.byEn.set(c.enId, c); }
  const row = f.byEn.get(id);
  return row ? frPrint(row) : null;
}

/** Charge (une seule fois) la base des cartes françaises : data/pokemon-fr-cards.bin + .json (~1,2 Mo). */
export function loadFrBase(onProgress) {
  if (!fr.base) {
    fr.base = (async () => {
      const [bin, json, en] = await Promise.all([
        fetchWithProgress(`data/${FR_BASE}.bin`, onProgress, 'Téléchargement des cartes françaises…'),
        fetch(`data/${FR_BASE}.json`).then((r) => { if (!r.ok) throw new Error('Base des cartes françaises introuvable.'); return r.json(); }),
        loadBase('pokemon'),
      ]);
      const db = new Uint32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
      if (db.length !== json.cards.length * WORDS) throw new Error('Base des cartes françaises incohérente.');
      fr.ready = { db, cards: expandFr(json), enIndex: new Map(en.cards.map((c, i) => [c[0], i])), built: json.built };
      return fr.ready;
    })().catch((e) => { fr.base = null; throw e; });
  }
  return fr.base;
}

/* ---------- Cartes Pokémon japonaises (extensions japonaises, base data/pokemon-ja-cards.*) ---------- */
// Cartes à part entière (id « ja-<id TCGdex> », cote data/pokemon-ja-prices.json). Beaucoup partagent l'illustration
// de la carte anglaise : un handicap (pen) est ajouté à leur score. Mesuré sur photos simulées : +5 -> 1 carte
// anglaise sur 77 prise pour la japonaise, 75 % des japonaises reconnues en tête ; −5 (l'utilisateur collectionne
// en japonais : Séries, langue « Japonais ») -> 87 % des japonaises, 14 % des anglaises prises pour la japonaise.
// Dans les deux cas, les deux versions sont proposées quand elles se ressemblent.
const JA_BASE = 'pokemon-ja-cards';
const ja = { base: null, ready: null, pen: 5 };
const JA_SAFE = /^[A-Za-z0-9._-]{1,40}$/;

/** Le scanner favorise les cartes japonaises (collection en japonais) ou non. */
export function setJapanesePriority(on) { ja.pen = on ? -5 : 5; }

function loadJaBase() {
  if (!ja.base) {
    ja.base = (async () => {
      const [bin, json] = await Promise.all([
        fetchWithProgress(`data/${JA_BASE}.bin`),
        fetch(`data/${JA_BASE}.json`).then((r) => { if (!r.ok) throw new Error('Base des cartes japonaises introuvable.'); return r.json(); }),
      ]);
      const db = new Uint32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
      if (db.length !== json.cards.length * WORDS) throw new Error('Base des cartes japonaises incohérente.');
      const cards = json.cards.map(([n, name, si, id, src]) => {
        const [sid, serie, setName] = json.sets[si] || [];
        if (!JA_SAFE.test(sid || '') || !JA_SAFE.test(serie || '') || !JA_SAFE.test(String(n))) return ['', '', '', '', ''];
        const cid = id && JA_SAFE.test(id) ? id : `${sid}-${n}`;
        const image = src === 1 ? `https://images.scrydex.com/pokemon/${sid.toLowerCase()}_ja-${/^\d+$/.test(n) ? Number(n) : n}/small`
          : `https://assets.tcgdex.net/ja/${serie}/${sid}/${encodeURIComponent(n)}/low.webp`;
        return [`ja-${cid}`, String(name), String(setName || sid), String(n), image];
      });
      ja.ready = { db, cards };
      return ja.ready;
    })().catch((e) => { ja.base = null; throw e; });
  }
  return ja.base;
}

/** Ajoute les cartes japonaises les plus ressemblantes aux résultats (score avec handicap). */
async function withJa(res, hashes, top) {
  if (!ja.ready) return res;
  const jm = (await match('pokemon-ja', ja.ready.db, hashes, top)).filter((m) => ja.ready.cards[m.index][0])
    .map((m) => ({ meta: ja.ready.cards[m.index], score: Math.max(0, m.score + ja.pen), lang: 'ja' }));
  return [...res, ...jm].sort((a, b) => a.score - b.score).slice(0, top);
}

/* ---------- Fil de calcul du scanner (js/scan-worker.js) ---------- */
// L'analyse d'une image et la recherche dans la base prennent 0,1 à 0,7 s selon le téléphone : faites dans
// le fil de l'affichage, elles figeaient la vidéo et les boutons. Sans fil de calcul (navigateur trop ancien,
// erreur), tout se fait comme avant dans le fil principal.
const worker = { w: null, broken: typeof Worker !== 'function', seq: 0, wait: new Map(), sent: new Set() };
function scanWorker() {
  if (worker.broken) return null;
  if (!worker.w) {
    try {
      worker.w = new Worker(new URL('./scan-worker.js', import.meta.url), { type: 'module' });
      worker.w.onmessage = ({ data }) => {
        const p = worker.wait.get(data.id);
        if (!p) return;
        worker.wait.delete(data.id);
        if (data.error) p.ko(new Error(data.error)); else p.ok(data.result);
      };
      worker.w.onerror = (e) => { e.preventDefault?.(); stopWorker(); };
    } catch { stopWorker(); return null; }
  }
  return worker.w;
}
/** Le fil de calcul ne marche pas ici : on le coupe, les demandes en cours seront refaites dans le fil principal. */
function stopWorker() {
  worker.broken = true;
  try { worker.w?.terminate(); } catch { /* déjà arrêté */ }
  worker.w = null;
  for (const p of worker.wait.values()) p.ko(Object.assign(new Error('fil de calcul indisponible'), { retry: true }));
  worker.wait.clear();
}
function ask(msg, transfer = []) {
  const w = scanWorker();
  if (!w) return Promise.reject(Object.assign(new Error('fil de calcul indisponible'), { retry: true }));
  const id = ++worker.seq;
  return new Promise((ok, ko) => { worker.wait.set(id, { ok, ko }); w.postMessage({ ...msg, id }, transfer); });
}
/** Meilleures cartes d'une base : dans le fil de calcul (la base y est copiée une fois), sinon ici. */
async function match(key, db, hashes, top) {
  if (!worker.broken) {
    try {
      if (!worker.sent.has(key)) { const copy = db.slice(); worker.sent.add(key); ask({ op: 'db', key, db: copy }, [copy.buffer]).catch(() => worker.sent.delete(key)); }
      return await ask({ op: 'match', key, hashes, top });
    } catch (e) { if (!e.retry) worker.sent.delete(key); }
  }
  return bestMatches(db, hashes, top);
}

const debugCanvas = document.createElement('canvas'); // carte redressée vue par l'analyse (?debug)
debugCanvas.width = CARD_W; debugCanvas.height = CARD_H;

/* ---------- Détection automatique des bords ---------- */

const WORK_MAX = 960, DETECT_MAX = 360;
const work = document.createElement('canvas');      // image pleine (pour le redressement)
const wctx = work.getContext('2d', { willReadFrequently: true });
const small = document.createElement('canvas');     // image réduite (pour la détection)
const sctx = small.getContext('2d', { willReadFrequently: true });
/** Pixels de l'image de travail (≤ 960 px) et de l'image réduite (détection) d'une source : copies neuves, envoyées au fil de calcul. */
function frameOf(source, sw, sh) {
  if (!(sw > 0 && sh > 0)) throw new Error("L'image n'est pas encore prête : réessayez dans un instant.");
  const k = Math.min(1, WORK_MAX / Math.max(sw, sh));
  const W = Math.max(1, Math.round(sw * k)), H = Math.max(1, Math.round(sh * k));
  if (work.width !== W || work.height !== H) { work.width = W; work.height = H; }
  wctx.drawImage(source, 0, 0, W, H);
  const f = DETECT_MAX / Math.max(W, H);
  const w = Math.max(1, Math.round(W * f)), h = Math.max(1, Math.round(H * f));
  if (small.width !== w || small.height !== h) { small.width = w; small.height = h; }
  sctx.drawImage(work, 0, 0, w, h);
  return { full: wctx.getImageData(0, 0, W, H).data, W, H, px: sctx.getImageData(0, 0, w, h).data, w, h, k };
}

/** Carte redressée, pour le panneau de diagnostic (?debug). */
function debugView(fr, quad, source, fallback) {
  const dctx = debugCanvas.getContext('2d');
  const q = quad && quad.map(([x, y]) => [x * fr.k, y * fr.k]);
  if (q) dctx.putImageData(new ImageData(warpCard(fr.full, fr.W, fr.H, q, CARD_W, CARD_H), CARD_W, CARD_H), 0, 0);
  else if (fallback) { dctx.fillStyle = '#3a3a3a'; dctx.fillRect(0, 0, CARD_W, CARD_H); dctx.drawImage(source, ...fallback, 0, 0, CARD_W, CARD_H); }
  return debugCanvas;
}

/**
 * Analyse une image (vidéo ou photo) de taille sw×sh :
 * cherche les bords de la carte n'importe où dans l'image, la redresse et calcule ses empreintes.
 * Sans carte détectée, on se rabat sur `zone` (coins mémorisés en mode support : la carte est
 * toujours au même endroit), sinon sur la zone `fallback` (cadre de visée).
 * Renvoie (promesse) { hashes, quad, zone, black, luma, size } — quad : coins détectés en coordonnées
 * de la source, ou null ; zone : vrai si les empreintes viennent de la zone mémorisée.
 * Le calcul se fait dans le fil de calcul du scanner, sauf en diagnostic (?debug) ou s'il est indisponible.
 * now : instant de l'image, pour une vidéo seulement (les vues successives de la carte sont superposées : reflets).
 */
export async function analyze(source, sw, sh, fallback, zone, { debug = false, now } = {}) {
  const fr = frameOf(source, sw, sh);
  const args = { W: fr.W, H: fr.H, w: fr.w, h: fr.h, k: fr.k, fallback, zone, now };
  let a = null;
  if (!debug && !worker.broken) {
    try { a = await ask({ op: 'analyze', ...args, full: fr.full, px: fr.px }, [fr.full.buffer, fr.px.buffer]); }
    catch (e) { if (!e.retry) throw e; return analyze(source, sw, sh, fallback, zone, { debug, now }); } // pixels déjà envoyés : on refait l'image
  } else a = analyzeFrame({ ...args, full: fr.full, px: fr.px });
  return { ...a, size: [sw, sh], view: debug ? debugView(fr, a.quad, source, fallback) : null };
}

// Seuils de score (distance de Hamming sur 512 bits ; ~256 = aucun rapport).
// Calibrés avec tools/ (photos simulées : bonne carte ~100-150, mauvaise ~200+).
export const SURE = 150;   // ouverture automatique
export const MAYBE = 190;  // proposé comme candidat

/**
 * Renvoie les meilleures cartes candidates : [{ meta, score }].
 * Pokémon, base française chargée : [{ meta, score, lang: 'fr'|'en', fr? }] — meta reste celle de la carte
 * anglaise reliée (id pokemontcg.io, prix Cardmarket) ; fr = { id, name, set, number, image, imageLarge }
 * de l'impression française quand c'est elle qui ressemble le plus à la photo.
 */
export async function recognize(game, hashes, top = 6) {
  if (!hashes.length) return [];
  const { db, cards } = await loadBase(game);
  // première analyse juste après l'ouverture : la base japonaise (≈ 1 Mo) arrive d'ordinaire en 1-2 s, on l'attend 4 s au plus
  if (game === 'pokemon' && !ja.ready) await Promise.race([loadJaBase().catch(() => null), new Promise((r) => setTimeout(r, 4000))]);
  if (game === 'pokemon' && fr.wanted && fr.ready) {
    const f = fr.ready;
    const [en, fm] = await Promise.all([match(game, db, hashes, top + 4), match('pokemon-fr', f.db, hashes, top + 4)]);
    const res = mergeFr(en, fm, cards, f.cards, f.enIndex, top, fr.margin);
    fr.vote.decide(res[0], fr.margin); // langue de la carte en tête : vote sur les dernières images de la même carte
    return withJa(res, hashes, top);
  }
  const res = (await match(game, db, hashes, top)).map((m) => ({ meta: cards[m.index], score: m.score }));
  return game === 'pokemon' ? withJa(res, hashes, top) : res;
}

// distance d'empreinte de l'illustration (8 premiers mots, 256 bits) jusqu'à laquelle deux éditions ont la même illustration ;
// base Pokémon : illustrations différentes d'un même nom presque toutes au-delà de 100, réimpressions en dessous de 90
const SAME_ART = 92;
/**
 * Éditions d'une carte dans la base (même nom) : [{ meta: [id, nom, extension, numéro, image], same }], de la plus
 * ressemblante à la carte `id` à la moins ressemblante ; same : même illustration (réimpression).
 */
export async function editionsOf(game, name, id) {
  const { db, cards } = await loadBase(game);
  const idx = [];
  // One Piece : une réimpression garde le numéro d'origine (OP01-120) ; son nom porte parfois ce numéro (« Sengoku - ST19-002 »)
  const op = game === 'onepiece' ? (n) => String(n).split(' ')[0] : null;
  const num = op && op(cards.find((c) => c[0] === id)?.[3] || '');
  cards.forEach((c, i) => { if (op && num !== 'DON!!' ? op(c[3]) === num : c[1] === name) idx.push(i); });
  const ref = idx.find((i) => cards[i][0] === id);
  const dist = (i) => { if (ref === undefined) return 0; let s = 0; for (let k = 0; k < WORDS / 2; k++) s += popcount(db[i * WORDS + k] ^ db[ref * WORDS + k]); return s; };
  return idx.map((i) => ({ meta: cards[i], d: dist(i) })).sort((a, b) => a.d - b.d)
    .map(({ meta, d }) => ({ meta, same: ref !== undefined && d <= SAME_ART }));
}

/**
 * Contour qui a permis de reconnaître la carte `id` : le bord principal, sauf si un autre contour essayé (silhouette,
 * côté prolongé…) lui ressemble nettement plus. Sert à lire le numéro au bon endroit. a : résultat de analyze().
 */
export async function fitQuad(game, a, id) {
  if (!a.quads?.length || !id) return a.quad;
  const japanese = String(id).startsWith('ja-') && ja.ready;
  const { db, cards } = japanese ? ja.ready : await loadBase(game);
  const i = cards.findIndex((c) => c[0] === id);
  if (i < 0) return a.quad;
  const d = a.quads.map((_, n) => { let s = 0; for (let k = 0; k < WORDS; k++) s += popcount(db[i * WORDS + k] ^ a.hashes[n][k]); return s; });
  const best = d.indexOf(Math.min(...d));
  return d[best] < Math.min(d[0], d[1]) - 12 ? a.quads[best] : a.quad;
}

/* ---------- Lecture du nom (js/ocr.js) : noms des cartes et classement des éditions d'un nom ---------- */

/**
 * Noms des cartes d'un jeu, dans l'ordre de la base : { en: [nom], fr: [nom] | null }.
 * fr : noms des impressions françaises (Pokémon, base française chargée), sinon null.
 */
export async function cardNames(game) {
  const { cards } = await loadBase(game);
  const out = { en: cards.map((c) => c[1]), fr: null };
  if (game === 'pokemon' && fr.wanted) {
    const f = fr.ready || await loadFrBase().catch(() => null);
    if (f) out.fr = f.cards.map((c) => c.name);
  }
  return out;
}

/**
 * Classe par ressemblance d'image les seules cartes d'un nom lu : en (indices de la base du jeu) et
 * fr (indices de la base française Pokémon). Même forme que recognize() : [{ meta, score, fr? }].
 */
export async function rankIndices(game, hashes, en = [], frIdx = [], top = 8, { preferFr = false } = {}) {
  const { db, cards } = await loadBase(game);
  const by = new Map(); // indice EN -> résultat
  if (hashes.length) for (const m of scoreIndices(db, hashes, en, 64)) by.set(m.index, { meta: cards[m.index], score: m.score });
  else for (const i of en) by.set(i, { meta: cards[i], score: 512 });
  const f = game === 'pokemon' && frIdx.length ? fr.ready : null;
  if (f) {
    for (const m of hashes.length ? scoreIndices(f.db, hashes, frIdx, 64) : frIdx.map((index) => ({ index, score: 512 }))) {
      const row = f.cards[m.index], i = row && f.enIndex.get(row.enId);
      if (i == null) continue;
      const prev = by.get(i);
      // nom lu en français : l'impression française est retenue ; nom identique dans les deux langues
      // (« Pikachu ») : elle doit ressembler nettement plus à la photo que l'anglaise (comme mergeFr)
      if (prev && !prev.fr && !preferFr && m.score > prev.score - fr.margin) continue;
      if (prev && prev.fr && prev.score <= m.score) continue;
      by.set(i, { meta: cards[i], score: prev && !prev.fr ? Math.min(prev.score, m.score) : m.score, fr: frPrint(row) });
    }
  }
  return [...by.values()].sort((a, b) => a.score - b.score).slice(0, top);
}

/* ---------- Photo importée : décodage sûr sur mobile ---------- */

const PHOTO_MAX = 2048; // côté maximal après réduction (iOS refuse les canvas de plus de ~16,7 Mpx)

/**
 * Décode une photo choisie par l'utilisateur et la réduit dans un canvas (orientation EXIF appliquée).
 * Renvoie { el, w, h, origW, origH }. Lève une erreur au message clair si l'image est illisible.
 */
export async function photoSource(file) {
  if (file.type && !file.type.startsWith('image/')) throw new Error("Ce fichier n'est pas une image.");
  const heic = /hei[cf]/i.test(file.type || '') || /\.hei[cf]$/i.test(file.name || '');
  const unreadable = () => new Error(heic
    ? "Ce navigateur ne sait pas lire les photos HEIC. Prenez la photo directement avec le bouton « Importer une photo », ou réglez l'appareil photo sur « Le plus compatible » (JPEG)."
    : "Cette photo n'a pas pu être lue. Essayez une photo JPEG ou PNG, ou prenez-la directement avec le bouton.");
  let img = null, iw = 0, ih = 0, close = () => {};
  if (typeof createImageBitmap === 'function') {
    try {
      img = await createImageBitmap(file, { imageOrientation: 'from-image' });
      iw = img.width; ih = img.height; close = () => img.close?.();
    } catch { img = null; }
  }
  if (!img) {
    const url = URL.createObjectURL(file);
    try {
      const el = new Image();
      el.decoding = 'async';
      el.src = url;
      await (el.decode ? el.decode() : new Promise((ok, ko) => { el.onload = ok; el.onerror = ko; }));
      img = el; iw = el.naturalWidth; ih = el.naturalHeight;
    } catch { throw unreadable(); } finally { setTimeout(() => URL.revokeObjectURL(url), 0); }
  }
  if (!(iw > 0 && ih > 0)) { close(); throw unreadable(); }
  const k = Math.min(1, PHOTO_MAX / Math.max(iw, ih));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(iw * k)); c.height = Math.max(1, Math.round(ih * k));
  const cx = c.getContext('2d');
  if (!cx) { close(); throw new Error('Mémoire insuffisante pour analyser cette photo. Fermez d\'autres onglets et réessayez.'); }
  cx.drawImage(img, 0, 0, c.width, c.height);
  close();
  return { el: c, w: c.width, h: c.height, origW: iw, origH: ih };
}
