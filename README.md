# Site — portraits d'animaux gravés sur acrylique & thermocollés

Une seule page, pensée pour le téléphone, en 3 étapes : **la photo → le support → les coordonnées → Envoyer**.

## Personnaliser
Tout se règle dans **`config.js`** : nom, e-mail qui reçoit les commandes, WhatsApp, Instagram, produits et prix, délai, dates des marchés.

## Ce que vous recevez à chaque commande (par e-mail, via FormSubmit)
- un tableau avec la commande (produit, quantité, total, prénom de l'animal, retrait, nom, téléphone…)
- `photo-originale.jpg` : la photo du client
- `portrait-xxx.png` : le portrait noir sur blanc (1200 px)
- `decoupe-xxx.svg` : le portrait vectorisé, à importer directement dans Cricut Design Space

**Première commande :** FormSubmit envoie un e-mail d'activation à votre adresse. Cliquez sur le lien, puis renvoyez une commande test.

## Mettre en ligne
GitHub Pages, Netlify ou Cloudflare Pages (gratuit) : déposez le dossier tel quel.

**Détourage automatique :** le fond de la photo est retiré dans le navigateur du client (modèle U²-Net, `models/u2netp.onnx`, ~4,5 Mo, exécuté avec `vendor/ort/`). Le site doit être servi en ligne (http/https) pour que le détourage fonctionne ; ouvert en double-clic depuis le disque, il fonctionne sans détourage.

`vendor/imagetracer.js` : bibliothèque de vectorisation (domaine public, voir `vendor/imagetracer-LICENSE`).
