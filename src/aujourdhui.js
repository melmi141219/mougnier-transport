// Ce qu'il y a à faire aujourd'hui : demandes du site, relances, annonces, douane à encaisser, voitures à remettre.
// Chaque action porte son message prêt ; rien n'est envoyé d'ici.
import { reglage } from './db.js';
import { compteClient } from './compte.js';
import { joursEntre, ajouterJours } from './format.js';
import { piecesAttendues } from './partenaires.js';
import { lienWhatsApp } from './telephone.js';
import { libelleVoiture } from './libelles.js';
import { resteJusqua, lignesJusqua } from './calc.js';
import { msgSolde, msgArrivee, msgDouane, msgRetard, msgGroupeDepart, msgGroupeArrivee, msgPointCompte, lieuDuConteneur } from './messages.js';

const JOURS_ENTRE_RELANCES_DE_RETARD = 3;
const JOURS_AVANT_RELANCE_ACHAT = 3; // après la date de commande
const JOURS_ENTRE_RELANCES_ACHAT = 7;
const JOURS_AVANT_ARRIVEE_DOCUMENTS = 15; // les documents de transport doivent être là avant que le conteneur arrive
const ORDRE = ['demande_site', 'retard', 'relance_solde', 'relance_achat', 'prevenir_arrivee', 'douane', 'penalites', 'annonce_depart', 'annonce_arrivee', 'eta_depassee',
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

    // Ce qu'un message demande en plus de son conteneur, que l'argent versé paie avant lui : les prix d'achat, puis
    // le solde ou la douane encore dus d'un autre conteneur, regroupés par conteneur (msgSolde, msgArrivee, msgRetard).
    // conteneurId : le conteneur du message. Un prix d'achat demandé pour une voiture qui n'y est pas dit où elle est.
    const somme = lignes => lignes.reduce((s, l) => s + l.reste, 0);
    const detail = (lignes, conteneurId) => [
      ...lignes.filter(l => l.type === 'achat').map(l => {
        const v = compte.vehicules.find(x => x.id === l.vehiculeIds[0]);
        return { voiture: libelleVoiture(v), forfait: v.prix.forfait, reste: l.reste,
          ...(l.conteneurId !== conteneurId && { ou: lieuDuConteneur(v.conteneur) }) };
      }),
      ...[...new Set(lignes.filter(l => l.type !== 'achat').map(l => l.conteneurId))].map(c => {
        const siennes = lignes.filter(l => l.type !== 'achat' && l.conteneurId === c);
        return { voiture: voitures([...new Set(siennes.flatMap(l => l.vehiculeIds))]).join(', '),
          conteneur: conteneur(c)?.numero ?? 'à venir', reste: somme(siennes) };
      }),
    ];
    // Messages du jour qui demandent de l'argent pour un conteneur : { l, seule, ecrire }, écrits plus bas dans l'ordre de
    // l'argent. ecrire(tranche) rend [action, message] ; seule : le message ne demande que sa ligne (la douane).
    const aEcrire = [];

    for (const l of compte.lignes) {
      if (l.type === 'penalite' || l.etat === 'payee' || l.conteneurId === null) continue;
      const ct = conteneur(l.conteneurId);
      const base = { conteneurId: ct.id, ligne: l.type };
      if (l.etat === 'en_retard') {
        const d = derniere('retard', id, ct.id, l.type);
        // La carte montre ce qui est en retard, base du malus : ce conteneur, ses prix d'achat compris. Le message demande
        // en plus ce que l'argent versé paie d'abord : prix d'achat d'autres voitures, reste d'un conteneur plus ancien.
        if (d === null || joursEntre(d, aujourdhui) >= JOURS_ENTRE_RELANCES_DE_RETARD)
          aEcrire.push({ l, ecrire: tranche => {
            const aLui = tranche.filter(x => x.conteneurId === ct.id);
            return [{ ...base, montant: l.reste + (l.achatReste ?? 0), type: 'retard', malus: l.malus, titre: `${client.nom} — en retard de ${l.joursRetard} jour(s), conteneur ${ct.numero}` },
              msgRetard({ nom: client.nom, montant: somme(aLui), achats: detail(tranche.filter(x => !aLui.includes(x)), ct.id), depuis: l.enRetardDepuis, malus: l.malus })];
          } });
      } else if (l.type === 'solde' && ['a_relancer', 'exigible'].includes(l.etat) && !ct.date_arrivee && !derniere('solde', id, ct.id)) {
        // après l'arrivée, c'est le message d'arrivée qui porte le montant
        aEcrire.push({ l, ecrire: tranche => [{ ...base, montant: somme(tranche), type: 'relance_solde', titre: `${client.nom} — solde avant l’arrivée du ${ct.numero}` },
          msgSolde({ nom: client.nom, vehicules: voitures(l.vehiculeIds), navire: ct.navire, eta: ct.eta, montant: somme(tranche),
            achats: detail(tranche.filter(x => x !== l), ct.id), douaneAPrevoir: ligne('douane', ct.id)?.reste ?? 0,
            // « rien d'autre à payer » seulement si le montant ne contient que ce conteneur
            douaneComprise: tranche.every(x => x.conteneurId === ct.id)
              && compte.vehicules.filter(v => l.vehiculeIds.includes(v.id)).every(v => v.mode === 'unique') })] });
      } else if (l.type === 'douane' && l.etat === 'exigible' && !derniere('douane', id, ct.id)) {
        aEcrire.push({ l, seule: true, ecrire: () => [{ ...base, montant: l.reste, type: 'douane', titre: `${client.nom} — douane, conteneur ${ct.numero}` },
          msgDouane({ nom: client.nom, vehicules: voitures(l.vehiculeIds), montant: l.reste, adresse })] });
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
        const solde = ligne('solde', ct.id);
        aEcrire.push({ l: solde, ecrire: tranche => [{ type: 'prevenir_arrivee', conteneurId: ct.id, montant: somme(tranche), titre: `${client.nom} — prévenir de l’arrivée du ${ct.numero}` },
          msgArrivee({ nom: client.nom, vehicules: aBord.map(libelleVoiture), dateArrivee: ct.date_arrivee, montant: somme(tranche),
            achats: detail(tranche.filter(x => x !== solde), ct.id), delaiJours })] });
      }
      // comme pour la remise : tout ce que l'argent paie jusqu'à la dernière ligne de ce conteneur, et les pénalités
      const toutPaye = resteJusqua(compte.lignes, ct.id) + penalitesNonPayees === 0;
      for (const v of aBord.filter(x => x.statut === 'dedouanee')) {
        if (toutPaye) actions.push({ type: 'a_remettre', clientId: id, conteneurId: ct.id, vehiculeId: v.id,
          titre: `${libelleVoiture(v)} — à remettre à ${client.nom}` });
      }
    }

    // Chaque message demande ce qu'il faut payer pour régler sa ligne (lignesJusqua), moins ce qu'un message du jour placé
    // avant lui dans l'ordre de l'argent demande déjà : payer les messages du jour dans l'ordre libère chaque conteneur.
    // Un message déjà envoyé aujourd'hui garde sa place dans cet ordre : il n'a demandé que sa tranche, pas les lignes
    // d'un message placé avant lui. Un message qui n'aurait plus rien à demander attend le lendemain.
    const demande = new Set();
    const envoyes = [];
    for (const r of relances.filter(r => r.client_id === id && r.envoye_le === aujourdhui)) {
      if (r.conteneur_id === null) { compte.lignes.forEach(l => demande.add(l)); continue; } // le point du compte demande tout
      const l = ligne(r.type === 'douane' || r.ligne === 'douane' ? 'douane' : 'solde', r.conteneur_id);
      if (l) envoyes.push({ l, seule: r.type === 'douane', envoye: true });
    }
    const rang = x => compte.lignes.indexOf(x.l);
    for (const { l, seule, ecrire, envoye } of [...envoyes, ...aEcrire].sort((a, b) => rang(a) - rang(b))) {
      const lignes = seule ? [l] : lignesJusqua(compte.lignes, l);
      const tranche = lignes.filter(x => x.reste > 0 && !demande.has(x));
      lignes.forEach(x => demande.add(x));
      if (envoye || (!tranche.length && lignes.some(x => x.reste > 0))) continue;
      personnel(...ecrire(tranche));
    }

    // Prix d'achat dû depuis 3 jours, sans autre message à envoyer à ce client aujourd'hui : le point du compte,
    // 7 jours après le dernier message personnel envoyé, quel qu'il soit (une relance de solde demande déjà ce prix).
    const achatsDus = compte.lignes.filter(l => l.type === 'achat' && l.reste > 0);
    const envoye = relances.filter(r => r.client_id === id).map(r => r.envoye_le).sort().at(-1) ?? null;
    if (achatsDus.some(l => l.exigibleLe <= ajouterJours(aujourdhui, -JOURS_AVANT_RELANCE_ACHAT))
      && (envoye === null || joursEntre(envoye, aujourdhui) >= JOURS_ENTRE_RELANCES_ACHAT)
      && !actions.some(a => a.clientId === id && a.message))
      personnel({ type: 'relance_achat', conteneurId: null, ligne: 'achat', montant: somme(achatsDus), titre: `${client.nom} — prix d’achat à régler` }, msgPointCompte(compte));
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

  // Demandes envoyées depuis la page publique : rien à envoyer d'ici, elles se valident ou se refusent sur leur page.
  for (const d of db.prepare(`SELECT d.id, d.nom, a.marque, a.modele, a.version, a.annee, a.prix FROM demandes d
    JOIN annonces a ON a.id = d.annonce_id WHERE d.etat = 'nouvelle' ORDER BY d.id`).all())
    actions.push({ type: 'demande_site', demandeId: d.id, titre: `${d.nom} — demande pour ${libelleVoiture(d)}`, montant: d.prix });

  return actions.sort((a, b) => ORDRE.indexOf(a.type) - ORDRE.indexOf(b.type));
}
