import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrer } from './aide.js';

const commandeDe = (s, nom) => s.db.prepare('SELECT c.id FROM commandes c JOIN clients k ON k.id = c.client_id WHERE k.nom = ?').get(nom).id;
const nouvelle = (s, champs) =>
  s.post('/vehicules', { type: 'vente', commande_id: commandeDe(s, 'Brigitte'), marque: 'Kia', modele: 'Morning', ...champs }, s.collab);
const morning = s => s.db.prepare("SELECT id, forfait, a_la_commande FROM vehicules WHERE modele = 'Morning'").get();

test('forfait avec un montant à payer à la commande : enregistré et affiché sur la page de la voiture', async () => {
  const s = await demarrer({ donnees: true });
  assert.equal((await nouvelle(s, { forfait: '4 000 000', a_la_commande: '1 500 000' })).status, 302);
  const v = morning(s);
  assert.deepEqual([v.forfait, v.a_la_commande], [4000000, 1500000]);
  const page = await (await s.get('/vehicules/' + v.id, s.collab)).text();
  assert.match(page, /À payer à la commande<\/td><td class="montant">1 500 000 F/);
  assert.match(page, /Pour un forfait : ce que le client paie à la commande\. Laisser vide si rien\./);
  await s.fermer();
});

test('à payer à la commande : au plus le forfait, et seulement pour un forfait', async () => {
  const s = await demarrer({ donnees: true });
  let r = await nouvelle(s, { forfait: '4 000 000', a_la_commande: '5 000 000' });
  assert.equal(r.status, 400);
  assert.match(await r.text(), /au plus le forfait/);
  r = await nouvelle(s, { achat: '3 000 000', transport: '800 000', a_la_commande: '1 000 000' });
  assert.equal(r.status, 400);
  assert.match(await r.text(), /seulement pour une voiture au forfait/);
  assert.equal(morning(s), undefined);
  // même contrôle à la modification
  const sportage = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'Sportage'").get().id;
  r = await s.post('/vehicules/' + sportage, { marque: 'Kia', modele: 'Sportage', achat: '3 300 000', transport: '1 600 000', a_la_commande: '1 000 000' }, s.collab);
  assert.equal(r.status, 400);
  assert.equal(s.db.prepare('SELECT a_la_commande FROM vehicules WHERE id = ?').get(sportage).a_la_commande, null);
  await s.fermer();
});

test('la collaboratrice enregistre le formulaire tel qu’affiché : le montant à la commande est conservé', async () => {
  const s = await demarrer({ donnees: true });
  await nouvelle(s, { forfait: '4 000 000', a_la_commande: '1 500 000' });
  const { id } = morning(s);
  const page = await (await s.get('/vehicules/' + id, s.collab)).text();
  const formulaire = page.slice(page.indexOf(`action="/vehicules/${id}"`)).split('</form>')[0];
  const champs = Object.fromEntries([...formulaire.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map(([, nom, valeur]) => [nom, valeur]));
  assert.equal(champs.a_la_commande, '1500000');
  assert.equal((await s.post('/vehicules/' + id, { ...champs, notes: 'Couleur à confirmer' }, s.collab)).status, 302);
  assert.deepEqual({ ...s.db.prepare('SELECT forfait, a_la_commande, notes FROM vehicules WHERE id = ?').get(id) },
    { forfait: 4000000, a_la_commande: 1500000, notes: 'Couleur à confirmer' });
  // la modification écrit bien la valeur saisie, et le champ peut être vidé
  const enBase = () => s.db.prepare('SELECT a_la_commande FROM vehicules WHERE id = ?').get(id).a_la_commande;
  assert.equal((await s.post('/vehicules/' + id, { ...champs, a_la_commande: '2 000 000' }, s.collab)).status, 302);
  assert.equal(enBase(), 2000000);
  assert.equal((await s.post('/vehicules/' + id, { ...champs, a_la_commande: '' }, s.collab)).status, 302);
  assert.equal(enBase(), null);
  // « entier supérieur à 0 » : 0 est refusé
  assert.equal((await s.post('/vehicules/' + id, { ...champs, a_la_commande: '0' }, s.collab)).status, 400);
  assert.equal(enBase(), null);
  await s.fermer();
});

test('forfait verrouillé par un contrat : la page montre le montant à la commande du contrat, et avertit qu’un autre montant saisi ne compte pas', async () => {
  const s = await demarrer({ donnees: true });
  const k5 = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'K5'").get().id;
  await s.post(`/commandes/${commandeDe(s, 'Fabrice')}/contrat`, {}, s.collab); // forfait sans montant à la commande : verrouillé à 0
  assert.equal(s.db.prepare('SELECT verrou_achat FROM vehicules WHERE id = ?').get(k5).verrou_achat, 0);
  const page = async () => (await s.get('/vehicules/' + k5, s.collab)).text();
  let t = await page();
  assert.match(t, /À payer à la commande \(fixé par le contrat\)<\/td><td class="montant">0 F/);
  assert.doesNotMatch(t, /ne comptera qu’avec un nouveau contrat/);
  const formulaire = t.slice(t.indexOf(`action="/vehicules/${k5}"`)).split('</form>')[0];
  const champs = Object.fromEntries([...formulaire.matchAll(/name="([^"]+)" value="([^"]*)"/g)].map(([, nom, valeur]) => [nom, valeur]));
  assert.equal((await s.post('/vehicules/' + k5, { ...champs, a_la_commande: '2 000 000' }, s.collab)).status, 302);
  t = await page();
  assert.match(t, /À payer à la commande \(fixé par le contrat\)<\/td><td class="montant">0 F/); // le calcul ne change pas
  assert.match(t, /Montant saisi à payer à la commande : 2 000 000 F\. Ce montant ne comptera qu’avec un nouveau contrat aux prix recalculés\./);
  await s.fermer();
});

test('un formulaire sans le champ « À payer à la commande » (page ouverte avant la mise à jour) garde le montant enregistré', async () => {
  const s = await demarrer({ donnees: true });
  await nouvelle(s, { forfait: '4 000 000', a_la_commande: '1 500 000' });
  const { id } = morning(s);
  assert.equal((await s.post('/vehicules/' + id, { marque: 'Kia', modele: 'Morning', forfait: '4 000 000', notes: 'Couleur à confirmer' }, s.collab)).status, 302);
  assert.deepEqual({ ...s.db.prepare('SELECT a_la_commande, notes FROM vehicules WHERE id = ?').get(id) }, { a_la_commande: 1500000, notes: 'Couleur à confirmer' });
  // le montant gardé passe les mêmes contrôles : un forfait plus bas que lui est refusé
  assert.equal((await s.post('/vehicules/' + id, { marque: 'Kia', modele: 'Morning', forfait: '1 000 000' }, s.collab)).status, 400);
  assert.equal(s.db.prepare('SELECT forfait FROM vehicules WHERE id = ?').get(id).forfait, 4000000);
  await s.fermer(); // envoyé vide, il est effacé : test « la collaboratrice … »
});
