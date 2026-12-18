// Modules de fonctionnalités : chacun exporte init(app) et s'accroche via js/core.js (hooks, évènements).
// L'ordre d'initialisation fixe l'ordre des onglets ajoutés : Explorer puis Decks (après Scanner et Collection).
import { init as myCopy } from './my-copy.js';     // mon exemplaire : version, état, langue, prix d'achat, notes, alertes
import { init as portfolio } from './portfolio.js'; // en-tête, barre d'outils et menu « ⋯ » de la collection, export
import { init as sets } from './sets.js';         // séries à compléter (volet d'Explorer)
import { init as sealed } from './sealed.js';     // produits scellés (volet d'Explorer, cotes, fiche)
import { init as explore } from './explore.js';   // onglet Explorer : Séries | Scellés
import { init as decks } from './decks.js';       // decks

export function initFeatures(app) {
  for (const [name, init] of [['my-copy', myCopy], ['portfolio', portfolio], ['sets', sets], ['sealed', sealed], ['explore', explore], ['decks', decks]]) {
    try { init(app); } catch (e) { console.error(`Module ${name} :`, e); }
  }
}
