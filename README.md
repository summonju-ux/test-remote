# CardScan – scanner de cartes & cote Cardmarket

Application web installable sur téléphone (PWA). Elle sert à :

1. **scanner une carte** avec l'appareil photo : elle est **reconnue par son image** parmi toutes les cartes existantes (≈ 20 700 cartes Pokémon, ≈ 51 400 illustrations Magic, ≈ 14 800 illustrations Yu-Gi-Oh!, ≈ 4 400 One Piece, ≈ 3 500 Lorcana, ≈ 1 400 Riftbound), directement sur le téléphone ;
2. **voir son prix Cardmarket** (tendance, moyennes 1/7/30 jours, prix le plus bas…) avec une courbe du cours ;
3. **ouvrir la fiche Cardmarket** de la carte d'un seul geste ;
4. **gérer une collection** (stockée sur le téléphone), avec la valeur totale et un suivi de l'évolution à chaque actualisation des cotes.

Jeux pris en charge : **Pokémon**, **Magic: The Gathering**, **Yu-Gi-Oh!**, **One Piece Card Game**, **Disney Lorcana** et **Riftbound**.

## Fonctionnalités

En plus du scan et de la cote, l'appli propose (tout reste stocké sur le téléphone, sans compte) :

- **Mon exemplaire** (fiche d'une carte) : prix par version ou finition quand la carte en a plusieurs (normale, foil, reverse holo, parallèle…), état de la carte au barème Cardmarket (NM, EX, GD, LP, PL, PO) avec un coefficient indicatif appliqué au prix tendance (100 %, 85 %, 70 %, 55 %, 40 %, 25 %), langue, prix d'achat unitaire et notes.
- **Alertes de prix** : un seuil « au-dessus de » et/ou « en dessous de » par carte (dans la collection ou non). Les alertes sont vérifiées à chaque « Actualiser les cotes » (et, pour les cartes hors collection, au plus toutes les 12 h), avec une notification du téléphone si elle est autorisée.
- **Valeur de la collection** : courbe de la valeur jour après jour (7 j, 30 j, 1 an, tout), plus-value latente par rapport aux prix d'achat, statistiques (répartition par jeu, cartes les plus chères, plus fortes variations), recherche, filtres (jeu, cartes / scellés…) et tri (valeur, nom, ajout récent, plus-value, variation de cote).
- **Sauvegarde et export** : export CSV (séparateur « ; », pour un tableur) et sauvegarde JSON de la collection, de l'historique de sa valeur, des alertes et des decks, à restaurer sur le même appareil ou un autre.
- **Séries** (onglet) : les extensions d'un jeu, celles où l'on possède des cartes en tête avec leur progression ; le détail d'une extension carte par carte (possédées, manquantes, valeur de mes cartes, coût pour compléter).
- **Decks** (onglet) : créer, renommer, dupliquer des decks, y ajouter des cartes depuis leur fiche ou par recherche, importer / copier une liste (« 4 Nom de la carte » par ligne) ; valeur du deck, cartes manquantes dans la collection et coût estimé pour le compléter.
- **Produits scellés** (onglet « Scellés ») : boosters, displays, coffrets (ETB…), decks, tins… de chaque jeu avec leur prix Cardmarket (tendance, prix bas, vente moyenne), tirés du price guide public de Cardmarket copié dans `data/sealed-<jeu>.json`. Un produit s'ajoute à la collection comme une carte. Cardmarket ne publie pas de moyennes 7 / 30 jours pour les produits scellés.

## D'où viennent les prix ?

Cardmarket ne délivre plus de clés d'API aux nouveaux développeurs. L'application passe donc par des API publiques gratuites qui republient les prix Cardmarket en euros, et par le « price guide » public de Cardmarket :

| Jeu | Source | Données Cardmarket |
|---|---|---|
| Pokémon | [price guide Cardmarket](https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_6.json) (fichier quotidien), cartes et images via [pokemontcg.io](https://pokemontcg.io) | tendance, vente moyenne, prix bas, moyennes 1/7/30 j, reverse holo |
| Magic | [Scryfall](https://scryfall.com/docs/api) | prix tendance normal et foil, lien produit |
| Yu-Gi-Oh! | [YGOPRODeck](https://ygoprodeck.com/api-guide/) | prix Cardmarket le plus bas toutes éditions confondues, liste des éditions |
| One Piece, Lorcana | [price guide Cardmarket](https://downloads.s3.cardmarket.com/productCatalog/priceGuide/price_guide_18.json) (fichier quotidien), cartes via [optcgapi.com](https://optcgapi.com) et [Lorcast](https://lorcast.com) | tendance, vente moyenne, prix bas, moyennes 1/7/30 j, tendance foil, par version (normale, parallèle, Enchanted…) |

Aucune clé ni aucun serveur ne sont nécessaires : tout tourne dans le navigateur.

Le price guide de Cardmarket n'est pas lisible depuis un navigateur (pas d'en-têtes CORS) : pour Pokémon, One Piece, Lorcana et Riftbound, les prix sont donc copiés dans `data/<jeu>-prices.json` lors de la mise à jour (`npm run prices`, voir plus bas) et datés dans la fiche. Chaque carte est reliée à son produit Cardmarket par son code (One Piece) ou son nom complet (Lorcana, Riftbound ; les légendes Riftbound par « Champion, Titre ») ; quand une carte existe en plusieurs versions, elles sont associées par rang de prix, et un lien dont le prix s'écarte trop de la cote américaine de la source est retiré (mieux vaut « pas de prix » qu'un prix faux). Environ 90 % des cartes One Piece, 96 % des cartes Lorcana et 98 % des cartes Riftbound ont un prix.

Pokémon : les cotes que republie pokemontcg.io (`cardmarket.prices`) ne sont plus mises à jour (les plus récentes datent de juillet 2026, aucune pour les extensions Méga-Évolution). Les cartes pokemontcg.io sont donc reliées aux produits Cardmarket par `tools/build-pokemon-map.mjs` (`data/pokemon-cm.json`) : extension Cardmarket qui partage le plus de cartes (nom + attaques), puis, dans l'extension, même nom et mêmes attaques dans l'ordre des numéros ; l'ancienne cote pokemontcg.io sert de contrôle (écart aberrant = lien retiré). 96 % des cartes sont reliées. Pour les autres, la fiche montre l'ancienne cote pokemontcg.io avec sa date, signalée comme ancienne, jamais comme le prix du jour.

## Comment marche la reconnaissance

1. **Base de cartes** (`data/`) : pour chaque carte existante, on a téléchargé son image et calculé une *empreinte visuelle* (hash perceptuel DCT de 256 bits sur l'illustration et de 256 bits sur la carte entière). La base contient seulement ces empreintes et le nom, l'extension et le numéro de chaque carte : environ 1,5 Mo pour Pokémon, 5 Mo pour Magic et 1,2 Mo pour Yu-Gi-Oh!, moins de 0,5 Mo pour One Piece et Lorcana, téléchargés une seule fois.
2. **Au scan** : plusieurs fois par seconde, l'application **détecte les bords de la carte** n'importe où dans l'image (contours de Sobel, droites de Hough, recherche du quadrilatère aux proportions d'une carte, affinage sur le bord extérieur), la **redresse** (correction de perspective), calcule son empreinte et la compare à toute la base. Sans bords détectés, elle se rabat sur le cadre de visée. Quand la même carte ressort avec un score sûr, sa fiche s'ouvre toute seule.
   **Lecture du nom** : quand l'empreinte n'est pas sûre (vraie photo : reflet, pochette, doigt, couleurs d'impression), l'appli lit le nom imprimé dans sa zone selon le jeu (en haut pour Pokémon, Magic et Yu-Gi-Oh!, en bas pour One Piece, au milieu pour Lorcana ; carte tournée de 180° essayée aussi), avec Tesseract en WebAssembly hébergé dans `vendor/tesseract/` et chargé à la première lecture (≈ 4 Mo compressés, 6 Mo sinon). Le texte lu est rapproché des noms de la base (trigrammes, distance d'édition, accents ignorés ; noms français pour Pokémon), puis l'empreinte classe les éditions de ce nom : la plus ressemblante est « Reconnue par son nom », les autres restent proposées. Un nom lu dans un autre jeu propose « Passer à … ». En scan continu : une lecture à la fois, après 1,5 s de carte vue mais pas reconnue, au plus toutes les 2 s. Rien n'est envoyé.
3. **Prix** : récupérés en direct pour la carte reconnue (Scryfall / YGOPRODeck, qui republient les prix Cardmarket), ou lus dans le price guide servi avec l'appli (Pokémon, One Piece, Lorcana).

Tests sur photos simulées (rotation, cadrage approximatif, éclairage, flou, reflet, compression) :

| | Photo correcte | Photo difficile |
|---|---|---|
| Pokémon (20 724 cartes) | 98 % au 1er essai, 100 % dans le top 5 | 90 % au 1er essai, 96 % dans le top 5 |
| Magic (51 433 illustrations) | 100 % au 1er essai | 81 % au 1er essai |
| Yu-Gi-Oh! (14 774 illustrations) | 98 % au 1er essai | 90 % au 1er essai |
| One Piece (4 443 cartes) | 93 % au 1er essai, 100 % dans le top 5 | 83 % au 1er essai, 92 % dans le top 5 |
| Lorcana (3 515 cartes) | 97 % au 1er essai, 100 % dans le top 5 | 88 % au 1er essai, 97 % dans le top 5 |
| Riftbound (1 408 cartes) | 85 % au 1er essai (photos simulées : carte tournée, fond, flou, JPEG) | — |

Avec détection des bords, sur des scènes où la carte est posée n'importe où, tournée jusqu'à 35°, en perspective, sur fonds variés (uni, bois, papier, bruit, tapis illustré) : bords justes dans 88 % (Pokémon) et 92 % (Magic) des cas, carte reconnue au 1er essai dans **86 %** (Pokémon), **98 %** (Magic), **90 %** (Yu-Gi-Oh! et One Piece) et **98 %** (Lorcana) des cas ; détection en ~50 ms par image (ordinateur).

Cas encore difficiles : cartes « full art » sombres à liseré fin sur un fond sombre.

### Mode démo

`?demo` (ou `#demo`) remplace la caméra par une table virtuelle où défilent de vraies cartes posées de travers : l'appli les détecte, les reconnaît et affiche leurs prix avec son vrai moteur. `?game=magic` choisit le jeu.

Une même illustration réimprimée dans plusieurs éditions donne la même empreinte : le scanner lit alors le numéro imprimé en bas de la carte (`readNumber` dans `js/ocr.js` : « 215/193 », « 0160 », « OP01-001 ») et remet en tête l'édition qui le porte (Magic : impression exacte cherchée chez Scryfall, même illustration obligatoire). Lecture en arrière-plan, sans effet si le numéro n'est pas lisible ; le bouton « Toutes les éditions » reste là. La fiche de scan montre aussi la progression dans la série de la carte (cartes possédées / cartes de l'extension).

### Mode support (scan en rafale)

Le bouton **Mode support** (ou `?support`) sert à scanner une pile de cartes sans toucher au téléphone :

- chaque carte reconnue rejoint la pile **Rafale** (prix, quantités, total) au lieu d'ouvrir sa fiche, et le scan continue ;
- la même carte n'est comptée qu'une fois tant qu'elle reste sous l'objectif : il faut la retirer pour compter un second exemplaire ;
- après la première carte, la **zone de la carte est mémorisée** (contour doré en pointillés) : ses empreintes s'ajoutent à celles des bords détectés. Sur 200 scènes de support simulées (5 jeux, bac bleu), toutes les cartes sont reconnues ;
- bouton **Lampe** si le téléphone le permet ; « Tout ajouter à la collection » vide la rafale dans la collection.

### Mettre à jour la base (nouvelles extensions)

```
cd tools
npm ci
node build-index.mjs pokemon
node build-index.mjs magic
node build-index.mjs yugioh
node build-index.mjs onepiece
node build-index.mjs lorcana
node build-index.mjs riftbound   # liste officielle Riot (republiée par Riftbound-card-data, MIT) ; images nettes data/riftbound-hd/ faites au passage

# tous les prix du jour (rapide, à lancer chaque jour) : Pokémon, One Piece, Lorcana, Riftbound,
# cotes de la page de présentation (data/landing-prices.json) et produits scellés des 6 jeux
npm run prices            # ou : node build-prices.mjs pokemon onepiece lorcana riftbound && node build-sealed.mjs
# → fait automatiquement chaque nuit (05:17 UTC) par la GitHub Action « Prix Cardmarket quotidiens »
#   (.github/workflows/prix-cardmarket.yml sur la branche main), qui pousse les nouveaux prix sur gh-pages.
#   Lancement manuel : onglet Actions → Prix Cardmarket quotidiens → Run workflow.

# liens cartes Pokémon ↔ produits Cardmarket (data/pokemon-cm.json) : à relancer à chaque nouvelle extension
npm run pokemon-map       # liens existants gardés ; --fresh pour tout recalculer

# catalogue et prix des produits scellés des 6 jeux (data/sealed-<jeu>.json)
npm run sealed            # ou : node build-sealed.mjs pokemon magic …
# visuels des produits scellés (data/sealed-art.json) : illustration de la carte phare de l'extension Cardmarket
# du produit, placée par l'appli dans une silhouette du type de produit ; Yu-Gi-Oh! : image officielle du booster
# (data/sealed-art/yugioh/). Incrémental, refait chaque nuit par npm run prices (sans nouvelles images en CI).
npm run sealed-art        # après build-sealed.mjs
npm run pokemon-fr        # noms français des Pokémon (data/pokemon-fr.json, source PokéAPI)
```

Derrière un proxy, lancer les outils avec `NODE_USE_ENV_PROXY=1`.

Les empreintes déjà calculées sont gardées en cache (`data/.cache-*.jsonl`) : une mise à jour ne télécharge que les nouvelles cartes.

### Yu-Gi-Oh! : règles de YGOPRODeck

- Leurs images ne doivent pas être affichées directement depuis leur site : l'outil génère des miniatures (`data/yugioh/<id>.webp`, 100 px) hébergées avec l'appli, et les images de la démo sont dans `demo/`. Même choix pour One Piece et Lorcana (`data/onepiece/`, `data/lorcana/`).
- 20 requêtes par seconde au maximum : l'appli ne les interroge que pour la carte scannée ou cherchée.
- Le prix fourni est le **moins cher de toutes les rééditions** d'une carte (pas de prix par édition) : l'appli l'affiche comme « à partir de » et liste les éditions.

## Sécurité

Un audit a été mené (XSS, stockage, service worker, intégration en iframe, outils de construction). En place :

- tout texte venant des API, de l'URL ou du stockage est échappé avant affichage ; liens limités au https de cardmarket.com, images limitées aux hôtes connus et aux miniatures du site ;
- Content-Security-Policy stricte (aucun script en ligne, origines des API listées) ; l'appli refuse de s'afficher dans le cadre d'un autre site (anti-clickjacking) ;
- paramètres `?game=` et valeurs du stockage validés ; une collection abîmée ou un stockage plein ne bloquent pas l'appli ;
- la caméra est coupée en mode démo et quand l'appli passe en arrière-plan ;
- le service worker ne met en cache que des réponses complètes et réussies du site ;
- police Archivo hébergée avec le site (aucune requête vers Google) ;
- outils : identifiants de cartes vérifiés avant d'écrire un fichier, dépendances verrouillées (`package-lock.json`, sharp à jour, `npm audit` sans alerte).

Limite connue : sur `github.io`, tous les sites d'un même compte partagent la même origine (stockage local, cache). Pour isoler complètement l'appli, la servir sur un domaine à elle.

## Lancer l'application

La caméra n'est accessible qu'en **HTTPS** (ou sur `localhost`).

- **En local** : `python3 -m http.server 8000`, puis ouvrir http://localhost:8000
- **Page de présentation** : `decouvrir.html` (démo en direct intégrée).
- **Sur le téléphone** : publier le dossier sur un hébergeur statique en HTTPS (GitHub Pages, Netlify, Vercel…), ouvrir l'URL, puis « Ajouter à l'écran d'accueil ».

## Conseils de scan

- Montrez **toute la carte** à la caméra, même de travers : un contour vert indique qu'elle est détectée.
- Un **fond clair et uni** aide beaucoup, surtout pour les cartes sombres (sur une table sombre, leurs bords se confondent avec le fond).
- Évitez les reflets (surtout sur les holos et les cartes sous sleeve).
- Si la carte n'est pas reconnue, tapez son nom dans le champ de recherche.
- Pokémon : la base de pokemontcg.io est en anglais, donc tapez le nom anglais pour les cartes françaises dont le nom diffère (ex. « Dracaufeu » → « Charizard »). Magic : les noms français sont reconnus.

## Structure

```
index.html            interface
css/style.css         styles (mobile d'abord, thème sombre)
js/app.js             caméra, scan, affichage, collection
js/hash.js            empreinte visuelle d'une carte (partagé avec l'outil de construction)
js/detect.js          détection des bords de la carte et redressement (sans OpenCV)
js/recognizer.js      chargement de la base et recherche de la carte filmée
js/scan-core.js       analyse d'une image (bords, redressement, empreintes), sans DOM
js/scan-worker.js     fil de calcul du scanner : analyse et recherche hors du fil de l'affichage
js/ocr.js             lecture du nom imprimé (Tesseract, chargé à la demande) et reconnaissance par le nom
js/names.js           correspondance texte lu → noms de cartes (tolérante aux erreurs de lecture)
vendor/tesseract/     tesseract.js 7, moteur WebAssembly et données de langue anglaises (Apache 2.0)
js/demo.js            mode démo (table virtuelle, sans caméra)
js/frame-guard.js     refuse l'affichage dans le cadre d'un autre site
js/decouvrir.js       script de la page de présentation
js/core.js            socle partagé avec les modules : outils, stockage local, états, évènements, points d'accroche
js/features/index.js  chargement des modules de fonctionnalités
js/features/my-copy.js   mon exemplaire (version, état, langue, prix d'achat, notes) et alertes de prix
js/features/portfolio.js valeur dans le temps, plus-values, statistiques, tri/filtres, export CSV, sauvegarde JSON
js/features/sets.js      onglet Séries (extensions à compléter)
js/features/decks.js     onglet Decks
js/features/sealed.js    onglet Scellés (produits scellés)
css/features.css      styles communs aux modules
css/features/*.css    styles de chaque module (my-copy, portfolio, sets, decks, sealed)
data/                 base d'empreintes (<jeu>.bin/.json), prix Pokémon/One Piece/Lorcana/Riftbound (<jeu>-prices.json), miniatures
data/pokemon-cm.json  liens carte Pokémon (id pokemontcg.io) → produit Cardmarket
data/landing-prices.json cotes du jour des cartes de la page de présentation
data/sealed-<jeu>.json produits scellés et leurs prix Cardmarket (price guide)
demo/                 images des cartes de la démo hébergées avec l'appli
tools/build-index.mjs construction de la base (Node + sharp)
tools/build-prices.mjs mise à jour des prix (price guide du jour), npm run prices
tools/build-pokemon-map.mjs + pokemon-cardmarket.mjs  liens cartes Pokémon → produits Cardmarket (npm run pokemon-map)
tools/build-sealed.mjs catalogue des produits scellés (npm run sealed)
tools/build-pokemon-fr.mjs  table nom français → anglais des Pokémon (npm run pokemon-fr)
fonts/                police Archivo hébergée avec le site
js/api.js             recherche de cartes et prix Cardmarket
sw.js                 service worker (lancement hors ligne de l'interface)
manifest.webmanifest  installation sur l'écran d'accueil
```

### Données enregistrées sur le téléphone (localStorage)

| Clé | Contenu |
|---|---|
| `cardscan.collection.v1` | collection (cartes et produits scellés, quantités, exemplaire, historique des cotes) |
| `cardscan.batch.v1` | pile du scan en rafale (mode support) |
| `cardscan.game` | dernier jeu choisi |
| `cardscan.support` | mode support activé (`1`) ou non |
| `cardscan.alerts.v1` | alertes de prix |
| `cardscan.alerts-check.v1` | date de la dernière vérification des alertes hors collection |
| `cardscan.portfolio.v1` | valeur de la collection jour après jour |
| `cardscan.portfolio.view.v1` | tri, filtres et période choisis pour la collection |
| `cardscan.sets.v1` | préférences de l'onglet Séries |
| `cardscan.decks.v1` | decks |

Le mode démo n'écrit rien. La sauvegarde JSON reprend la collection, l'historique de sa valeur, les alertes et les decks.

## Pistes d'évolution

- Distinguer les éditions d'une même illustration (symbole d'extension, numéro).
- Synchronisation de la collection entre appareils (compte utilisateur + base de données).
- Autres jeux : Star Wars: Unlimited, Digimon, Dragon Ball Super (même méthode que One Piece et Lorcana).
- Mise à jour quotidienne automatique des prix (GitHub Actions + `npm run prices`).
