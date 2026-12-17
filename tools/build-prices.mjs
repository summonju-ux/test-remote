// Rafraîchit seulement les prix Cardmarket de One Piece et Lorcana (sans recalculer les empreintes).
//   node build-prices.mjs onepiece|lorcana
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writePrices } from './build-index.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const game = process.argv[2];
if (!['onepiece', 'lorcana'].includes(game)) { console.error('Usage : node build-prices.mjs onepiece|lorcana'); process.exit(1); }
const base = JSON.parse(fs.readFileSync(path.join(here, '..', 'data', `${game}.json`), 'utf8'));
await writePrices(game, base.cards.map((c) => c[4]).filter(Boolean));
