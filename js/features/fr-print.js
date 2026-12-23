// Impression française reconnue au scan (Pokémon) : ligne sous le prix vedette de la fiche.
// Les champs viennent de js/fr-cards.js (applyFr) : printLang 'fr', nameFr, setFr, numberFr, imageFr.
// Le price guide Cardmarket n'a pas de cote par langue : on le dit clairement.
import { esc, eur, hooks, langAdjOf } from '../core.js';
import { FR_LABEL } from '../fr-cards.js';

/** Cote corrigée par la décote de langue réglée par l'utilisateur (js/features/lang-adj.js). */
function adjLine(card, finish) {
  const v = langAdjOf(card.game, card.printLang);
  const f = finish && Array.isArray(card.finishes) ? card.finishes.find((x) => x.id === finish) : null;
  const base = Number.isFinite(f?.price) ? f.price : card.mainPrice;
  if (!v || !Number.isFinite(base)) return '';
  const tag = card.printLang === 'fr' ? 'VF' : 'VO';
  return `<span class="dt-frprint__adj">Avec votre décote ${tag} (${v > 0 ? '+' : '−'}${Math.abs(v)} %) : <b>${esc(eur(base * (1 + v / 100)))}</b></span>`;
}

function frPrintLine(card, finish) {
  if (card?.printLang === 'en' && card.printPick) {
    return `<p class="dt-frprint"><span class="dt-frprint__tag">Version anglaise</span>
    <span class="dt-frprint__note">Cote toutes langues confondues : Cardmarket ne publie pas de cote par langue. Prix réels en VO : ventes eBay en VO, plus bas.</span>${adjLine(card, finish)}</p>`;
  }
  if (card?.printLang !== 'fr') return '';
  const where = [card.setFr, card.numberFr ? `n° ${card.numberFr}` : ''].filter(Boolean).join(' · ');
  return `<p class="dt-frprint"><span class="dt-frprint__tag">${esc(card.printPick ? 'Version française' : FR_LABEL)}</span>
    ${where ? `<span class="dt-frprint__set" lang="fr">${esc(where)}</span>` : ''}
    <span class="dt-frprint__note">Cote toutes langues confondues : Cardmarket ne publie pas de cote propre aux cartes françaises. Prix réels en VF : ventes eBay en VF, plus bas.</span>${adjLine(card, finish)}</p>`;
}

export function init() {
  (hooks.priceLines ||= []).push(frPrintLine);
}
