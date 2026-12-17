# CardScan – scanner de cartes & cote Cardmarket

Application web installable sur téléphone (PWA). Elle sert à :

1. **scanner une carte** avec l'appareil photo : le nom est lu par OCR (Tesseract.js) ;
2. **voir son prix Cardmarket** (tendance, moyennes 1/7/30 jours, prix le plus bas…) avec une courbe du cours ;
3. **ouvrir la fiche Cardmarket** de la carte d'un seul geste ;
4. **gérer une collection** (stockée sur le téléphone), avec la valeur totale et un suivi de l'évolution à chaque actualisation des cotes.

Jeux pris en charge : **Pokémon** et **Magic: The Gathering**.

## D'où viennent les prix ?

Cardmarket ne délivre plus de clés d'API aux nouveaux développeurs. L'application passe donc par deux API publiques gratuites qui republient les prix Cardmarket en euros :

| Jeu | Source | Données Cardmarket |
|---|---|---|
| Pokémon | [pokemontcg.io](https://pokemontcg.io) | tendance, vente moyenne, prix bas, moyennes 1/7/30 j, reverse holo, lien produit |
| Magic | [Scryfall](https://scryfall.com/docs/api) | prix tendance normal et foil, lien produit |

Aucune clé ni aucun serveur ne sont nécessaires : tout tourne dans le navigateur.

## Lancer l'application

La caméra n'est accessible qu'en **HTTPS** (ou sur `localhost`).

- **En local** : `python3 -m http.server 8000`, puis ouvrir http://localhost:8000
- **Sur le téléphone** : publier le dossier sur un hébergeur statique en HTTPS (GitHub Pages, Netlify, Vercel…), ouvrir l'URL, puis « Ajouter à l'écran d'accueil ».

## Conseils de scan

- Placez le **nom de la carte dans la bande pointillée** en haut du cadre.
- Évitez les reflets (surtout sur les holos et les cartes sous sleeve).
- Si le nom est mal lu, corrigez-le dans le champ de recherche.
- Plusieurs éditions existent souvent : choisissez la bonne grâce à l'image, au set et au numéro.
- Pokémon : la base de pokemontcg.io est en anglais, donc tapez le nom anglais pour les cartes françaises dont le nom diffère (ex. « Dracaufeu » → « Charizard »). Magic : les noms français sont reconnus.

## Structure

```
index.html            interface
css/style.css         styles (mobile d'abord, thème sombre)
js/app.js             caméra, scan, affichage, collection
js/ocr.js             lecture du nom (Tesseract.js chargé à la demande)
js/api.js             recherche de cartes et prix Cardmarket (Scryfall / pokemontcg.io)
sw.js                 service worker (lancement hors ligne de l'interface)
manifest.webmanifest  installation sur l'écran d'accueil
```

## Pistes d'évolution

- Reconnaissance par l'image (embedding visuel) plutôt que par le nom, pour identifier directement l'édition.
- Synchronisation de la collection entre appareils (compte utilisateur + base de données).
- Alertes de prix (notification quand une carte dépasse un seuil).
- Autres jeux : Yu-Gi-Oh! (YGOPRODeck fournit aussi des prix Cardmarket), One Piece, Lorcana.
