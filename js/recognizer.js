// Reconnaissance visuelle : charge la base d'empreintes d'un jeu et cherche la carte filmée.
import { cardHash, bestMatches, CARD_W, CARD_H, WORDS } from './hash.js';
import { detectCard, warpCard, flip180 } from './detect.js';
import { FR_BASE, FR_MARGIN, expandFr, mergeFr, LangVote } from './fr-cards.js';

const bases = {}; // jeu -> Promise<{ db, cards, built }>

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
  else if (game === 'onepiece' || game === 'lorcana') image = `data/${game}/${id}.webp`; // img = idProduct Cardmarket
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
      const db = new Uint32Array(bin.buffer, bin.byteOffset, bin.byteLength / 4);
      if (db.length !== json.cards.length * WORDS) throw new Error('Base de cartes incohérente.');
      return { db, cards: json.cards.map((row) => expandCard(game, json.sets, row)), built: json.built };
    })().catch((e) => { delete bases[game]; throw e; });
  }
  // Pokémon : la base des cartes françaises suit en arrière-plan (ne retarde pas le premier scan)
  if (game === 'pokemon' && fr.wanted) bases[game].then(() => loadFrBase()).catch(() => {});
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

const canvas = document.createElement('canvas');
canvas.width = CARD_W; canvas.height = CARD_H;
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
export function analyze(source, sw, sh, fallback, zone) {
  const k = Math.min(1, WORK_MAX / Math.max(sw, sh));
  const W = Math.round(sw * k), H = Math.round(sh * k);
  if (work.width !== W || work.height !== H) { work.width = W; work.height = H; }
  wctx.drawImage(source, 0, 0, W, H);
  const f = DETECT_MAX / Math.max(W, H);
  const w = Math.round(W * f), h = Math.round(H * f);
  if (small.width !== w || small.height !== h) { small.width = w; small.height = h; }
  sctx.drawImage(work, 0, 0, w, h);
  const det = detectCard(sctx.getImageData(0, 0, w, h).data, w, h);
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
    return { hashes: hashes.concat(zoneHashes, extra), quad: c.map(([x, y]) => [x / k, y / k]) };
  }
  if (zone) return { hashes: zoneHashes, quad: null, zone: true };
  return { hashes: fallback ? hashesOf(source, ...fallback) : [], quad: null };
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
  const { db, cards } = await loadBase(game);
  if (game === 'pokemon' && fr.wanted && fr.ready) {
    const f = fr.ready;
    const res = mergeFr(bestMatches(db, hashes, top + 4), bestMatches(f.db, hashes, top + 4), cards, f.cards, f.enIndex, top, fr.margin);
    fr.vote.decide(res[0], fr.margin); // langue de la carte en tête : vote sur les dernières images de la même carte
    return res;
  }
  return bestMatches(db, hashes, top).map((m) => ({ meta: cards[m.index], score: m.score }));
}
