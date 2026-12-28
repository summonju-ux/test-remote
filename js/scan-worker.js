// Fil de calcul du scanner : analyse des images et recherche dans les bases d'empreintes, hors du fil
// de l'affichage (la vidéo et les boutons restent fluides). Messages : voir js/recognizer.js (scanWorker).
import { analyzeFrame } from './scan-core.js';
import { bestMatches } from './hash.js';

const dbs = new Map(); // clé (jeu, « pokemon-fr »…) -> Uint32Array

self.onmessage = ({ data }) => {
  const { id, op } = data;
  try {
    let result;
    if (op === 'db') { dbs.set(data.key, data.db); result = true; }
    else if (op === 'analyze') result = analyzeFrame(data);
    else if (op === 'match') {
      const db = dbs.get(data.key);
      if (!db) throw new Error('base absente');
      result = bestMatches(db, data.hashes, data.top);
    } else throw new Error('opération inconnue');
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: e?.message || String(e) });
  }
};
