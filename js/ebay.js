// Lien « Ventes réussies sur eBay » d'une carte : recherche eBay France filtrée sur les annonces vendues.
// Aucune donnée eBay n'est lue par l'appli : c'est un simple lien, ouvert dans un nouvel onglet.
//
// Affiliation (eBay Partner Network) : renseignez EBAY.campid avec l'identifiant de campagne reçu à l'inscription
// sur partnernetwork.ebay.com. Le lien porte alors les paramètres de suivi, il est marqué rel="sponsored" et
// l'appli affiche « lien affilié ». Laissé vide, le lien est neutre.

export const EBAY = {
  host: 'www.ebay.fr',
  campid: '',                     // ex. '5338123456' (10 chiffres, fourni par eBay Partner Network)
  rotation: '709-53476-19255-0',  // identifiant de rotation d'eBay France (à vérifier dans le tableau de bord EPN)
  siteid: '71',                   // eBay France
};

/** Mots-clés de langue ajoutés à la recherche eBay (titres d'annonces : « VF », « FR », « anglais »…). */
export const EBAY_LANG = { fr: ' (fr,vf,français,francais)', en: ' (en,eng,anglais,english,vo)', ja: ' (jp,jap,japonais,japanese)' };

export const ebayAffiliate = () => /^\d{6,12}$/.test(EBAY.campid);

/** Mots-clés de recherche : nom + numéro (ou code d'édition), selon le jeu. */
export function ebayQuery(card) {
  // VO : nom anglais (titre habituel des annonces de cartes anglaises) ; sinon le nom français d'abord
  const name = String((card.printLang === 'en' ? card.name : card.nameFr || card.name) || '').trim();
  const num = String(card.number || '').trim();
  if (card.kind === 'sealed') return name;
  switch (card.game) {
    case 'yugioh': case 'onepiece': // code d'édition (« LOB-FR005 », « OP01-001 ») seulement
      return /^[A-Z0-9]{2,6}-[A-Z]{0,3}\d{1,4}[A-Z]?$/i.test(num) ? `${num} ${name}` : name;
    case 'magic': return `${name} ${String(card.set || '').trim()}`.trim();
    default: return num ? `${name} ${num}` : name;
  }
}

/** URL des ventes réussies (annonces vendues, les plus récentes d'abord). */
export function ebaySoldUrl(card) {
  const u = new URL(`https://${EBAY.host}/sch/i.html`);
  // VF / VO choisie (ou reconnue) : annonces qui la mentionnent (eBay : « (a,b) » = a OU b)
  const lang = card.kind !== 'sealed' ? EBAY_LANG[card.printLang] || '' : '';
  u.searchParams.set('_nkw', `${ebayQuery(card).slice(0, 120 - lang.length)}${lang}`);
  u.searchParams.set('LH_Sold', '1');
  u.searchParams.set('LH_Complete', '1');
  u.searchParams.set('_sop', '13'); // fin la plus récente
  if (ebayAffiliate()) {
    u.searchParams.set('mkcid', '1');
    u.searchParams.set('mkrid', EBAY.rotation);
    u.searchParams.set('siteid', EBAY.siteid);
    u.searchParams.set('campid', EBAY.campid);
    u.searchParams.set('toolid', '10001');
    u.searchParams.set('mkevt', '1');
  }
  return u.href;
}
