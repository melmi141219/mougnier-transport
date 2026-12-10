import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrer } from './aide.js';
import { de } from '../src/libelles.js';
import { rendreRecu } from '../src/vues/documents/recu.js';

// Une cliente inventée (le dépôt est public) et ses voitures au forfait, dans une même commande.
async function cliente(s, voitures) {
  const id = Number((await s.post('/clients', { nom: 'Odile Test' }, s.collab)).headers.get('location').split('/').pop());
  await s.post(`/clients/${id}/commandes`, {}, s.collab);
  const commande = s.db.prepare('SELECT id FROM commandes WHERE client_id = ?').get(id).id;
  for (const [marque, modele, annee = ''] of voitures)
    assert.equal((await s.post('/vehicules', { type: 'vente', commande_id: commande, marque, modele, annee, forfait: '5 000 000' }, s.collab)).status, 302);
  return id;
}
const recu = async (s, id, date = s.aujourdhui) => (await s.get((await s.post(`/clients/${id}/mouvements`,
  { sens: 'entree', montant: '1 000 000', date, mode: 'especes' }, s.collab)).headers.get('location'), s.collab)).text();

test('« d’ » devant une voyelle, accentuée ou non, et devant un Y suivi d’une consonne ; « de » sinon', () => {
  for (const nom of ['Odile', 'Émile', 'esther', 'Ursule', 'Yvan', 'Œdipe']) assert.equal(de(nom), 'd’', nom);
  for (const nom of ['Gaston', 'Hugo', 'Yolande', 'Y', '']) assert.equal(de(nom), 'de ', nom);
});

test('le reçu nomme les voitures de la cliente, avec l’élision et le montant d’un seul tenant', async () => {
  const s = await demarrer();
  const id = await cliente(s, [['Hyundai', 'i30', '2014'], ['Kia', 'Picanto']]);
  const page = await recu(s, id);
  assert.ok(page.includes('d’<strong>Odile Test</strong>'));
  assert.ok(page.includes('<strong><span class="montant">1 000 000 F CFA</span></strong>'));
  assert.ok(page.includes('pour l’importation de ses deux véhicules : Hyundai i30 2014 et Kia Picanto.</p>'));
  assert.ok(page.includes('← Retour à la fiche d’Odile Test'));
  assert.ok(!page.includes('Reçu établi le')); // versement du jour même
  assert.deepEqual(JSON.parse(s.db.prepare("SELECT donnees FROM documents WHERE type = 'recu'").get().donnees).vehicules,
    ['Hyundai i30 2014', 'Kia Picanto']);
  await s.fermer();
});

test('une voiture : « de son véhicule : … » ; trois : « ses trois véhicules : A, B et C »', async () => {
  let s = await demarrer();
  assert.ok((await recu(s, await cliente(s, [['Hyundai', 'i30', '2014']]))).includes('pour l’importation de son véhicule : Hyundai i30 2014.</p>'));
  await s.fermer();
  s = await demarrer();
  const id = await cliente(s, [['Hyundai', 'i30', '2014'], ['Kia', 'Picanto'], ['Renault Samsung', 'QM3', '2017']]);
  assert.ok((await recu(s, id)).includes('pour l’importation de ses trois véhicules : Hyundai i30 2014, Kia Picanto et Renault Samsung QM3 2017.</p>'));
  await s.fermer();
});

test('un reçu fait après coup porte sa date d’établissement', async () => {
  const s = await demarrer();
  s.aujourdhui = '2026-12-09';
  const page = await recu(s, await cliente(s, [['Kia', 'Picanto']]), '2026-10-15');
  assert.match(page, /<tr><th>Reçu établi le<\/th><td>09\/12\/2026<\/td><\/tr>/);
  assert.ok(page.includes('15/10/2026'));
  await s.fermer();
});

// Données figées d'un reçu d'avant cette version : sans liste de voitures.
const ancien = {
  numero: 'MT-R-2026-001', date: '2026-11-20', par: 'Collaborateur', entreprise: { adresse: 'Libreville', tel: null, rccm: null, nif: null },
  client: { id: 3, nom: 'Gaston', telephone: null }, montant: 1000000, mode: 'especes', reference: null, avecFrais: false, fraisEnvoi: null,
  note: null, totalRecu: 1000000, ristournes: 0, reste: 3766000, credit: 0,
};
const doc = { numero: 'MT-R-2026-001', etat: 'emis', cree_le: '2026-11-20', cachet: false };

test('un ancien reçu sans liste de voitures garde sa phrase ; au-delà de dix voitures, le nombre est en chiffres', () => {
  for (const donnees of [ancien, { ...ancien, vehicules: [] }]) {
    const page = rendreRecu(donnees, doc);
    assert.ok(page.includes('reconnaît avoir reçu de <strong>Gaston</strong> la somme de\n        <strong><span class="montant">1 000 000 F CFA</span></strong> (un million de francs CFA), pour l’importation de son véhicule.</p>'));
  }
  const onze = Array.from({ length: 11 }, (_, i) => `Kia Picanto ${2010 + i}`);
  assert.ok(rendreRecu({ ...ancien, vehicules: onze }, doc).includes('de ses 11 véhicules : Kia Picanto 2010, Kia Picanto 2011,'));
  assert.ok(rendreRecu({ ...ancien, vehicules: onze.slice(0, 10) }, doc).includes('de ses dix véhicules : '));
});

// Les reçus faits après coup le 09/12 ont leurs totaux figés au versement : totauxAu le dit.
test('un reçu dont les totaux sont figés au versement le dit au lieu de « à ce jour » ; sans totauxAu, rien ne change', () => {
  const ligne = (th, montant) => `<tr><th>${th}</th><td class="montant">${montant}</td></tr>`;
  const apresCoup = rendreRecu({ ...ancien, date: '2026-10-14', totauxAu: '2026-10-14' }, { ...doc, cree_le: '2026-12-09' });
  assert.ok(apresCoup.includes(ligne('Total reçu après ce versement', '1 000 000 F')));
  assert.ok(apresCoup.includes(ligne('Reste à payer après ce versement', '3 766 000 F')));
  assert.ok(apresCoup.includes('<tr><th>Reçu établi le</th><td>09/12/2026</td></tr>'));
  assert.ok(!apresCoup.includes('à ce jour'));
  assert.ok(rendreRecu({ ...ancien, credit: 250000, totauxAu: '2026-10-14' }, doc).includes(ligne('Crédit du client après ce versement', '250 000 F')));
  const aCeJour = rendreRecu(ancien, doc);
  assert.ok(aCeJour.includes(ligne('Total reçu à ce jour', '1 000 000 F')));
  assert.ok(aCeJour.includes(ligne('Reste à payer à ce jour', '3 766 000 F')));
});

test('deux reçus faits après coup pour deux versements du même jour : chacun donne ses totaux après son versement, sans se contredire', () => {
  const ligne = (th, montant) => `<tr><th>${th}</th><td class="montant">${montant}</td></tr>`;
  const jour = { ...ancien, date: '2026-11-11', totauxAu: '2026-11-11' }, faitLe = { ...doc, cree_le: '2026-12-09' };
  const premier = rendreRecu({ ...jour, montant: 1000000, totalRecu: 1000000, reste: 3766000 }, faitLe);
  const second = rendreRecu({ ...jour, montant: 2500000, totalRecu: 3500000, reste: 1266000 }, { ...faitLe, numero: 'MT-R-2026-002' });
  assert.ok(premier.includes(ligne('Total reçu après ce versement', '1 000 000 F')));
  assert.ok(premier.includes(ligne('Reste à payer après ce versement', '3 766 000 F')));
  assert.ok(second.includes(ligne('Total reçu après ce versement', '3 500 000 F')));
  assert.ok(second.includes(ligne('Reste à payer après ce versement', '1 266 000 F')));
  for (const page of [premier, second]) assert.ok(!page.includes('au 11/11/2026'), 'deux totaux différents « au 11/11/2026 »');
});
