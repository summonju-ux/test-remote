// =====================================================================
//  CONFIGURATION — modifiez uniquement ce fichier pour personnaliser le site
// =====================================================================
window.SITE_CONFIG = {
  nom: "L'Atelier Portrait Gravé",
  slogan: "Le portrait de votre compagnon, gravé sur acrylique ou thermocollé sur textile.",

  // Où arrivent les commandes
  email: "votre-adresse@exemple.fr",          // adresse qui reçoit les commandes
  whatsapp: "33600000000",                     // numéro au format international, sans + ni espaces
  instagram: "",                               // ex. "atelier.portrait" (laisser vide pour masquer)

  // Produits et prix (prix indicatifs : à adapter)
  produits: [
    { id: "porte-cles",  nom: "Porte-clés acrylique",       detail: "Acrylique 3 mm, ~5 cm, gravé une face",       prix: 12, type: "acrylique" },
    { id: "plaque-a6",   nom: "Plaque acrylique 10 × 15 cm", detail: "Acrylique transparent 3 mm, socle bois inclus", prix: 25, type: "acrylique" },
    { id: "plaque-a5",   nom: "Plaque acrylique 15 × 20 cm", detail: "Acrylique transparent 3 mm, socle bois inclus", prix: 35, type: "acrylique" },
    { id: "tote",        nom: "Tote bag thermocollé",       detail: "Coton naturel, impression flex/flock",        prix: 18, type: "textile" },
    { id: "tshirt",      nom: "T-shirt thermocollé",        detail: "Coton, tailles XS à XXL",                      prix: 24, type: "textile" },
  ],

  delai: "5 à 10 jours, ou retrait sur un prochain marché",

  // Vos prochains marchés (date au format AAAA-MM-JJ)
  marches: [
    { date: "2026-12-06", lieu: "Marché de Noël — Place de la Mairie", horaires: "9h – 18h" },
    { date: "2026-12-13", lieu: "Marché des créateurs — Halle couverte", horaires: "10h – 19h" },
    { date: "2026-12-20", lieu: "Marché de Noël — Centre-ville",         horaires: "9h – 19h" },
  ],
};
