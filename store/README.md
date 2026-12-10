# Publication sur les boutiques (#29, #30)

Tout ce qui ne demande pas de compte est prêt : archives par navigateur, manifeste validé, politique de confidentialité, textes de la fiche, réponses du formulaire, instructions de test. Il reste ce qui se fait avec ton compte, une fois. Chaque bloc ci-dessous se copie-colle tel quel dans la section du même nom.

## Archives

`npm run build` (ou la page [Releases](https://github.com/MaKSiiMe/WikiMastered-extension/releases) d'une version) :

- `wikimastered-extension-<version>-chrome.zip` : Chrome Web Store ;
- `wikimastered-extension-<version>-firefox.zip` : addons.mozilla.org (AMO).

Validé par `web-ext lint` (outil officiel de Mozilla) : 0 erreur, 0 avertissement (l'appel propre à Chrome `sidePanel.setPanelBehavior` est écrit sans nom en clair, un test le garde).

L'archive envoyée est la version complète, fonctions avancées comprises (coupées par défaut) : elles sont décrites dans la fiche et dans les instructions de test, pour que l'examen ne tombe pas sur des fonctions non déclarées.

## Chrome Web Store (#29)

Compte développeur : https://chrome.google.com/webstore/devconsole (5 $, une seule fois, puis autant d'extensions que tu veux). **Nouvel élément**, envoyer l'archive `-chrome.zip`, puis remplir les quatre sections. L'examen prend en général un à quelques jours.

### Fiche Play Store

- Description : [fiche.md](fiche.md), partie « Description ».
- Catégorie : Divertissement. Langue : français.
- Icône 128 × 128 : `icons/icon-128.png`.
- Captures d'écran (1280 × 800, de 1 à 5) : liste dans [fiche.md](fiche.md).
- Site web : `https://github.com/MaKSiiMe/WikiMastered-extension`. Assistance : `https://github.com/MaKSiiMe/WikiMastered-extension/issues`.

### Confidentialité

Objectif unique :

```
Outils de collection pour le jeu Wiki Masters, sur wiki-masters.com : prix des cartes affichées sur la page, valeur de la collection et des échanges, filtres, liste de souhaits, enchères et leur bilan, étiquettes et récap des paquets, dans un panneau latéral.
```

Justification des droits :

| Droit | À coller |
|---|---|
| `storage` | Garder sur l'ordinateur les prix lus, la collection, les réglages, le récap des paquets et le bilan des enchères, pour ne pas relire le site à chaque page. |
| `unlimitedStorage` | La quota de stockage local (10 Mo) est dépassée par une grosse collection (26 000 cartes : exemplaires, titres, notes, prix et étiquettes). Rien ne quitte l'ordinateur. |
| `notifications` (facultative) | Les alertes que le joueur coche : enchère dépassée ou bientôt finie, carte souhaitée en vente sous sa cote, et une carte d'un paquet qui répond à une règle qu'il a écrite (rareté, mot du titre). Demandée seulement au moment où il coche l'une d'elles ; sans elle, aucune notification n'est envoyée. |
| `sidePanel` | Le panneau latéral de l'extension : page ouverte, collection, filtres, souhaits, enchères, paquets, réglages. |
| Hôtes `wiki-masters.com` | Lire les cartes affichées et leurs prix sur le site, y poser les badges de prix, et lire la collection du joueur comme le site lui-même. |

Code distant : **Non, je n'utilise pas de code distant.** (Tout le code est dans l'archive ; les réponses de Wikipédia, Wikidata et du serveur de prix sont des données JSON.)

Utilisation des données, cases à cocher :

- **Informations d'authentification** : le jeton de session du site est lu dans son cookie au moment d'une lecture et renvoyé uniquement à la base de données du site, jamais enregistré ni envoyé ailleurs.
- **Contenu du site Web** : cartes, prix, collection, liste de souhaits, étiquettes, enchères et paquets du joueur, gardés sur l'ordinateur. Envoyés : les identifiants de cartes au serveur de prix partagés géré par le développeur (actif par défaut, désactivable) ; avec les options coupées par défaut, des titres de cartes à Wikipédia et Wikidata ; avec un jeton, des historiques de prix au serveur.
- Rien d'autre (ni identité, ni historique de navigation, ni activité, ni localisation, ni communications). Le serveur voit l'adresse IP de la requête, comme tout serveur Web ; elle sert seulement à limiter le débit et n'est pas enregistrée.
- Les trois certifications (pas de vente des données, pas d'usage sans rapport avec l'objectif, pas de solvabilité) : à cocher, toutes vraies.

Politique de confidentialité : `https://github.com/MaKSiiMe/WikiMastered-extension/blob/main/PRIVACY.md`

### Distribution

- Paiement : gratuit.
- Visibilité : **Publique** (ou **Non répertoriée** pour un essai : seuls ceux qui ont le lien l'installent).
- Régions : toutes (le site est en français, mais rien n'empêche d'y jouer d'ailleurs).

### Instructions de test

Le champ est petit (le texte d'un ami y a été coupé, l'extension est quand même passée) : ce bloc tient en moins de 500 caractères.

```
Extension non officielle pour le jeu wiki-masters.com (compte gratuit à créer sur le site). Connecté, ouvrir la page Marché ou Collection : un badge de prix apparaît sur chaque carte. L'icône de l'extension ouvre le panneau latéral (Collection, Filtres, Souhaits…). Rien n'agit sur le compte par défaut. Les fonctions qui agissent (ouverture des paquets, défausse, vente, enchère) : Réglages > Fonctionnalités > Fonctions avancées, cocher, accepter l'avertissement.
```

### API : envoi et publication sans le tableau de bord

`npm run cws -- status | upload <zip> | publish | release <zip>` (`tools/cws.js`, API v2 du Chrome Web Store). Avec les
secrets ci-dessous dans GitHub, chaque étiquette `v*` envoie aussi l'archive `-chrome.zip` et la soumet à l'examen
(publiée dès qu'elle est acceptée). Sans eux, l'étape est sautée. L'API ne donne ni statistiques ni avis : ceux-là
restent dans le tableau de bord.

Une fois, avec ton compte :

1. Google Cloud Console : un projet, activer **Chrome Web Store API**, écran de consentement OAuth (type Externe, toi
   comme utilisateur test), puis un **ID client OAuth** de type « Application de bureau ».
2. Refresh token : ouvrir
   `https://accounts.google.com/o/oauth2/auth?response_type=code&scope=https://www.googleapis.com/auth/chromewebstore&access_type=offline&prompt=consent&redirect_uri=http://localhost&client_id=<CLIENT_ID>`,
   accepter, copier le `code=` de l'adresse de retour, puis
   `curl https://oauth2.googleapis.com/token -d client_id=<CLIENT_ID> -d client_secret=<SECRET> -d code=<CODE> -d grant_type=authorization_code -d redirect_uri=http://localhost`
   : la réponse contient `refresh_token`. Écran de consentement resté « En test » : le refresh token expire après
   7 jours ; le passer « En production » (pas d'examen pour ce seul droit sur ton propre compte) pour qu'il dure.
3. Tableau de bord : l'identifiant de l'éditeur (Publisher > Settings) et celui de l'extension (32 lettres).
4. Secrets du dépôt : `gh secret set CWS_CLIENT_ID`, puis `CWS_CLIENT_SECRET`, `CWS_REFRESH_TOKEN`, `CWS_PUBLISHER_ID`,
   `CWS_ITEM_ID` (chacun demande sa valeur, rien dans l'historique du terminal).

En local, les mêmes noms dans l'environnement : `npm run cws -- status`.

## Firefox, addons.mozilla.org (#30)

### En une commande

1. Une fois : créer un compte Mozilla, puis des clés sur https://addons.mozilla.org/developers/addon/api/key/.
2. Une fois : les ranger hors du dépôt, dans `~/.config/web-ext/amo.env` (`chmod 600`) :
   `WEB_EXT_API_KEY=…` (émetteur JWT) et `WEB_EXT_API_SECRET=…` (secret JWT), une par ligne.
3. À chaque version : `tools/firefox.sh`. Il construit l'archive et l'envoie à AMO (listée) avec la fiche [amo.json](amo.json).
4. Après le premier envoi, sur le tableau de bord : coller [PRIVACY.md](../PRIVACY.md) comme politique de confidentialité, ajouter les captures.

### À la main

1. Compte Firefox, puis https://addons.mozilla.org/developers/ et **Soumettre une nouvelle extension**.
2. Choisir **Sur ce site** (listée sur AMO) ou **Moi-même** (signée mais non listée : un fichier `.xpi` signé à distribuer soi-même, sans fiche publique).
3. Envoyer l'archive `-firefox.zip`. Pas de code source à joindre : il n'y a ni compilation ni minification.
4. Fiche : textes de [fiche.md](fiche.md), catégorie « Jeux et divertissement », licence MIT, politique de confidentialité : contenu de [PRIVACY.md](../PRIVACY.md).
5. **Notes pour les validateurs** : le bloc « Instructions de test » ci-dessus.
6. La collecte de données est déjà déclarée dans le manifeste (`data_collection_permissions`) : rien par défaut, « contenu du site » en option, demandé quand l'utilisateur active une option qui envoie des données (prix partagés, images Wikipédia, étiquettes de thème et GIF).

## Fonctions avancées

Les règles de la communauté Wiki Masters interdisent les scripts qui jouent à la place du joueur. Depuis la 1.0, tout ce qui agit sur le compte à sa place (ouverture auto des paquets, défausse, mise en vente, vente automatique, enchère automatique) est coupé par défaut : chaque fonction s'active par sa case dans les Réglages, après un avertissement (extension non officielle, règles du site, responsabilité du joueur). Décision du 26/11/2026 : on les envoie aux boutiques, décrites dans la fiche (paragraphe « Fonctions avancées ») et dans les instructions de test, comme d'autres extensions du jeu déjà publiées qui automatisent aussi. Décision du 09/12/2026 : l'enchère automatique les rejoint ; la fiche ne dit plus « L'extension ne mise jamais ».

Les deux écritures de la 1.1 (retrait des souhaits possédés, étiquettes automatiques) ne jouent pas à la place du joueur : ce sont des options ordinaires, coupées par défaut.
