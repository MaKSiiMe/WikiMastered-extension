# Confidentialité : WikiMastered – Prix des cartes

Dernière mise à jour : 6 décembre 2026 (version 1.5).

WikiMastered est une extension de navigateur non officielle pour le jeu [Wiki Masters](https://www.wiki-masters.com/). Elle n'est ni développée ni approuvée par Wiki Masters.

## Ce que l'extension lit

Uniquement sur wiki-masters.com, avec ta session déjà ouverte sur le site :

- les réponses que le site envoie à ta page (cartes affichées, enchères, échanges), pour savoir quelles cartes sont à l'écran ;
- l'historique des prix et les dernières ventes d'une carte (les mêmes routes que l'onglet « Marché » de la fiche d'une carte) ;
- ton profil (paquets en stock, pour l'alerte) et tes enchères réglées (pour le bilan) ;
- ta collection, ta liste de souhaits et tes étiquettes, dans la base de données du site, comme le site lui-même ;
- si tu actives les alertes de souhaits, les annonces « carte souhaitée en vente » de ta cloche (sans les marquer comme lues) ;
- sur demande, ta liste d'amis et la collection d'un ami, par les pages du site.

## Ce qu'elle fait sur le site

Par défaut, rien : elle ne fait que lire. Dans l'onglet Paquets, l'étoile et la liste d'étiquettes écrivent sur ton compte quand tu cliques, comme les boutons du site. Deux options, coupées par défaut, écrivent sur ton compte, comme les boutons du site : retirer de ta liste de souhaits les cartes que tu possèdes (onglet Souhaits) et poser des étiquettes sur ta collection (onglet Collection : thèmes, « Doublon », « GIF », et création des étiquettes qui manquent).

Les fonctions qui agissent sur ton compte (ouverture auto des paquets, défausse, mise en vente, vente automatique, enchère automatique) sont des fonctions avancées, coupées par défaut : chacune s'active par sa case dans les Réglages, après un avertissement accepté. La défausse et la mise en vente depuis le panneau demandent en plus une confirmation à chaque fois ; elles utilisent les mêmes requêtes que les boutons du site. La vente automatique met aux enchères, sans confirmation, les cartes de sa liste d'attente et, si tu actives une règle de vente (après confirmation), celles qui y répondent. L'enchère automatique mise, sans confirmation à chaque mise, sur les enchères du marché qui répondent à la règle que tu as écrite puis activée (après confirmation), avec la même requête que le bouton « Enchérir » du site ; ses réglages et les mises faites restent sur ton ordinateur.

« Copier mon profil » met dans ton presse-papiers les identifiants des cartes de ta liste de souhaits : rien n'est envoyé, c'est toi qui le transmets.

## Ce qu'elle garde

Tout est gardé dans le stockage de l'extension, sur ton ordinateur (`chrome.storage.local`) : prix, collection, réglages, récap des paquets. Rien n'est envoyé au développeur, sauf le retour que tu choisis d'écrire (voir plus bas). Le panneau « Réglages » montre la taille de chaque donnée, permet de la vider et d'en faire une sauvegarde.

Le jeton de session du site n'est jamais enregistré par l'extension : il est lu dans le cookie du site au moment d'une lecture, et envoyé seulement à la base de données du site.

## Ce qu'elle envoie ailleurs (prix partagés, et deux options coupées par défaut)

- **Prix partagés** (actifs par défaut, sauf sur Firefox où il faut cocher la case ; désactivables dans Réglages, Fonctionnalités) : l'extension demande à un serveur commun, géré par le développeur, les historiques de prix des cartes affichées, de ta collection et de tes souhaits, par leur identifiant. Le serveur reçoit donc ces identifiants et ton adresse IP, qui sert à limiter le débit et n'est pas enregistrée. Aucun pseudo ni cookie n'est envoyé. Avec un jeton (donné à quelques participants), l'extension dépose aussi les historiques de prix qu'elle lit. Le serveur garde les prix 30 jours au plus. L'extension y lit aussi les ventes shiny (carte, prix, date, sans vendeur ni acheteur), gardées 180 jours.
- **Un retour au développeur** (Réglages, « Un retour ? ») : uniquement quand tu cliques sur « Envoyer ». Le serveur reçoit le texte que tu as écrit, le contact que tu y as mis (facultatif), la version de l'extension et ton navigateur (Chrome ou Firefox). Rien de ton compte, de ta collection ni de ton pseudo, sauf si tu l'écris. Les retours sont gardés 180 jours au plus, et lus par le développeur seul.
- **Images Wikipédia** : si tu l'actives, le titre des cartes sans image est envoyé à l'API publique de Wikipédia pour récupérer la vignette de l'article, sans cookie.
- **Étiquettes de thème et « GIF »** : si tu les actives, le titre des cartes de ta collection est envoyé aux API publiques de Wikipédia et de Wikidata (`query.wikidata.org`) pour connaître le sujet de chaque article, et le nom des fichiers GIF à Wikipédia pour savoir s'ils sont animés, sans cookie ni pseudo.
- **Trafic Wikipédia** : sur ton clic, le titre de tes cartes L, UR, SR et de tes souhaits est envoyé à l'API publique de statistiques de Wikimedia (`wikimedia.org`), sans cookie ni pseudo.

Sur Firefox, chacune de ces options demande ton accord au moment où tu l'actives.


## Ce qu'elle ne fait pas

Pas de publicité, pas de mesure d'audience, pas de revente ni de partage de données avec des tiers, pas de code téléchargé à distance.

## Contact

Une question, un problème : [issues du dépôt](https://github.com/MaKSiiMe/WikiMastered-extension/issues).
