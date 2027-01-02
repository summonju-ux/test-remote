#!/usr/bin/env node
/**
 * Images nettes hébergées avec l'appli (fiche, grilles, Séries) : data/<jeu>-hd/<id>.avif.
 *   Yu-Gi-Oh! : 320 px, d'après YGOPRODeck, qui demande de ne pas afficher ses images en lien direct (risque de
 *               blocage de l'adresse IP) mais de les héberger soi-même.
 *   Lorcana   : 400 px (texte des cartes plus fin), d'après Lorcast ; l'appli ne dépend plus de son serveur d'images.
 * Les miniatures (data/<jeu>/<id>.webp, 100 px) restent l'image des listes et l'image de secours.
 *
 * Incrémental : seules les cartes sans image nette sont téléchargées (nouvelles cartes de la base).
 *   cd tools && node build-hd-images.mjs yugioh lorcana     (MAX=… pour limiter le nombre de téléchargements)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const GAMES = {
  yugioh: { w: 320, re: /^\d+\.webp$/, url: (id) => `https://images.ygoprodeck.com/images/cards/${id}.jpg` },
  lorcana: { w: 400, re: /^crd_[0-9a-f]+\.webp$/, url: (id) => `https://cards.lorcast.io/card/digital/large/${id}.avif` },
};
const QUALITY = 45;
const CONC = 4;
const MAX = Number(process.env.MAX) || Infinity;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url) {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(url, { headers: { 'user-agent': 'CardScan image build' } });
      if (r.status === 404) return null;
      if (r.ok) return Buffer.from(await r.arrayBuffer());
      await sleep(2000 * (i + 1));
    } catch { await sleep(2000 * (i + 1)); }
  }
  return null;
}

async function build(game) {
  const g = GAMES[game];
  if (!g) throw new Error(`jeu inconnu : ${game}`);
  const SRC = path.join(here, '..', 'data', game), OUT = path.join(here, '..', 'data', `${game}-hd`);
  fs.mkdirSync(OUT, { recursive: true });
  const ids = fs.readdirSync(SRC).filter((f) => g.re.test(f)).map((f) => f.slice(0, -5));
  const todo = ids.filter((id) => !fs.existsSync(path.join(OUT, `${id}.avif`))).slice(0, MAX);
  console.log(`${game} : ${ids.length} cartes, ${todo.length} images à faire`);
  let done = 0, miss = 0, i = 0;
  async function worker() {
    while (i < todo.length) {
      const id = todo[i++];
      const buf = await get(g.url(id));
      if (!buf) { miss++; continue; }
      try {
        const out = await sharp(buf).resize(g.w).avif({ quality: QUALITY, effort: 5 }).toBuffer();
        fs.writeFileSync(path.join(OUT, `${id}.avif`), out);
        done++;
      } catch { miss++; }
      if ((done + miss) % 500 === 0) console.log(`${done + miss}/${todo.length} (${miss} manquantes)`);
      await sleep(100); // rythme poli : ~4 images à la fois, une pause entre chaque
    }
  }
  await Promise.all(Array.from({ length: CONC }, worker));
  console.log(`${game} fini : ${done} images, ${miss} manquantes`);
}

const games = process.argv.slice(2);
for (const game of games.length ? games : Object.keys(GAMES)) await build(game);
