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

## Option : portrait par Nano Banana (Gemini)
Un style « IA » peut être ajouté : la photo est envoyée à Nano Banana via un petit relais qui garde votre clé API secrète.
Mise en place : voir **`worker/README.md`**, puis renseigner `iaUrl` dans `config.js`.

## Mettre en ligne
GitHub Pages, Netlify ou Cloudflare Pages (gratuit) : déposez le dossier tel quel.

## Comment le portrait est fait (tout se passe sur le téléphone du client, gratuitement)
1. **Détourage** : le fond de la photo est retiré (modèle U²-Net, `models/u2netp.onnx`, 4,5 Mo).
2. **Dessin au trait par IA** (modèle Informative Drawings, licence MIT) :
   - *Portrait* (par défaut) : dessin détaillé du pelage (`models/croquis.onnx`, 6 Mo)
   - *Contours* : traits simples et nets (`models/trait.onnx`, 6 Mo)
   - *Pochoir* : aplats noirs calculés sans IA, pour du flex en une couleur
3. Comptez 5 à 15 secondes la première fois (chargement des modèles), puis quelques secondes par réglage.

Le site doit être servi en ligne (http/https) pour que l'IA fonctionne : ouvert en double-clic depuis le disque, seul le style Pochoir marche.

`vendor/imagetracer.js` : bibliothèque de vectorisation (domaine public, voir `vendor/imagetracer-LICENSE`).
