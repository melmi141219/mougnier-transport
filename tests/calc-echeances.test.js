import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prixVehicule, echeances, malus, resteJusqua, lignesJusqua } from '../src/calc.js';

const P = (achat, transport, extra = {}) => prixVehicule({ achat, transport, arrondi: 0, ...extra });
const C = (id, extra = {}) => ({ id, eta: null, date_arrivee: null, date_facture: null, ...extra });
const V = (id, prix, mode, conteneur, notifArrivee = null, notifDouane = null, commandeLe = '2026-11-01') =>
  ({ id, prix, mode, conteneur, notifArrivee, notifDouane, commandeLe });

test('Carole : les prix d’achat des trois voitures passent avant le transport du Maxcruz', () => {
  const l = echeances({ recu: 6500000, penalites: [], aujourdhui: '2026-12-01', vehicules: [
    V(1, P(3900000, 1600000), 'deux', C(7, { eta: '2026-12-10' })),
    V(2, P(2500000, 800000), 'deux', null),
    V(3, P(2500000, 800000), 'deux', null)] });
  // 6 500 000 = 3 900 000 + 2 500 000 + 100 000 sur l'achat de la 3e voiture
  assert.deepEqual(l.filter(x => x.type === 'achat').map(x => [x.vehiculeIds[0], x.reste, x.etat]),
    [[1, 0, 'payee'], [2, 0, 'payee'], [3, 2400000, 'exigible']]);
  const solde7 = l.find(x => x.type === 'solde' && x.conteneurId === 7);
  assert.deepEqual([solde7.montant, solde7.reste, solde7.etat], [5995000 - 3900000, 2095000, 'a_relancer']);
  const soldeSans = l.find(x => x.type === 'solde' && x.conteneurId === null);
  assert.deepEqual([soldeSans.montant, soldeSans.paye, soldeSans.etat], [7194000 - 5000000, 0, 'sans_date']);
  assert.deepEqual(soldeSans.vehiculeIds, [2, 3]);
  assert.equal(l.reduce((s, x) => s + x.reste, 0), 13344000);
});

test('forfait (Fabrice) : un seul solde, à relancer 10 jours avant', () => {
  const v = [V(1, prixVehicule({ forfait: 5500000 }), 'unique', C(7, { eta: '2026-12-10' }))];
  const j = d => echeances({ vehicules: v, penalites: [], recu: 2000000, aujourdhui: d });
  assert.equal(j('2026-11-29').length, 1);
  assert.equal(j('2026-11-29')[0].etat, 'a_venir');
  assert.deepEqual([j('2026-11-30')[0].etat, j('2026-11-30')[0].reste], ['a_relancer', 3500000]);
  assert.equal(j('2026-12-10')[0].etat, 'exigible');
});

test('retard et malus après notification + 10 jours', () => {
  const v = [V(1, prixVehicule({ forfait: 5500000 }), 'unique', C(7, { eta: '2026-12-10', date_arrivee: '2026-12-10' }), '2026-12-10')];
  const l = echeances({ vehicules: v, penalites: [], recu: 2000000, aujourdhui: '2026-12-25' })[0];
  assert.deepEqual([l.enRetardDepuis, l.etat, l.joursRetard, l.malus], ['2026-12-20', 'en_retard', 5, 87500]);
  assert.equal(echeances({ vehicules: v, penalites: [], recu: 2000000, aujourdhui: '2026-12-20' })[0].etat, 'exigible');
});

test('le délai se règle', () => {
  const v = [V(1, prixVehicule({ forfait: 5500000 }), 'unique', C(7, { date_arrivee: '2026-12-10' }), '2026-12-10')];
  const j = d => echeances({ vehicules: v, penalites: [], recu: 0, aujourdhui: d, delaiJours: 15 })[0].etat;
  assert.equal(j('2026-12-25'), 'exigible');
  assert.equal(j('2026-12-26'), 'en_retard');
});

test('la douane devient exigible quand la facture du transitaire est datée', () => {
  const ct = C(7, { eta: '2026-12-10', date_arrivee: '2026-12-10', date_facture: '2026-12-18' });
  const l = echeances({ vehicules: [V(1, P(2800000, 800000), 'deux', ct, '2026-12-10')], penalites: [], recu: 5000000, aujourdhui: '2026-12-19' });
  const d = l.find(x => x.type === 'douane');
  assert.deepEqual([d.montant, d.paye, d.reste, d.etat], [1980000, 1076000, 904000, 'exigible']);
});

test('crédit : payé plus que dû, ou payé sans voiture', () => {
  assert.deepEqual(echeances({ vehicules: [], penalites: [], recu: 4850000, aujourdhui: '2026-12-01' }), []);
  const v = [V(1, prixVehicule({ forfait: 1000000 }), 'unique', C(7, { eta: '2026-12-10' }))];
  const l = echeances({ vehicules: v, penalites: [], recu: 9000000, aujourdhui: '2026-12-09' });
  assert.deepEqual([l[0].paye, l[0].reste, l[0].etat], [1000000, 0, 'payee']);
});

test('une pénalité est exigible tout de suite et passe avant le solde du même jour', () => {
  const v = [V(1, prixVehicule({ forfait: 1000000 }), 'unique', C(7, { eta: '2026-12-10' }))];
  const l = echeances({ vehicules: v, penalites: [{ id: 1, montant: 50000, date: '2026-12-10' }], recu: 50000, aujourdhui: '2026-12-10' });
  assert.deepEqual(l.map(x => [x.type, x.reste]), [['penalite', 0], ['solde', 1000000]]);
});

test('voiture sans conteneur, ou conteneur sans date : seul le prix d’achat est daté, pas de relance', () => {
  const l = echeances({ recu: 0, penalites: [], aujourdhui: '2026-12-01', vehicules: [
    V(1, P(1800000, 800000), 'deux', null),
    V(2, P(3000000, 1600000), 'deux', C(9))] });
  assert.equal(l.length, 6);
  assert.ok(l.every(x => x.malus === 0));
  assert.deepEqual(l.filter(x => x.type === 'achat').map(x => [x.exigibleLe, x.etat]), [['2026-11-01', 'exigible'], ['2026-11-01', 'exigible']]);
  assert.ok(l.filter(x => x.type !== 'achat').every(x => x.etat === 'sans_date' && x.exigibleLe === null));
});

test('un remboursement supérieur aux versements ne crée pas de paiement négatif', () => {
  const v = [V(1, prixVehicule({ forfait: 1000000 }), 'unique', C(7, { eta: '2026-12-10' }))];
  const l = echeances({ vehicules: v, penalites: [], recu: -200000, aujourdhui: '2026-12-10' });
  assert.deepEqual([l[0].paye, l[0].reste], [0, 1000000]);
});

test('prix d’achat d’abord : 2 voitures, 2 conteneurs, une commande', () => {
  const l = echeances({ recu: 4000000, penalites: [], aujourdhui: '2026-12-09', vehicules: [
    V(1, P(1800000, 800000), 'deux', C(3, { eta: '2027-01-04', date_facture: '2027-01-10' })),
    V(2, P(3000000, 1600000), 'deux', C(4, { eta: '2027-02-02' }))] });
  assert.deepEqual(l.filter(x => x.type === 'achat').map(x => [x.vehiculeIds[0], x.montant, x.reste, x.etat]),
    [[1, 1800000, 0, 'payee'], [2, 3000000, 800000, 'exigible']]);
  const s3 = l.find(x => x.type === 'solde' && x.conteneurId === 3);
  assert.deepEqual([s3.montant, s3.reste], [1034000, 1034000]);   // 2 834 000 − 1 800 000
  assert.equal(l.reduce((s, x) => s + x.montant, 0), 2834000 + 1430000 + 5014000 + 2530000); // total inchangé
  assert.equal(l.reduce((s, x) => s + x.reste, 0), 11808000 - 4000000);
  assert.equal(resteJusqua(l, 3), 800000 + 1034000 + 1430000);   // prix d'achat de l'autre voiture + solde et douane du ct 3
  // pour régler le solde du ct 3 : le prix d'achat encore dû de l'autre voiture, puis ce solde
  assert.deepEqual(lignesJusqua(l, s3).filter(x => x.reste > 0).map(x => [x.type, x.vehiculeIds, x.reste]), [['achat', [2], 800000], ['solde', [1], 1034000]]);
});

test('le prix d’achat d’une commande plus récente passe avant le solde d’une commande plus ancienne', () => {
  const l = echeances({ recu: 1800000 + 3000000, penalites: [], aujourdhui: '2026-12-09', vehicules: [
    V(1, P(1800000, 800000), 'deux', C(3, { eta: '2027-01-04' }), null, null, '2026-11-01'),
    V(2, P(3000000, 1600000), 'deux', C(4, { eta: '2027-02-02' }), null, null, '2026-12-01')] });
  assert.deepEqual(l.filter(x => x.type === 'achat').map(x => [x.vehiculeIds[0], x.exigibleLe, x.reste]),
    [[1, '2026-11-01', 0], [2, '2026-12-01', 0]]);
  const s3 = l.find(x => x.type === 'solde' && x.conteneurId === 3);
  assert.deepEqual([s3.montant, s3.paye, s3.reste], [1034000, 0, 1034000]); // 2 834 000 − 1 800 000, rien de versé
});

test('à la même date : la pénalité, puis le prix d’achat, puis le solde', () => {
  // conteneur attendu ce jour-là, pas encore arrivé : une commande du jour de l'arrivée ne touche pas au conteneur (plus bas)
  const l = echeances({ recu: 1000000, aujourdhui: '2026-12-10', penalites: [{ id: 1, montant: 50000, date: '2026-12-10' }], vehicules: [
    V(1, P(1800000, 800000), 'deux', C(7, { eta: '2026-12-10' }), null, null, '2026-12-10')] });
  // douane sans facture : triée en dernier
  assert.deepEqual(l.map(x => [x.type, x.paye]), [['penalite', 50000], ['achat', 950000], ['solde', 0], ['douane', 0]]);
});

test('commande postérieure à l’arrivée : le conteneur déjà payé reste payé, sans malus', () => {
  const l = echeances({ recu: 2834000, penalites: [], aujourdhui: '2026-12-20', vehicules: [
    V(1, P(1800000, 800000), 'deux', C(7, { eta: '2026-12-01', date_arrivee: '2026-12-01' }), '2026-12-01'),
    V(2, P(4000000, 800000), 'deux', null, null, null, '2026-12-15')] });
  const s7 = l.find(x => x.type === 'solde' && x.conteneurId === 7);
  assert.deepEqual([s7.etat, s7.malus], ['payee', 0]);
  assert.equal(l.find(x => x.type === 'achat' && x.vehiculeIds[0] === 2).reste, 4000000);
});

// Avante (commande du 01/11) au conteneur 7, arrivé le 01/12 ; transport et douane payés d'avance (2 834 000 + 1 430 000).
// Santa Fe commandée ensuite, sans conteneur ; la facture du transitaire arrive le 20/12.
const avanteEtSantaFe = commande2 => echeances({ recu: 2834000 + 1430000, penalites: [], aujourdhui: '2027-01-05', vehicules: [
  V(1, P(1800000, 800000), 'deux', C(7, { eta: '2026-12-01', date_arrivee: '2026-12-01', date_facture: '2026-12-20' }), '2026-12-01', '2026-12-20'),
  V(2, P(3000000, 1600000), 'deux', null, null, null, commande2)] });

test('commande passée après l’arrivée, douane facturée plus tard et déjà payée : elle reste payée, sans retard ni malus', () => {
  for (const commande2 of ['2026-12-15', '2026-12-01']) { // le jour même de l'arrivée compte aussi
    const l = avanteEtSantaFe(commande2);
    assert.deepEqual(l.filter(x => x.conteneurId === 7).map(x => [x.type, x.reste, x.etat, x.malus]),
      [['achat', 0, 'payee', 0], ['solde', 0, 'payee', 0], ['douane', 0, 'payee', 0]], commande2);
    // le prix d'achat de la Santa Fe vient après le conteneur 7, sans rien lui prendre
    assert.deepEqual(l.map(x => [x.type, x.conteneurId]),
      [['achat', 7], ['solde', 7], ['douane', 7], ['achat', null], ['solde', null], ['douane', null]], commande2);
    assert.equal(l.find(x => x.type === 'achat' && x.conteneurId === null).reste, 3000000);
  }
});

test('commande passée avant l’arrivée : son prix d’achat passe avant le solde du conteneur, comme avant', () => {
  const l = avanteEtSantaFe('2026-11-25');
  assert.deepEqual(l.map(x => [x.type, x.conteneurId, x.paye]),
    [['achat', 7, 1800000], ['achat', null, 2464000], ['solde', 7, 0], ['douane', 7, 0], ['solde', null, 0], ['douane', null, 0]]);
});

test('commande passée après l’arrivée d’un autre conteneur : son prix d’achat passe quand même avant le transport de sa voiture', () => {
  // Avante au conteneur 7, arrivé le 01/12, prix d'achat et transport payés (2 834 000) ; puis 3 000 000 pour la Santa Fe
  const avante = date_facture => V(1, P(1800000, 800000), 'deux', C(7, { eta: '2026-12-01', date_arrivee: '2026-12-01', date_facture }), '2026-12-01');
  const ordre = l => l.map(x => [x.type, x.conteneurId, x.paye]);
  // douane du conteneur 7 pas encore facturée (sans date) : le prix d'achat ne passe pas derrière elle, à la fin du compte
  let l = echeances({ recu: 2834000 + 3000000, penalites: [], aujourdhui: '2026-12-19', vehicules: [avante(null),
    V(2, P(3000000, 1600000), 'deux', null, null, null, '2026-12-15')] });
  assert.deepEqual(ordre(l), [['achat', 7, 1800000], ['solde', 7, 1034000], ['achat', null, 3000000], ['solde', null, 0], ['douane', 7, 0], ['douane', null, 0]]);
  // Santa Fe commandée le 05/12, au conteneur 8 arrivé le 02/01 ; douane du 7 facturée le 05/01 : le prix d'achat ne passe
  // pas derrière le transport de la Santa Fe pour suivre cette douane
  l = echeances({ recu: 2834000 + 3000000, penalites: [], aujourdhui: '2027-01-06', vehicules: [avante('2027-01-05'),
    V(2, P(3000000, 1600000), 'deux', C(8, { eta: '2027-01-02', date_arrivee: '2027-01-02' }), '2027-01-02', null, '2026-12-05')] });
  assert.deepEqual(ordre(l), [['achat', 7, 1800000], ['solde', 7, 1034000], ['achat', 8, 3000000], ['solde', 8, 0], ['douane', 7, 0], ['douane', 8, 0]]);
});

test('lignesJusqua : le prix d’achat d’une voiture vendue après l’arrivée de son conteneur se paie avec ce solde', () => {
  const l = echeances({ recu: 1034000, penalites: [], aujourdhui: '2026-12-20', vehicules: [
    V(1, P(1800000, 800000), 'deux', C(7, { eta: '2026-12-01', date_arrivee: '2026-12-01' }), '2026-12-01', null, '2026-12-15')] });
  const s7 = l.find(x => x.type === 'solde');
  assert.deepEqual([s7.reste, s7.achatReste, s7.etat], [0, 1800000, 'en_retard']); // l'achat est placé après le solde
  // sinon la relance de retard dirait « 0 F »
  assert.deepEqual(lignesJusqua(l, s7).filter(x => x.reste > 0).map(x => [x.type, x.vehiculeIds, x.reste]), [['achat', [1], 1800000]]);
});

test('forfait entièrement à la commande : le solde à 0 passe en retard avec le prix d’achat', () => {
  const l = echeances({ recu: 0, penalites: [], aujourdhui: '2026-12-25', vehicules: [
    V(1, prixVehicule({ forfait: 4000000, a_la_commande: 4000000 }), 'unique', C(7, { eta: '2026-12-10', date_arrivee: '2026-12-10' }), '2026-12-10')] });
  const solde = l.find(x => x.type === 'solde'), achat = l.find(x => x.type === 'achat');
  assert.deepEqual([solde.montant, solde.etat, solde.malus], [0, 'en_retard', malus(4000000, 5)]);
  assert.equal(solde.malus, 100000);
  assert.deepEqual([achat.montant, achat.etat, achat.malus], [4000000, 'exigible', 0]);
});

test('pas de malus sur le prix d’achat avant l’arrivée', () => {
  const l = echeances({ recu: 0, penalites: [], aujourdhui: '2026-12-25', vehicules: [
    V(1, P(1800000, 800000), 'deux', C(7, { eta: '2027-01-04' }))] });
  assert.ok(l.some(x => x.type === 'achat' && x.reste === 1800000));
  assert.ok(l.every(x => x.malus === 0 && x.etat !== 'en_retard'));
});

test('la part due à la commande est bornée par la part avant l’arrivée', () => {
  assert.equal(P(3000000, 800000, { verrou_hors_douane: 2000000, verrou_douane: 0 }).aLaCommande, 2000000);
  assert.equal(prixVehicule({ forfait: 4000000, a_la_commande: 5000000 }).aLaCommande, 4000000);
  assert.equal(prixVehicule({ forfait: 4000000 }).aLaCommande, 0);
  assert.equal(prixVehicule({ forfait: 4000000, achat: 3000000 }).aLaCommande, 0); // un forfait ne retombe jamais sur l'achat
});

test('verrou_achat : le prix d’achat verrouillé avec le contrat ne suit plus l’achat', () => {
  // verrouillé à 3 100 000 + 700 000 (hors douane 3 800 000 + 9 % = 4 142 000, douane 55 % = 2 090 000), achat passé ensuite à 3 400 000
  assert.equal(prixVehicule({ achat: 3400000, transport: 700000, arrondi: 0, verrou_hors_douane: 4142000, verrou_douane: 2090000, verrou_achat: 3100000 }).aLaCommande, 3100000);
});

test('lignesJusqua refuse une ligne qui n’est pas dans le compte, au lieu de rendre un faux montant', () => {
  const l = echeances({ recu: 0, penalites: [], aujourdhui: '2026-12-09', vehicules: [V(1, P(1800000, 800000), 'deux', C(3, { eta: '2027-01-04' }))] });
  assert.throws(() => lignesJusqua(l, { ...l.find(x => x.type === 'solde') }), /pas dans le compte/);
});

test('un prix hors douane négatif ne rend jamais négative la part due à la commande, et les lignes font le total', () => {
  const prix = P(1000000, 0, { arrondi: -2000000 }); // hors douane : 1 090 000 − 2 000 000
  assert.equal(prix.aLaCommande, 0);
  const l = echeances({ recu: 0, penalites: [], aujourdhui: '2026-12-09', vehicules: [V(1, prix, 'deux', C(3, { eta: '2027-01-04' }))] });
  assert.equal(l.reduce((s, x) => s + x.montant, 0), prix.total);
});
