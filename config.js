// =====================================================================
//  CONFIGURATION — modifiez uniquement ce fichier pour personnaliser le site
// =====================================================================
window.SITE_CONFIG = {
  nom: "L'Atelier Portrait Gravé",

  // Adresse qui reçoit les commandes (avec la photo en pièce jointe).
  // La toute première commande déclenche un e-mail d'activation de FormSubmit : cliquez sur le lien pour l'activer.
  email: "votre-adresse@exemple.fr",
  whatsapp: "33600000000",   // format international, sans + ni espaces (laisser vide pour masquer)
  instagram: "",             // ex. "atelier.portrait" (laisser vide pour masquer)

  // Portrait par IA (Nano Banana) : adresse de votre relais Cloudflare (voir worker/README.md).
  // Laisser vide pour ne pas proposer ce style.
  iaUrl: "",

  // Produits : "acrylique" = gravure (style Dessin), "textile" = thermocollage (style Pochoir)
  produits: [
    { id: "porte-cles", nom: "Porte-clés acrylique",        detail: "≈ 5 cm, gravé",                prix: 12, type: "acrylique" },
    { id: "plaque-a6",  nom: "Plaque acrylique 10 × 15 cm", detail: "avec socle bois",              prix: 25, type: "acrylique" },
    { id: "plaque-a5",  nom: "Plaque acrylique 15 × 20 cm", detail: "avec socle bois",              prix: 35, type: "acrylique" },
    { id: "tote",       nom: "Tote bag",                    detail: "coton, thermocollé",           prix: 18, type: "textile" },
    { id: "tshirt",     nom: "T-shirt",                     detail: "coton, thermocollé, XS à XXL", prix: 24, type: "textile" },
  ],

  delai: "5 à 10 jours, ou retrait sur un prochain marché",

  // Prochains marchés (date au format AAAA-MM-JJ). Les dates passées disparaissent toutes seules.
  marches: [
    { date: "2026-12-06", lieu: "Marché de Noël — Place de la Mairie", horaires: "9h – 18h" },
    { date: "2026-12-13", lieu: "Marché des créateurs — Halle couverte", horaires: "10h – 19h" },
    { date: "2026-12-20", lieu: "Marché de Noël — Centre-ville",         horaires: "9h – 19h" },
  ],
};
