// Contrats, reçus, procès-verbaux : chacun est numéroté et garde une copie figée de ses données.
import { reglage, transaction } from './db.js';
import { compteClient } from './compte.js';
import { prixVehicule } from './calc.js';
import { Refus } from './saisie.js';
import { libelleVoiture } from './libelles.js';

const PREFIXES = { contrat: 'MT-C', recu: 'MT-R', pv: 'MT-PV' };

export function prochainNumero(db, type, annee) {
  const debut = `${PREFIXES[type]}-${annee}-`;
  const dernier = db.prepare(
    'SELECT numero FROM documents WHERE type = ? AND numero LIKE ? ORDER BY LENGTH(numero) DESC, numero DESC LIMIT 1')
    .get(type, `${debut}%`);
  const rang = dernier ? Number(dernier.numero.slice(debut.length)) + 1 : 1;
  return debut + String(rang).padStart(3, '0');
}

export function entreprise(db) {
  return {
    tel: reglage(db, 'entreprise_tel'), adresse: reglage(db, 'entreprise_adresse'),
    rccm: reglage(db, 'rccm'), nif: reglage(db, 'nif'),
  };
}

function inserer(db, { type, numero, donnees, utilisateur, aujourdhui, commandeId = null, mouvementId = null, vehiculeId = null, remplaceId = null }) {
  const id = Number(db.prepare(`
    INSERT INTO documents (type, numero, commande_id, mouvement_id, vehicule_id, remplace_id, donnees, cree_le, par)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(type, numero, commandeId, mouvementId, vehiculeId, remplaceId, JSON.stringify(donnees), aujourdhui, utilisateur.identifiant)
    .lastInsertRowid);
  return { id, numero };
}

const VOITURES_DE_LA_COMMANDE = `
  SELECT v.*, ct.numero AS ct_numero, ct.bl AS ct_bl FROM vehicules v LEFT JOIN conteneurs ct ON ct.id = v.conteneur_id
  WHERE v.commande_id = ? AND v.type = 'vente' AND v.annulee = 0 ORDER BY v.id`;

const ficheClient = c => ({
  id: c.id, nom: c.nom, telephone: c.telephone, date_naissance: c.date_naissance, lieu_naissance: c.lieu_naissance,
  nationalite: c.nationalite, piece_identite: c.piece_identite, piece_valable_jusqu: c.piece_valable_jusqu, adresse: c.adresse,
});

const designation = v => ({
  libelle: libelleVoiture(v), marque: v.marque, modele: v.modele, version: v.version, annee: v.annee, couleur: v.couleur,
  energie_boite: v.energie_boite, chassis: v.chassis, kilometrage: v.kilometrage, conteneur: v.ct_numero ?? null, bl: v.ct_bl ?? null,
});

const somme = (liste, f) => liste.reduce((s, x) => s + f(x), 0);

// L'échéancier du contrat vient du compte du client à la date du contrat : ses lignes, réduites aux voitures de cette commande.
// Une ligne partagée avec une autre commande (même conteneur) se paie d'abord pour la plus ancienne, comme les contrats déjà émis.
function echeancierDuContrat(compte, commandeId, pluriel) {
  const part = (l, v) => l.type === 'achat' ? v.prix.aLaCommande : l.type === 'douane' ? v.prix.douane
    : (v.mode === 'unique' ? v.prix.total : v.prix.horsDouane) - v.prix.aLaCommande;
  const lignes = compte.lignes.filter(l => l.type !== 'penalite').map(l => {
    const voitures = compte.vehicules.filter(v => l.vehiculeIds.includes(v.id));
    const avant = somme(voitures.filter(v => v.commande_id < commandeId), v => part(l, v));
    const montant = somme(voitures.filter(v => v.commande_id === commandeId), v => part(l, v));
    const paye = Math.min(montant, Math.max(0, l.paye - avant));
    return { ...l, voitures: voitures.filter(v => v.commande_id === commandeId), montant, paye, reste: montant - paye };
  }).filter(l => l.voitures.length);

  const numero = id => compte.vehicules.find(v => v.conteneur?.id === id)?.conteneur.numero ?? null;
  const achats = lignes.filter(l => l.type === 'achat' && l.reste > 0);
  const acompte = somme(lignes, l => l.paye);
  const echeancier = [
    { type: 'acompte', conteneur: null, libelle: 'Acompte', montant: acompte, moment: 'Déjà versé à la signature du présent acte' },
    { type: 'achat', conteneur: null, montant: somme(achats, l => l.reste), moment: 'À la signature du présent acte',
      libelle: achats.every(l => l.voitures[0].prix.forfait) ? 'Montant payable à la commande' : 'Reste du prix d’achat' },
  ];
  for (const s of lignes.filter(l => l.type === 'solde')) {
    const douane = lignes.find(l => l.type === 'douane' && l.conteneurId === s.conteneurId && l.montant > 0);
    const ct = numero(s.conteneurId) ?? 'communiqué ultérieurement';
    echeancier.push({ type: 'solde', conteneur: numero(s.conteneurId), libelle: `${douane ? 'Transport et frais' : 'Solde'} — conteneur ${ct}`,
      montant: s.reste, moment: 'À l’arrivée de ce conteneur à Libreville' });
    if (douane) echeancier.push({ type: 'douane', conteneur: numero(s.conteneurId), libelle: `Douane — conteneur ${ct}`, montant: douane.reste,
      moment: `Dès la fin des démarches du transitaire, avant la remise ${pluriel ? 'des véhicules de ce conteneur' : 'du véhicule'}` });
  }
  // pas de ligne à 0, sauf la dernière ligne de solde
  const dernierSolde = echeancier.findLast(x => x.type === 'solde');
  return { acompte, echeancier: echeancier.filter(x => x.montant > 0 || x === dernierSolde) };
}

// Émet le contrat d'une commande : verrouille le prix client de chaque voiture, remplace le contrat précédent
// s'il y en a un, et fige toutes les données dans le document.
// garderPrix (« Nouveau contrat, mêmes prix ») : une voiture déjà verrouillée garde ses verrous ; seul un prix d'achat
// pas encore verrouillé l'est, au montant que le compte retient déjà.
export function emettreContrat(db, commandeId, utilisateur, aujourdhui, { garderPrix = false } = {}) {
  const commande = db.prepare('SELECT * FROM commandes WHERE id = ?').get(commandeId);
  if (!commande) throw new Refus(404, 'Cette commande n’existe pas.');
  if (commande.contrat_papier)
    throw new Refus(409, 'Cette commande a déjà un contrat papier signé : la plateforme le suit tel quel et n’en émet pas d’autre.');
  if (!db.prepare(VOITURES_DE_LA_COMMANDE).all(commandeId).length)
    throw new Refus(409, 'Ajoutez d’abord une voiture à cette commande.');

  return transaction(db, () => {
    // le prix se recalcule à partir des coûts actuels, puis il est verrouillé
    for (const v of db.prepare(VOITURES_DE_LA_COMMANDE).all(commandeId)) {
      if (garderPrix && v.verrou_hors_douane != null) {
        if (v.verrou_achat == null) db.prepare('UPDATE vehicules SET verrou_achat = ? WHERE id = ?').run(prixVehicule(v).aLaCommande, v.id);
        continue;
      }
      const prix = prixVehicule({ ...v, verrou_hors_douane: null, verrou_douane: null, verrou_achat: null });
      db.prepare('UPDATE vehicules SET verrou_hors_douane = ?, verrou_douane = ?, verrou_achat = ? WHERE id = ?').run(prix.horsDouane, prix.douane, prix.aLaCommande, v.id);
    }
    const voitures = db.prepare(VOITURES_DE_LA_COMMANDE).all(commandeId).map(v => ({ ...v, prix: prixVehicule(v) }));
    const ancien = db.prepare("SELECT id, numero FROM documents WHERE commande_id = ? AND type = 'contrat' AND etat <> 'remplace' ORDER BY id DESC LIMIT 1").get(commandeId);
    if (ancien) db.prepare("UPDATE documents SET etat = 'remplace' WHERE id = ?").run(ancien.id);

    const compte = compteClient(db, commande.client_id, aujourdhui);
    const total = somme(voitures, v => v.prix.total);
    const douane = somme(voitures, v => v.prix.douane);
    const { acompte, echeancier } = echeancierDuContrat(compte, commandeId, voitures.length > 1);

    // Le délai de paiement écrit dans ce contrat reste celui de la commande, même si le réglage change ensuite.
    const delaiJours = Number(reglage(db, 'delai_jours')) || 10;
    db.prepare('UPDATE commandes SET delai_jours = ? WHERE id = ?').run(delaiJours, commandeId);

    const numero = prochainNumero(db, 'contrat', Number(aujourdhui.slice(0, 4)));
    return inserer(db, {
      type: 'contrat', numero, utilisateur, aujourdhui, commandeId, remplaceId: ancien?.id ?? null,
      donnees: {
        numero, date: aujourdhui, remplace: ancien?.numero ?? null, entreprise: entreprise(db), client: ficheClient(compte.client),
        version: 2,
        mode: commande.mode === 'deux' && douane > 0 ? 'deux' : 'unique',
        delaiJours,
        // le prix d'achat est celui verrouillé (celui de l'échéancier) ; un forfait ne montre ni achat ni transport
        vehicules: voitures.map(v => {
          const achat = v.prix.forfait ? null : v.prix.aLaCommande;
          return {
            ...designation(v), forfait: v.prix.forfait, achat, transport: v.prix.forfait ? null : v.transport, douane: v.prix.douane,
            fraisService: v.prix.forfait ? null : v.prix.horsDouane - achat - (v.transport ?? 0), total: v.prix.total, aLaCommande: v.prix.aLaCommande,
          };
        }),
        total, acompte, echeancier,
      },
    });
  });
}

// Un contrat signé sur papier, hors de la plateforme : on verrouille les prix actuels et on n'émet plus de contrat ici.
export function marquerContratPapier(db, commandeId) {
  const commande = db.prepare('SELECT * FROM commandes WHERE id = ?').get(commandeId);
  if (!commande) throw new Refus(404, 'Cette commande n’existe pas.');
  const voitures = db.prepare(VOITURES_DE_LA_COMMANDE).all(commandeId);
  if (!voitures.length) throw new Refus(409, 'Ajoutez d’abord une voiture à cette commande.');
  if (db.prepare("SELECT 1 FROM documents WHERE commande_id = ? AND type = 'contrat' AND etat <> 'remplace'").get(commandeId))
    throw new Refus(409, 'Un contrat émis par la plateforme existe déjà pour cette commande.');
  transaction(db, () => {
    for (const v of voitures) {
      const prix = prixVehicule(v);
      db.prepare('UPDATE vehicules SET verrou_hors_douane = ?, verrou_douane = ?, verrou_achat = ? WHERE id = ?').run(prix.horsDouane, prix.douane, prix.aLaCommande, v.id);
    }
    db.prepare('UPDATE commandes SET contrat_papier = 1 WHERE id = ?').run(commandeId);
  });
  return commande;
}

export function emettrePV(db, vehiculeId, utilisateur, date) {
  const v = db.prepare(`SELECT v.*, ct.numero AS ct_numero, ct.bl AS ct_bl FROM vehicules v
    LEFT JOIN conteneurs ct ON ct.id = v.conteneur_id WHERE v.id = ?`).get(vehiculeId);
  const client = db.prepare('SELECT * FROM clients WHERE id = ?').get(v.client_id);
  const contrat = db.prepare("SELECT numero FROM documents WHERE commande_id = ? AND type = 'contrat' AND etat <> 'remplace' ORDER BY id DESC LIMIT 1").get(v.commande_id);
  const numero = prochainNumero(db, 'pv', Number(date.slice(0, 4)));
  return inserer(db, {
    type: 'pv', numero, utilisateur, aujourdhui: date, vehiculeId,
    donnees: { numero, date, entreprise: entreprise(db), client: ficheClient(client), vehicule: designation(v), contrat: contrat?.numero ?? null, par: utilisateur.nom },
  });
}

// À appeler juste après l'enregistrement du versement : le reçu fige le reste à cet instant.
export function emettreRecu(db, mouvementId, utilisateur, aujourdhui) {
  const m = db.prepare('SELECT * FROM mouvements WHERE id = ?').get(mouvementId);
  const compte = compteClient(db, m.client_id, aujourdhui);
  const numero = prochainNumero(db, 'recu', Number(m.date.slice(0, 4)));
  return inserer(db, {
    type: 'recu', numero, utilisateur, aujourdhui, mouvementId,
    donnees: {
      numero, date: m.date, entreprise: entreprise(db), par: utilisateur.nom,
      client: { id: compte.client.id, nom: compte.client.nom, telephone: compte.client.telephone },
      montant: m.montant, mode: m.mode, reference: m.reference, avecFrais: m.avec_frais === 1, fraisEnvoi: m.frais_envoi, note: m.note,
      totalRecu: compte.recu, ristournes: compte.totalRistournes, reste: compte.reste, credit: compte.credit,
    },
  });
}
