// Mode démo : une « caméra » virtuelle qui fait défiler de vraies cartes posées de travers
// sur une table. L'appli les analyse avec son vrai moteur (bords, reconnaissance, prix).

export const DEMO_CARDS = {
  pokemon: [
    'https://images.pokemontcg.io/base1/4_hires.png',    // Dracaufeu, Set de base
    'https://images.pokemontcg.io/sv3pt5/6_hires.png',   // Charizard ex, 151
    'https://images.pokemontcg.io/base1/2_hires.png',    // Tortank, Set de base
    'https://images.pokemontcg.io/neo1/9_hires.png',     // Lugia, Neo Genesis
    'https://images.pokemontcg.io/sv3pt5/25_hires.png',  // Pikachu, 151
  ],
  magic: [
    'https://cards.scryfall.io/normal/front/4/3/435589bb-27c6-4a6d-9d63-394d5092b9d8.jpg', // Lightning Bolt, M10
    'https://cards.scryfall.io/normal/front/d/5/d5806e68-1054-458e-866d-1f2470f682b2.jpg', // The One Ring, LTR
    'https://cards.scryfall.io/normal/front/a/9/a9738cda-adb1-47fb-9f4c-ecd930228c4d.jpg', // Ragavan, MH2
  ],
  // images hébergées avec l'appli (YGOPRODeck interdit l'affichage direct des siennes)
  yugioh: [
    'demo/yugioh-46986414.jpg', // Magicien Sombre
    'demo/yugioh-89631139.jpg', // Dragon Blanc aux Yeux Bleus
    'demo/yugioh-33396948.jpg', // Exodia le Maudit
  ],
  onepiece: [
    'demo/onepiece-OP01-120.jpg', // Shanks
    'demo/onepiece-OP05-119.jpg', // Monkey.D.Luffy
    'demo/onepiece-OP01-025.jpg', // Roronoa Zoro
  ],
  lorcana: [
    'demo/lorcana-crd_e74ef94562b9440e8dd95ada098728d6.jpg', // Mickey Mouse - Brave Little Tailor
    'demo/lorcana-crd_04bca46a8e2d4e9ba0fbdbfc6c99e51e.jpg', // Elsa - Spirit of Winter
    'demo/lorcana-crd_c32945ecfd3d44859d3af3841977a737.jpg', // Stitch - Rock Star
  ],
  riftbound: [
    'demo/riftbound-ogn-202-298.jpg', // Jinx, Rebel
    'demo/riftbound-ogn-066-298.jpg', // Ahri, Alluring
    'demo/riftbound-ogn-076-298.jpg', // Yasuo, Remorseful
  ],
};

const W = 720, H = 960; // « capteur » portrait
const DWELL = 9000;     // durée d'une carte, en ms

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous'; // nécessaire pour analyser les pixels
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function table(ctx) {
  // tapis de jeu bleu : contraste avec les bordures jaunes comme avec les cartes sombres
  const g = ctx.createLinearGradient(0, 0, W, H);
  g.addColorStop(0, '#3f78b5'); g.addColorStop(1, '#2f5f96');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.globalAlpha = 0.08; ctx.strokeStyle = '#1d3d63'; ctx.lineWidth = 2;
  for (let y = 0; y < H; y += 26) {
    ctx.beginPath();
    for (let x = 0; x <= W; x += 20) ctx.lineTo(x, y + 8 * Math.sin(x / 90 + y / 50));
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

export function startDemo(canvas, game) {
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const urls = DEMO_CARDS[game] || DEMO_CARDS.pokemon;
  const images = urls.map((u) => loadImage(u).catch(() => null));
  let stopped = false, raf = 0, pausedAt = null;
  let t0 = performance.now();
  // « réduire les animations » : chaque carte reste immobile, puis la suivante la remplace d'un coup
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  let drawn = '';
  // pose aléatoire mais stable pour chaque passage
  const poses = urls.map((_, i) => ({ rot: (i % 2 ? 1 : -1) * (8 + ((i * 37) % 20)), dx: ((i * 53) % 70) - 35, dy: ((i * 29) % 60) - 30 }));

  async function frame(now) {
    if (stopped) return;
    const t = (pausedAt ?? now) - t0, i = Math.floor(t / DWELL) % urls.length, p = (t % DWELL) / DWELL;
    const img = await images[i];
    if (stopped) return;
    const calm = still.matches;
    if (calm && drawn === `${i}:${!!img}`) { raf = requestAnimationFrame(frame); return; } // image figée : rien à redessiner
    drawn = calm ? `${i}:${!!img}` : '';
    table(ctx);
    if (img) {
      // entrée par la droite, pause, sortie par la gauche
      const ease = (x) => 1 - (1 - x) ** 3;
      const slide = calm ? 0 : p < 0.12 ? 1 - ease(p / 0.12) : p > 0.88 ? -ease((p - 0.88) / 0.12) : 0;
      const pose = poses[i];
      const ch = H * 0.58, cw = ch * 63 / 88;
      const wobble = calm ? 0 : Math.sin(t / 700) * 0.6;
      ctx.save();
      ctx.translate(W / 2 + pose.dx + slide * W * 1.1, H / 2 + pose.dy);
      ctx.rotate(((pose.rot + wobble) * Math.PI) / 180);
      ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = 24; ctx.shadowOffsetY = 10;
      const r = cw * 0.045;
      ctx.beginPath();
      ctx.roundRect(-cw / 2, -ch / 2, cw, ch, r);
      ctx.fillStyle = '#000'; ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.clip();
      ctx.drawImage(img, -cw / 2, -ch / 2, cw, ch);
      ctx.restore();
      // léger reflet de lumière
      const gl = ctx.createRadialGradient(W * 0.3, H * 0.25, 10, W * 0.3, H * 0.25, W * 0.5);
      gl.addColorStop(0, 'rgba(255,255,255,.18)'); gl.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = gl; ctx.fillRect(0, 0, W, H);
    }
    raf = requestAnimationFrame(frame);
  }
  raf = requestAnimationFrame(frame);
  return {
    stop() { stopped = true; cancelAnimationFrame(raf); },
    /** Fige la table (fiche ouverte, utilisateur qui lit) ; resume() reprend là où elle s'était arrêtée. */
    pause() { if (pausedAt === null) pausedAt = performance.now(); },
    resume() { if (pausedAt !== null) { t0 += performance.now() - pausedAt; pausedAt = null; } },
    get paused() { return pausedAt !== null; },
  };
}
