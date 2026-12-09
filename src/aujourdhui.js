// Ce qu'il y a à faire aujourd'hui : relances, annonces, douane à encaisser, voitures à remettre.
// Chaque action porte son message prêt ; rien n'est envoyé d'ici.
import { reglage } from './db.js';
import { compteClient } from './compte.js';
import { joursEntre, ajouterJours } from './format.js';
import { piecesAttendues } from './partenaires.js';
import { lienWhatsApp } from './telephone.js';
import { libelleVoiture } from './libelles.js';
import { resteJusqua, resteAchatAvant } from './calc.js';
import { msgSolde, msgArrivee, msgDouane, msgRetard, msgGroupeDepart, msgGroupeArrivee, msgPointCompte } from './messages.js';

const JOURS_ENTRE_RELANCES_DE_RETARD = 3;
const JOURS_AVANT_RELANCE_ACHAT = 3; // après la date de commande
const JOURS_ENTRE_RELANCES_ACHAT = 7;
const JOURS_AVANT_ARRIVEE_DOCUMENTS = 15; // les documents de transport doivent être là avant que le conteneur arrive
const ORDRE = ['retard', 'relance_solde', 'relance_achat', 'prevenir_arrivee', 'douane', 'penalites', 'annonce_depart', 'annonce_arrivee', 'eta_depassee',
  'documents_manquants', 'a_remettre'];

export function actionsDuJour(db, aujourdhui) {
  const actions = [];
  const delaiJours = Number(reglage(db, 'delai_jours')) || 10;
  const adresse = reglage(db, 'adresse_locaux');
  const relances = db.prepare('SELECT type, client_id, conteneur_id, ligne, envoye_le FROM relances').all();
  const derniere = (type, clientId, conteneurId, ligne = null) => relances
    .filter(r => r.type === type && r.client_id === clientId && r.conteneur_id === conteneurId && (ligne === null || r.ligne === ligne))
    .map(r => r.envoye_le).sort().at(-1) ?? null;
  const conteneurs = db.prepare(`SELECT ct.*, (SELECT COUNT(*) FROM vehicules v WHERE v.conteneur_id = ct.id AND v.annulee = 0) AS nb
    FROM conteneurs ct ORDER BY ct.id`).all();
  const conteneur = id => conteneurs.find(ct => ct.id === id);

  for (const { id } of db.prepare('SELECT id FROM clients ORDER BY nom').all()) {
    const compte = compteClient(db, id, aujourdhui);
    const { client } = compte;
    const voitures = ids => compte.vehicules.filter(v => ids.includes(v.id)).map(libelleVoiture);
    const ligne = (type, conteneurId) => compte.lignes.find(l => l.type === type && l.conteneurId === conteneurId);
    const personnel = (action, message) => {
      const lien = lienWhatsApp(client.telephone, message);
      actions.push({ clientId: id, message, lien, telephoneManquant: lien === null, ...action });
    };

    // Un solde n'est réglé qu'une fois payés les prix d'achat que l'argent versé paie avant lui, ceux des autres voitures
    // du client compris : chaque message demande donc le solde et ces prix d'achat.
    const achatsAvec = l => {
      const { vehiculeIds } = resteAchatAvant(compte.lignes, l);
      return compte.vehicules.filter(v => vehiculeIds.includes(v.id)).map(v => ({ id: v.id, conteneurId: v.conteneur_id,
        voiture: libelleVoiture(v), forfait: v.prix.forfait, reste: compte.lignes.find(a => a.type === 'achat' && a.vehiculeIds[0] === v.id).reste }));
    };
    const total = achats => achats.reduce((s, a) => s + a.reste, 0);
    // Messages qui demandent un solde : [ligne solde, achats => [action, message]], écrits quand on les connaît tous (plus bas).
    const aEcrire = [];

    for (const l of compte.lignes) {
      if (l.type === 'penalite' || l.etat === 'payee' || l.conteneurId === null) continue;
      const ct = conteneur(l.conteneurId);
      const base = { conteneurId: ct.id, ligne: l.type };
      if (l.etat === 'en_retard') {
        const d = derniere('retard', id, ct.id, l.type);
        // La carte montre ce qui est en retard, base du malus : ce conteneur, ses prix d'achat compris. Le message demande
        // en plus ceux des autres voitures, dus sans être en retard, que l'argent versé paie d'abord.
        const montant = l.reste + (l.achatReste ?? 0);
        if (d === null || joursEntre(d, aujourdhui) >= JOURS_ENTRE_RELANCES_DE_RETARD)
          aEcrire.push([l.type === 'solde' ? l : null, achats => [
            { ...base, montant, type: 'retard', malus: l.malus, titre: `${client.nom} — en retard de ${l.joursRetard} jour(s), conteneur ${ct.numero}` },
            msgRetard({ nom: client.nom, montant, achats: achats.filter(a => a.conteneurId !== ct.id), depuis: l.enRetardDepuis, malus: l.malus })]]);
      } else if (l.type === 'solde' && ['a_relancer', 'exigible'].includes(l.etat) && !ct.date_arrivee && !derniere('solde', id, ct.id)) {
        // après l'arrivée, c'est le message d'arrivée qui porte le montant
        aEcrire.push([l, achats => {
          const montant = l.reste + total(achats);
          return [{ ...base, montant, type: 'relance_solde', titre: `${client.nom} — solde avant l’arrivée du ${ct.numero}` },
            msgSolde({ nom: client.nom, vehicules: voitures(l.vehiculeIds), navire: ct.navire, eta: ct.eta, montant, achats,
              douaneAPrevoir: ligne('douane', ct.id)?.reste ?? 0,
              douaneComprise: compte.vehicules.filter(v => l.vehiculeIds.includes(v.id)).every(v => v.mode === 'unique') })];
        }]);
      } else if (l.type === 'douane' && l.etat === 'exigible' && !derniere('douane', id, ct.id)) {
        personnel({ ...base, montant: l.reste, type: 'douane', titre: `${client.nom} — douane, conteneur ${ct.numero}` },
          msgDouane({ nom: client.nom, vehicules: voitures(l.vehiculeIds), montant: l.reste, adresse }));
      }
    }

    // Pénalités et malus appliqués, pas encore payés : aucun message tout prêt, mais Eric doit les voir.
    const penalitesDues = compte.lignes.filter(l => l.type === 'penalite' && l.reste > 0 && l.exigibleLe <= aujourdhui)
      .reduce((s, l) => s + l.reste, 0);
    if (penalitesDues > 0)
      actions.push({ type: 'penalites', clientId: id, montant: penalitesDues, titre: `${client.nom} — pénalités et malus de retard à encaisser` });
    const penalitesNonPayees = compte.lignes.filter(l => l.type === 'penalite').reduce((s, l) => s + l.reste, 0);

    for (const ct of conteneurs) {
      const aBord = compte.vehicules.filter(v => v.conteneur_id === ct.id);
      if (!aBord.length) continue;
      if (ct.date_arrivee && !derniere('arrivee', id, ct.id)) {
        const solde = ligne('solde', ct.id) ?? null;
        aEcrire.push([solde, achats => {
          const montant = (solde?.reste ?? 0) + total(achats);
          return [{ type: 'prevenir_arrivee', conteneurId: ct.id, montant, titre: `${client.nom} — prévenir de l’arrivée du ${ct.numero}` },
            msgArrivee({ nom: client.nom, vehicules: aBord.map(libelleVoiture), dateArrivee: ct.date_arrivee, montant, achats, delaiJours })];
        }]);
      }
      // comme pour la remise : tout ce que l'argent paie jusqu'à la dernière ligne de ce conteneur, et les pénalités
      const toutPaye = resteJusqua(compte.lignes, ct.id) + penalitesNonPayees === 0;
      for (const v of aBord.filter(x => x.statut === 'dedouanee')) {
        if (toutPaye) actions.push({ type: 'a_remettre', clientId: id, conteneurId: ct.id, vehiculeId: v.id,
          titre: `${libelleVoiture(v)} — à remettre à ${client.nom}` });
      }
    }

    // Un prix d'achat n'est demandé qu'une fois par jour : dans le message du conteneur de sa voiture s'il y en a un
    // aujourd'hui (un seul par conteneur), sinon dans le premier message qui le compte.
    const avecMessage = new Set(aEcrire.filter(([s]) => s).map(([s]) => s.conteneurId));
    const cites = new Set();
    for (const [s, ecrire] of aEcrire) {
      const achats = !s ? [] : achatsAvec(s).filter(a => a.conteneurId === s.conteneurId || !(cites.has(a.id) || avecMessage.has(a.conteneurId)));
      for (const a of achats) cites.add(a.id);
      personnel(...ecrire(achats));
    }

    // Prix d'achat dû depuis 3 jours, sans autre message pour ce client aujourd'hui (à envoyer ou déjà envoyé) :
    // le point du compte, tous les 7 jours.
    const achatsDus = compte.lignes.filter(l => l.type === 'achat' && l.reste > 0);
    const envoye = derniere('solde', id, null, 'achat');
    if (achatsDus.some(l => l.exigibleLe <= ajouterJours(aujourdhui, -JOURS_AVANT_RELANCE_ACHAT))
      && (envoye === null || joursEntre(envoye, aujourdhui) >= JOURS_ENTRE_RELANCES_ACHAT)
      && !actions.some(a => a.clientId === id && a.message) && !relances.some(r => r.client_id === id && r.envoye_le === aujourdhui))
      personnel({ type: 'relance_achat', conteneurId: null, ligne: 'achat', montant: total(achatsDus), titre: `${client.nom} — prix d’achat à régler` }, msgPointCompte(compte));
  }

  for (const ct of conteneurs) {
    if (ct.date_depart && !ct.date_arrivee && !derniere('groupe_depart', null, ct.id))
      actions.push({ type: 'annonce_depart', conteneurId: ct.id, groupe: true, titre: `Annoncer le départ du ${ct.numero}`,
        message: msgGroupeDepart({ navire: ct.navire ?? ct.numero, eta: ct.eta, nbVehicules: ct.nb }) });
    if (ct.date_arrivee && !derniere('groupe_arrivee', null, ct.id))
      actions.push({ type: 'annonce_arrivee', conteneurId: ct.id, groupe: true, titre: `Annoncer l’arrivée du ${ct.numero}`,
        message: msgGroupeArrivee({ navire: ct.navire ?? ct.numero }) });
    if (ct.eta && ct.eta < aujourdhui && !ct.date_arrivee)
      actions.push({ type: 'eta_depassee', conteneurId: ct.id, titre: `${ct.numero} : la date d’arrivée prévue est dépassée. Vérifiez le suivi.` });
    // Conteneur arrivé, ou attendu dans 15 jours au plus : un document encore attendu se réclame au transporteur.
    if (ct.date_arrivee || (ct.eta && ct.eta <= ajouterJours(aujourdhui, JOURS_AVANT_ARRIVEE_DOCUMENTS))) {
      const manquants = piecesAttendues(db, ct.id).filter(p => p.etat === 'attendu').length;
      if (manquants) actions.push({ type: 'documents_manquants', conteneurId: ct.id, partenaires: true,
        titre: `${ct.numero} : ${manquants} document(s) de transport manquant(s)` });
    }
  }

  return actions.sort((a, b) => ORDRE.indexOf(a.type) - ORDRE.indexOf(b.type));
}
