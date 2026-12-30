import { test } from 'node:test';
import assert from 'node:assert/strict';
import { msgSolde, msgArrivee, msgDouane, msgRetard, msgGroupeDepart, msgGroupeArrivee, msgCatalogue, msgPointCompte, lieuDuConteneur } from '../src/messages.js';
import { ouvrirBase } from '../src/db.js';
import { chargerDonnees } from '../scripts/charger-donnees.js';
import { compteClient } from '../src/compte.js';

const compteExemple = nom => {
  const db = ouvrirBase(':memory:');
  chargerDonnees(db, { date: '2026-11-10' });
  return compteClient(db, db.prepare('SELECT id FROM clients WHERE nom = ?').get(nom).id, '2026-11-10');
};

test('msgPointCompte : déjà versé, reste avant l’arrivée, douane à prévoir et total', () => {
  const m = msgPointCompte(compteExemple('Carole Mba'));
  assert.match(m, /^Bonjour Carole Mba, ici MOUGNIER TRANSPORT\. Voici le point sur vos 3 véhicules\.\n\n/);
  assert.match(m, /Vous avez déjà versé 6 500 000 F, merci\.\n\n/); // les prix d'achat passent d'abord : aucun solde n'est réglé
  // 6 500 000 = 3 900 000 + 2 500 000 + 100 000 : il reste 2 400 000 de prix d'achat sur la 2e i30, listé en premier.
  // Soldes : Maxcruz 5 995 000 − 3 900 000, i30 2 × (3 597 000 − 2 500 000).
  assert.match(m, /Reste à régler :\n– Prix d’achat, Hyundai i30 GDI simple \(conteneur à venir\) : 2 400 000 F, à régler dès maintenant\n– Hyundai Maxcruz 2017 \(conteneur TSTU0000003, date d'arrivée à venir\) : 2 095 000 F, avant l'arrivée\n– Hyundai i30 GDI simple, Hyundai i30 GDI simple \(conteneur à venir\) : 2 194 000 F, avant l'arrivée\nSoit 6 689 000 F\.\n/);
  assert.match(m, /À prévoir ensuite pour la douane, à nous apporter dès que notre transitaire aura terminé les démarches :\n/);
  assert.match(m, /– Hyundai Maxcruz 2017 \(conteneur TSTU0000003, date d'arrivée à venir\) : 3 025 000 F\n– Hyundai i30 GDI simple, Hyundai i30 GDI simple \(conteneur à venir\) : 3 630 000 F\nSoit 6 655 000 F\./);
  assert.match(m, /En tout, il vous reste 13 344 000 F à payer, douane comprise\.\n\nMerci de votre confiance\.$/);
});

// Les montants des puces de « Reste à régler » et de la douane à prévoir : leur somme doit être « En tout », compte.reste.
const sommeListee = m => [...m.matchAll(/^– .* : ([\d ]+) F/gm)].reduce((s, [, x]) => s + Number(x.replace(/ /g, '')), 0);

test('msgPointCompte : la somme listée est toujours ce qui reste à payer, prix d’achat compris', () => {
  const db = ouvrirBase(':memory:');
  chargerDonnees(db, { date: '2026-11-10' });
  const fabrice = db.prepare("SELECT id FROM clients WHERE nom = 'Fabrice'").get().id;
  db.prepare("UPDATE vehicules SET a_la_commande = 4000000 WHERE modele = 'K5'").run(); // forfait : 4 000 000 dus à la commande
  const toutEgal = jour => {
    for (const { id } of db.prepare('SELECT id FROM clients').all()) {
      const c = compteClient(db, id, jour);
      assert.equal(sommeListee(msgPointCompte(c)), c.reste, `${c.client.nom} au ${jour}`);
    }
  };
  toutEgal('2026-11-10');
  // 2 000 000 versés sur les 4 000 000 dus à la commande, puis le solde de 1 500 000 avant l'arrivée
  assert.match(msgPointCompte(compteClient(db, fabrice, '2026-11-10')), /Reste à régler :\n– À payer à la commande, Kia K5 2017 \(conteneur TSTU0000003, date d'arrivée à venir\) : 2 000 000 F, à régler dès maintenant\n– Kia K5 2017 \(conteneur TSTU0000003, date d'arrivée à venir\) : 1 500 000 F, douane comprise, avant l'arrivée\nSoit 3 500 000 F\./);
  // conteneur arrivé et facturé (douane à payer, et à prévoir pour les autres voitures), et une pénalité
  db.prepare("UPDATE conteneurs SET eta = '2026-12-10', date_arrivee = '2026-12-10', date_facture = '2026-12-18' WHERE numero = 'TSTU0000003'").run();
  db.prepare("INSERT INTO penalites (client_id, nature, montant, date, saisi_par) SELECT id, 'magasinage', 75000, '2026-12-20', 'essai' FROM clients WHERE nom = 'Carole Mba'").run();
  toutEgal('2027-01-20');
});

test('msgPointCompte : une voiture n’est réglée qu’avec son prix d’achat, même au forfait payé en entier à la commande', () => {
  const db = ouvrirBase(':memory:');
  chargerDonnees(db, { date: '2026-11-10' });
  const fabrice = db.prepare("SELECT id FROM clients WHERE nom = 'Fabrice'").get().id;
  db.prepare("UPDATE vehicules SET a_la_commande = forfait WHERE modele = 'K5'").run(); // solde à 0
  let m = msgPointCompte(compteClient(db, fabrice, '2026-11-10'));
  assert.doesNotMatch(m, /réglé/);
  assert.match(m, /Reste à régler :\n– À payer à la commande, Kia K5 2017 \(conteneur TSTU0000003, date d'arrivée à venir\) : 3 500 000 F, à régler dès maintenant\n\n/);
  db.prepare(`INSERT INTO mouvements (client_id, sens, montant, date, mode, saisi_par, saisi_le)
    VALUES (?, 'entree', 3500000, '2026-11-10', 'especes', 'essai', '2026-11-10')`).run(fabrice);
  m = msgPointCompte(compteClient(db, fabrice, '2026-11-10'));
  assert.match(m, /Votre véhicule \(Kia K5 2017\) du conteneur TSTU0000003 est entièrement réglé\./);
  assert.match(m, /Votre compte est à jour/);
});

test('msgPointCompte : un seul solde, douane comprise quand le client paie tout en une fois', () => {
  const m = msgPointCompte(compteExemple('Lucien'));
  assert.match(m, /Voici le point sur votre véhicule\./);
  assert.match(m, /Vous avez déjà versé 2 000 000 F, merci\./);
  assert.match(m, /– Chevrolet Aveo LS 2015 \(conteneur à venir\) : 1 600 000 F, douane comprise, avant l'arrivée/);
  assert.doesNotMatch(m, /transitaire|En tout|Soit/);
});

test('msgPointCompte : un compte soldé le dit, sans rien réclamer', () => {
  const m = msgPointCompte(compteExemple('Gaston'));
  assert.match(m, /Voici le point sur votre compte\.\n\nVous avez déjà versé 4 850 000 F, merci\.\n\nVotre compte est à jour : il n'y a rien à payer pour le moment\./);
  assert.doesNotMatch(m, /Reste à régler/);
});

test('msgPointCompte : date d’arrivée prévue, retard, douane à payer, pénalités et malus', () => {
  const fabrice = compteExemple('Fabrice');
  fabrice.vehicules[0].conteneur.eta = '2026-12-20';
  fabrice.lignes[0] = { ...fabrice.lignes[0], etat: 'a_venir', exigibleLe: '2026-12-20' };
  assert.match(msgPointCompte(fabrice), /– Kia K5 2017 \(conteneur TSTU0000003, arrivée vers le 20\/12\/2026\) : 3 500 000 F, douane comprise, avant le 20\/12\/2026/);

  const conteneur = { numero: 'TSTU0000009', eta: '2026-11-28', date_arrivee: '2026-12-01' };
  const m = msgPointCompte({
    client: { nom: 'Fabrice' }, recu: 0, reste: 4050000,
    vehicules: [{ id: 1, marque: 'Kia', modele: 'K5', mode: 'deux', prix: { forfait: false, douane: 1000000 }, conteneur }],
    penalites: [{ id: 7, nature: 'magasinage', ligne: null, conteneur_id: 9, montant: 50000 }],
    lignes: [
      { type: 'solde', conteneurId: 9, vehiculeIds: [1], montant: 3000000, reste: 3000000, etat: 'en_retard', exigibleLe: '2026-12-01', enRetardDepuis: '2026-12-11', malus: 150000 },
      { type: 'douane', conteneurId: 9, vehiculeIds: [1], montant: 1000000, reste: 1000000, etat: 'exigible', exigibleLe: '2026-12-05', malus: 0 },
      { type: 'penalite', conteneurId: null, vehiculeIds: [], penaliteId: 7, montant: 50000, reste: 50000, etat: 'exigible', exigibleLe: '2026-12-15', malus: 0 },
    ],
  });
  assert.doesNotMatch(m, /déjà versé|À prévoir|En tout/);
  assert.match(m, /– Kia K5 \(conteneur TSTU0000009, arrivé le 01\/12\/2026\) : 3 000 000 F, en retard depuis le 11\/12\/2026\n/);
  assert.match(m, /– Douane, Kia K5 \(conteneur TSTU0000009, arrivé le 01\/12\/2026\) : 1 000 000 F, à régler dès maintenant\n/);
  assert.match(m, /– Pénalités de retard : 50 000 F\nSoit 4 050 000 F\./); // pas de « malus » : celui-ci n'a pas été appliqué
  assert.match(m, /Comme prévu à l'article 5 du contrat, un malus de 0,5 % par jour de retard s'applique : 150 000 F à ce jour, en plus de ces montants\./);
});

test('msgPointCompte : la douane se dit voiture par voiture, sans la réclamer pour une voiture au forfait', () => {
  const db = ouvrirBase(':memory:');
  chargerDonnees(db, { date: '2026-11-10' });
  const alice = db.prepare("SELECT id FROM clients WHERE nom = 'Alice'").get().id;
  // l'Avante passe au forfait (douane comprise) dans une commande en deux paiements, avec la Santa Fe dans le même conteneur
  db.prepare("UPDATE vehicules SET conteneur_id = 2, forfait = CASE modele WHEN 'Avante' THEN 4000000 END WHERE client_id = ?").run(alice);
  let m = msgPointCompte(compteClient(db, alice, '2026-11-10'));
  assert.match(m, /– Hyundai Avante, Hyundai Santa Fe \(conteneur TSTU0000003, date d'arrivée à venir\) : 4 924 000 F, douane comprise pour Hyundai Avante, avant l'arrivée\n/);
  assert.match(m, /démarches :\n– Hyundai Santa Fe \(conteneur TSTU0000003, date d'arrivée à venir\) : 2 530 000 F\n/);
  db.prepare(`INSERT INTO mouvements (client_id, sens, montant, date, mode, saisi_par, saisi_le)
    VALUES (?, 'entree', 4924000, '2026-11-10', 'especes', 'essai', '2026-11-10')`).run(alice);
  m = msgPointCompte(compteClient(db, alice, '2026-11-10'));
  assert.match(m, /Votre véhicule \(Hyundai Santa Fe\) du conteneur TSTU0000003 est réglé, hors douane\. Votre véhicule \(Hyundai Avante\) du conteneur TSTU0000003 est entièrement réglé\./);
  assert.match(m, /Il reste la douane, à nous apporter dès que notre transitaire aura terminé les démarches :\n– Hyundai Santa Fe \(conteneur TSTU0000003, date d'arrivée à venir\) : 2 530 000 F\n/);
});

test('msgSolde donne le solde et la douane à prévoir', () => {
  const m = msgSolde({ nom: 'Alice', vehicules: ['Hyundai Avante'], navire: 'MSC KOREA III', eta: '2026-12-10', montant: 3758000, douaneAPrevoir: 3960000 });
  assert.match(m, /Votre véhicule \(Hyundai Avante\) arrive à Libreville/);
  assert.match(m, /3 758 000 F/);
  assert.match(m, /3 960 000 F/);
  assert.match(m, /10\/12\/2026/);
  assert.doesNotMatch(
    msgSolde({ nom: 'Fabrice', vehicules: ['Kia K5'], navire: 'X', eta: '2026-12-10', montant: 3500000, douaneAPrevoir: 0 }),
    /douane/);
});

test('msgSolde, msgArrivee et msgRetard nomment les prix d’achat compris dans le montant', () => {
  const achats = [{ voiture: 'Hyundai Santa Fe', forfait: false, reste: 800000 }, { voiture: 'Kia Morning', forfait: true, reste: 1000000 }];
  const dont = 'dont 800 000 F de prix d’achat \\(Hyundai Santa Fe\\) et 1 000 000 F dus à la commande \\(Kia Morning\\) à régler dès maintenant\\.';
  assert.match(msgSolde({ nom: 'Alice', vehicules: ['Hyundai Avante'], navire: 'X', eta: '2026-12-10', montant: 2834000, achats, douaneAPrevoir: 0 }),
    new RegExp(`Merci de régler 2 834 000 F avant cette date, ${dont}`));
  assert.match(msgArrivee({ nom: 'Alice', vehicules: ['Hyundai Avante'], dateArrivee: '2026-12-10', montant: 2834000, achats, delaiJours: 10 }),
    new RegExp(`Il reste 2 834 000 F à régler sous 10 jours, ${dont}`));
  // retard : le montant en retard d'un côté, les prix d'achat des autres voitures (dus, pas en retard) de l'autre
  assert.match(msgRetard({ nom: 'Alice', montant: 2834000, depuis: '2026-12-20', malus: 0, achats }),
    /4 634 000 F restent à régler : 2 834 000 F en retard depuis le 20\/12\/2026, et 800 000 F de prix d’achat \(Hyundai Santa Fe\) et 1 000 000 F dus à la commande \(Kia Morning\) à régler dès maintenant, que vos versements règlent en premier\./);
  assert.match(msgRetard({ nom: 'Alice', montant: 2834000, depuis: '2026-12-20', malus: 0 }), /, 2 834 000 F restent à régler depuis le 20\/12\/2026\. Merci/);
  // le reste d'un conteneur plus ancien, que l'argent paie avant celui-ci, est nommé à part
  const ancien = { voiture: 'Hyundai i30', conteneur: 'TSTU0000002', reste: 1097000 };
  assert.match(msgSolde({ nom: 'Alice', vehicules: ['Hyundai Avante'], navire: 'X', eta: '2026-12-10', montant: 3931000, achats: [achats[0], ancien], douaneAPrevoir: 0 }),
    /Merci de régler 3 931 000 F avant cette date, dont 800 000 F de prix d’achat \(Hyundai Santa Fe\) à régler dès maintenant et 1 097 000 F encore dus pour Hyundai i30 \(conteneur TSTU0000002\)\./);
  assert.match(msgRetard({ nom: 'Alice', montant: 2834000, depuis: '2026-12-20', malus: 0, achats: [ancien] }),
    /3 931 000 F restent à régler : 2 834 000 F en retard depuis le 20\/12\/2026, et 1 097 000 F encore dus pour Hyundai i30 \(conteneur TSTU0000002\), que vos versements règlent en premier\./);
});

test('lieuDuConteneur : où est une voiture, selon ce qu’on sait de son conteneur', () => {
  const ct = { numero: 'TSTU0000003', eta: null, date_arrivee: null };
  assert.equal(lieuDuConteneur(null), 'conteneur à venir'); // la voiture n'est encore dans aucun conteneur
  assert.equal(lieuDuConteneur(undefined), 'conteneur à venir');
  assert.equal(lieuDuConteneur(ct), "conteneur TSTU0000003, date d'arrivée à venir");
  assert.equal(lieuDuConteneur({ ...ct, eta: '2027-02-02' }), 'conteneur TSTU0000003, arrivée vers le 02/02/2027');
  assert.equal(lieuDuConteneur({ ...ct, eta: '2027-02-02', date_arrivee: '2027-02-05' }), 'conteneur TSTU0000003, arrivé le 05/02/2027');
});

test('msgSolde, msgArrivee et msgRetard disent où est la voiture d’un autre conteneur dont ils demandent le prix d’achat', () => {
  // deux voitures du même modèle : sans le conteneur, la cliente croit payer le prix d'achat de celle qui arrive
  const ailleurs = { voiture: 'Hyundai i30 GDI simple 2012', forfait: false, reste: 2400000, ou: 'conteneur TSTU0000003, arrivée vers le 02/02/2027' };
  const ici = { voiture: 'Hyundai i30 GDI simple', forfait: false, reste: 600000 };
  const solde = achats => msgSolde({ nom: 'Carole', vehicules: ['Hyundai i30 GDI simple'], navire: 'X', eta: '2027-01-04',
    montant: 1097000 + achats.reduce((s, a) => s + a.reste, 0), achats, douaneAPrevoir: 0 });
  const dont = 'dont 2 400 000 F de prix d’achat \\(Hyundai i30 GDI simple 2012, conteneur TSTU0000003, arrivée vers le 02\\/02\\/2027\\) à régler dès maintenant';
  assert.match(solde([ailleurs]), new RegExp(`Merci de régler 3 497 000 F avant cette date, ${dont}\\. Merci de votre confiance\\.`));
  assert.match(msgArrivee({ nom: 'Carole', vehicules: ['Hyundai i30 GDI simple'], dateArrivee: '2027-01-04', montant: 3497000, achats: [ailleurs], delaiJours: 10 }),
    new RegExp(`Il reste 3 497 000 F à régler sous 10 jours, ${dont}\\.`));
  assert.match(msgRetard({ nom: 'Carole', montant: 1097000, depuis: '2027-01-14', malus: 0, achats: [ailleurs] }),
    /3 497 000 F restent à régler : 1 097 000 F en retard depuis le 14\/01\/2027, et 2 400 000 F de prix d’achat \(Hyundai i30 GDI simple 2012, conteneur TSTU0000003, arrivée vers le 02\/02\/2027\) à régler dès maintenant, que vos versements règlent en premier\./);
  // deux voitures dans la même parenthèse : « ; » dès que l'une d'elles porte son lieu, qui contient déjà des virgules
  assert.match(solde([ici, ailleurs]),
    /dont 3 000 000 F de prix d’achat \(Hyundai i30 GDI simple ; Hyundai i30 GDI simple 2012, conteneur TSTU0000003, arrivée vers le 02\/02\/2027\) à régler dès maintenant\./);
  // le lieu d'un prix d'achat ne change pas la parenthèse des montants dus à la commande, ni le reste d'un conteneur plus ancien
  assert.match(solde([ailleurs, { voiture: 'Kia Morning', forfait: true, reste: 1000000 }, { voiture: 'Kia Picanto', forfait: true, reste: 500000 },
    { voiture: 'Hyundai Avante', conteneur: 'TSTU0000002', reste: 1034000 }]),
  /prix d’achat \(Hyundai i30 GDI simple 2012, conteneur TSTU0000003, arrivée vers le 02\/02\/2027\) et 1 500 000 F dus à la commande \(Kia Morning, Kia Picanto\) à régler dès maintenant et 1 034 000 F encore dus pour Hyundai Avante \(conteneur TSTU0000002\)\./);
  // sans lieu : la virgule, comme avant
  assert.match(solde([ici, { ...ailleurs, ou: undefined }]),
    /dont 3 000 000 F de prix d’achat \(Hyundai i30 GDI simple, Hyundai i30 GDI simple 2012\) à régler dès maintenant\./);
});

test('msgSolde dit que la douane est comprise quand le client paie tout en une fois', () => {
  const base = { nom: 'Fabrice', vehicules: ['Kia K5'], navire: 'X', eta: '2026-12-10', montant: 3500000, douaneAPrevoir: 0 };
  assert.match(msgSolde({ ...base, douaneComprise: true }), /3 500 000 F avant cette date\. Ce montant comprend la douane : il n'y aura rien d'autre à payer\. Merci/);
  assert.doesNotMatch(msgSolde(base), /comprend la douane/);
});

test('les messages s’accordent quand le client a plusieurs voitures dans le conteneur', () => {
  const deux = ['Hyundai i30', 'Hyundai i30'];
  assert.match(msgSolde({ nom: 'Gaston', vehicules: deux, navire: 'X', eta: '2026-12-10', montant: 1, douaneAPrevoir: 0 }),
    /Vos véhicules \(Hyundai i30, Hyundai i30\) arrivent à Libreville/);
  assert.match(msgArrivee({ nom: 'Gaston', vehicules: deux, dateArrivee: '2026-12-10', montant: 0, delaiJours: 10 }),
    /vos véhicules \(Hyundai i30, Hyundai i30\) sont arrivés à Libreville/);
  const douane = msgDouane({ nom: 'Gaston', vehicules: deux, montant: 1, adresse: '' });
  assert.match(douane, /pour vos véhicules \(Hyundai i30, Hyundai i30\)/);
  assert.match(douane, /Les véhicules vous sont remis dès réception/);
});

test('msgArrivee : reste à régler ou solde réglé', () => {
  assert.match(msgArrivee({ nom: 'Fabrice', vehicules: ['Kia K5'], dateArrivee: '2026-12-10', montant: 3500000, delaiJours: 10 }),
    /votre véhicule \(Kia K5\) est arrivé à Libreville le 10\/12\/2026\. Il reste 3 500 000 F à régler sous 10 jours/);
  assert.match(msgArrivee({ nom: 'Carole', vehicules: ['Maxcruz'], dateArrivee: '2026-12-10', montant: 0, delaiJours: 10 }), /Votre solde est réglé/);
});

test('msgDouane donne l’adresse des locaux', () => {
  const m = msgDouane({ nom: 'Carole', vehicules: ['Maxcruz'], montant: 2520000, adresse: 'Mindoubé, Libreville' });
  assert.match(m, /pour votre véhicule \(Maxcruz\).*2 520 000 F.*Mindoubé, Libreville.*Le véhicule vous est remis dès réception/s);
});

test('msgRetard donne la somme, la date et le malus', () => {
  const m = msgRetard({ nom: 'Fabrice', montant: 3500000, depuis: '2026-12-20', malus: 87500 });
  assert.match(m, /3 500 000 F/);
  assert.match(m, /20\/12\/2026/);
  assert.match(m, /87 500 F/);
});

test('les messages de groupe ne portent ni montant ni nom de client', () => {
  for (const m of [
    msgGroupeDepart({ navire: 'MSC KOREA III', eta: '2026-12-10', nbVehicules: 5 }),
    msgGroupeArrivee({ navire: 'MSC KOREA III' })]) {
    assert.doesNotMatch(m, /\d \d{3} \d{3}/);
    assert.doesNotMatch(m, / F\b/);
  }
  assert.equal(msgGroupeDepart.length, 1); // un seul objet en paramètre, sans champ client
  assert.equal(msgGroupeArrivee.length, 1);
});

test('msgCatalogue annonce le prix rendu à Libreville', () => {
  const m = msgCatalogue({ libelle: 'Kia Sportage full option', achat: 3300000, transport: 1600000, rendu: 8036000, tel: '066123456' });
  assert.match(m, /MOUGNIER TRANSPORT, \+241 66 12 34 56\.$/);
  assert.match(m, /Kia Sportage full option/);
  assert.match(m, /8 036 000 F/);
});
