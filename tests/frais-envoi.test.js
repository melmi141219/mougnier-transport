// Frais d'envoi compris dans un versement « avec frais » : un montant noté sur chaque versement.
// Par défaut, la règle du formulaire (5 000 000 avec frais = 5 450 000 reçus) ; sinon le montant tapé.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrer } from './aide.js';
import { compteClient } from '../src/compte.js';
import { msgPointCompte } from '../src/messages.js';
import { fraisCompris } from '../src/calc.js';

const idClient = (s, nom) => s.db.prepare('SELECT id FROM clients WHERE nom = ?').get(nom).id;
const versement = (extra = {}) => ({ sens: 'entree', montant: '5 450 000', date: '2026-11-20', mode: 'especes', ...extra });
const dernier = s => s.db.prepare('SELECT * FROM mouvements ORDER BY id DESC LIMIT 1').get();

test('frais compris dans une somme : 9 % de la somme envoyée en Corée', () => {
  assert.equal(fraisCompris(5450000), 450000);
  assert.equal(fraisCompris(1090000), 90000);
  assert.equal(fraisCompris(3270000), 270000);
  assert.equal(fraisCompris(6500000), 536697); // 5 963 303 envoyés + 536 697
});

test('versement « avec frais » sans montant tapé : frais calculés, sur le reçu et dans la liste', async () => {
  const s = await demarrer({ donnees: true });
  const id = idClient(s, 'Brigitte');
  const reste = compteClient(s.db, id, s.aujourdhui).reste;
  const r = await s.post(`/clients/${id}/mouvements`, versement({ avec_frais: '1' }), s.collab);
  assert.equal(r.status, 302);
  const m = dernier(s);
  assert.equal(m.avec_frais, 1);
  assert.equal(m.frais_envoi, 450000);
  assert.equal(compteClient(s.db, id, s.aujourdhui).reste, Math.max(0, reste - 5450000)); // les frais ne changent pas ce qui est dû
  assert.match(await (await s.get(r.headers.get('location'), s.collab)).text(), /450 000 F de frais d’envoi compris/);
  assert.match(await (await s.get(`/clients/${id}`, s.collab)).text(), /dont 450 000 F de frais/);
  await s.fermer();
});

test('versement avec le montant des frais tapé : ce montant est gardé, même sans avoir choisi « avec frais »', async () => {
  const s = await demarrer({ donnees: true });
  const id = idClient(s, 'Brigitte');
  await s.post(`/clients/${id}/mouvements`, versement({ montant: '6 500 000', avec_frais: '1', frais_envoi: '585 000' }), s.collab);
  assert.deepEqual([dernier(s).avec_frais, dernier(s).frais_envoi], [1, 585000]);
  await s.post(`/clients/${id}/mouvements`, versement({ montant: '1 000 000', date: '2026-11-21', avec_frais: '0', frais_envoi: '90 000' }), s.collab);
  assert.deepEqual([dernier(s).avec_frais, dernier(s).frais_envoi], [1, 90000]);
  await s.post(`/clients/${id}/mouvements`, versement({ montant: '700 000', date: '2026-11-22', avec_frais: '0' }), s.collab);
  assert.deepEqual([dernier(s).avec_frais, dernier(s).frais_envoi], [0, null]);
  await s.fermer();
});

test('frais refusés : plus que la somme, illisibles, ou sur un remboursement ; rien n’est enregistré', async () => {
  const s = await demarrer({ donnees: true });
  const id = idClient(s, 'Brigitte');
  const avant = s.db.prepare('SELECT COUNT(*) n FROM mouvements').get().n;
  for (const frais of ['6 000 000', 'abc', '-5'])
    assert.equal((await s.post(`/clients/${id}/mouvements`, versement({ avec_frais: '1', frais_envoi: frais }), s.collab)).status, 400, frais);
  assert.equal((await s.post(`/clients/${id}/mouvements`, versement({ sens: 'sortie', montant: '100 000', avec_frais: '1' }), s.collab)).status, 400);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM mouvements').get().n, avant);
  await s.fermer();
});

test('compte : total des frais d’envoi des versements non annulés', async () => {
  const s = await demarrer({ donnees: true });
  const id = idClient(s, 'Brigitte');
  const base = compteClient(s.db, id, s.aujourdhui).fraisEnvoi;
  await s.post(`/clients/${id}/mouvements`, versement({ avec_frais: '1' }), s.collab);
  assert.equal(compteClient(s.db, id, s.aujourdhui).fraisEnvoi, base + 450000);
  s.db.prepare('UPDATE mouvements SET annule = 1 WHERE id = ?').run(dernier(s).id);
  assert.equal(compteClient(s.db, id, s.aujourdhui).fraisEnvoi, base);
  await s.fermer();
});

test('relance : frais d’envoi et avance détaillés quand les versements en comprennent', async () => {
  const s = await demarrer({ donnees: true });
  const id = idClient(s, 'Carole Mba'); // 4 500 000 + 2 000 000 versés, sans frais notés
  assert.match(msgPointCompte(compteClient(s.db, id, s.aujourdhui)), /Vous avez déjà versé 6 500 000 F, merci\./);
  s.db.prepare('UPDATE mouvements SET avec_frais = 1, frais_envoi = ROUND(montant * 0.09) WHERE client_id = ?').run(id);
  const m = msgPointCompte(compteClient(s.db, id, s.aujourdhui));
  assert.match(m, /Vous avez déjà versé 6 500 000 F, merci : 585 000 F de frais d'envoi et 5 915 000 F d'avance sur vos véhicules\./);
  assert.match(m, /En tout, il vous reste 13 344 000 F à payer/); // le reste ne change pas
  // Une seule voiture : « votre véhicule »
  assert.match(msgPointCompte(compteClient(s.db, idClient(s, 'Brigitte'), s.aujourdhui)), /270 000 F de frais d'envoi et 3 000 000 F d'avance sur votre véhicule\./);
  await s.fermer();
});

test('données d’exemple : les versements « avec frais » ont leurs frais notés', async () => {
  const s = await demarrer({ donnees: true });
  assert.equal(compteClient(s.db, idClient(s, 'Alice'), s.aujourdhui).fraisEnvoi, 90000); // 1 090 000 = 1 million + 90 000
  await s.fermer();
});
