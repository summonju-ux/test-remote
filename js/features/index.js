// Modules de fonctionnalités : chacun exporte init(app) et s'accroche via js/core.js (hooks, évènements).
// L'ordre d'initialisation fixe l'ordre des onglets ajoutés : Explorer puis Decks (après Scanner et Collection).
import { init as myCopy } from './my-copy.js';     // mon exemplaire : version, état, langue, prix d'achat, notes, alertes
import { init as portfolio } from './portfolio.js'; // en-tête, barre d'outils et menu « ⋯ » de la collection, export
import { init as sets } from './sets.js';         // séries à compléter (volet d'Explorer)
import { init as sealed } from './sealed.js';     // produits scellés (volet d'Explorer, cotes, fiche)
import { init as releases } from './releases.js'; // sorties : calendrier, nouveautés et exclusifs (volet d'Explorer)
import { init as explore } from './explore.js';   // onglet Explorer : Séries | Scellés | Sorties | Tendances
import { init as decks } from './decks.js';       // decks
import { init as lists } from './lists.js';       // listes « Je cherche » / « J'échange », partage par lien et QR, comparateur
import { init as frPrint } from './fr-print.js';    // impression française reconnue au scan (ligne sous le prix)
import { init as printLang } from './print-lang.js'; // illustration VF / VO sur la fiche (Pokémon, Magic)
import { init as langAdj } from './lang-adj.js';     // décote par langue réglée par l'utilisateur (menu « ⋯ » de la collection)
import { init as session } from './session.js';     // session de scan : bandeau, récapitulatif exportable, offre de rachat, historique

export function initFeatures(app) {
  for (const [name, init] of [['my-copy', myCopy], ['portfolio', portfolio], ['sets', sets], ['sealed', sealed], ['releases', releases], ['explore', explore], ['decks', decks], ['lists', lists], ['fr-print', frPrint], ['print-lang', printLang], ['lang-adj', langAdj], ['session', session]]) {
    try { init(app); } catch (e) { console.error(`Module ${name} :`, e); }
  }
}
