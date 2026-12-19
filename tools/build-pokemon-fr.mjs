// Construit data/pokemon-fr.json : table nom français -> nom anglais des espèces Pokémon,
// pour que la recherche accepte « Dracaufeu » (les sources de prix ne connaissent que l'anglais).
// Source : jeu de données ouvert de PokéAPI (pokemon_species_names.csv, langue 5 = fr, 9 = en).
// Usage : node build-pokemon-fr.mjs   (ou npm run pokemon-fr)
import { writeFile } from 'node:fs/promises';

const SOURCE = 'https://raw.githubusercontent.com/PokeAPI/pokeapi/master/data/v2/csv/pokemon_species_names.csv';
const FR = '5', EN = '9';

function parseCsv(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const res = await fetch(SOURCE);
if (!res.ok) throw new Error(`HTTP ${res.status}`);
const rows = parseCsv(await res.text()).slice(1);
const fr = new Map(), en = new Map();
for (const [id, lang, name] of rows) {
  if (lang === FR) fr.set(id, name.trim());
  if (lang === EN) en.set(id, name.trim());
}
const out = {};
for (const [id, name] of fr) {
  const english = en.get(id);
  if (name && english && name !== english) out[name] = english;
}
const sorted = Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b, 'fr')));
await writeFile(new URL('../data/pokemon-fr.json', import.meta.url), JSON.stringify(sorted));
console.log(`${Object.keys(sorted).length} noms français -> anglais écrits dans data/pokemon-fr.json`);
