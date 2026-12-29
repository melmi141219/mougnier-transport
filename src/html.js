// Gabarit HTML : toute valeur insérée est échappée, sauf le HTML déjà produit par html`` ou brut().
const ECHAPPEMENTS = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

class Brut {
  constructor(texte) { this.texte = texte; }
  toString() { return this.texte; }
}

export const brut = texte => new Brut(String(texte));

function rendre(valeur) {
  if (valeur == null || valeur === false) return '';
  if (valeur instanceof Brut) return valeur.texte;
  if (Array.isArray(valeur)) return valeur.map(rendre).join('');
  return String(valeur).replace(/[&<>"']/g, c => ECHAPPEMENTS[c]);
}

export function html(morceaux, ...valeurs) {
  let sortie = morceaux[0];
  valeurs.forEach((valeur, i) => { sortie += rendre(valeur) + morceaux[i + 1]; });
  return new Brut(sortie);
}

const MENU = [['/', 'Accueil'], ['/aujourdhui', 'Aujourd’hui'], ['/clients', 'Clients'], ['/vehicules', 'Voitures'], ['/conteneurs', 'Conteneurs'], ['/catalogue', 'Gamme'], ['/annonces', 'À vendre'], ['/matelas', 'Matelas'], ['/partenaires', 'Partenaires']];
const MENU_ADMIN = [['/marges', 'Marges'], ['/reglages', 'Réglages'], ['/utilisateurs', 'Comptes']];
// Menu de chaque rôle partenaire, en anglais : uniquement des adresses de /partenaire, jamais de l'interne.
const MENU_PARTENAIRE = {
  fournisseur: [['/partenaire', 'Home'], ['/partenaire/offres', 'My offers'], ['/partenaire/voitures', 'Ordered cars'], ['/partenaire/paiements', 'Payments']],
  transporteur: [['/partenaire', 'Home'], ['/partenaire/conteneurs', 'Containers'], ['/partenaire/paiements', 'Payments']],
};

function gabarit({ langue, accueil, liens, evitement, navigation, deconnexion, titre, utilisateur, actif, contenu, pleinePage }) {
  return String(html`<!doctype html>
<html lang="${langue}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${titre} — MOUGNIER TRANSPORT</title>
<link rel="stylesheet" href="/style.css">
</head>
<body>
<a class="evitement" href="#contenu">${evitement}</a>
<header class="entete">
  <div class="cadre entete-haut">
  <a class="marque" href="${accueil}"><strong>MT</strong>MOUGNIER TRANSPORT</a>
  ${utilisateur ? html`<form class="session" method="post" action="/deconnexion">
    <a href="/mon-mot-de-passe">${utilisateur.nom}</a>
    <button class="lien">${deconnexion}</button>
  </form>` : ''}
  </div>
  ${utilisateur ? html`<nav class="menu" aria-label="${navigation}"><ul class="cadre">${liens.map(([href, nom]) =>
    html`<li><a href="${href}"${href === actif ? brut(' aria-current="page"') : ''}>${nom}</a></li>`)}</ul></nav>` : ''}
</header>
<main id="contenu"${pleinePage ? brut(' class="pleine"') : ''}>${pleinePage ? '' : html`<h1>${titre}</h1>`}
${contenu}
</main>
<script src="/app.js" defer></script>
</body>
</html>`);
}

// pleinePage : le contenu prend toute la largeur et porte son propre <h1>. accueil : où mène le logo (la page publique a le sien).
export function page({ titre, utilisateur = null, actif = '', contenu, pleinePage = false, accueil = '/' }) {
  const liens = utilisateur ? [...MENU, ...(utilisateur.role === 'admin' ? MENU_ADMIN : [])] : [];
  return gabarit({ langue: 'fr', accueil, liens, evitement: 'Aller au contenu', navigation: 'Navigation principale',
    deconnexion: 'Déconnexion', titre, utilisateur, actif, contenu, pleinePage });
}

// Tout ce qu'un partenaire voit : en anglais, avec le menu de son rôle, sans aucun lien vers l'interne.
export function pagePartenaire({ titre, utilisateur, actif = '', contenu, pleinePage = false }) {
  return gabarit({ langue: 'en', accueil: '/partenaire', liens: MENU_PARTENAIRE[utilisateur.role], evitement: 'Skip to content',
    navigation: 'Main navigation', deconnexion: 'Log out', titre, utilisateur, actif, contenu, pleinePage });
}

// Petits éléments de formulaire, partagés par tous les écrans.
export function champ(libelle, nom, valeur = '', { type = 'text', requis = false, aide = '' } = {}) {
  return html`<label class="champ"><span>${libelle}</span>
    <input type="${type}" name="${nom}" value="${valeur ?? ''}" ${requis ? brut('required') : ''}>
    ${aide ? html`<small>${aide}</small>` : ''}</label>`;
}

export function choix(libelle, nom, options, valeur = '') {
  return html`<label class="champ"><span>${libelle}</span>
    <select name="${nom}">${options.map(([v, texte]) =>
      html`<option value="${v}" ${String(v) === String(valeur ?? '') ? brut('selected') : ''}>${texte}</option>`)}</select></label>`;
}
