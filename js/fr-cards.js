// Cartes Pokémon imprimées en français : base d'empreintes complémentaire (data/pokemon-fr-cards.*,
// construite par tools/build-pokemon-fr-cards.mjs depuis TCGdex) et fusion avec les résultats de la base
// anglaise. Chaque carte française est reliée à la même carte anglaise (id pokemontcg.io : même extension,
// même numéro) : c'est elle qui donne le prix Cardmarket. Le price guide Cardmarket ne distingue pas les
// langues : le prix affiché est celui du produit, toutes langues confondues.
// Module sans DOM (utilisable aussi dans les outils Node de mesure).

export const FR_BASE = 'pokemon-fr-cards';
export const FR_IMG_HOST = 'https://assets.tcgdex.net';
export const FR_PRICE_NOTE = 'Prix Cardmarket toutes langues confondues (Cardmarket ne publie pas de cote par langue).';
export const FR_LABEL = 'Carte française reconnue';

/**
 * Seuil de décision « impression française » : écart moyen (score anglais - score français, distance de Hamming
 * sur 512 bits) exigé. Les illustrations sont identiques, seuls les textes diffèrent : sur une photo nette l'écart
 * vaut 12 à 100, sur une photo floue il tombe à quelques points et devient bruité. D'où un vote sur les dernières
 * images de la même carte (scan en continu), et la lecture du texte imprimé quand l'écart est faible (FR_CLEAR,
 * js/app.js settleEdition). À égalité, on dit « française » : l'appli s'adresse à des collectionneurs français.
 * Mesuré sur 48 photos simulées : cartes françaises de 0 à +92, anglaises de -76 à -2 (avec un seuil de 4, une
 * française sur quatre s'affichait avec l'image anglaise).
 */
export const FR_MARGIN = 0;
/** Écart à partir duquel la langue est certaine sans lire le texte. */
export const FR_CLEAR = 8;

const SAFE = /^[A-Za-z0-9._-]{1,40}$/;

/**
 * Lignes compactes -> [{ enId, frId, name, set, number, image }] (même ordre que le .bin).
 * json : { sets: [[idTcgdex, série, nom FR, idPokemontcg]], cards: [[numéro, nom FR, indexExtension, idEN?]] }
 */
export function expandFr(json) {
  return json.cards.map(([num, name, si, enId]) => {
    const [setId, serie, setName, ptcg] = json.sets[si] || [];
    const ok = SAFE.test(setId || '') && SAFE.test(serie || '') && SAFE.test(String(num));
    return {
      enId: enId || `${ptcg}-${/^\d+$/.test(num) ? String(Number(num)) : num}`,
      frId: `${setId}-${num}`,
      name, set: setName, number: String(num),
      image: ok ? `${FR_IMG_HOST}/fr/${serie}/${setId}/${encodeURIComponent(num)}/low.webp` : '',
      imageLarge: ok ? `${FR_IMG_HOST}/fr/${serie}/${setId}/${encodeURIComponent(num)}/high.webp` : '',
    };
  });
}

/**
 * Fusionne les meilleures correspondances des deux bases.
 * en : [{ index, score }] dans la base anglaise ; fr : [{ index, score }] dans la base française ;
 * enCards : métadonnées anglaises (meta) ; frCards : expandFr(...) ; enIndex : Map id EN -> index EN.
 * Renvoie [{ meta, score, lang, diff, fr? }] trié : une carte anglaise n'apparaît qu'une fois (meilleur des deux
 * scores) ; diff = score anglais - score français (positif : la photo ressemble plus à l'impression française) ;
 * lang 'fr' et fr = { id, name, set, number, image, imageLarge } quand diff >= margin.
 * frPrint (non énumérable) garde l'impression française candidate même quand lang vaut 'en' (voir LangVote).
 */
export function mergeFr(en, fr, enCards, frCards, enIndex, top = 6, margin = FR_MARGIN) {
  const by = new Map(); // index EN -> { en, fr, frRow }
  for (const m of en) by.set(m.index, { en: m.score, fr: Infinity, frRow: null });
  for (const m of fr) {
    const row = frCards[m.index];
    const i = row && enIndex.get(row.enId);
    if (i == null) continue;
    const e = by.get(i) || { en: Infinity, fr: Infinity, frRow: null };
    if (m.score < e.fr) { e.fr = m.score; e.frRow = row; }
    by.set(i, e);
  }
  // une carte absente d'un des deux tops a un score au moins égal au pire score de ce top
  const enWorst = en.length ? en[en.length - 1].score : 512, frWorst = fr.length ? fr[fr.length - 1].score : 512;
  const out = [];
  for (const [i, e] of by) {
    const diff = (Number.isFinite(e.en) ? e.en : enWorst) - (Number.isFinite(e.fr) ? e.fr : frWorst);
    const r = { meta: enCards[i], score: Math.min(e.en, e.fr), lang: 'en', diff };
    if (e.frRow) Object.defineProperty(r, 'frPrint', { value: frPrint(e.frRow) });
    if (e.frRow && diff >= margin) { r.lang = 'fr'; r.fr = r.frPrint; }
    out.push(r);
  }
  out.sort((a, b) => a.score - b.score || (a.lang === 'fr' ? -1 : 1));
  return out.slice(0, top);
}

export const frPrint = (row) => ({ id: row.frId, name: row.name, set: row.set, number: row.number, image: row.image, imageLarge: row.imageLarge });

/**
 * Vote de langue sur les dernières images d'une même carte (scan en continu : plusieurs images par seconde).
 * decide(résultat en tête) : met à jour r.lang / r.fr d'après l'écart moyen des `size` dernières images.
 */
export class LangVote {
  constructor(size = 5) { this.size = size; this.id = null; this.d = []; }
  reset() { this.id = null; this.d = []; }
  decide(r, margin = FR_MARGIN) {
    if (!r) return r;
    const id = r.meta[0];
    if (id !== this.id) { this.id = id; this.d = []; }
    if (Number.isFinite(r.diff)) { this.d.push(r.diff); if (this.d.length > this.size) this.d.shift(); }
    const n = this.d.length;
    if (!n || !r.frPrint) return r;
    const mean = this.d.reduce((a, b) => a + b, 0) / n;
    const isFr = mean >= margin;
    r.lang = isFr ? 'fr' : 'en';
    if (isFr) r.fr = r.frPrint; else delete r.fr;
    return r;
  }
}

/**
 * Habille une fiche carte (forme normalisée de js/api.js) d'une impression française reconnue :
 * champs facultatifs seulement. L'image anglaise reste `image` ; la française est dans `imageFr`
 * (assets.tcgdex.net doit figurer dans la CSP img-src pour l'afficher).
 */
export function applyFr(card, fr) {
  if (fr?.none) { card.printLang = 'fr'; return card; } // carte française dont aucune source n'a l'image
  if (fr?.magic) { const { nameFr } = card; dress(card, fr); card.nameFr = fr.name || nameFr; card.setFr = ''; card.numberFr = ''; return card; }
  return dress(card, fr);
}
/** Remet l'impression anglaise (texte anglais lu sur la carte). */
export function applyEn(card) {
  if (card.printLang === 'fr' && (card.imageEn || card.imageEnLarge)) { card.image = card.imageEn || card.image; card.imageLarge = card.imageEnLarge || card.imageLarge; }
  for (const k of ['setFr', 'numberFr', 'imageFr', 'imageFrLarge', 'tcgdexId', 'priceNote']) delete card[k];
  card.printLang = 'en';
  return card;
}
function dress(card, fr) {
  if (!card || !fr) return card;
  if (card.printLang === 'fr' && card.imageFrLarge && card.imageFrLarge === fr.imageLarge) return card; // déjà fait
  card.printLang = 'fr'; // langue d'impression reconnue (à reporter dans item.lang à l'ajout en collection)
  card.nameFr = fr.name;
  card.setFr = fr.set;
  card.numberFr = fr.number;
  card.imageFr = fr.image;
  card.imageFrLarge = fr.imageLarge;
  card.tcgdexId = fr.id;
  card.priceNote = FR_PRICE_NOTE;
  // la carte montrée est celle de l'utilisateur : visuel français (TCGdex), l'anglais reste en secours
  if (fr.imageLarge) {
    card.imageEn = card.image; card.imageEnLarge = card.imageLarge;
    card.image = fr.image || fr.imageLarge; card.imageLarge = fr.imageLarge;
  }
  return card;
}
