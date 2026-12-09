// Nouveautés de chaque version, pour l'onglet « Nouveautés » du panneau (#28). La plus récente d'abord ; garder les 10
// dernières versions. L'historique repart de la v1 : les versions 0.x sont dans les Releases de GitHub.
//
// Règles d'écriture : pour un joueur, pas pour un développeur. Une ligne par changement visible, 1 ou 2 phrases au
// plus, en commençant par l'onglet ou l'endroit concerné. Pas de détail technique, pas de correctif invisible. Jamais de
// bouton « Activer » pour une fonction avancée (elle a son avertissement). option : réglage qu'un bouton « Activer » allume
// (message au content script).
const WME_NEWS = [
  { version: "1.7.0", items: [
    { text: "Enchères, Sniper : « Enchère automatique » (fonction avancée) mise toute seule, à la mise minimum, sur les enchères sous la cote, selon ta règle : raretés, remise, plafond par mise, nombre de mises en cours et WB à garder." },
  ] },
  { version: "1.6.0", items: [
    { text: "Badges : les pages pleines de cartes (collection, marché) restent fluides, même avec des comptes à rebours qui tournent." },
    { text: "Panneau : il ne travaille plus quand la fenêtre est réduite, et l'onglet Page se rafraîchit sans relire toute ta collection." },
    { text: "Plusieurs onglets du site : celui que tu regardes lit ses prix en priorité, et ta collection n'est plus recopiée dans chaque onglet à chaque mise à jour." },
  ] },
  { version: "1.5.1", items: [
    { text: "Plusieurs onglets, comptes ou navigateurs ouverts en même temps : l'extension est bien plus légère. Un onglet en arrière-plan ne redessine plus rien, et un prix lu dans un onglet sert tout de suite aux autres." },
  ] },
  { version: "1.5.0", items: [
    { text: "Réglages, Un retour ? : une idée, un bug, une question : écris-le au développeur sans quitter l'extension (ça ne part que sur ton clic)." },
    { text: "Paquets : « Règles des paquets » : un mot du titre ou une rareté pose une étiquette, met en favori ou fait sonner une notification (paquet ouvert en auto), à chaque paquet ou sur toute ta collection d'un clic." },
    { text: "Paquets, Enchères : le Q-Score (note sur 100 de l'article) peut borner les règles des paquets et la vente par règle." },
    { text: "Collection, étiquettes automatiques : une requête Wikidata qui échoue (502) est coupée en deux et reprise." },
    { text: "Paquets : un paquet ouvert automatiquement pendant le chargement de la page est maintenant compté." },
    { text: "Étiquettes, vente automatique : une grosse collection (26 000 cartes) ne dépasse plus le stockage du navigateur." },
    { text: "Filtres, chez un ami : un pseudo avec espaces, accents ou symboles se lit comme les autres." },
    { text: "Filtres : « Tous mes amis » lit leurs collections l'une après l'autre, puis filtre dans toutes, avec ceux qui ont chaque carte." },
    { text: "Collection, étiquettes de thème : lecture de Wikipédia plus rapide (le classement déjà fait est gardé)." },
    { text: "Collection, Filtres, Paquets : une lecture qui échoue (réseau, site lent) est réessayée toute seule, avec un message plus clair ; le panneau essaie aussi les autres onglets du site." },
    { text: "Enchères, Sniper : les enchères du marché sous la cote, avec la remise et le temps restant." },
    { text: "Filtres : « -mot » pour exclure, favoris compris, exclus ou seuls, et des cases à cocher pour mettre en file de vente ou défausser en lot." },
    { text: "Paquets : sur le dernier paquet, vendre, mettre en favori et étiqueter chaque carte ; en fonction avancée, « Ouvrir le prochain »." },
    { text: "Collection : lire les prix manquants des raretés de ton choix, C, PC et R comprises." },
    { text: "Collection : « Réclamer les succès » (fonction avancée), en un clic ou tout seul." },
    { text: "Enchères, Vente : « Vendre par règle » (fonction avancée, vente automatique) met aux enchères toutes les cartes sous le prix que tu choisis, au fil des créneaux libres." },
    { text: "Enchères, Bilan : totaux par jour, semaine ou mois, profit de chaque revente, et ce que valent les achats que tu as gardés." },
    { text: "Filtres, chez un ami : « Échange équilibré » propose quoi demander et quoi donner ; « Copier mon profil » donne à tes amis la liste de ce que tu cherches." },
    { text: "Collection : « Trafic Wikipédia » montre tes cartes et souhaits dont l'article est plus lu que d'habitude." },
    { text: "Filtres : un conseil par carte (garder, échanger, vendre, défausser), avec tes seuils ; rien n'est fait à ta place." },
    { text: "Réglages, Fonctionnalités : alertes (coupées par défaut) quand tu es dépassé, qu'une enchère se termine, ou qu'une carte souhaitée est en vente sous sa cote ; et le temps restant dans le titre de l'onglet." },
  ] },
  { version: "1.4.1", items: [
    { text: "Filtres : « Vendre » et la vente automatique marchent aussi sur une carte en un seul exemplaire, avec une confirmation. Jamais un favori ni un shiny." },
    { text: "Collection : étiquettes automatiques plus fiables. Si Wikidata ne répond pas, l'extension réessaie, puis propose quand même « Doublon » et les cartes déjà classées." },
  ] },
  { version: "1.4.0", items: [
    { text: "Shiny : le badge donne leur dernière vente réelle (« ✦ 9 000 ») quand on en connaît une, avec les précédentes au survol. Demande les prix partagés." },
    { text: "Prix partagés : les prix lus par d'autres arrivent tout seuls, sans adresse ni jeton. Désactivable dans Réglages, Fonctionnalités (sur Firefox, à cocher)." },
    { text: "Page, sur une enchère : l'écart à la cote et la mise minimum, tes autres mises ou ventes sur la carte, et ses autres ventes en cours." },
  ] },
  { version: "1.3.0", items: [
    { text: "Réglages, Fonctionnalités : tout ce que l'extension sait faire, expliqué, avec une case pour garder seulement ce que tu utilises." },
    { text: "Paquets : le dernier paquet ne s'affiche plus dans l'onglet Page, pour ne rien dévoiler pendant l'ouverture. Il est dans l'onglet Paquets, avec la défausse." },
    { text: "Enchères, Vente : vente automatique (fonction avancée). Mets des cartes en liste d'attente, elles partent aux enchères dès qu'un créneau se libère." },
    { text: "Enchères, Bilan : tes achats, tes ventes et le solde, par jour." },
    { text: "Icône : le nombre de paquets s'affiche en orange quand le stock est plein, avec un onglet du site ouvert." },
    { text: "Collection : la répartition par rareté a ses barres, comme dans l'onglet Paquets." },
    { text: "Réglages : la sauvegarde reprend aussi les prix déjà lus." },
  ] },
  { version: "1.2.0", items: [
    { text: "Réglages : les fonctions avancées (ouverture auto des paquets, défausse, mise en vente, prix partagés) sont accessibles à tous, plus besoin de code. Coupées par défaut, chacune s'active par sa case, après un avertissement." },
  ] },
  { version: "1.1.0", items: [
    { text: "Collection : étiquettes automatiques. Coche les thèmes que tu veux (Personne, Lieu, Sport, Cinéma, Musique…), « Doublon » ou « GIF » : l'extension te montre quelles cartes reçoivent quelle étiquette, puis les pose quand tu valides, et crée elle-même celles qui manquent sur ton compte." },
    { text: "Souhaits : une case pour retirer de ta liste les cartes que tu possèdes déjà, avec un bouton pour les remettre." },
    { text: "Filtres : choisis combien de cartes afficher, de 50 à toutes." },
    { text: "Paquets : la page ne se recharge plus toute seule pendant que tu ouvres tes paquets, tu vois toutes tes cartes." },
  ] },
  { version: "1.0.0", items: [
    { text: "Version 1.0 : le prix moyen sur chaque carte, le bilan des échanges, et dans le panneau ta collection chiffrée, les filtres, tes souhaits, tes enchères et le récap de tes paquets." },
    { text: "Une idée, un problème ? Dis-le au développeur : les prochaines versions partiront de vos retours." },
  ] },
];
