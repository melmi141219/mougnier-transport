// Le tableau de bord de l'accueil, au jour donné : l'argent, les conteneurs en cours, les voitures, les clients qui doivent.
// Aucun prix de revient, aucun won, aucun solde de partenaire. Ce module ne rend aucun HTML.
import { compteClient } from './compte.js';
import { actionsDuJour } from './aujourdhui.js';
import { SECTIONS } from './routes/aujourdhui.js';
import { STATUTS, libelleVoiture } from './libelles.js';
import { fcfa, dateFr, joursEntre, ajouterJours } from './format.js';

export const somme = (liste, f) => liste.reduce((s, x) => s + f(x), 0);

export function tableauDeBord(db, jour) {
  const argent = { vendu: 0, regle: 0, reste: 0, aPayerMaintenant: 0, enRetard: 0,
    clientsQuiDoivent: 0, clientsAPayer: 0, clientsEnRetard: 0, parNature: { achat: 0, solde: 0, douane: 0, penalite: 0 } };
  const lignes = [];
  const quiDoivent = [];
  for (const { id } of db.prepare('SELECT id FROM clients ORDER BY nom').all()) {
    const compte = compteClient(db, id, jour);
    const vendu = compte.total + compte.totalPenalites - compte.totalRistournes;
    if (vendu <= 0) continue; // rien de vendu : ce client n'est compté nulle part
    const { reste } = compte;
    const aPayer = somme(compte.lignes.filter(l => l.etat === 'exigible' || l.etat === 'en_retard'), l => l.reste);
    // comme les cartes « retard » de la page Aujourd'hui : la ligne en retard et les prix d'achat de son conteneur
    const enRetard = somme(compte.lignes.filter(l => l.etat === 'en_retard'), l => l.reste + (l.achatReste ?? 0));
    argent.vendu += vendu;
    argent.reste += reste;
    argent.regle += vendu - reste;
    argent.aPayerMaintenant += aPayer;
    argent.enRetard += enRetard;
    if (reste > 0) argent.clientsQuiDoivent++;
    if (aPayer > 0) argent.clientsAPayer++;
    if (enRetard > 0) argent.clientsEnRetard++;
    for (const l of compte.lignes) argent.parNature[l.type] += l.reste;
    lignes.push(...compte.lignes);
    if (reste > 0) quiDoivent.push({ id, nom: compte.client.nom, vendu, regle: vendu - reste, reste });
  }

  // les 3 derniers mois, le mois de `jour` compris
  const m = jour.slice(0, 7);
  const m1 = ajouterJours(`${m}-01`, -1).slice(0, 7);
  const m2 = ajouterJours(`${m1}-01`, -1).slice(0, 7);
  const parMois = db.prepare(`SELECT substr(date, 1, 7) AS mois, SUM(CASE sens WHEN 'entree' THEN montant ELSE -montant END) AS total,
      SUM(sens = 'entree') AS versements
    FROM mouvements WHERE annule = 0 AND substr(date, 1, 7) IN (?, ?, ?) GROUP BY 1`).all(m2, m1, m);
  const mois = [m2, m1, m].map(x => {
    const r = parMois.find(r => r.mois === x);
    return { mois: x, total: r?.total ?? 0, versements: r?.versements ?? 0, enCours: x === m };
  });

  // Les voitures et leur conteneur, par arrivée prévue (sans conteneur ni arrivée prévue en dernier) : cet ordre est aussi
  // celui des conteneurs et du stock.
  const vehicules = db.prepare(`SELECT v.id, v.marque, v.modele, v.version, v.annee, v.client_id, v.statut, v.conteneur_id,
      ct.numero, ct.navire, ct.date_depart, ct.eta, ct.date_arrivee
    FROM vehicules v LEFT JOIN conteneurs ct ON ct.id = v.conteneur_id
    WHERE v.annulee = 0 ORDER BY ct.eta IS NULL, ct.eta, ct.id, v.id`).all();
  const pasRemises = vehicules.filter(v => v.statut !== 'remise');
  const conteneurs = [...new Set(pasRemises.filter(v => v.conteneur_id !== null).map(v => v.conteneur_id))].map(id => {
    const aBord = vehicules.filter(v => v.conteneur_id === id);
    const { numero, navire, date_depart: depart, eta, date_arrivee: arrivee } = aBord[0];
    // une arrivée prévue avant le départ est une faute de saisie : pas de traversée à montrer
    const enMer = Boolean(depart && eta && !arrivee && eta > depart);
    const dureeTraversee = enMer ? joursEntre(depart, eta) : null;
    return {
      id, numero, navire, depart, eta, arrivee,
      joursRestants: arrivee || !eta ? null : joursEntre(jour, eta),
      joursDeMer: enMer ? Math.min(Math.max(joursEntre(depart, jour), 0), dureeTraversee) : null,
      dureeTraversee,
      voitures: aBord.length,
      enStock: aBord.filter(v => v.client_id === null && v.statut !== 'remise').length,
      resteDesClients: somme(lignes.filter(l => l.conteneurId === id), l => l.reste),
    };
  });

  const attendus = conteneurs.filter(c => !c.arrivee && c.eta && c.eta >= jour);
  const eta = attendus[0]?.eta;
  // une voiture « à moi » déjà remise n'est plus sans client à vendre
  const sansClient = pasRemises.filter(v => v.client_id === null);
  const enAttente = conteneurs.filter(c => !c.arrivee);

  return {
    jour,
    actions: actionsDuJour(db, jour),
    argent,
    mois,
    conteneurs,
    horsConteneurs: argent.reste - somme(conteneurs, c => c.resteDesClients),
    // sans arrivée à venir, ce qui est quand même en route : date prévue passée, ou pas encore de date
    attente: {
      depassees: enAttente.filter(c => c.eta && c.eta < jour).map(c => ({ numero: c.numero, eta: c.eta })),
      sansDate: enAttente.filter(c => !c.eta).map(c => c.numero),
    },
    prochaineArrivee: eta ? { numeros: attendus.filter(c => c.eta === eta).map(c => c.numero), eta, dans: joursEntre(jour, eta) } : null,
    voitures: {
      total: vehicules.length,
      parStatut: STATUTS.map(([statut, libelle]) => ({ statut, libelle, n: vehicules.filter(v => v.statut === statut).length }))
        .filter(s => s.n > 0),
      sansClient: sansClient.length,
      stock: sansClient.map(v => ({ id: v.id, libelle: libelleVoiture(v), conteneur: v.numero, eta: v.eta, arrivee: v.date_arrivee })),
    },
    // tri stable : à reste égal, l'ordre des noms de la requête reste
    clients: { quiDoivent: argent.clientsQuiDoivent, premiers: quiDoivent.sort((a, b) => b.reste - a.reste).slice(0, 5) },
  };
}

// type d'action → [singulier, pluriel], pour la première phrase du point du matin
const A_ENVOYER = {
  retard: ['paiement en retard à relancer', 'paiements en retard à relancer'],
  relance_solde: ['solde à relancer', 'soldes à relancer'],
  relance_achat: ['prix d’achat à encaisser', 'prix d’achat à encaisser'],
  prevenir_arrivee: ['client à prévenir de l’arrivée', 'clients à prévenir de l’arrivée'],
  douane: ['douane à encaisser', 'douanes à encaisser'],
  annonce_depart: ['annonce de départ pour le groupe', 'annonces de départ pour le groupe'],
  annonce_arrivee: ['annonce d’arrivée pour le groupe', 'annonces d’arrivée pour le groupe'],
};
export const nombre = (n, singulier, pluriel = `${singulier}s`) => `${n} ${n > 1 ? pluriel : singulier}`;
export const et = liste => (liste.length > 1 ? `${liste.slice(0, -1).join(', ')} et ${liste.at(-1)}` : liste[0]);

// « aujourd’hui », « dans 1 jour », « dans 25 jours »
export const quand = dans => (dans === 0 ? 'aujourd’hui' : `dans ${nombre(dans, 'jour')}`);

// Trois phrases : les messages à envoyer, le retard et le reste à encaisser, le prochain conteneur attendu.
export function pointDuMatin({ actions, argent, prochaineArrivee: p, attente: { depassees = [], sansDate = [] } = {} }) {
  const messages = actions.filter(a => a.message);
  const autres = actions.length - messages.length;
  const points = nombre(autres, 'point');
  const liste = SECTIONS.map(([type]) => [type, messages.filter(a => a.type === type).length])
    .filter(([type, k]) => k > 0 && A_ENVOYER[type])
    .map(([type, k]) => nombre(k, ...A_ENVOYER[type]));
  const phrase1 = messages.length === 0
    ? `Aucun message à envoyer aujourd’hui${autres ? ` ; ${points} à vérifier` : ''}.`
    : `${nombre(messages.length, 'message')} à envoyer aujourd’hui : ${et(liste)}.${autres ? ` Et ${points} à vérifier.` : ''}`;

  const phrase2 = `${argent.enRetard ? `${fcfa(argent.enRetard)} en retard, chez ${nombre(argent.clientsEnRetard, 'client')}.`
    : 'Aucun paiement n’est en retard.'} Il reste ${fcfa(argent.reste)} à encaisser.`;

  const enAttente = [
    depassees.length === 1 ? `${depassees[0].numero} a dépassé sa date d’arrivée prévue (${dateFr(depassees[0].eta)})`
      : depassees.length ? `${et(depassees.map(c => c.numero))} ont dépassé leur date d’arrivée prévue` : '',
    sansDate.length ? `${et(sansDate)} ${sansDate.length > 1 ? 'n’ont' : 'n’a'} pas encore de date d’arrivée prévue` : '',
  ].filter(Boolean);
  const phrase3 = !p ? (enAttente.length ? `Aucune arrivée prévue à venir : ${enAttente.join(' ; ')}.` : 'Aucun conteneur n’est en route.')
    : p.numeros.length === 1 ? `Le prochain conteneur attendu, ${p.numeros[0]}, arrive le ${dateFr(p.eta)}, ${quand(p.dans)}.`
    : `Les prochains conteneurs attendus, ${et(p.numeros)}, arrivent le ${dateFr(p.eta)}, ${quand(p.dans)}.`;
  return [phrase1, phrase2, phrase3];
}
