// Premier lancement : trois écrans courts (ce que fait l'appli, choix du jeu, caméra expliquée avant
// la demande d'autorisation). Affiché seulement si la collection est vide et que l'accueil n'a jamais
// été vu ; jamais en mode démo (rien n'est écrit dans le stockage). On peut passer à tout moment.
import { esc, GAME_LABEL, GAMES } from './core.js';

const KEY = 'cardscan.onboarded.v1';

const seen = () => { try { return localStorage.getItem(KEY) !== null; } catch { return true; } };
const markSeen = (app) => { if (app.demo) return; try { localStorage.setItem(KEY, String(Date.now())); } catch { /* stockage plein : tant pis */ } };

const ICONS = {
  scan: '<svg aria-hidden="true" viewBox="0 0 48 48"><rect x="15" y="9" width="18" height="26" rx="2.5"/><path d="M6 15V9a3 3 0 0 1 3-3h6M33 6h6a3 3 0 0 1 3 3v6M42 33v6a3 3 0 0 1-3 3h-6M15 42H9a3 3 0 0 1-3-3v-6"/></svg>',
  cam: '<svg aria-hidden="true" viewBox="0 0 48 48"><path d="M6 16a3 3 0 0 1 3-3h6l3-4h12l3 4h6a3 3 0 0 1 3 3v19a3 3 0 0 1-3 3H9a3 3 0 0 1-3-3z"/><circle cx="24" cy="25" r="7"/></svg>',
};

function stepsHtml(game) {
  return [
    `<div class="onb__art">${ICONS.scan}</div>
     <h2 class="onb__title" id="onb-title-0" tabindex="-1">Scannez une carte. Connaissez sa cote.</h2>
     <p class="onb__text">CardScan reconnaît vos cartes à collectionner avec la caméra et affiche leur prix Cardmarket. Ajoutez-les à votre collection pour suivre sa valeur.</p>
     <ul class="onb__list"><li>Pokémon, Magic, Yu-Gi-Oh!, One Piece, Lorcana et Riftbound</li><li>Votre collection reste sur ce téléphone</li></ul>
     <div class="onb__actions"><button type="button" class="btn primary btn--block" data-onb-next>Commencer</button></div>`,
    `<h2 class="onb__title" id="onb-title-1" tabindex="-1">Quel jeu collectionnez-vous ?</h2>
     <p class="onb__text">Le scanner cherche dans les cartes de ce jeu. Vous pourrez en changer à tout moment en haut de l'écran.</p>
     <div class="onb__games" role="radiogroup" aria-labelledby="onb-title-1">${GAMES.map((g) => `<button type="button" role="radio" class="onb__game" data-game="${g}" data-onb-game="${g}" aria-checked="${g === game}" tabindex="${g === game ? 0 : -1}"><span class="game-dot" aria-hidden="true"></span>${esc(GAME_LABEL[g])}</button>`).join('')}</div>
     <div class="onb__actions"><button type="button" class="btn primary btn--block" data-onb-next>Continuer</button></div>`,
    `<div class="onb__art">${ICONS.cam}</div>
     <h2 class="onb__title" id="onb-title-2" tabindex="-1">Scanner avec la caméra</h2>
     <p class="onb__text">La carte est reconnue par son image et par son nom, directement sur votre téléphone : aucune photo n'est envoyée. Votre navigateur va vous demander l'autorisation d'utiliser la caméra.</p>
     <div class="onb__actions">
       <button type="button" class="btn primary btn--block" data-onb-cam>Activer la caméra</button>
       <button type="button" class="btn btn--block" data-onb-demo>Essayer la démo</button>
       <button type="button" class="btn btn--ghost btn--block" data-onb-search>Chercher une carte par son nom</button>
     </div>
     <p class="onb__more"><a href="decouvrir.html">Comment ça marche ?</a></p>`,
  ];
}

export function initOnboarding(app) {
  // lien de liste reçu (#liste=…) : la liste passe d'abord, l'accueil attendra la prochaine visite
  if (app.demo || seen() || app.state.collection.length || /^#liste=/.test(location.hash)) return;
  const dlg = document.createElement('dialog');
  dlg.className = 'onb';
  dlg.id = 'onboarding';
  dlg.setAttribute('aria-labelledby', 'onb-title-0');
  document.body.appendChild(dlg);
  let step = 0;

  const render = () => {
    const body = stepsHtml(app.state.game)[step];
    dlg.setAttribute('aria-labelledby', `onb-title-${step}`);
    dlg.innerHTML = `<div class="onb__inner">
      <div class="onb__top">
        <p class="onb__step">Étape ${step + 1} sur 3</p>
        <span class="onb__dots" aria-hidden="true">${[0, 1, 2].map((i) => `<span class="${i <= step ? 'on' : ''}"></span>`).join('')}</span>
        <button type="button" class="btn btn--ghost btn--sm onb__skip" data-onb-skip>Passer</button>
      </div>
      ${step ? '<button type="button" class="onb__back" data-onb-back>‹ Retour</button>' : ''}
      <div class="onb__body">${body}</div>
    </div>`;
    dlg.querySelector('.onb__title')?.focus({ preventScroll: true });
  };
  const finish = (then) => {
    markSeen(app);
    dlg.close();
    dlg.remove();
    then?.();
    // le focus ne doit pas retomber sur la page entière : action principale du scanner, sinon recherche
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body) return;
      const cam = document.querySelector('#btn-start-cam');
      (cam && cam.offsetParent ? cam : document.querySelector('#btn-scan'))?.focus({ preventScroll: true });
    });
  };

  dlg.addEventListener('cancel', (e) => { e.preventDefault(); finish(); }); // Échap = passer
  dlg.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.hasAttribute('data-onb-skip')) return finish();
    if (t.hasAttribute('data-onb-next')) { step = Math.min(2, step + 1); return render(); }
    if (t.hasAttribute('data-onb-back')) { step = Math.max(0, step - 1); return render(); }
    if (t.dataset.onbGame) {
      app.setGame(t.dataset.onbGame);
      dlg.querySelectorAll('[data-onb-game]').forEach((b) => { const on = b === t; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
      t.focus();
      return;
    }
    if (t.hasAttribute('data-onb-cam')) return finish(() => app.startCamera());
    if (t.hasAttribute('data-onb-demo')) return finish(() => app.startDemoMode());
    if (t.hasAttribute('data-onb-search')) return finish(() => app.focusSearch());
  });
  dlg.addEventListener('keydown', (e) => { // flèches dans le groupe de jeux
    const g = e.target.closest('[data-onb-game]');
    if (!g || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const all = [...dlg.querySelectorAll('[data-onb-game]')];
    const i = (all.indexOf(g) + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + all.length) % all.length;
    all[i].click();
  });

  render();
  dlg.showModal();
  dlg.querySelector('.onb__title')?.focus({ preventScroll: true });
}
