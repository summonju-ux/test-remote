// Noms français des cartes Pokémon qui ne sont pas des espèces (Dresseurs, Énergies, Objets) : data/pokemon-fr-noms.json,
// { « Mashynn » : « Iono » }, déduits des impressions françaises de data/pokemon-fr-cards.json (TCGdex).
//   node build-pokemon-fr-noms.mjs
import fs from 'node:fs';
import { expandFr } from '../js/fr-cards.js';
const fold = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const read = (f) => JSON.parse(fs.readFileSync(new URL(`../data/${f}.json`, import.meta.url), 'utf8'));
const en = new Map(read('pokemon').cards.map((c) => [c[0], c[1]]));
const species = new Set(Object.keys(read('pokemon-fr')).map((x) => x.toLowerCase()));
const votes = new Map();
for (const c of expandFr(read('pokemon-fr-cards'))) {
  const e = en.get(c.enId), f = String(c.name || '').trim();
  if (!e || !f || fold(e) === fold(f) || /niv\.|♀|♂/i.test(f)) continue;
  if (f.toLowerCase().split(/[\s-]+/).some((w) => species.has(w))) continue; // espèces : déjà dans pokemon-fr.json
  const v = votes.get(f) || votes.set(f, new Map()).get(f);
  v.set(e, (v.get(e) || 0) + 1);
}
const total = (v) => [...v.values()].reduce((x, y) => x + y, 0); // le nom le plus courant en premier
const out = {};
for (const [f, v] of [...votes].sort((a, b) => total(b[1]) - total(a[1]) || a[0].localeCompare(b[0], 'fr'))) out[f] = [...v].sort((a, b) => b[1] - a[1])[0][0];
fs.writeFileSync(new URL('../data/pokemon-fr-noms.json', import.meta.url), JSON.stringify(out));
console.log(Object.keys(out).length, 'noms');
