#!/usr/bin/env node
/**
 * Images nettes des cartes Yu-Gi-Oh! (fiche, grille de la collection, Séries) : data/yugioh-hd/<id>.avif, 320 px.
 *
 * YGOPRODeck demande de ne pas afficher ses images en lien direct (risque de blocage de l'adresse IP) mais de
 * les héberger soi-même : on les télécharge une fois, on les réduit, et l'appli les sert comme les miniatures
 * (data/yugioh/<id>.webp, 100 px, qui restent l'image de secours et celle des listes).
 *
 * Incrémental : seules les cartes sans image nette sont téléchargées (nouvelles cartes de la base).
 *   cd tools && node build-yugioh-hd.mjs        (MAX=… pour limiter le nombre de téléchargements)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, '..', 'data', 'yugioh');
const OUT = path.join(here, '..', 'data', 'yugioh-hd');
const W = 320, QUALITY = 45;
const CONC = 4;
const MAX = Number(process.env.MAX) || Infinity;

fs.mkdirSync(OUT, { recursive: true });
const ids = fs.readdirSync(SRC).filter((f) => /^\d+\.webp$/.test(f)).map((f) => f.slice(0, -5));
const todo = ids.filter((id) => !fs.existsSync(path.join(OUT, `${id}.avif`))).slice(0, MAX);
console.log(`${ids.length} cartes, ${todo.length} images à faire`);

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

let done = 0, miss = 0, i = 0;
async function worker() {
  while (i < todo.length) {
    const id = todo[i++];
    const buf = await get(`https://images.ygoprodeck.com/images/cards/${id}.jpg`);
    if (!buf) { miss++; continue; }
    try {
      const out = await sharp(buf).resize(W).avif({ quality: QUALITY, effort: 5 }).toBuffer();
      fs.writeFileSync(path.join(OUT, `${id}.avif`), out);
      done++;
    } catch { miss++; }
    if ((done + miss) % 500 === 0) console.log(`${done + miss}/${todo.length} (${miss} manquantes)`);
    await sleep(100); // rythme poli : ~4 images à la fois, une pause entre chaque
  }
}
await Promise.all(Array.from({ length: CONC }, worker));
console.log(`fini : ${done} images, ${miss} manquantes`);
