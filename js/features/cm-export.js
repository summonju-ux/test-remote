// Export des cartes manquantes vers Cardmarket (utilisé par js/features/sets.js et js/features/decks.js).
// Format de la liste : celui que Cardmarket accepte quand on colle une liste dans une liste de Wants
// (Achats > Mes Wants > ajouter une liste) : une carte par ligne, « quantité nom ». Pour One Piece, Cardmarket
// demande aussi le numéro de la carte après le nom, sans parenthèses (« 1 Monkey.D.Luffy OP01-024 »).
// La version exacte (extension, langue, état) se règle ensuite dans la liste de Wants, puis l'Assistant d'achat
// (Shopping Wizard) de Cardmarket cherche les vendeurs.
import { esc, CM_GAME, GAME_LABEL, toast } from '../core.js';

const ICON_CART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 4h2.2l2.3 11h10.2l2-8H7"/><circle cx="9.5" cy="19" r="1.4"/><circle cx="16.5" cy="19" r="1.4"/></svg>';
const ICON_DL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11M7 10.5l5 5 5-5M5 20h14"/></svg>';
const ICON_COPY = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></svg>';
export { ICON_CART };

/** Page des listes de Wants du jeu sur Cardmarket (connexion demandée par Cardmarket). */
export const wantsUrl = (game) => `https://www.cardmarket.com/fr/${CM_GAME[game] || 'Magic'}/Wants`;

/** Nom tel que Cardmarket le connaît (Magic : « Lightning Bolt (Foudre) » -> « Lightning Bolt »). */
function cmName(game, name) {
  let n = String(name || '').replace(/\s+/g, ' ').trim();
  if (game === 'magic') n = n.replace(/ \([^)]*\)$/, '');
  return n;
}

/**
 * Liste au format Wants de Cardmarket.
 * @param {string} game
 * @param {{ qty:number, name:string, number?:string }[]} lines
 */
export function wantsText(game, lines) {
  const m = new Map();
  for (const l of lines) {
    const qty = Math.max(1, Math.min(99, Math.round(Number(l.qty) || 1)));
    let label = cmName(game, l.name);
    if (!label) continue;
    if (game === 'onepiece') {
      const code = String(l.number || '').split(' ')[0].toUpperCase();
      if (/^[A-Z]+\d*-\d+$/.test(code)) label = `${label} ${code}`;
    }
    m.set(label, (m.get(label) || 0) + qty);
  }
  return [...m].map(([n, q]) => `${q} ${n}`).join('\n');
}

/** Copie dans le presse-papiers (repli : zone de texte temporaire) ; renvoie true si c'est fait. */
export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* refusé : repli */ }
  const ta = document.createElement('textarea');
  ta.value = text; ta.setAttribute('readonly', ''); ta.className = 'visually-hidden';
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* refusé */ }
  ta.remove();
  return ok;
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([`${text}\n`], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.hidden = true;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const slug = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'liste';

let seq = 0;
/**
 * Panneau « Acheter sur Cardmarket » rendu dans `host` (remplace son contenu).
 * @param {HTMLElement} host
 * @param {{ game:string, title:string, lines:{qty:number,name:string,number?:string}[], plain:string, cost:string, count:number }} o
 *   cost : HTML déjà échappé (coût estimé) ; plain : liste « texte simple » pour « Copier la liste ».
 */
export function renderBuyPanel(host, o) {
  const text = wantsText(o.game, o.lines);
  const id = `cmx-${++seq}`;
  const rows = text ? text.split('\n').length : 0;
  host.innerHTML = `<section class="cmx" data-game="${esc(o.game)}" aria-labelledby="${id}-h">
    <div class="cmx-head">
      <h3 class="cmx-title" id="${id}-h">Acheter sur Cardmarket</h3>
      <p class="cmx-sum"><strong>${o.count} carte${o.count > 1 ? 's' : ''}</strong> à trouver${o.cost ? ` · coût estimé <span class="price price--sm">${o.cost}</span>` : ''}</p>
    </div>
    <ol class="cmx-steps">
      <li>Copiez la liste ci-dessous : Cardmarket s'ouvre dans un nouvel onglet, sur vos listes d'achat (Wants) ${esc(GAME_LABEL[o.game] || '')}.</li>
      <li>Connectez-vous, créez une liste d'achat et collez-y la liste (ajout de cartes par liste).</li>
      <li>Réglez si besoin l'extension, la langue ou l'état, puis lancez l'Assistant d'achat pour trouver les vendeurs.</li>
    </ol>
    <label class="field cmx-field"><span class="field__label">Liste au format Cardmarket (${rows} ligne${rows > 1 ? 's' : ''})</span>
      <textarea class="cmx-text" rows="${Math.min(8, Math.max(3, rows))}" readonly spellcheck="false"${o.count !== rows && rows ? ` aria-describedby="${id}-m"` : ''} data-cmx-text>${esc(text)}</textarea></label>
      ${o.count !== rows && rows ? `<p class="cmx-merge" id="${id}-m">${o.count} carte${o.count > 1 ? 's' : ''} → ${rows} ligne${rows > 1 ? 's' : ''} : une ligne par nom de carte, quantités additionnées (les versions d'un même nom sont regroupées). Cardmarket ne reçoit que les noms : choisissez ensuite l'extension dans votre liste d'achat.</p>` : ''}
    <div class="cmx-actions">
      <button type="button" class="btn btn--primary cmx-go" data-cmx="open">${ICON_CART}<span>Copier et ouvrir Cardmarket</span></button>
      <button type="button" class="btn" data-cmx="txt">${ICON_DL}<span>Télécharger (.txt)</span></button>
      <button type="button" class="btn" data-cmx="plain">${ICON_COPY}<span>Copier la liste</span></button>
    </div>
    <p class="cmx-note">Le coût estimé additionne les cotes connues ; les prix réels dépendent des vendeurs, de l'état et des frais de port.</p>
  </section>`;
  const fail = () => {
    const ta = host.querySelector('[data-cmx-text]');
    if (ta) { ta.focus(); ta.select(); }
    toast('Copie impossible ici : la liste est sélectionnée, copiez-la à la main.', { tone: 'error' });
  };
  host.onclick = async (e) => {
    const b = e.target.closest('[data-cmx]');
    if (!b) return;
    const what = b.dataset.cmx;
    if (what === 'open') {
      // copie lancée avant l'ouverture de l'onglet (la page doit encore avoir le focus), onglet ouvert dans le geste
      const copied = copyText(text);
      window.open(wantsUrl(o.game), '_blank', 'noopener');
      if (await copied) toast(`Liste copiée (${rows} ligne${rows > 1 ? 's' : ''}) : collez-la dans une liste d'achat Cardmarket.`, { tone: 'success' });
      else fail();
    } else if (what === 'txt') {
      download(`cardmarket-${slug(o.title)}.txt`, text);
      toast('Fichier téléchargé.', { tone: 'success' });
    } else if (what === 'plain') {
      if (await copyText(o.plain)) toast(`Liste des manquantes copiée (${o.count} carte${o.count > 1 ? 's' : ''}).`, { tone: 'success' });
      else fail();
    }
  };
}
