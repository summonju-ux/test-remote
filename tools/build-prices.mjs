// Rafraîchit les prix servis avec l'appli à partir du « price guide » Cardmarket du jour
// (sans recalculer les empreintes ni les liens carte ↔ produit).
//   NODE_USE_ENV_PROXY=1 node build-prices.mjs [pokemon|onepiece|lorcana|riftbound …]   (sans argument : les quatre)
//   npm run prices   (ces trois jeux + produits scellés des cinq jeux, voir package.json)
// Sorties : ../data/<jeu>-prices.json, ../data/landing-prices.json (cotes des cartes de la page de présentation)
// Liens carte ↔ produit : data/onepiece.json, data/lorcana.json, data/riftbound.json (5e colonne), data/pokemon-cm.json (build-pokemon-map.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePrices } from './build-index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(here, '..', 'data');
const read = (f) => JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8'));
const GAMES = ['pokemon', 'onepiece', 'lorcana', 'riftbound'];
const games = process.argv.slice(2).length ? process.argv.slice(2) : GAMES;
for (const g of games) if (!GAMES.includes(g)) { console.error(`Usage : node build-prices.mjs [${GAMES.join('|')} …]`); process.exit(1); }

for (const game of games) {
  if (game === 'pokemon') {
    const cm = read('pokemon-cm.json');
    await writePrices('pokemon', Object.values(cm.sets).flatMap((m) => Object.values(m)), cm.reverse);
  } else {
    await writePrices(game, read(`${game}.json`).cards.map((c) => c[4]).filter(Boolean));
  }
}

/* ---- Page de présentation (decouvrir.html) : cotes du jour des trois cartes de l'animation ---- */
// La page ne peut appeler que son propre site (CSP connect-src 'self') : la cote Magic (Scryfall,
// qui republie Cardmarket chaque jour) est donc relevée ici, le même jour que le price guide.
// Clés lues par js/decouvrir.js (champ « key » de CARDS) : ids pokemontcg pour Pokémon, « magic », « lorcana ».
const LANDING = { pokemon: ['sv8pt5-161', 'swsh7-215'], magic: 'ltr/246', lorcana: 'crd_e74ef94562b9440e8dd95ada098728d6' };
try {
  const out = {};
  const pkm = read('pokemon-prices.json'), cm = read('pokemon-cm.json');
  for (const id of LANDING.pokemon) {
    const cut = id.lastIndexOf('-');
    const pRow = pkm.prices[cm.sets[id.slice(0, cut)]?.[id.slice(cut + 1)]];
    if (pRow?.[2] > 0) out[id] = pRow[2];
  }
  const lor = read('lorcana-prices.json');
  const lRow = lor.prices[read('lorcana.json').cards.find((c) => c[0] === LANDING.lorcana)?.[4]];
  if (lRow?.[2] > 0) out.lorcana = lRow[2];
  const res = await fetch(`https://api.scryfall.com/cards/${LANDING.magic}`, { headers: { 'User-Agent': 'CardScanIndexer/1.0', Accept: 'application/json' } });
  const eur = res.ok ? Number((await res.json()).prices?.eur) : NaN;
  if (eur > 0) out.magic = eur;
  const date = [pkm.date, lor.date].sort()[0]; // la plus ancienne des sources
  fs.writeFileSync(path.join(DATA, 'landing-prices.json'), JSON.stringify({ date, prices: out }));
  console.log(`Page de présentation : ${JSON.stringify(out)} (${date})`);
} catch (e) {
  console.warn(`! Cotes de la page de présentation non mises à jour : ${e.message}`);
}
