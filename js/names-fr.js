// Noms français pour la recherche, quand la source de cartes ne connaît que l'anglais.

/** Personnages Lorcana : nom français (plié : sans accents, minuscules) -> nom anglais des cartes. */
export const LORCANA_FR = {
  'dingo': 'Goofy', 'fee clochette': 'Tinker Bell', 'clochette': 'Tinker Bell', 'robin des bois': 'Robin Hood', 'raiponce': 'Rapunzel',
  'la reine': 'The Queen', 'reine de coeur': 'Queen of Hearts', 'la reine de coeur': 'Queen of Hearts', 'malefique': 'Maleficent', 'genie': 'Genie', 'le genie': 'Genie',
  'merlin l enchanteur': 'Merlin', 'cendrillon': 'Cinderella', 'la bete': 'Beast', 'bete': 'Beast', 'vaiana': 'Moana', 'madame mim': 'Madam Mim', 'pat hibulaire': 'Pete', 'hibulaire': 'Pete',
  'capitaine crochet': 'Captain Hook', 'crochet': 'Captain Hook', 'monsieur mouche': 'Mr. Smee', 'mouche': 'Mr. Smee', 'balthazar picsou': 'Scrooge McDuck', 'picsou': 'Scrooge McDuck', 'moustique': 'Arthur',
  'cruella d enfer': 'Cruella De Vil', 'cruella': 'Cruella De Vil', 'blanche neige': 'Snow White', 'winnie l ourson': 'Winnie the Pooh', 'winnie': 'Winnie the Pooh', 'mere gothel': 'Mother Gothel', 'gothel': 'Mother Gothel',
  'balai magique': 'Magic Broom', 'balai': 'Magic Broom', 'prince philippe': 'Prince Phillip', 'lady tremaine': 'Lady Tremaine', 'belle mere': 'Lady Tremaine', 'marraine': 'Fairy Godmother', 'bonne fee': 'Fairy Godmother',
  'tigrou': 'Tigger', 'porcinet': 'Piglet', 'bourriquet': 'Eeyore', 'coco lapin': 'Rabbit', 'maitre hibou': 'Owl', 'gourou': 'Roo', 'petit gourou': 'Roo', 'grand gourou': 'Kanga', 'jean christophe': 'Christopher Robin',
  'miss tick': 'Magica De Spell', 'pegase': 'Pegasus', 'hercule': 'Hercules', 'ralph': 'Wreck-It Ralph', 'les mondes de ralph': 'Wreck-It Ralph', 'felix': 'Fix-It Felix, Jr.', 'sa sucrerie': 'King Candy',
  'm indestructible': 'Mr. Incredible', 'monsieur indestructible': 'Mr. Incredible', 'elastigirl': 'Mrs. Incredible', 'mme indestructible': 'Mrs. Incredible', 'violette': 'Violet Parr', 'fleche': 'Dash Parr',
  'myster mask': 'Darkwing Duck', 'flagada jones': 'Launchpad', 'belle et la bete': 'Belle & Beast', 'clochard': 'Tramp', 'gadget': 'Gadget Hackwrench', 'jack': 'Monterey Jack', 'ruzor': 'Zipper',
  'petit jean': 'Little John', 'prince jean': 'Prince John', 'belle marianne': 'Maid Marian', 'marianne': 'Maid Marian', 'sherif de nottingham': 'Sheriff of Nottingham', 'grand mere tala': 'Gramma Tala', 'tala': 'Gramma Tala',
  'polochon': 'Flounder', 'eureka': 'Scuttle', 'roi triton': 'Triton', 'le roi triton': 'Triton', 'chat du cheshire': 'Cheshire Cat', 'chapelier fou': 'Mad Hatter', 'le chapelier': 'Mad Hatter', 'lapin blanc': 'White Rabbit',
  'big ben': 'Cogsworth', 'mme samovar': 'Mrs. Potts', 'madame samovar': 'Mrs. Potts', 'zip': 'Chip', 'tic': 'Chip', 'tac': 'Dale', 'rox': 'Tod', 'rouky': 'Copper', 'sulli': 'Sulley', 'bob razowski': 'Mike Wazowski', 'bouh': 'Boo', 'leon': 'Randall Boggs',
  'roi louie': 'King Louie', 'le roi louie': 'King Louie', 'bagheera': 'Bagheera', 'peine': 'Pain', 'panique': 'Panic', 'philoctete': 'Philoctetes', 'fifi': 'Dewey', 'riri': 'Huey', 'loulou': 'Louie', 'zaza': 'Webby Vanderquack',
  'baron karnage': 'Don Karnage', 'prof': 'Doc', 'atchoum': 'Sneezy', 'joyeux': 'Happy', 'simplet': 'Dopey', 'timide': 'Bashful', 'dormeur': 'Sleepy', 'grincheux': 'Grumpy', 'le prince charmant': 'Prince Charming', 'prince charmant': 'Prince Charming',
  'ombre de peter pan': 'Peter Pan\'s Shadow', 'tapis magique': 'Magic Carpet', 'tapis volant': 'Magic Carpet', 'cavalier sans tete': 'The Headless Horseman', 'la fee bleue': 'Blue Fairy', 'fee bleue': 'Blue Fairy', 'grand coquin': 'Honest John',
  'cri kee': 'Cri-Kee', 'criquet': 'Cri-Kee', 'yupi': 'Rajah', 'geppetto': 'Geppetto', 'bernard': 'Bernard', 'bianca': 'Miss Bianca', 'olaf': 'Olaf', 'capitaine amelia': 'Captain Amelia', 'dalmatien': 'Dalmatian Puppy', 'chiot dalmatien': 'Dalmatian Puppy',
  'pan pan': 'Thumper', 'clarabelle': 'Clarabelle', 'horace': 'Horace', 'roi des ombres': 'Dr. Facilier', 'docteur facilier': 'Dr. Facilier', 'seigneur des tenebres': 'The Horned King', 'finnick': 'Finnick',
};

/** Distance d'édition (lettre ajoutée, oubliée, changée, ou deux lettres inversées), arrêtée à max + 1. */
function typos(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let p2 = null, p = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const c = [i]; let low = i;
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, p2[j - 2] + 1);
      c.push(v); if (v < low) low = v;
    }
    if (low > max) return max + 1;
    p2 = p; p = c;
  }
  return p[b.length];
}
const allowed = (w) => (w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0);

/**
 * Noms les plus proches d'un texte mal tapé : chaque mot tapé doit ressembler à un mot du nom (1 faute dès 4 lettres,
 * 2 dès 8), ou le tout sans espaces ni tirets (« blueeyes »). names : textes déjà pliés (api.js, fold).
 * Renvoie les indices, du plus proche au plus éloigné.
 */
export function nearNames(query, names, max = 12) {
  const words = query.split(' ').filter(Boolean), glued = query.replace(/ /g, '');
  if (glued.length < 4) return [];
  const out = [], seen = new Map(), count = new Map();
  for (const n of names) count.set(n, (count.get(n) || 0) + 1);
  const single = (w) => w.replace(/(.)\1+/g, '$1'); // lettre doublée oubliée ou en trop (« lufy ») : demi-faute
  names.forEach((n, i) => {
    let s = seen.get(n);
    if (s === undefined) {
      const parts = n.split(' ');
      s = 0;
      for (const w of words) {
        let best = 9;
        for (const p of parts) { const lim = allowed(w); const d = p.startsWith(w) ? 0 : lim && single(p) === single(w) ? 0.5 : typos(w, p, lim); if (d <= lim && d < best) best = d; if (!best) break; }
        if (best === 9) { s = 9; break; }
        s += best;
      }
      if (s >= 9) { const g = n.replace(/ /g, ''); s = g.startsWith(glued) ? 1 : 9; if (s === 9 && glued.length >= 6) { const d = typos(glued, g, 2); if (d <= 2) s = d; } }
      seen.set(n, s);
    }
    // à fautes égales, la carte la plus souvent rééditée d'abord, puis le nom le plus court
    if (s < 9) out.push([s - Math.min(60, count.get(n)) / 200 + n.length / 1000, i]);
  });
  return out.sort((a, b) => a[0] - b[0]).slice(0, max).map((x) => x[1]);
}
