# Portrait par IA (Nano Banana) — mise en place

Le site ne peut pas contenir votre clé Google : n'importe qui pourrait la copier et la faire payer.
Ce petit relais (gratuit chez Cloudflare) garde la clé et fait l'appel à Nano Banana à la place du site.

## 1. La clé API Google (≈ 5 min)
1. Allez sur https://aistudio.google.com/apikey et connectez-vous avec votre compte Google.
2. « Create API key ». Copiez-la.
3. **Activez la facturation** sur ce projet (Google Cloud) : la génération d'images par l'API est payante,
   et l'abonnement Gemini / Google AI Pro ne la couvre pas.
4. **Fixez un plafond de budget** dans Google Cloud (Facturation → Budgets et alertes), par exemple 10 € / mois.

## 2. Le relais Cloudflare (≈ 10 min, gratuit)
1. Créez un compte sur https://dash.cloudflare.com
2. Sur un ordinateur avec Node.js : dans ce dossier `worker/`, lancez
   ```
   npx wrangler login
   npx wrangler secret put GEMINI_API_KEY      (collez la clé quand il la demande)
   npx wrangler deploy
   ```
3. Wrangler affiche l'adresse du relais, par exemple `https://portrait-ia.votre-nom.workers.dev`.

Vérifiez dans `wrangler.toml` que `ALLOWED_ORIGINS` contient bien l'adresse de votre site.

## 3. Brancher le site
Dans `config.js` à la racine du site, mettez l'adresse du relais :
```
iaUrl: "https://portrait-ia.votre-nom.workers.dev",
```
Le style « Artiste IA » apparaît alors sur le site, avec un bouton « Créer le portrait ».

## Coût
Chaque clic sur « Créer le portrait » = une image facturée par Google (quelques centimes avec Nano Banana,
plus avec Nano Banana Pro : vérifiez le tarif sur https://ai.google.dev/pricing). Le relais limite chaque visiteur
à 5 portraits par minute ; le plafond de budget Google vous protège du reste.
