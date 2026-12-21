// Impression française reconnue au scan (Pokémon) : ligne sous le prix vedette de la fiche.
// Les champs viennent de js/fr-cards.js (applyFr) : printLang 'fr', nameFr, setFr, numberFr, imageFr.
// Le price guide Cardmarket n'a pas de cote par langue : on le dit clairement.
import { esc, hooks } from '../core.js';
import { FR_LABEL } from '../fr-cards.js';

function frPrintLine(card) {
  if (card?.printLang !== 'fr') return '';
  const where = [card.setFr, card.numberFr ? `n° ${card.numberFr}` : ''].filter(Boolean).join(' · ');
  return `<p class="dt-frprint"><span class="dt-frprint__tag">${esc(card.printPick ? 'Version française' : FR_LABEL)}</span>
    ${where ? `<span class="dt-frprint__set" lang="fr">${esc(where)}</span>` : ''}
    <span class="dt-frprint__note">Prix toutes langues confondues : Cardmarket ne publie pas de cote propre aux cartes françaises.</span></p>`;
}

export function init() {
  (hooks.priceLines ||= []).push(frPrintLine);
}
