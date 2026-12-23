// Visuel d'un produit scellé : l'illustration de son extension (data/sealed-art.json, tools/build-sealed-art.mjs)
// placée dans une silhouette du type de produit (booster, display, tin…). Ce n'est pas la photo du produit :
// la fiche le dit (« visuel indicatif »). Yu-Gi-Oh! : image officielle du booster de l'extension, montrée telle quelle.
import { esc, isGame } from './core.js';
import { safeImage } from './api.js';

export const PACK_SHAPES = ['booster', 'display', 'box', 'tin', 'deck', 'blister', 'case'];

/** Silhouette d'après l'icône de catégorie et l'étiquette de type (js/features/sealed.js). */
export function packShape(icon, typeLabel = '') {
  if (/^Caisse/.test(typeLabel)) return 'case';
  if (icon === 'display' || /^Display/.test(typeLabel)) return 'display';
  if (icon === 'booster') return 'booster';
  if (icon === 'tin' || typeLabel === 'Tin') return 'tin';
  if (icon === 'deck') return 'deck';
  if (icon === 'blister') return 'blister';
  return 'box';
}

/** HTML du visuel, ou '' si le produit n'en a pas. size : 'sm' (listes) ou 'lg' (fiche). */
export function packHtml(card, size = 'sm') {
  const src = card?.kind === 'sealed' ? safeImage(card.image) : null;
  if (!src) return '';
  const shape = PACK_SHAPES.includes(card.pack) ? card.pack : 'box';
  const real = card.artKind === 'set';
  const game = isGame(card.game) ? card.game : '';
  return `<span class="pack pack--${real ? 'real' : shape} pack--${size}" data-game="${game}"><img src="${esc(src)}" alt="" loading="lazy" decoding="async"></span>`;
}

/** Légende de la fiche : d'où vient le visuel. */
export function packNote(card) {
  if (card?.kind !== 'sealed' || !safeImage(card.image)) return '';
  const name = String(card.artName || '').trim();
  return card.artKind === 'set'
    ? `Image officielle de l'extension${name ? ` ${esc(name)}` : ''} : le produit lui-même peut avoir un autre emballage.`
    : `Visuel indicatif : la silhouette du produit avec l'illustration${name ? ` de ${esc(name)},` : ''} la carte phare de son extension. Ce n'est pas une photo du produit.`;
}
