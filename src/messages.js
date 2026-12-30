// Textes WhatsApp. Rien n'est envoyé d'ici : la plateforme les affiche, Eric les envoie.
import { fcfa, dateFr } from './format.js';
import { libelleVoiture } from './libelles.js';
import { afficherNumero } from './telephone.js';

// vehicules : la liste des libellés. Les phrases s'accordent : « votre véhicule (A) » ou « vos véhicules (A, B) ».
const leurs = vehicules => vehicules.length > 1 ? `vos véhicules (${vehicules.join(', ')})` : `votre véhicule (${vehicules[0]})`;
const majuscule = texte => texte[0].toUpperCase() + texte.slice(1);

// Où est une voiture : son conteneur et son arrivée. ct : le conteneur de la voiture, absent tant qu'elle n'en a pas.
export const lieuDuConteneur = ct => !ct ? 'conteneur à venir'
  : `conteneur ${ct.numero}, ${ct.date_arrivee ? `arrivé le ${dateFr(ct.date_arrivee)}`
    : ct.eta ? `arrivée vers le ${dateFr(ct.eta)}` : "date d'arrivée à venir"}`;

// achats : ce que le montant comprend en plus de ce conteneur, que l'argent versé paie avant lui : les prix d'achat encore
// dus, [{ voiture, forfait, reste, ou }] (pour un forfait, le montant dû à la commande ; ou : lieuDuConteneur de la voiture
// quand elle n'est pas dans le conteneur du message, deux voitures du même modèle se confondent sinon), et ce qui reste dû
// pour un conteneur plus ancien, solde ou douane, [{ voiture, conteneur, reste }] (conteneur : son numéro).
const lesAchats = achats => {
  // un lieu contient des virgules : dès qu'une voiture porte le sien, « ; » sépare les voitures
  const part = (liste, quoi) => liste.length
    ? `${fcfa(liste.reduce((s, a) => s + a.reste, 0))} ${quoi} (${liste.map(a => a.ou ? `${a.voiture}, ${a.ou}` : a.voiture).join(liste.some(a => a.ou) ? ' ; ' : ', ')})` : '';
  const prix = achats.filter(a => !a.conteneur);
  const maintenant = [part(prix.filter(a => !a.forfait), 'de prix d’achat'), part(prix.filter(a => a.forfait), 'dus à la commande')].filter(Boolean).join(' et ');
  return [maintenant && `${maintenant} à régler dès maintenant`,
    ...achats.filter(a => a.conteneur).map(a => `${fcfa(a.reste)} encore dus pour ${a.voiture} (conteneur ${a.conteneur})`)].filter(Boolean).join(' et ');
};
const dontAchats = achats => achats.length ? `, dont ${lesAchats(achats)}` : '';

// douaneComprise : le client paie tout en une fois (forfait ou prix unique), le solde contient déjà la douane.
export function msgSolde({ nom, vehicules, navire, eta, montant, achats = [], douaneAPrevoir, douaneComprise = false }) {
  return `Bonjour ${nom}, ici MOUGNIER TRANSPORT. ${majuscule(leurs(vehicules))} ${vehicules.length > 1 ? 'arrivent' : 'arrive'} à Libreville vers le ${dateFr(eta)}`
    + `${navire ? `, à bord du navire ${navire}` : ''}. `
    + (achats.length ? `Merci de régler ${fcfa(montant)} avant cette date${dontAchats(achats)}.` : `Merci de régler le solde de ${fcfa(montant)} avant cette date.`)
    + (douaneAPrevoir > 0
      ? ` À prévoir ensuite : ${fcfa(douaneAPrevoir)} pour la douane, à nous apporter dès que notre transitaire aura terminé les démarches.`
      : douaneComprise ? " Ce montant comprend la douane : il n'y aura rien d'autre à payer." : '')
    + ' Merci de votre confiance.';
}

export function msgArrivee({ nom, vehicules, dateArrivee, montant, achats = [], delaiJours }) {
  return `Bonjour ${nom}, bonne nouvelle : ${leurs(vehicules)} ${vehicules.length > 1 ? 'sont arrivés' : 'est arrivé'} à Libreville le ${dateFr(dateArrivee)}.`
    + (montant > 0 ? ` Il reste ${fcfa(montant)} à régler sous ${delaiJours} jours${dontAchats(achats)}.` : ' Votre solde est réglé.')
    + ' Nous vous prévenons dès que le dédouanement est terminé.';
}

export function msgDouane({ nom, vehicules, montant, adresse }) {
  return `Bonjour ${nom}, notre transitaire a terminé les démarches pour ${leurs(vehicules)}.`
    + ` Merci d'apporter ${fcfa(montant)} pour la douane dans nos locaux${adresse ? ` : ${adresse}` : ''}.`
    + (vehicules.length > 1 ? ' Les véhicules vous sont remis dès réception.' : ' Le véhicule vous est remis dès réception.');
}

// montant : la somme en retard ; achats : ce que l'argent versé paie avant elle, prix d'achat d'autres voitures
// dus sans être en retard et reste d'un conteneur plus ancien.
export function msgRetard({ nom, montant, depuis, malus, achats = [] }) {
  // Le malus n'est cité que s'il est prévu par le contrat du client (malus > 0).
  const total = montant + achats.reduce((s, a) => s + a.reste, 0);
  return `Bonjour ${nom}, sauf erreur de notre part, `
    + (achats.length ? `${fcfa(total)} restent à régler : ${fcfa(montant)} en retard depuis le ${dateFr(depuis)}, et ${lesAchats(achats)}`
      + ', que vos versements règlent en premier.' : `${fcfa(montant)} restent à régler depuis le ${dateFr(depuis)}.`)
    + (malus > 0 ? ` Comme prévu à l'article 5 du contrat, un malus de 0,5 % par jour s'applique : ${fcfa(malus)} à ce jour.` : '')
    + ' Merci de régulariser rapidement.';
}

// Annonce d'une ristourne : le message donne le geste et ce qui reste à payer, sans citer de montant de douane.
export function msgRistourne({ nom, vehicules, montant, reste }) {
  return `Bonjour ${nom}, bonne nouvelle : le dédouanement de votre véhicule (${vehicules}) a coûté moins que prévu.`
    + ` Nous vous faisons bénéficier d'une ristourne de ${fcfa(montant)}.`
    + (reste > 0 ? ` Il vous reste ${fcfa(reste)} à régler.` : ' Votre compte est soldé.')
    + ' Merci de votre confiance.';
}

// Point du compte, à envoyer à tout moment : ce qui est versé, les voitures réglées, ce qui reste à payer,
// échéance par échéance, puis la douane qui viendra ensuite. compte : le résultat de compteClient.
export function msgPointCompte({ client, vehicules, penalites = [], lignes, recu, reste, fraisEnvoi = 0 }) {
  const voitures = l => vehicules.filter(v => l.vehiculeIds.includes(v.id));
  const noms = liste => liste.map(libelleVoiture).join(', ');
  // La douane se paie à part seulement en deux paiements ; au forfait ou en paiement unique, elle est dans le solde.
  const douaneAPart = v => v.mode === 'deux' && v.prix.douane > 0;
  const douaneDue = v => douaneAPart(v) && lignes.some(d => d.type === 'douane' && d.reste > 0 && d.vehiculeIds.includes(v.id));
  const ou = l => lieuDuConteneur(voitures(l)[0]?.conteneur);
  // une douane facturée par le transitaire se paie maintenant ; avant, elle est seulement à prévoir
  const douaneAPayer = l => l.type === 'douane' && ['exigible', 'en_retard'].includes(l.etat);
  const quand = l => l.etat === 'en_retard' ? `, en retard depuis le ${dateFr(l.enRetardDepuis)}`
    : l.etat === 'exigible' ? ', à régler dès maintenant'
    : l.type === 'solde' ? (l.exigibleLe ? `, avant le ${dateFr(l.exigibleLe)}` : ", avant l'arrivée") : '';
  const liste = items => items.map(([texte]) => `– ${texte}`).join('\n')
    + (items.length > 1 ? `\nSoit ${fcfa(items.reduce((s, [, montant]) => s + montant, 0))}.` : '');

  const reglees = (liste, ct, horsDouane) => {
    const regle = liste.length > 1 ? 'réglés' : 'réglé';
    return `${majuscule(leurs(liste.map(libelleVoiture)))}${ct ? ` du conteneur ${ct.numero}` : ''} ${liste.length > 1 ? 'sont' : 'est'}`
      + (horsDouane ? ` ${regle}, hors douane.` : ` entièrement ${regle}.`);
  };
  // Une voiture n'est réglée qu'avec son prix d'achat : un forfait payé en entier à la commande a un solde à 0.
  const achatDe = v => lignes.find(a => a.type === 'achat' && a.vehiculeIds.includes(v.id));
  const regles = lignes.filter(l => l.type === 'solde' && l.reste === 0
    && l.montant + voitures(l).reduce((s, v) => s + (achatDe(v)?.montant ?? 0), 0) > 0).flatMap(l => {
    const payees = voitures(l).filter(v => !(achatDe(v)?.reste > 0));
    const ct = voitures(l)[0]?.conteneur, horsDouane = payees.filter(douaneDue), entieres = payees.filter(v => !douaneDue(v));
    return [horsDouane.length ? reglees(horsDouane, ct, true) : '', entieres.length ? reglees(entieres, ct, false) : ''].filter(Boolean);
  });

  // le prix d'achat de chaque voiture d'abord, comme l'argent versé, puis les soldes et la douane à payer
  const achats = lignes.filter(l => l.type === 'achat' && l.reste > 0).map(l =>
    [`${voitures(l)[0].prix.forfait ? 'À payer à la commande' : 'Prix d’achat'}, ${noms(voitures(l))} (${ou(l)}) : ${fcfa(l.reste)}${quand(l)}`, l.reste]);
  const dus = [...achats, ...lignes.filter(l => l.reste > 0 && (l.type === 'solde' || douaneAPayer(l))).map(l => {
    const comprises = l.type === 'solde' ? voitures(l).filter(v => !douaneAPart(v)) : [];
    const comprise = !comprises.length ? '' : comprises.length === voitures(l).length ? ', douane comprise' : `, douane comprise pour ${noms(comprises)}`;
    const quoi = l.type === 'douane' ? `Douane, ${noms(voitures(l).filter(douaneAPart))}` : noms(voitures(l));
    return [`${quoi} (${ou(l)}) : ${fcfa(l.reste)}${comprise}${quand(l)}`, l.reste];
  })];
  const penalitesDues = lignes.filter(l => l.type === 'penalite' && l.reste > 0);
  const natures = new Set(penalitesDues.map(l => penalites.find(p => p.id === l.penaliteId)?.nature));
  const totalPenalites = penalitesDues.reduce((s, l) => s + l.reste, 0);
  if (totalPenalites > 0) dus.push([`${!natures.has('malus') ? 'Pénalités de retard' : natures.size === 1 ? 'Malus de retard' : 'Pénalités et malus de retard'} : ${fcfa(totalPenalites)}`, totalPenalites]);
  const douanes = lignes.filter(l => l.type === 'douane' && l.reste > 0 && !douaneAPayer(l))
    .map(l => [`${noms(voitures(l).filter(douaneAPart))} (${ou(l)}) : ${fcfa(l.reste)}`, l.reste]);
  // Même règle que malusRestant : un malus appliqué est devenu une pénalité, il ne s'annonce plus en plus.
  const malusApplique = l => penalites.filter(p => p.nature === 'malus' && p.ligne === l.type && p.conteneur_id === l.conteneurId)
    .reduce((s, p) => s + p.montant, 0);
  const malusDuJour = lignes.filter(l => l.type !== 'penalite').reduce((s, l) => s + Math.max(0, (l.malus ?? 0) - malusApplique(l)), 0);

  const nb = vehicules.length;
  const paragraphes = [
    `Bonjour ${client.nom}, ici MOUGNIER TRANSPORT. Voici le point sur ${nb > 1 ? `vos ${nb} véhicules` : nb ? 'votre véhicule' : 'votre compte'}.`,
    recu > 0 ? `Vous avez déjà versé ${fcfa(recu)}, merci${fraisEnvoi > 0 && fraisEnvoi < recu ? ` : ${fcfa(fraisEnvoi)} de frais d'envoi et ${fcfa(recu - fraisEnvoi)} d'avance${nb > 1 ? ' sur vos véhicules' : nb ? ' sur votre véhicule' : ''}` : ''}.${regles.length ? ` ${regles.join(' ')}` : ''}` : regles.join(' '),
    reste === 0 ? "Votre compte est à jour : il n'y a rien à payer pour le moment." : '',
    dus.length ? `Reste à régler :\n${liste(dus)}` : '',
    douanes.length ? `${dus.length ? 'À prévoir ensuite pour la douane' : 'Il reste la douane'}, à nous apporter dès que notre transitaire aura terminé les démarches :\n${liste(douanes)}` : '',
    dus.length && douanes.length ? `En tout, il vous reste ${fcfa(reste)} à payer, douane comprise.` : '',
    malusDuJour > 0 ? `Comme prévu à l'article 5 du contrat, un malus de 0,5 % par jour de retard s'applique : ${fcfa(malusDuJour)} à ce jour, en plus de ces montants.` : '',
    'Merci de votre confiance.',
  ];
  return paragraphes.filter(Boolean).join('\n\n');
}

// Messages de groupe : jamais de montant dû, jamais de nom de client.
export function msgGroupeDepart({ navire, eta, nbVehicules }) {
  return `Bonjour à tous. Le navire ${navire} a quitté la Corée avec ${nbVehicules} véhicules.`
    + `${eta ? ` Arrivée prévue à Libreville vers le ${dateFr(eta)}.` : ''} Nous écrivons à chaque client en privé.`;
}

export function msgGroupeArrivee({ navire }) {
  return `Bonjour à tous. Le navire ${navire} est arrivé à Libreville. Le dédouanement commence.`
    + ' Nous écrivons à chaque client en privé pour la suite.';
}

export function msgCatalogue({ libelle, achat, transport, rendu, tel }) {
  return `${libelle} — prix en Corée : ${fcfa(achat)}. Transport : ${fcfa(transport)}.`
    + ` Rendu à Libreville, dédouané, tous frais compris : ${fcfa(rendu)}. MOUGNIER TRANSPORT, ${afficherNumero(tel)}.`;
}

// Une voiture à vendre, avec le lien de sa page publique.
export function msgAnnonceGroupe({ libelle, prix, id, tel }) {
  return `${libelle} — ${fcfa(prix)} rendu à Libreville, dédouané, tous frais compris.`
    + ` Photos et commande : https://transport.mougniertech.com/a-vendre/${id}. MOUGNIER TRANSPORT, ${afficherNumero(tel)}.`;
}

// Réponse privée à une demande envoyée depuis la page publique.
export function msgReponseDemande({ nom, libelle, prix }) {
  return `Bonjour ${nom}, ici MOUGNIER TRANSPORT. Nous avons bien reçu votre demande pour la ${libelle},`
    + ` à ${fcfa(prix)} rendu à Libreville, dédouané, tous frais compris.`
    + ' Pouvez-vous nous confirmer votre commande ? Nous préparerons ensuite le contrat.';
}
