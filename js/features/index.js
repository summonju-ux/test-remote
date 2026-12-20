// Modules de fonctionnalités : chacun exporte init(app) et s'accroche via js/core.js (hooks, évènements).
// L'ordre d'initialisation fixe l'ordre des onglets ajoutés : Explorer puis Decks (après Scanner et Collection).
import { init as myCopy } from './my-copy.js';     // mon exemplaire : version, état, langue, prix d'achat, notes, alertes
import { init as portfolio } from './portfolio.js'; // en-tête, barre d'outils et menu « ⋯ » de la collection, export
import { init as sets } from './sets.js';         // séries à compléter (volet d'Explorer)
import { init as sealed } from './sealed.js';     // produits scellés (volet d'Explorer, cotes, fiche)
import { init as explore } from './explore.js';   // onglet Explorer : Séries | Scellés
import { init as decks } from './decks.js';       // decks
import { init as lists } from './lists.js';       // listes « Je cherche » / « J'échange », partage par lien et QR, comparateur
import { init as frPrint } from './fr-print.js';    // impression française reconnue au scan (ligne sous le prix)

export function initFeatures(app) {
  for (const [name, init] of [['my-copy', myCopy], ['portfolio', portfolio], ['sets', sets], ['sealed', sealed], ['explore', explore], ['decks', decks], ['lists', lists], ['fr-print', frPrint]]) {
    try { init(app); } catch (e) { console.error(`Module ${name} :`, e); }
  }
}
