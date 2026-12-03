# Site — portraits d'animaux gravés sur acrylique & thermocollés

Site statique (HTML/CSS/JS, aucun serveur nécessaire) pour un exposant de marchés :
le client dépose la photo de son animal, voit un aperçu du portrait gravé, puis envoie sa commande par e-mail ou WhatsApp.

## Personnaliser
Tout se règle dans **`config.js`** : nom de l'atelier, e-mail, numéro WhatsApp, Instagram, produits et prix, délai, dates des marchés.

## Fonctionnalités
- **Studio d'aperçu** : 3 styles (Trait, Gravure tramée, Pochoir), réglages détails / luminosité / zoom, recadrage en glissant, formes rond / rectangle / cœur, prénom de l'animal, rendu sur plaque acrylique ou sur textile. La photo reste sur l'appareil du client.
- **Téléchargement du portrait** en PNG noir sur blanc (1200 px) : utile pour la Maker 4 (à importer dans Design Space) ou pour le flex de thermocollage.
- **Commande** : formulaire → message pré-rempli par e-mail ou WhatsApp, total indicatif, choix du retrait sur un marché ou envoi postal.
- **Agenda des marchés** : seules les dates à venir s'affichent.

## Mettre en ligne gratuitement
GitHub Pages (Settings → Pages → branche), Netlify ou Cloudflare Pages : il suffit de déposer le dossier.
