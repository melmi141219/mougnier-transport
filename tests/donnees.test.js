import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ouvrirBase } from '../src/db.js';
import { compteClient } from '../src/compte.js';
import { chargerDonnees, appliquerSuiviDu11Novembre } from '../scripts/charger-donnees.js';
import { actionsDuJour } from '../src/aujourdhui.js';

const ATTENDU = { // nom → [total, reçu, reste, dont douane] : le tableau validé par Eric
  'Alice': [11808000, 4090000, 7718000, 3960000],
  'Directrice (Entreprise A)': [10824000, 5450000, 5374000, 3630000],
  'Brigitte': [8036000, 3270000, 4766000, 2695000],
  'Carole Mba': [19844000, 6500000, 13344000, 6655000],
  'Delphine': [11808000, 5000000, 6808000, 3960000],
  'Lucien': [3600000, 2000000, 1600000, 1210000],
  'Estelle': [4000000, 2000000, 2000000, 0],
  'Fabrice': [5500000, 2000000, 3500000, 0],
};

const base = () => { const db = ouvrirBase(':memory:'); chargerDonnees(db, { date: '2026-11-10' }); return db; };
const idDe = (db, nom) => db.prepare('SELECT id FROM clients WHERE nom = ?').get(nom).id;

test('les soldes de départ sont ceux validés par Eric', () => {
  const db = base();
  let somme = 0;
  for (const [nom, [total, recu, reste, douane]] of Object.entries(ATTENDU)) {
    const c = compteClient(db, idDe(db, nom), '2026-11-10');
    assert.deepEqual([c.total, c.recu, c.reste, c.dontDouane], [total, recu, reste, douane], nom);
    somme += c.reste;
  }
  assert.equal(somme, 45110000);
});

test('Gaston a un crédit, Hélène ne doit rien, les voitures d’Eric ne comptent pas', () => {
  const db = base();
  const gaston = compteClient(db, idDe(db, 'Gaston'), '2026-11-10');
  assert.deepEqual([gaston.reste, gaston.credit, gaston.lignes.length], [0, 4850000, 0]);
  const helene = compteClient(db, idDe(db, 'Hélène'), '2026-11-10');
  assert.deepEqual([helene.total, helene.reste, helene.credit], [0, 0, 0]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM vehicules WHERE type = 'perso'").get().n, 6);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM vehicules WHERE conteneur_id IS NOT NULL').get().n, 8);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM catalogue').get().n, 8);
});

test('les données de départ ne se chargent qu’une fois', () => {
  const db = base();
  assert.throws(() => chargerDonnees(db), /déjà/);
});

test('Lucien suit son contrat papier : prix d’achat payé, il reste 1 600 000 sur le solde', () => {
  const db = base();
  const c = compteClient(db, idDe(db, 'Lucien'), '2026-11-10');
  // 3 600 000 verrouillés = 1 400 000 d'achat + 2 200 000 ; les 2 000 000 versés paient l'achat, puis 600 000 du solde
  assert.deepEqual(c.lignes.map(l => [l.type, l.montant, l.reste]), [['achat', 1400000, 0], ['solde', 2200000, 1600000]]);
});

test('mise à jour du 11/11 : conteneur 2, dates MSC, voitures de Gaston, relances attendues', () => {
  const db = base();
  appliquerSuiviDu11Novembre(db, { date: '2026-11-11' });
  const id = nom => idDe(db, nom);

  const gaston = compteClient(db, id('Gaston'), '2026-11-11');
  assert.deepEqual([gaston.total, gaston.recu, gaston.reste, gaston.credit], [8000000, 4850000, 3150000, 0]);
  const resteTotal = db.prepare('SELECT id FROM clients').all().reduce((s, c) => s + compteClient(db, c.id, '2026-11-11').reste, 0);
  assert.equal(resteTotal, 48260000);

  const conteneurs = db.prepare(`SELECT ct.numero, ct.date_depart, ct.eta, ct.lien_suivi,
    (SELECT COUNT(*) FROM vehicules v WHERE v.conteneur_id = ct.id) AS nb,
    (SELECT COUNT(*) FROM vehicules v WHERE v.conteneur_id = ct.id AND v.statut = 'en_mer') AS en_mer
    FROM conteneurs ct ORDER BY ct.numero`).all().map(c => ({ ...c }));
  assert.deepEqual(conteneurs.map(c => [c.numero, c.date_depart, c.eta, c.nb, c.en_mer]), [
    ['TSTU0000001', '2026-10-31', '2027-01-05', 3, 3],
    ['TSTU0000002', '2026-10-31', '2027-01-05', 6, 6],
    ['TSTU0000003', '2026-11-08', '2027-01-09', 5, 5]]);
  assert.equal(conteneurs[1].lien_suivi, 'https://www.msc.com/en/track-a-shipment?trackingNumber=TSTU0000002&trackingMode=0');
  const aBord = db.prepare(`SELECT COALESCE(c.nom, 'Eric') AS pour, v.modele, v.couleur FROM vehicules v LEFT JOIN clients c ON c.id = v.client_id
    WHERE v.conteneur_id = (SELECT id FROM conteneurs WHERE numero = 'TSTU0000002') ORDER BY pour, v.id`).all().map(v => `${v.pour}:${v.modele}:${v.couleur ?? ''}`);
  assert.deepEqual(aBord, ['Alice:Avante:', 'Carole Mba:i30 GDI:Rouge', 'Eric:i30 GDI:Blanche', 'Estelle:i30:', 'Gaston:i30:', 'Gaston:i30:']);

  const relances = jour => actionsDuJour(db, jour).filter(a => a.type === 'relance_solde').map(a => [a.clientId, a.montant]).sort((x, y) => x[0] - y[0]);
  const tri = liste => liste.sort((x, y) => x[0] - y[0]);
  assert.deepEqual(relances('2026-12-25'), []);
  // Les versements paient d'abord les prix d'achat : la relance demande le solde du conteneur et le prix d'achat encore dû
  // des autres voitures. Alice : 1 034 000 + 710 000 (Santa Fe). Carole : 1 097 000 (ct 2) + 2 400 000 (2e i30).
  // Delphine : 1 124 000 + 600 000 (2e Tivoli). Le 30/12, le 2e i30 est déjà demandé avec le ct 2 : KOREA, 2 095 000 seuls.
  assert.deepEqual(relances('2026-12-26'), tri([[id('Gaston'), 3150000], [id('Estelle'), 2000000], [id('Alice'), 1744000], [id('Carole Mba'), 3497000]]));
  assert.deepEqual(relances('2026-12-30'), tri([[id('Gaston'), 3150000], [id('Estelle'), 2000000], [id('Alice'), 1744000],
    [id('Carole Mba'), 3497000], [id('Carole Mba'), 2095000], [id('Delphine'), 1724000], [id('Fabrice'), 3500000]]));
  assert.equal(actionsDuJour(db, '2026-11-11').filter(a => a.type === 'annonce_depart').length, 3);
});

test('compteClient renvoie null pour un client inconnu', () => {
  assert.equal(compteClient(base(), 9999, '2026-11-10'), null);
});

test('le prix d’achat de chaque voiture est dû dès le jour de la commande', () => {
  const c = compteClient(base(), idDe(base(), 'Alice'), '2026-11-10');
  assert.deepEqual(c.vehicules.map(v => v.commandeLe), ['2026-11-10', '2026-11-10']);
  assert.deepEqual(c.lignes.filter(l => l.type === 'achat').map(l => [l.montant, l.exigibleLe]), [[1800000, '2026-11-10'], [3000000, '2026-11-10']]);
});

test('un même prix d’achat n’est jamais demandé deux fois le même jour à un client', () => {
  const db = base();
  appliquerSuiviDu11Novembre(db, { date: '2026-11-11' });
  const carole = idDe(db, 'Carole Mba');
  const ct = numero => db.prepare('SELECT id FROM conteneurs WHERE numero = ?').get(numero).id;
  const deCarole = jour => actionsDuJour(db, jour).filter(a => a.clientId === carole);
  // Pour chaque client : les prix d'achat cités dans ses messages du jour ne dépassent pas ceux qu'il doit encore.
  const verifier = jour => {
    const cites = new Map();
    for (const a of actionsDuJour(db, jour).filter(a => a.clientId && a.message))
      for (const [, m] of a.message.matchAll(/(\d{1,3}(?: \d{3})*) F (?:de prix d’achat|dus à la commande)/g))
        cites.set(a.clientId, (cites.get(a.clientId) ?? 0) + Number(m.replaceAll(' ', '')));
    for (const [c, montant] of cites) {
      const dus = compteClient(db, c, jour).lignes.filter(l => l.type === 'achat').reduce((s, l) => s + l.reste, 0);
      assert.ok(montant <= dus, `${jour}, client ${c} : ${montant} F de prix d’achat demandés pour ${dus} F dus`);
    }
  };
  // 30/12 : deux relances de solde. Ensemble, elles règlent juste les deux soldes : 2 400 000 + 1 097 000 + 2 095 000.
  assert.deepEqual(deCarole('2026-12-30').map(a => [a.type, a.montant]), [['relance_solde', 3497000], ['relance_solde', 2095000]]);
  verifier('2026-12-30');
  // 05/01 : le conteneur 2 arrive pendant que KOREA est encore à relancer
  db.prepare("UPDATE conteneurs SET date_arrivee = '2027-01-05' WHERE id = ?").run(ct('TSTU0000002'));
  assert.deepEqual(deCarole('2027-01-05').map(a => a.type), ['relance_solde', 'prevenir_arrivee']);
  verifier('2027-01-05');
  // 20/01 : le conteneur 2, annoncé le 05/01, est en retard ; KOREA est arrivé le 09/01
  for (const { id } of db.prepare('SELECT id FROM clients').all())
    db.prepare("INSERT INTO relances (type, client_id, conteneur_id, envoye_le, par) VALUES ('arrivee', ?, ?, '2027-01-05', 'eric')").run(id, ct('TSTU0000002'));
  db.prepare("UPDATE conteneurs SET date_arrivee = '2027-01-09' WHERE id = ?").run(ct('TSTU0000003'));
  assert.deepEqual(deCarole('2027-01-20').map(a => a.type), ['retard', 'prevenir_arrivee']);
  verifier('2027-01-20');
});
