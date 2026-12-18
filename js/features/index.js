// Modules de fonctionnalités : chacun exporte init(app) et s'accroche via js/core.js (hooks, évènements).
import { init as myCopy } from './my-copy.js';     // mon exemplaire : version, état, langue, prix d'achat, notes, alertes
import { init as portfolio } from './portfolio.js'; // valeur dans le temps, plus-values, statistiques, tri/filtres, export
import { init as sets } from './sets.js';         // séries à compléter
import { init as decks } from './decks.js';       // decks
import { init as sealed } from './sealed.js';     // produits scellés

export function initFeatures(app) {
  for (const [name, init] of [['my-copy', myCopy], ['portfolio', portfolio], ['sets', sets], ['decks', decks], ['sealed', sealed]]) {
    try { init(app); } catch (e) { console.error(`Module ${name} :`, e); }
  }
}
