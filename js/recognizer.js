// Reconnaissance visuelle : charge la base d'empreintes d'un jeu et cherche la carte filmée.
import { cardHash, bestMatches, scoreIndices, CARD_W, CARD_H, WORDS } from './hash.js';
import { detectCard, warpCard, flip180 } from './detect.js';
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
function withJa(res, hashes, top) {
  if (!ja.ready) return res;
  const jm = bestMatches(ja.ready.db, hashes, top).filter((m) => ja.ready.cards[m.index][0])
    .map((m) => ({ meta: ja.ready.cards[m.index], score: Math.max(0, m.score + ja.pen), lang: 'ja' }));
  return [...res, ...jm].sort((a, b) => a.score - b.score).slice(0, top);
}

const canvas = document.createElement('canvas');
canvas.width = CARD_W; canvas.height = CARD_H;
const debugCanvas = document.createElement('canvas'); // carte redressée vue par l'analyse (?debug)
debugCanvas.width = CARD_W; debugCanvas.height = CARD_H;
const ctx = canvas.getContext('2d', { willReadFrequently: true });

// Plusieurs cadrages autour de la zone visée, pour tolérer un cadrage approximatif
// [échelle, décalage x, décalage y, rotation en degrés]
const VARIANTS = [[1, 0, 0, 0], [0.95, 0, 0, 0], [1.05, 0, 0, 0], [1, 0.025, 0, 0], [1, -0.025, 0, 0],
  [1, 0, 0.025, 0], [1, 0, -0.025, 0], [1, 0, 0, -3], [1, 0, 0, 3]];

/** Empreintes d'une zone (sx, sy, sw, sh) d'une source dessinable (vidéo, image). */
export function hashesOf(source, sx, sy, sw, sh) {
  const out = [];
  for (const [s, dx, dy, rot] of VARIANTS) {
    const w = sw * s, h = sh * s;
    const x = sx + (sw - w) / 2 + dx * sw, y = sy + (sh - h) / 2 + dy * sh;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#3a3a3a';
    ctx.fillRect(0, 0, CARD_W, CARD_H);
    if (rot) { // tourne la photo autour du centre de la carte
      ctx.translate(CARD_W / 2, CARD_H / 2);
      ctx.rotate((rot * Math.PI) / 180);
      ctx.translate(-CARD_W / 2, -CARD_H / 2);
    }
    ctx.drawImage(source, x, y, w, h, 0, 0, CARD_W, CARD_H);
    out.push(cardHash(ctx.getImageData(0, 0, CARD_W, CARD_H).data));
  }
  return out;
}

/* ---------- Détection automatique des bords ---------- */

const work = document.createElement('canvas');      // image pleine (pour le redressement)
const wctx = work.getContext('2d', { willReadFrequently: true });
const small = document.createElement('canvas');     // image réduite (pour la détection)
const sctx = small.getContext('2d', { willReadFrequently: true });
const WORK_MAX = 960, DETECT_MAX = 360;

/** Agrandit un quadrilatère autour de son centre. */
const grow = (c, f) => {
  const mx = (c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4, my = (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4;
  return c.map(([x, y]) => [mx + (x - mx) * f, my + (y - my) * f]);
};

/**
 * Analyse une image (vidéo ou photo) de taille sw×sh :
 * cherche les bords de la carte n'importe où dans l'image, la redresse et calcule ses empreintes.
 * Sans carte détectée, on se rabat sur `zone` (coins mémorisés en mode support : la carte est
 * toujours au même endroit), sinon sur la zone `fallback` (cadre de visée).
 * Renvoie { hashes, quad, zone } — quad : coins détectés en coordonnées de la source, ou null ;
 * zone : vrai si les empreintes viennent de la zone mémorisée.
 */
export function analyze(source, sw, sh, fallback, zone, { debug = false } = {}) {
  if (!(sw > 0 && sh > 0)) throw new Error("L'image n'est pas encore prête : réessayez dans un instant.");
  const k = Math.min(1, WORK_MAX / Math.max(sw, sh));
  const W = Math.max(1, Math.round(sw * k)), H = Math.max(1, Math.round(sh * k));
  if (work.width !== W || work.height !== H) { work.width = W; work.height = H; }
  wctx.drawImage(source, 0, 0, W, H);
  const f = DETECT_MAX / Math.max(W, H);
  const w = Math.max(1, Math.round(W * f)), h = Math.max(1, Math.round(H * f));
  if (small.width !== w || small.height !== h) { small.width = w; small.height = h; }
  sctx.drawImage(work, 0, 0, w, h);
  const px = sctx.getImageData(0, 0, w, h).data;
  // image noire : vidéo pas encore prête, ou photo trop grande que le navigateur n'a pas su dessiner
  let luma = 0, peak = 0;
  for (let i = 0; i < px.length; i += 16) { const v = px[i] + px[i + 1] + px[i + 2]; luma += v; if (v > peak) peak = v; }
  luma /= (px.length / 16) * 3; // 0..255
  if (peak < 30) return { hashes: [], quad: null, black: true, luma, size: [sw, sh] };
  const det = detectCard(px, w, h);
  const view = (q) => { // carte redressée, pour le panneau de diagnostic
    if (!debug) return null;
    const out = q ? warpCard(wctx.getImageData(0, 0, W, H).data, W, H, q, CARD_W, CARD_H) : null;
    const dctx = debugCanvas.getContext('2d');
    if (out) dctx.putImageData(new ImageData(out, CARD_W, CARD_H), 0, 0);
    else if (fallback) { dctx.fillStyle = '#3a3a3a'; dctx.fillRect(0, 0, CARD_W, CARD_H); dctx.drawImage(source, ...fallback, 0, 0, CARD_W, CARD_H); }
    return debugCanvas;
  };
  const extraInfo = { luma, size: [sw, sh] };
  const full = det || zone ? wctx.getImageData(0, 0, W, H).data : null;
  // Zone mémorisée (mode support) : la carte est toujours au même endroit, ses empreintes sont
  // ajoutées à celles des bords détectés (le meilleur score l'emporte). Sur des scènes de support
  // simulées, la zone seule reconnaît plus de cartes que les bords seuls.
  const zoneHashes = zone
    ? [1, 1.03, 0.97].map((g) => cardHash(warpCard(full, W, H, grow(zone.map(([x, y]) => [x * k, y * k]), g), CARD_W, CARD_H)))
    : [];
  if (det) {
    const c = det.corners.map(([x, y]) => [x / f, y / f]);
    const hashes = [];
    for (const q of [c, grow(c, 1.03), grow(c, 0.97)]) {
      hashes.push(cardHash(warpCard(full, W, H, q, CARD_W, CARD_H)));
      hashes.push(cardHash(warpCard(full, W, H, flip180(q), CARD_W, CARD_H))); // carte à l'envers
    }
    // autres contours plausibles (un trait intérieur de la carte, le bandeau du nom, peut l'emporter sur le vrai bord)
    for (const alt of det.alts || []) {
      const q = alt.map(([x, y]) => [x / f, y / f]);
      hashes.push(cardHash(warpCard(full, W, H, q, CARD_W, CARD_H)));
      hashes.push(cardHash(warpCard(full, W, H, flip180(q), CARD_W, CARD_H)));
    }
    // et le cadre de visée, comme sans bords détectés
    const extra = fallback && !zone ? hashesOf(source, ...fallback) : [];
    return { hashes: hashes.concat(zoneHashes, extra), quad: c.map(([x, y]) => [x / k, y / k]), view: view(c), ...extraInfo };
  }
  if (zone) return { hashes: zoneHashes, quad: null, zone: true, view: view(null), ...extraInfo };
  return { hashes: fallback ? hashesOf(source, ...fallback) : [], quad: null, view: view(null), ...extraInfo };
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
    const res = mergeFr(bestMatches(db, hashes, top + 4), bestMatches(f.db, hashes, top + 4), cards, f.cards, f.enIndex, top, fr.margin);
    fr.vote.decide(res[0], fr.margin); // langue de la carte en tête : vote sur les dernières images de la même carte
    return withJa(res, hashes, top);
  }
  const res = bestMatches(db, hashes, top).map((m) => ({ meta: cards[m.index], score: m.score }));
  return game === 'pokemon' ? withJa(res, hashes, top) : res;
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
