// Relie les cartes Pokémon de pokemontcg.io (id « sv3pt5-199 ») aux produits Cardmarket (idProduct),
// pour lire leurs prix dans le « price guide » public et quotidien de Cardmarket.
//
// Cardmarket ne publie ni numéro de carte ni nom d'extension, seulement
//   { idProduct, name: « Charizard [Energy Burn | Fire Spin] », idExpansion, dateAdded }.
// Méthode :
//  1. clé d'une carte = premier mot du nom + attaques et talents triés (« charizard:energy burn|fire spin ») ;
//     dresseurs et énergies : le nom complet ;
//  2. chaque extension pokemontcg.io est associée à l'extension Cardmarket qui partage le plus de clés
//     (indice de Jaccard). Entre deux candidates proches (anglaise / japonaise…), la cote pokemontcg.io
//     départage quand elle est nette, sinon l'extension créée en premier (l'anglaise pour les anciennes) ;
//     les sous-ensembles (Trainer Gallery, Galarian Gallery, Shiny Vault…) rejoignent l'extension principale ;
//  3. dans une extension, mêmes clés triées par numéro ↔ produits triés par idProduct (ordre d'ajout).
//     Quand Cardmarket a plus de produits que de cartes (sans ombre, 1re édition, promos ajoutées avant ou
//     après la sortie…), on garde ceux ajoutés avec le gros de l'extension ;
//  4. clés sans correspondance (noms d'attaques traduits du japonais sur Cardmarket avant la sortie) :
//     second passage par nom complet, dans la même extension seulement ;
//  5. contrôle de vraisemblance avec la cote (ancienne) de pokemontcg.io : un écart aberrant retire le lien,
//     et une extension où plus d'un tiers des liens contrôlés sont aberrants n'est pas reliée du tout.
//     Mieux vaut pas de prix qu'un prix d'une autre version.
// Fonction pure (aucun accès réseau) : utilisée par build-pokemon-map.mjs.

export const fold = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
/** Valeur robuste d'une cote : médiane des valeurs positives (tendance, moyenne, moyenne 30 j). */
export function robust(...v) {
  const l = v.filter((x) => typeof x === 'number' && x > 0).sort((a, b) => a - b);
  return l.length ? l[(l.length - 1) >> 1] : 0;
}
const species = (name) => fold(name).split(' ')[0];
const SKIP = /^(Online|Live) Code Card/i;

/** Clé Cardmarket : « Charizard [Energy Burn | Fire Spin] » -> « charizard:energy burn|fire spin ». */
export function keyCM(name) {
  // dernier groupe entre crochets : « Bastiodon [GL] Lv.41 [Bounce Back | Smack Attack] »
  const m = /^(.*?)\s*\[([^[\]]*)\]\s*$/.exec(String(name));
  if (!m) return 'T:' + fold(String(name).replace(/\s*\((?:V\.\d+|[^)]*Deck[^)]*)\)\s*$/i, ''));
  return species(m[1]) + ':' + m[2].split('|').map(fold).filter((t) => t && !MARKERS.has(t)).sort().join('|');
}
// Mentions ajoutées par Cardmarket parmi les attaques (code de promo, « Prime », « Prism Star »…)
const MARKERS = new Set(['sv', 'prism', 'mep', 'prime', 'special', '151', '30', '30c', 'base set', 'e card', 'bw', 'xy', 'sv2d']);
/** Clé pokemontcg.io (pokemon-tcg-data) : mêmes éléments. */
export function keyPT(c) {
  const atk = [...(c.abilities || []), ...(c.attacks || [])].map((a) => fold(a.name)).filter(Boolean);
  if (!atk.length) return 'T:' + fold(c.name);
  return species(c.name) + ':' + atk.sort().join('|');
}
/** Clé de secours : nom complet (« Mega Golisopod ex »). */
const nameCM = (name) => 'N:' + fold(String(name).replace(/\s*\[[^[\]]*\]\s*$/, '').replace(/\[([^[\]]*)\]/g, ' $1 ').replace(/\s+Lv\.\s*\d+/i, '').replace(/\s*\([^)]*\)\s*$/, ''));
const namePT = (c) => 'N:' + fold(c.name);

const numOrder = (a, b) => ((a._setRank || 0) - (b._setRank || 0)) || String(a.number).localeCompare(String(b.number), 'en', { numeric: true });
const RATIO = 8;          // écart toléré entre la cote ancienne et celle du jour (même règle que One Piece / Lorcana)
const MIN_REF = 1;        // sous 1 €, les cotes sont trop bruitées pour contrôler quoi que ce soit
const AMBIGUOUS = 3;      // écart toléré quand Cardmarket a plusieurs versions et pokemontcg.io une seule
const UNRELIABLE = 0.92;  // écart médian (log) au-delà duquel la cote pokemontcg.io d'une extension ne vaut rien (×2,5)
const lr = (a, b) => Math.abs(Math.log(a / b));
const DAY = 86400e3;

/** Raretés qui existent aussi en « reverse holo » (à partir de Legendary Collection, 2002). */
const REVERSE_RARITY = /^(Common|Uncommon|Rare|Rare Holo)$/;

/**
 * @param sets       [{ id, name, releaseDate, total }] (pokemon-tcg-data sets/en.json)
 * @param cardsBySet { setId: [card] } (pokemon-tcg-data cards/en/<set>.json)
 * @param products   produits Cardmarket (products_singles_6.json)
 * @param priceOf    Map idProduct -> cote du jour (robust(trend, avg, avg30))
 * @param ref        Map id pokemontcg -> cote pokemontcg.io (ancienne, robust(trendPrice, averageSellPrice, avg30)) ; peut être vide
 * @returns { map: { setId: { number: idProduct } }, reverse: [idProduct], stats, perSet }
 */
export function matchPokemon({ sets, cardsBySet, products, priceOf, ref }) {
  /* ---- Extensions Cardmarket : produits par clé, « lot principal » (date d'ajout la plus fréquente) ---- */
  const exps = new Map();
  for (const p of products) {
    if (SKIP.test(p.name)) continue;
    if (!exps.has(p.idExpansion)) exps.set(p.idExpansion, { id: p.idExpansion, products: [], keys: new Map() });
    const x = exps.get(p.idExpansion);
    x.products.push(p);
    const k = keyCM(p.name);
    if (!x.keys.has(k)) x.keys.set(k, []);
    x.keys.get(k).push(p);
  }
  for (const x of exps.values()) {
    x.products.sort((a, b) => a.idProduct - b.idProduct);
    for (const l of x.keys.values()) l.sort((a, b) => a.idProduct - b.idProduct);
    x.first = x.products[0].idProduct;
    const days = new Map();
    for (const p of x.products) { const d = String(p.dateAdded || '').slice(0, 10); days.set(d, (days.get(d) || 0) + 1); }
    const mode = [...days].sort((a, b) => b[1] - a[1])[0][0];
    const t0 = Date.parse(mode);
    // dans le lot principal : même jour (dates inconnues « 0000-00-00 » comprises) ou à moins d'une semaine
    x.main = (p) => { const d = String(p.dateAdded || '').slice(0, 10); return d === mode || (Number.isFinite(t0) && Math.abs(Date.parse(d) - t0) <= 7 * DAY); };
  }

  const cost = (c, p) => {
    const a = ref.get(c.id), b = priceOf.get(p.idProduct);
    return a >= MIN_REF && b > 0 ? lr(a, b) : null;
  };

  /** Paires carte ↔ produit pour un groupe de même clé. */
  function pairGroup(g, prods, x) {
    g.sort(numOrder);
    if (g.length !== prods.length) {
      const main = prods.filter(x.main);
      if (main.length === g.length || (main.length > g.length && main.length < prods.length)) prods = main;
    }
    if (g.length === prods.length) {
      let pairs = g.map((c, i) => [c, prods[i]]);
      // illustrations alternatives ajoutées dans le désordre : l'ordre des prix l'emporte s'il est nettement meilleur
      if (g.length > 1 && g.every((c) => ref.get(c.id) >= MIN_REF) && prods.every((p) => priceOf.get(p.idProduct) > 0)) {
        const gs = [...g].sort((a, b) => ref.get(a.id) - ref.get(b.id));
        const ps = [...prods].sort((a, b) => priceOf.get(a.idProduct) - priceOf.get(b.idProduct));
        const alt = gs.map((c, i) => [c, ps[i]]);
        const sum = (l) => l.reduce((s, [c, p]) => s + cost(c, p), 0);
        if (sum(alt) < sum(pairs) - 1.5) pairs = alt;
      }
      return { pairs, unique: g.length === 1 };
    }
    // Nombres différents : seule la première version (la version de base) peut être reliée, et
    // le contrôle de la cote est alors plus strict (voir AMBIGUOUS)
    return { pairs: [[g[0], prods[0]]], unique: false, ambiguous: true };
  }

  /** Liens de cartes pokemontcg.io vers une extension Cardmarket. */
  function link(list, x) {
    const out = [];
    const used = new Set();
    const pending = [];
    const groups = new Map();
    for (const c of list) { const k = keyPT(c); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(c); }
    for (const [k, g] of groups) {
      const prods = x.keys.get(k);
      if (!prods) { pending.push(...g); continue; }
      const r = pairGroup(g, prods, x);
      for (const [c, p] of r.pairs) { out.push({ c, p, unique: r.unique, ambiguous: r.ambiguous }); used.add(p.idProduct); }
    }
    // Second passage par nom complet, avec les produits restants de la même extension
    if (pending.length) {
      const byName = new Map();
      for (const p of x.products) {
        if (used.has(p.idProduct)) continue;
        const k = nameCM(p.name);
        if (!byName.has(k)) byName.set(k, []);
        byName.get(k).push(p);
      }
      const g2 = new Map();
      for (const c of pending) { const k = namePT(c); if (!g2.has(k)) g2.set(k, []); g2.get(k).push(c); }
      for (const [k, g] of g2) {
        const prods = byName.get(k);
        if (!prods || prods.length !== g.length) continue; // par nom : seulement quand le compte est exact
        g.sort(numOrder);
        g.forEach((c, i) => out.push({ c, p: prods[i], unique: g.length === 1, byName: true }));
      }
    }
    for (const l of out) l.e = cost(l.c, l.p);
    const errs = out.map((l) => l.e).filter((e) => e !== null).sort((a, b) => a - b);
    return { links: out, priced: errs.length, bad: errs.filter((e) => e > Math.log(RATIO)).length, median: errs.length ? errs[errs.length >> 1] : null };
  }

  /* ---- 1. Extension Cardmarket de chaque extension pokemontcg.io ---- */
  const setInfo = new Map(sets.map((s) => [s.id, s]));
  const listOf = (s) => (cardsBySet[s.id] || []).filter((c) => c && c.id && c.number);
  const choice = new Map();
  const perSet = [];
  const trace = new Map();
  for (const s of sets) {
    const list = listOf(s);
    const keys = new Set(list.map(keyPT));
    const cands = [];
    for (const x of exps.values()) {
      let n = 0;
      for (const k of keys) if (x.keys.has(k)) n++;
      if (n >= Math.min(3, keys.size)) cands.push({ x, n, jac: n / (keys.size + x.keys.size - n), cont: n / keys.size });
    }
    cands.sort((a, b) => b.jac - a.jac);
    if (!cands.length) continue;
    if (cands[0].jac >= 0.3) {
      // candidates : proches en Jaccard, ou contenant presque toutes les cartes (extension qui regroupe plus large)
      const close = cands.filter((c) => c.jac >= cands[0].jac - 0.12 || c.cont >= 0.9).slice(0, 6);
      for (const c of close) c.r = link(list, c.x);
      const med = (c) => (c.r.priced >= 5 ? c.r.median : null);
      // la cote départage si elle est nette : nettement plus proche, et proche tout court
      const priced = close.filter((c) => med(c) !== null).sort((a, b) => med(a) - med(b));
      let pick = [...close].sort((a, b) => (b.jac - a.jac >= 0.03 ? 1 : a.jac - b.jac >= 0.03 ? -1 : a.x.first - b.x.first))[0];
      if (priced.length && med(priced[0]) < 0.6) {
        const rivals = priced.filter((c) => c !== priced[0]);
        // nettement meilleure que toutes les autres, ou que le choix par Jaccard (qui a alors une cote)
        const clear = rivals.every((c) => med(c) - med(priced[0]) >= 0.3);
        if (clear || (med(pick) !== null && med(pick) - med(priced[0]) >= 0.3)) {
          pick = priced.filter((c) => med(c) - med(priced[0]) < 0.1).sort((a, b) => b.jac - a.jac)[0];
        }
      }
      // une extension dont la cote dit franchement autre chose n'est pas retenue
      if (pick.r.priced >= 3 && pick.r.bad / pick.r.priced > 1 / 3) { trace.set(s.id, 'cotes incompatibles'); continue; }
      choice.set(s.id, pick.x);
      trace.set(s.id, { jac: +pick.jac.toFixed(2), alt: close.filter((c) => c !== pick).map((c) => `${c.x.id}:${c.jac.toFixed(2)}/${med(c)?.toFixed(2) ?? '-'}`).join(' ') });
    } else {
      trace.set(s.id, 'sous-ensemble');
    }
  }
  // Sous-ensembles (Trainer Gallery, Galarian Gallery, Shiny Vault…) : l'extension, déjà retenue pour une
  // extension sortie le même jour, qui contient (presque) toutes leurs cartes.
  for (const s of sets) {
    if (choice.has(s.id) || trace.get(s.id) !== 'sous-ensemble') continue;
    const keys = new Set(listOf(s).map(keyPT));
    const siblings = new Set(sets.filter((o) => o.id !== s.id && o.releaseDate === s.releaseDate && choice.has(o.id)).map((o) => choice.get(o.id)));
    let best = null, bestC = 0;
    for (const x of siblings) {
      let n = 0;
      for (const k of keys) if (x.keys.has(k)) n++;
      if (n / keys.size > bestC) { bestC = n / keys.size; best = x; }
    }
    if (best && bestC >= 0.8) { choice.set(s.id, best); trace.set(s.id, { cont: +bestC.toFixed(2), sub: true }); }
  }

  /* ---- 2. Liens, extension Cardmarket par extension Cardmarket (sous-ensembles avec leur principale) ---- */
  const byExp = new Map();
  for (const [sid, x] of choice) { if (!byExp.has(x)) byExp.set(x, []); byExp.get(x).push(setInfo.get(sid)); }
  const map = {}, reverse = [];
  const stats = { cartes: 0, reliees: 0, retirees: 0, sansExtension: 0, sansProduit: 0, controlees: 0, sansControle: 0 };
  const linked = new Map();
  for (const [x, group] of byExp) {
    // principale d'abord (la plus grande), puis les sous-ensembles : l'ordre des numéros suit l'ordre d'ajout
    group.sort((a, b) => (a.releaseDate || '').localeCompare(b.releaseDate || '') || listOf(b).length - listOf(a).length);
    const list = [];
    group.forEach((s, i) => { for (const c of listOf(s)) { c._setRank = i; c._set = s.id; list.push(c); } });
    const r = link(list, x);
    // cote pokemontcg.io d'une extension sans rapport avec Cardmarket (ex. Base : cote de la 1re édition)
    const refBad = r.median !== null && r.priced >= 10 && r.median > UNRELIABLE;
    for (const l of r.links) {
      let ok = l.e === null || l.e <= Math.log(l.ambiguous ? AMBIGUOUS : RATIO);
      if (!ok && refBad && l.unique) ok = true; // version unique de la carte dans le lot principal : sûre
      if (!ok) { stats.retirees++; continue; }
      (map[l.c._set] ||= {})[l.c.number] = l.p.idProduct;
      if (REVERSE_RARITY.test(l.c.rarity || '') && (setInfo.get(l.c._set).releaseDate || '') >= '2002/05/24') reverse.push(l.p.idProduct);
      if (l.e !== null) stats.controlees++; else stats.sansControle++;
      linked.set(l.c._set, (linked.get(l.c._set) || 0) + 1);
    }
    for (const s of group) {
      const t = trace.get(s.id);
      perSet.push({ set: s.id, name: s.name, cards: listOf(s).length, exp: x.id, linked: linked.get(s.id) || 0, median: r.median === null ? null : +r.median.toFixed(2), refBad, ...t });
    }
  }
  for (const s of sets) {
    const n = listOf(s).length;
    stats.cartes += n;
    if (!choice.has(s.id)) { stats.sansExtension += n; perSet.push({ set: s.id, name: s.name, cards: n, exp: null, why: trace.get(s.id) || 'aucune' }); }
  }
  stats.reliees = [...linked.values()].reduce((a, b) => a + b, 0);
  stats.sansProduit = stats.cartes - stats.reliees - stats.retirees - stats.sansExtension;
  for (const l of Object.values(cardsBySet)) for (const c of l || []) { delete c._setRank; delete c._set; }
  return { map, reverse: [...new Set(reverse)].sort((a, b) => a - b), stats, perSet };
}
