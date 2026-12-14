import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrer } from './aide.js';
import { actionsDuJour as toutesLesActions } from '../src/aujourdhui.js';
import { malus } from '../src/calc.js';
import { compteClient } from '../src/compte.js';
import { appliquerSuiviDu11Novembre } from '../scripts/charger-donnees.js';

// Ces tests portent sur les relances de solde, de douane et de retard, et sur les annonces. L'alerte « documents de
// transport manquants » a ses propres tests (tests/partenaires-soldes.test.js), la relance du prix d'achat les siens, plus bas.
const actionsDuJour = (db, jour) => toutesLesActions(db, jour).filter(a => !['documents_manquants', 'relance_achat'].includes(a.type));

const prep = async () => {
  const s = await demarrer({ donnees: true });
  const ct = s.db.prepare("SELECT id FROM conteneurs WHERE numero = 'TSTU0000003'").get().id;
  const id = nom => s.db.prepare('SELECT id FROM clients WHERE nom = ?').get(nom).id;
  const conteneur = champs => s.db.prepare(`UPDATE conteneurs SET ${Object.keys(champs).map(c => `${c} = ?`).join(', ')} WHERE id = ?`).run(...Object.values(champs), ct);
  return { s, ct, id, conteneur };
};
const resume = actions => actions.map(a => [a.type, a.clientId ?? null, a.montant ?? null]);

test('sans date d’arrivée, aucune action', async () => {
  const { s } = await prep();
  assert.deepEqual(actionsDuJour(s.db, '2026-12-01'), []);
  assert.match(await (await s.get('/aujourdhui', s.collab)).text(), /Rien à faire/);
  await s.fermer();
});

test('10 jours avant : Carole, Delphine et Fabrice sont à relancer', async () => {
  const { s, id, conteneur } = await prep();
  conteneur({ eta: '2026-12-10' });
  assert.deepEqual(actionsDuJour(s.db, '2026-11-29'), []);
  const a = actionsDuJour(s.db, '2026-12-01');
  // Leurs versements ont d'abord payé le prix d'achat de leurs voitures : le message demande le solde du conteneur
  // et le prix d'achat encore dû de l'autre voiture, que l'argent paie en premier.
  // Carole : 5 995 000 − 3 900 000 = 2 095 000, + 2 400 000 de la 2e i30. Delphine : 3 924 000 − 2 800 000 = 1 124 000,
  // + 600 000 de l'autre Tivoli (5 000 000 = 2 800 000 + 2 200 000).
  assert.deepEqual(resume(a), [['relance_solde', id('Carole Mba'), 4495000], ['relance_solde', id('Delphine'), 1724000],
    ['relance_solde', id('Fabrice'), 3500000]]);
  assert.match(a.find(x => x.clientId === id('Delphine')).message,
    /Merci de régler 1 724 000 F avant cette date, dont 600 000 F de prix d’achat \(SsangYong Tivoli, conteneur à venir\) à régler dès maintenant\. À prévoir ensuite : 1 980 000 F pour la douane/);
  assert.match(a.find(x => x.clientId === id('Carole Mba')).message, /4 495 000 F avant cette date, dont 2 400 000 F de prix d’achat \(Hyundai i30 GDI simple, conteneur à venir\)/);
  const fabrice = a.find(x => x.clientId === id('Fabrice'));
  assert.match(fabrice.message, /3 500 000 F/);
  assert.match(fabrice.message, /10\/12\/2026/);
  assert.match(fabrice.message, /Kia K5/);
  assert.match(fabrice.message, /Ce montant comprend la douane : il n'y aura rien d'autre à payer\./); // forfait, paiement unique
  assert.equal(fabrice.telephoneManquant, true); // pas de numéro dans les données de départ
  assert.equal(fabrice.lien, null);
  await s.fermer();
});

test('la relance de solde annonce aussi la douane à prévoir', async () => {
  const { s, id, conteneur } = await prep();
  conteneur({ eta: '2026-12-10' });
  s.db.prepare("UPDATE mouvements SET annule = 1 WHERE client_id = ?").run(id('Delphine')); // elle n'a plus rien versé
  const a = actionsDuJour(s.db, '2026-12-01').find(x => x.clientId === id('Delphine'));
  // solde 3 924 000 − 2 800 000 = 1 124 000, et les deux prix d'achat de 2 800 000, que l'argent paie d'abord
  assert.deepEqual([a.type, a.montant], ['relance_solde', 6724000]);
  assert.match(a.message, /6 724 000 F avant cette date, dont 5 600 000 F de prix d’achat \(SsangYong Tivoli 2017 ; SsangYong Tivoli, conteneur à venir\) à régler dès maintenant/);
  assert.match(a.message, /1 980 000 F pour la douane/);
  assert.doesNotMatch(a.message, /comprend la douane/); // paiement en deux fois : la douane vient après
  await s.fermer();
});

test('une relance marquée envoyée ne revient pas, même si la date d’arrivée change', async () => {
  const { s, ct, id, conteneur } = await prep();
  conteneur({ eta: '2026-12-10' });
  s.aujourdhui = '2026-12-01';
  assert.equal((await s.post('/relances', { type: 'solde', client_id: id('Fabrice'), conteneur_id: ct }, s.collab)).status, 302);
  assert.deepEqual({ ...s.db.prepare('SELECT type, envoye_le, par FROM relances').get() }, { type: 'solde', envoye_le: '2026-12-01', par: 'collab' });
  const deFabrice = jour => actionsDuJour(s.db, jour).filter(a => a.clientId === id('Fabrice'));
  assert.deepEqual(deFabrice('2026-12-01'), []);
  conteneur({ eta: '2026-12-20' });
  assert.deepEqual(deFabrice('2026-12-12'), []);
  await s.fermer();
});

test('une relance mal formée est refusée', async () => {
  const { s, ct, id } = await prep();
  assert.equal((await s.post('/relances', { type: 'publicite', client_id: id('Fabrice'), conteneur_id: ct }, s.collab)).status, 400);
  assert.equal((await s.post('/relances', { type: 'solde', client_id: 9999, conteneur_id: ct }, s.collab)).status, 400);
  assert.equal((await s.post('/relances', { type: 'solde', client_id: id('Fabrice'), conteneur_id: 9999 }, s.collab)).status, 400);
  // sans conteneur : seulement la relance du prix d'achat (type solde, ligne achat)
  for (const champs of [{ type: 'solde' }, { type: 'solde', ligne: 'douane' }, { type: 'retard', ligne: 'achat' }, { type: 'arrivee', ligne: 'achat' }])
    assert.equal((await s.post('/relances', { client_id: id('Fabrice'), conteneur_id: '', ...champs }, s.collab)).status, 400, champs.type);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM relances').get().n, 0);
  await s.fermer();
});

test('date dépassée sans arrivée enregistrée', async () => {
  const { s, ct, conteneur } = await prep();
  conteneur({ eta: '2026-12-10' });
  const a = actionsDuJour(s.db, '2026-12-11');
  assert.ok(a.some(x => x.type === 'eta_depassee' && x.conteneurId === ct));
  assert.ok(!actionsDuJour(s.db, '2026-12-10').some(x => x.type === 'eta_depassee'));
  await s.fermer();
});

test('départ : une annonce pour le groupe, sans montant ni nom', async () => {
  const { s, ct, conteneur } = await prep();
  conteneur({ date_depart: '2026-11-15', eta: '2026-12-30' });
  const a = actionsDuJour(s.db, '2026-11-16');
  assert.deepEqual(a.map(x => x.type), ['annonce_depart']);
  assert.match(a[0].message, /MSC KOREA III/);
  assert.match(a[0].message, /5 véhicules/);
  assert.doesNotMatch(a[0].message, /Fabrice|Carole|\d \d{3} \d{3}/);
  await s.post('/relances', { type: 'groupe_depart', conteneur_id: ct }, s.collab);
  assert.deepEqual(actionsDuJour(s.db, '2026-11-16'), []);
  await s.fermer();
});

test('arrivée : annonce de groupe et un message par client à bord', async () => {
  const { s, id, conteneur } = await prep();
  conteneur({ eta: '2026-12-10', date_arrivee: '2026-12-10' });
  const a = actionsDuJour(s.db, '2026-12-10');
  assert.deepEqual(a.filter(x => x.type === 'prevenir_arrivee').map(x => x.clientId).sort(), [id('Carole Mba'), id('Delphine'), id('Fabrice')].sort());
  assert.equal(a.filter(x => x.type === 'annonce_arrivee').length, 1);
  assert.ok(!a.some(x => x.type === 'relance_solde')); // le message d'arrivée porte déjà le montant
  const fabrice = a.find(x => x.type === 'prevenir_arrivee' && x.clientId === id('Fabrice'));
  assert.match(fabrice.message, /3 500 000 F à régler sous 10 jours/);
  // 6 500 000 ont payé les prix d'achat d'abord : il reste le solde du Maxcruz, 5 995 000 − 3 900 000, et 2 400 000 de la 2e i30
  assert.match(a.find(x => x.clientId === id('Carole Mba')).message,
    /Il reste 4 495 000 F à régler sous 10 jours, dont 2 400 000 F de prix d’achat \(Hyundai i30 GDI simple, conteneur à venir\) à régler dès maintenant\./);
  await s.fermer();
});

test('facture du transitaire : douane à encaisser', async () => {
  const { s, ct, id, conteneur } = await prep();
  conteneur({ eta: '2026-12-10', date_arrivee: '2026-12-10', date_facture: '2026-12-18' });
  s.db.prepare("UPDATE reglages SET valeur = 'Mindoubé, face à la station' WHERE cle = 'adresse_locaux'").run();
  const d = actionsDuJour(s.db, '2026-12-19').filter(x => x.type === 'douane');
  // les versements sont allés aux prix d'achat, puis au solde : toute la douane reste due
  assert.deepEqual(d.map(x => [x.clientId, x.montant]).sort(), [[id('Carole Mba'), 3025000], [id('Delphine'), 1980000]].sort());
  assert.match(d[0].message, /Mindoubé, face à la station/);
  await s.post('/relances', { type: 'douane', client_id: id('Delphine'), conteneur_id: ct }, s.collab);
  assert.deepEqual(actionsDuJour(s.db, '2026-12-19').filter(x => x.type === 'douane').map(x => x.clientId), [id('Carole Mba')]);
  await s.fermer();
});

test('retard : réapparaît 3 jours après la dernière relance, avec le malus', async () => {
  const { s, ct, id, conteneur } = await prep();
  conteneur({ eta: '2026-12-10', date_arrivee: '2026-12-10' });
  await s.post(`/commandes/${s.db.prepare('SELECT id FROM commandes WHERE client_id = ?').get(id('Fabrice')).id}/contrat`, {}, s.collab);
  s.aujourdhui = '2026-12-10';
  await s.post('/relances', { type: 'arrivee', client_id: id('Fabrice'), conteneur_id: ct }, s.collab);
  const retards = jour => actionsDuJour(s.db, jour).filter(x => x.type === 'retard');
  assert.deepEqual(retards('2026-12-20'), []);
  const r = retards('2026-12-25');
  assert.deepEqual(r.map(x => [x.clientId, x.montant, x.malus]), [[id('Fabrice'), 3500000, 87500]]);
  assert.match(r[0].message, /87 500 F/);
  s.aujourdhui = '2026-12-25';
  await s.post('/relances', { type: 'retard', client_id: id('Fabrice'), conteneur_id: ct, ligne: 'solde' }, s.collab);
  assert.deepEqual([retards('2026-12-26').length, retards('2026-12-27').length, retards('2026-12-28').length], [0, 0, 1]);
  await s.fermer();
});

test('voiture dédouanée et tout payé : prête à remettre', async () => {
  const { s, id, conteneur } = await prep();
  conteneur({ eta: '2026-12-10', date_arrivee: '2026-12-10', date_facture: '2026-12-18' });
  s.db.prepare("UPDATE vehicules SET statut = 'dedouanee' WHERE modele IN ('K5', 'Maxcruz')").run();
  s.db.prepare("INSERT INTO mouvements (client_id, sens, montant, date, mode, saisi_par, saisi_le) VALUES (?, 'entree', 3500000, '2026-12-19', 'especes', 'eric', '2026-12-19')").run(id('Fabrice'));
  const prets = actionsDuJour(s.db, '2026-12-19').filter(x => x.type === 'a_remettre');
  assert.deepEqual(prets.map(x => x.clientId), [id('Fabrice')]); // Carole doit encore la douane du Maxcruz
  await s.fermer();
});

test('la page affiche le lien WhatsApp, le texte à copier et le bouton « envoyé »', async () => {
  const { s, id, conteneur } = await prep();
  conteneur({ eta: '2026-12-10' });
  s.aujourdhui = '2026-12-01';
  let page = await (await s.get('/aujourdhui', s.collab)).text();
  assert.match(page, /numéro WhatsApp manquant/);
  s.db.prepare("UPDATE clients SET telephone = '077229998' WHERE id = ?").run(id('Fabrice'));
  page = await (await s.get('/aujourdhui', s.collab)).text();
  assert.match(page, /href="https:\/\/wa\.me\/24177229998\?text=Bonjour%20Fabrice/);
  assert.match(page, /data-copier="Bonjour Fabrice/);
  assert.match(page, /Marquer comme envoyé/);
  assert.match(page, /3 500 000 F/);
  await s.fermer();
});

const commande = (s, clientId) => s.db.prepare('SELECT id FROM commandes WHERE client_id = ?').get(clientId).id;
const verser = (s, clientId, montant, date) => s.db.prepare(`INSERT INTO mouvements (client_id, sens, montant, date, mode, saisi_par, saisi_le)
  VALUES (?, 'entree', ?, ?, 'especes', 'eric', ?)`).run(clientId, montant, date, date);
const relancesAchat = (db, jour) => toutesLesActions(db, jour).filter(a => a.type === 'relance_achat');

// Le client paie exactement ce que demandent ses messages du jour, dans l'ordre, jusqu'à chacun d'eux compris :
// le solde du conteneur de ce message est alors payé. Chaque versement est annulé avant le suivant.
const payerLesMessages = async (s, clientId, jour) => {
  const { compteClient } = await import('../src/compte.js');
  const messages = toutesLesActions(s.db, jour).filter(x => x.clientId === clientId && ['relance_solde', 'prevenir_arrivee'].includes(x.type));
  let cumul = 0;
  for (const a of messages) {
    cumul += a.montant;
    const m = verser(s, clientId, cumul, jour);
    const solde = compteClient(s.db, clientId, jour).lignes.find(l => l.type === 'solde' && l.conteneurId === a.conteneurId);
    assert.deepEqual([solde.reste, solde.achatReste, solde.etat], [0, 0, 'payee'], `${jour}, ${a.montant} F pour le conteneur ${a.conteneurId}`);
    s.db.prepare('UPDATE mouvements SET annule = 1 WHERE id = ?').run(m.lastInsertRowid);
  }
  return messages;
};

test('prix d’achat : relance 3 jours après la commande, puis 7 jours après le dernier envoi', async () => {
  const { s, id } = await prep();
  // commandes du 10/11, aucun conteneur daté : seuls les prix d'achat sont dus
  assert.deepEqual(relancesAchat(s.db, '2026-11-12'), []);
  const a = relancesAchat(s.db, '2026-11-13');
  // Alice : 4 090 000 = 1 800 000 + 2 290 000 sur 3 000 000. Brigitte : 3 270 000 sur 3 300 000. Carole : 6 500 000 sur 8 900 000.
  assert.deepEqual(a.map(x => [x.clientId, x.montant]), [[id('Alice'), 710000], [id('Brigitte'), 30000], [id('Carole Mba'), 2400000], [id('Delphine'), 600000]]);
  const brigitte = a.find(x => x.clientId === id('Brigitte'));
  assert.deepEqual([brigitte.conteneurId, brigitte.ligne], [null, 'achat']);
  assert.match(brigitte.message, /^Bonjour Brigitte, ici MOUGNIER TRANSPORT\. Voici le point sur votre véhicule\./); // « Préparer une relance »
  s.aujourdhui = '2026-11-13';
  const page = await (await s.get('/aujourdhui', s.collab)).text();
  assert.match(page, /Prix d’achat à encaisser \(4\)/);
  // « Marquer comme envoyé » : les champs du formulaire de la carte de Brigitte, renvoyés tels quels
  const carte = page.split('<section class="carte">').find(c => c.includes('Brigitte — prix d’achat à régler'));
  const champs = Object.fromEntries([...carte.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)].map(m => [m[1], m[2]]));
  assert.deepEqual(champs, { type: 'solde', client_id: String(id('Brigitte')), conteneur_id: '', ligne: 'achat' });
  assert.equal((await s.post('/relances', champs, s.collab)).status, 302);
  assert.deepEqual({ ...s.db.prepare('SELECT type, conteneur_id, ligne, envoye_le FROM relances').get() },
    { type: 'solde', conteneur_id: null, ligne: 'achat', envoye_le: '2026-11-13' });
  const deBrigitte = jour => relancesAchat(s.db, jour).filter(x => x.clientId === id('Brigitte')).length;
  assert.deepEqual([deBrigitte('2026-11-13'), deBrigitte('2026-11-19'), deBrigitte('2026-11-20')], [0, 0, 1]);
  await s.fermer();
});

test('prix d’achat : pas de relance le jour où le client reçoit déjà un message', async () => {
  const { s, ct, id, conteneur } = await prep();
  conteneur({ eta: '2026-12-10' });
  const a = toutesLesActions(s.db, '2026-12-01').filter(x => [id('Alice'), id('Carole Mba')].includes(x.clientId));
  // la relance de solde de Carole demande déjà son prix d'achat ; Alice n'a pas d'autre message
  assert.deepEqual(a.map(x => [x.type, x.clientId]), [['relance_solde', id('Carole Mba')], ['relance_achat', id('Alice')]]);
  // relance de solde marquée envoyée : le même jour, le prix d'achat qu'elle demandait ne se redemande pas
  s.aujourdhui = '2026-12-01';
  assert.equal((await s.post('/relances', { type: 'solde', client_id: id('Carole Mba'), conteneur_id: ct }, s.collab)).status, 302);
  assert.deepEqual(toutesLesActions(s.db, '2026-12-01').filter(x => x.clientId === id('Carole Mba')).map(x => x.type), []);
  await s.fermer();
});

test('forfait payable en entier à la commande, rien versé : relance, arrivée et retard demandent ce montant', async () => {
  const { s, ct, id, conteneur } = await prep();
  const fabrice = id('Fabrice');
  s.db.prepare("UPDATE vehicules SET a_la_commande = forfait, statut = 'dedouanee' WHERE modele = 'K5'").run();
  s.db.prepare('UPDATE mouvements SET annule = 1 WHERE client_id = ?').run(fabrice);
  await s.post(`/commandes/${commande(s, fabrice)}/contrat`, {}, s.collab);
  conteneur({ eta: '2026-12-10' });
  const de = jour => actionsDuJour(s.db, jour).filter(x => x.clientId === fabrice);
  assert.deepEqual(de('2026-12-01').map(x => [x.type, x.montant]), [['relance_solde', 5500000]]); // le solde est à 0
  assert.match(de('2026-12-01')[0].message, /Merci de régler 5 500 000 F avant cette date, dont 5 500 000 F dus à la commande \(Kia K5 2017\) à régler dès maintenant\./);
  conteneur({ date_arrivee: '2026-12-10' });
  const arrivee = de('2026-12-10').find(x => x.type === 'prevenir_arrivee');
  assert.equal(arrivee.montant, 5500000);
  assert.match(arrivee.message, /Il reste 5 500 000 F à régler sous 10 jours, dont 5 500 000 F dus à la commande \(Kia K5 2017\)/); // pas « solde réglé »
  s.aujourdhui = '2026-12-10';
  await s.post('/relances', { type: 'arrivee', client_id: fabrice, conteneur_id: ct }, s.collab);
  const retard = de('2026-12-25').filter(x => x.type === 'retard');
  assert.deepEqual(retard.map(x => [x.montant, x.malus]), [[5500000, malus(5500000, 5)]]); // 137 500
  assert.match(retard[0].message, /5 500 000 F restent à régler depuis le 20\/12\/2026\./); // son propre prix d'achat est dans le retard
  assert.ok(!de('2026-12-25').some(x => x.type === 'a_remettre'));
  await s.fermer();
});

test('deux relances le même jour : le prix d’achat n’est demandé qu’une fois, dans le premier message, et jamais « 0 F »', async () => {
  const { s, ct, id, conteneur } = await prep();
  const fabrice = id('Fabrice');
  // K5 (KOREA, attendu le 10/12) au forfait payable en entier à la commande, son solde est à 0 ; une 2e voiture au forfait
  // dans TSTU0000001, attendu le 05/12 ; rien de versé. L'argent paierait le K5, puis le conteneur 1, puis KOREA.
  s.db.prepare("UPDATE vehicules SET a_la_commande = forfait WHERE modele = 'K5'").run();
  s.db.prepare('UPDATE mouvements SET annule = 1 WHERE client_id = ?').run(fabrice);
  const ct1 = s.db.prepare("SELECT id FROM conteneurs WHERE numero = 'TSTU0000001'").get().id;
  s.db.prepare("UPDATE conteneurs SET eta = '2026-12-05' WHERE id = ?").run(ct1);
  s.db.prepare(`INSERT INTO vehicules (type, client_id, commande_id, conteneur_id, marque, modele, forfait)
    VALUES ('vente', ?, ?, ?, 'Kia', 'Morning', 1000000)`).run(fabrice, commande(s, fabrice), ct1);
  conteneur({ eta: '2026-12-10' });
  // Le message du conteneur 1 demande le K5, puis son propre solde : 6 500 000. Celui de KOREA n'aurait plus rien
  // à demander (son solde est à 0) : pas de message ce jour-là.
  const a = await payerLesMessages(s, fabrice, '2026-12-01');
  assert.deepEqual(a.map(x => [x.type, x.conteneurId, x.montant]), [['relance_solde', ct1, 6500000]]);
  assert.match(a[0].message, /Merci de régler 6 500 000 F avant cette date, dont 5 500 000 F dus à la commande \(Kia K5 2017, conteneur TSTU0000003, arrivée vers le 10\/12\/2026\) à régler dès maintenant\./);
  // le lendemain, sans versement, la relance de KOREA redemande ce qui reste dû pour le libérer
  s.aujourdhui = '2026-12-01';
  await s.post('/relances', { type: 'solde', client_id: fabrice, conteneur_id: ct1 }, s.collab);
  const b = await payerLesMessages(s, fabrice, '2026-12-02');
  assert.deepEqual(b.map(x => [x.type, x.conteneurId, x.montant]), [['relance_solde', ct, 6500000]]);
  assert.match(b[0].message, /Merci de régler 6 500 000 F avant cette date, dont 5 500 000 F dus à la commande \(Kia K5 2017\) à régler dès maintenant et 1 000 000 F encore dus pour Kia Morning \(conteneur TSTU0000001\)\./);
  await s.fermer();
});

test('retard : le montant demandé comprend le prix d’achat de l’autre voiture, que l’argent paie d’abord', async () => {
  const { s, ct, id, conteneur } = await prep();
  const alice = id('Alice');
  s.db.prepare("UPDATE vehicules SET conteneur_id = ? WHERE client_id = ? AND modele = 'Avante'").run(ct, alice);
  await s.post(`/commandes/${commande(s, alice)}/contrat`, {}, s.collab);
  conteneur({ eta: '2026-12-10', date_arrivee: '2026-12-10' });
  s.aujourdhui = '2026-12-10';
  await s.post('/relances', { type: 'arrivee', client_id: alice, conteneur_id: ct }, s.collab);
  const retard = () => actionsDuJour(s.db, '2026-12-25').find(x => x.clientId === alice && x.type === 'retard');
  // 4 090 000 versés = prix d'achat de l'Avante 1 800 000 + 2 290 000 sur celui de la Santa Fe (reste 710 000).
  // Transport de l'Avante : 2 834 000 − 1 800 000 = 1 034 000, seul en retard : la carte montre ce montant, base du malus.
  // Le message demande en plus le prix d'achat de la Santa Fe, dû mais pas en retard, sans lequel l'Avante n'est pas remise.
  assert.deepEqual([retard().montant, retard().malus], [1034000, malus(1034000, 5)]);
  assert.match(retard().message, /1 744 000 F restent à régler : 1 034 000 F en retard depuis le 20\/12\/2026, et 710 000 F de prix d’achat \(Hyundai Santa Fe, conteneur à venir\) à régler dès maintenant, que vos versements règlent en premier\. Comme prévu/);
  verser(s, alice, 1744000, '2026-12-25');
  assert.equal(retard(), undefined); // ce montant suffit : le transport de l'Avante est réglé
  await s.fermer();
});

test('remise : la voiture arrivée attend aussi le prix d’achat de l’autre voiture', async () => {
  const { s, id, conteneur } = await prep();
  const delphine = id('Delphine');
  conteneur({ eta: '2026-12-10', date_arrivee: '2026-12-10', date_facture: '2026-12-18' });
  const tivoli = s.db.prepare('SELECT id FROM vehicules WHERE client_id = ? AND conteneur_id IS NOT NULL').get(delphine).id;
  s.db.prepare("UPDATE vehicules SET statut = 'dedouanee' WHERE id = ?").run(tivoli);
  s.aujourdhui = '2026-12-19';
  const remise = () => s.post(`/vehicules/${tivoli}/remise`, { date: '2026-12-19' }, s.collab);
  const aRemettre = () => actionsDuJour(s.db, '2026-12-19').some(x => x.type === 'a_remettre' && x.clientId === delphine);
  // 600 000 de prix d'achat de l'autre Tivoli + solde 1 124 000 + douane 1 980 000 :
  // la relance d'avant l'arrivée (1 724 000) plus la douane
  let r = await remise();
  assert.equal(r.status, 409);
  assert.match(await r.text(), /Il reste 3 704 000 F à payer avant de remettre cette voiture, dont 600 000 F de prix d’achat \(SsangYong Tivoli\) : elle ne peut/);
  verser(s, delphine, 1124000 + 1980000, '2026-12-19'); // le solde et la douane de ce conteneur : l'argent paie d'abord l'autre prix d'achat
  r = await remise();
  // l'autre prix d'achat est payé (600 000), puis le solde (1 124 000) : les 600 000 qui restent sont la douane de ce conteneur
  assert.match(await r.text(), /Il reste 600 000 F à payer avant de remettre cette voiture : elle ne peut/);
  assert.equal(aRemettre(), false);
  verser(s, delphine, 600000, '2026-12-19');
  assert.equal(aRemettre(), true);
  assert.equal((await remise()).status, 302);
  await s.fermer();
});

test('à remettre : le prix d’achat d’une voiture commandée avant l’arrivée bloque la remise, même le conteneur payé', async () => {
  const { s, id, conteneur } = await prep();
  const fabrice = id('Fabrice');
  // K5 au forfait, payable en entier à la commande et payé (2 000 000 + 3 500 000) : son solde est à 0
  s.db.prepare("UPDATE vehicules SET a_la_commande = forfait, statut = 'dedouanee' WHERE modele = 'K5'").run();
  verser(s, fabrice, 3500000, '2026-11-15');
  // une 2e commande le 20/11, avant l'arrivée : son prix d'achat passe avant le solde du conteneur
  const cmd = Number(s.db.prepare("INSERT INTO commandes (client_id, mode, cree_le) VALUES (?, 'unique', '2026-11-20')").run(fabrice).lastInsertRowid);
  s.db.prepare(`INSERT INTO vehicules (type, client_id, commande_id, marque, modele, forfait, a_la_commande)
    VALUES ('vente', ?, ?, 'Kia', 'Morning', 2000000, 2000000)`).run(fabrice, cmd);
  conteneur({ eta: '2026-12-10', date_arrivee: '2026-12-10' });
  assert.ok(!actionsDuJour(s.db, '2026-12-19').some(x => x.type === 'a_remettre'));
  s.aujourdhui = '2026-12-19';
  const k5 = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'K5'").get().id;
  const r = await s.post(`/vehicules/${k5}/remise`, { date: '2026-12-19' }, s.collab);
  assert.equal(r.status, 409);
  assert.match(await r.text(), /Il reste 2 000 000 F à payer avant de remettre cette voiture, dont 2 000 000 F dus à la commande \(Kia Morning\) : /);
  await s.fermer();
});

test('remise refusée : le message nomme le solde et la douane d’un conteneur plus ancien et les pénalités, pas le prix d’achat de cette voiture', async () => {
  const { s, ct, id, conteneur } = await prep();
  const alice = id('Alice');
  const voiture = modele => s.db.prepare('SELECT id FROM vehicules WHERE client_id = ? AND modele = ?').get(alice, modele).id;
  const ct1 = s.db.prepare("SELECT id FROM conteneurs WHERE numero = 'TSTU0000001'").get().id;
  s.db.prepare("UPDATE conteneurs SET eta = '2026-12-01', date_arrivee = '2026-12-01', date_facture = '2026-12-05' WHERE id = ?").run(ct1);
  s.db.prepare('UPDATE vehicules SET conteneur_id = ? WHERE id = ?').run(ct1, voiture('Avante'));
  s.db.prepare("UPDATE vehicules SET conteneur_id = ?, statut = 'dedouanee' WHERE id = ?").run(ct, voiture('Santa Fe'));
  conteneur({ eta: '2026-12-10', date_arrivee: '2026-12-10' });
  s.db.prepare("INSERT INTO penalites (client_id, nature, montant, date, saisi_par) VALUES (?, 'magasinage', 50000, '2026-12-15', 'essai')").run(alice);
  s.aujourdhui = '2026-12-19';
  // 4 090 000 versés : prix d'achat de l'Avante 1 800 000, puis 2 290 000 sur celui de la Santa Fe (reste 710 000).
  // TSTU0000001 : transport 2 834 000 − 1 800 000 = 1 034 000 et douane 55 % × 2 600 000 = 1 430 000, soit 2 464 000.
  // TSTU0000003 : transport 5 014 000 − 3 000 000 = 2 014 000, douane 55 % × 4 600 000 = 2 530 000.
  // 710 000 + 2 464 000 + 2 014 000 + 2 530 000 + 50 000 de pénalité = 7 768 000.
  const r = await s.post(`/vehicules/${voiture('Santa Fe')}/remise`, { date: '2026-12-19' }, s.collab);
  assert.equal(r.status, 409);
  assert.match(await r.text(), /Il reste 7 768 000 F à payer avant de remettre cette voiture, dont 2 464 000 F de solde et de douane du conteneur TSTU0000001 et 50 000 F de pénalités : elle ne peut pas encore être remise\./);
  await s.fermer();
});

test('commande passée après l’arrivée : la douane payée à la demande du message reste payée, sans retard ni malus', async () => {
  const { s, ct, id, conteneur } = await prep();
  const alice = id('Alice');
  const avante = s.db.prepare("SELECT id FROM vehicules WHERE client_id = ? AND modele = 'Avante'").get(alice).id;
  s.db.prepare('UPDATE vehicules SET conteneur_id = ? WHERE id = ?').run(ct, avante);
  await s.post(`/commandes/${commande(s, alice)}/contrat`, {}, s.collab);
  conteneur({ eta: '2026-12-10', date_arrivee: '2026-12-10' });
  s.aujourdhui = '2026-12-10';
  await s.post('/relances', { type: 'arrivee', client_id: alice, conteneur_id: ct }, s.collab);
  verser(s, alice, 710000 + 1034000, '2026-12-12'); // prix d'achat de la Santa Fe et transport de l'Avante
  // une nouvelle commande le 15/12, après l'arrivée ; la facture du transitaire est datée du 20/12
  const cmd = Number(s.db.prepare("INSERT INTO commandes (client_id, mode, cree_le) VALUES (?, 'deux', '2026-12-15')").run(alice).lastInsertRowid);
  s.db.prepare(`INSERT INTO vehicules (type, client_id, commande_id, marque, modele, achat, transport)
    VALUES ('vente', ?, ?, 'Kia', 'Morning', 1000000, 500000)`).run(alice, cmd);
  conteneur({ date_facture: '2026-12-20' });
  s.db.prepare("UPDATE vehicules SET statut = 'dedouanee' WHERE id = ?").run(avante);
  const douane = actionsDuJour(s.db, '2026-12-20').filter(x => x.clientId === alice && x.type === 'douane');
  assert.deepEqual(douane.map(x => x.montant), [1430000]);
  s.aujourdhui = '2026-12-20';
  await s.post('/relances', { type: 'douane', client_id: alice, conteneur_id: ct }, s.collab);
  verser(s, alice, douane[0].montant, '2026-12-21');
  const lignes = (await import('../src/compte.js')).compteClient(s.db, alice, '2027-01-05').lignes.filter(l => l.conteneurId === ct);
  assert.deepEqual(lignes.map(l => [l.type, l.reste, l.etat, l.malus]), [['achat', 0, 'payee', 0], ['solde', 0, 'payee', 0], ['douane', 0, 'payee', 0]]);
  const a = actionsDuJour(s.db, '2027-01-05').filter(x => x.clientId === alice);
  assert.ok(!a.some(x => x.type === 'retard'));
  assert.deepEqual(a.filter(x => x.type === 'a_remettre').map(x => x.vehiculeId), [avante]);
  await s.fermer();
});

// Irène : Avante au conteneur TSTU0000001, arrivé le 01/12, prévenue, prix d'achat et transport payés le 05/12 (2 834 000),
// douane pas encore facturée. Puis une Santa Fe (3 000 000 + 1 600 000) commandée le jour dit, sans conteneur.
const ireneEtSantaFe = async commandeLe => {
  const s = await demarrer();
  const ins = (sql, ...p) => Number(s.db.prepare(sql).run(...p).lastInsertRowid);
  const irene = ins("INSERT INTO clients (nom, telephone, cree_le) VALUES ('Irène', '077111111', '2026-10-01')");
  const ct1 = ins("INSERT INTO conteneurs (numero, eta, date_arrivee) VALUES ('TSTU0000001', '2026-12-01', '2026-12-01')");
  const voiture = (commande, conteneur, modele, achat, transport) => ins(`INSERT INTO vehicules (type, client_id, commande_id, conteneur_id, marque, modele, achat, transport)
    VALUES ('vente', ?, ?, ?, 'Hyundai', ?, ?, ?)`, irene, commande, conteneur, modele, achat, transport);
  voiture(ins("INSERT INTO commandes (client_id, mode, cree_le) VALUES (?, 'deux', '2026-11-10')", irene), ct1, 'Avante', 1800000, 800000);
  ins("INSERT INTO relances (type, client_id, conteneur_id, envoye_le, par) VALUES ('arrivee', ?, ?, '2026-12-01', 'eric')", irene, ct1);
  verser(s, irene, 2834000, '2026-12-05');
  voiture(ins("INSERT INTO commandes (client_id, mode, cree_le) VALUES (?, 'deux', ?)", irene, commandeLe), null, 'Santa Fe', 3000000, 1600000);
  return { s, irene, ct1 };
};
const achatPaye = (s, client, jour) => compteClient(s.db, client, jour).lignes.find(l => l.type === 'achat' && l.reste > 0) === undefined;

test('commande passée après l’arrivée d’un autre conteneur, douane pas encore facturée : le prix d’achat demandé et payé est payé', async () => {
  const { s, irene } = await ireneEtSantaFe('2026-12-15');
  const relance = toutesLesActions(s.db, '2026-12-18').filter(x => x.clientId === irene);
  assert.deepEqual(relance.map(x => [x.type, x.montant]), [['relance_achat', 3000000]]);
  verser(s, irene, 3000000, '2026-12-19');
  assert.equal(achatPaye(s, irene, '2026-12-19'), true); // avant : 2 014 000 au transport de la Santa Fe, 986 000 à la douane
  await s.fermer();
});

test('commande passée après l’arrivée d’un autre conteneur : payer le message d’arrivée de sa voiture la libère, sans retard', async () => {
  // conteneur de la Santa Fe arrivé le 20/12, douane du 1er pas encore facturée
  let { s, irene } = await ireneEtSantaFe('2026-12-10');
  let ct2 = Number(s.db.prepare("INSERT INTO conteneurs (numero, eta, date_arrivee) VALUES ('TSTU0000002', '2026-12-20', '2026-12-20')").run().lastInsertRowid);
  s.db.prepare("UPDATE vehicules SET conteneur_id = ? WHERE modele = 'Santa Fe'").run(ct2);
  let arrivee = toutesLesActions(s.db, '2026-12-20').find(x => x.clientId === irene && x.type === 'prevenir_arrivee');
  // prix d'achat 3 000 000 + transport 5 014 000 − 3 000 000
  assert.equal(arrivee.montant, 5014000);
  s.db.prepare("INSERT INTO relances (type, client_id, conteneur_id, envoye_le, par) VALUES ('arrivee', ?, ?, '2026-12-20', 'eric')").run(irene, ct2);
  verser(s, irene, arrivee.montant, '2026-12-21');
  assert.ok(!toutesLesActions(s.db, '2027-01-05').some(x => x.clientId === irene && x.type === 'retard'));
  assert.equal(achatPaye(s, irene, '2027-01-05'), true);
  await s.fermer();

  // prix d'achat payé le 08/12 ; la Santa Fe arrive le 02/01, la douane du 1er conteneur est facturée le 05/01
  ({ s, irene } = await ireneEtSantaFe('2026-12-05'));
  ct2 = Number(s.db.prepare("INSERT INTO conteneurs (numero, eta, date_arrivee) VALUES ('TSTU0000002', '2027-01-02', '2027-01-02')").run().lastInsertRowid);
  s.db.prepare("UPDATE vehicules SET conteneur_id = ? WHERE modele = 'Santa Fe'").run(ct2);
  verser(s, irene, 3000000, '2026-12-08');
  s.db.prepare("UPDATE conteneurs SET date_facture = '2027-01-05' WHERE numero = 'TSTU0000001'").run();
  arrivee = toutesLesActions(s.db, '2027-01-06').find(x => x.clientId === irene && x.type === 'prevenir_arrivee');
  assert.equal(arrivee.montant, 2014000); // le transport seul : son prix d'achat est payé
  assert.ok(!arrivee.message.includes('prix d’achat'));
  s.db.prepare("INSERT INTO relances (type, client_id, conteneur_id, envoye_le, par) VALUES ('arrivee', ?, ?, '2027-01-06', 'eric')").run(irene, ct2);
  verser(s, irene, arrivee.montant, '2027-01-07');
  assert.ok(!toutesLesActions(s.db, '2027-01-20').some(x => x.clientId === irene && x.type === 'retard' && x.conteneurId === ct2));
  await s.fermer();
});

test('même jour : marquer envoyé le 1er message affiché ne fait pas disparaître celui que l’argent paie avant lui', async () => {
  const s = await demarrer();
  const ins = (sql, ...p) => Number(s.db.prepare(sql).run(...p).lastInsertRowid);
  const irene = ins("INSERT INTO clients (nom, telephone, cree_le) VALUES ('Irène', '077111111', '2026-10-01')");
  const cmd = ins("INSERT INTO commandes (client_id, mode, cree_le) VALUES (?, 'deux', '2026-11-10')", irene);
  const ct1 = ins("INSERT INTO conteneurs (numero, eta) VALUES ('TSTU0000001', '2026-12-03')");
  const ct2 = ins("INSERT INTO conteneurs (numero, eta, date_arrivee) VALUES ('TSTU0000002', '2026-12-05', '2026-12-05')");
  for (const [ct, modele, achat, transport] of [[ct1, 'Avante', 1800000, 800000], [ct2, 'Santa Fe', 3000000, 1600000]])
    ins(`INSERT INTO vehicules (type, client_id, commande_id, conteneur_id, marque, modele, achat, transport)
      VALUES ('vente', ?, ?, ?, 'Hyundai', ?, ?, ?)`, irene, cmd, ct, modele, achat, transport);
  verser(s, irene, 4800000, '2026-11-12'); // les deux prix d'achat
  for (const [type, ct, le] of [['solde', ct1, '2026-11-23'], ['solde', ct2, '2026-11-25'], ['arrivee', ct2, '2026-12-05']])
    ins("INSERT INTO relances (type, client_id, conteneur_id, envoye_le, par) VALUES (?, ?, ?, ?, 'eric')", type, irene, ct, le);
  s.db.prepare("UPDATE conteneurs SET date_arrivee = '2026-12-03' WHERE id = ?").run(ct1); // saisie le 20/12, avec sa vraie date
  s.aujourdhui = '2026-12-20';
  const page = () => toutesLesActions(s.db, s.aujourdhui).filter(x => x.clientId === irene && x.message).map(x => [x.type, x.conteneurId, x.montant]);
  // affichés : le retard du 2e conteneur d'abord ; l'argent paie d'abord le transport de l'Avante (1 034 000), arrivée le 03/12
  assert.deepEqual(page(), [['retard', ct2, 2014000], ['prevenir_arrivee', ct1, 1034000]]);
  await s.post('/relances', { type: 'retard', client_id: irene, conteneur_id: ct2, ligne: 'solde' }, s.collab);
  assert.deepEqual(page(), [['prevenir_arrivee', ct1, 1034000]]); // avant : plus rien, l'Avante n'était demandée par personne
  verser(s, irene, 2014000 + 1034000, '2026-12-21');
  assert.ok(!toutesLesActions(s.db, '2026-12-23').some(x => x.clientId === irene && x.type === 'retard'));
  await s.fermer();
});

test('deux relances le même jour : chacune demande sa tranche, dans l’ordre de l’argent, et la payer libère son conteneur', async () => {
  const { s, ct, id, conteneur } = await prep();
  const fabrice = id('Fabrice');
  // K5 (KOREA, attendu le 10/12) au forfait, 2 000 000 dus à la commande ; une Kia Morning au forfait dans TSTU0000001,
  // attendu le 05/12 ; rien de versé. L'argent paie le prix d'achat du K5, puis le conteneur 1, puis KOREA.
  s.db.prepare("UPDATE vehicules SET a_la_commande = 2000000 WHERE modele = 'K5'").run();
  s.db.prepare('UPDATE mouvements SET annule = 1 WHERE client_id = ?').run(fabrice);
  const ct1 = s.db.prepare("SELECT id FROM conteneurs WHERE numero = 'TSTU0000001'").get().id;
  s.db.prepare("UPDATE conteneurs SET eta = '2026-12-05' WHERE id = ?").run(ct1);
  s.db.prepare(`INSERT INTO vehicules (type, client_id, commande_id, conteneur_id, marque, modele, forfait)
    VALUES ('vente', ?, ?, ?, 'Kia', 'Morning', 1000000)`).run(fabrice, commande(s, fabrice), ct1);
  conteneur({ eta: '2026-12-10' });
  const a = await payerLesMessages(s, fabrice, '2026-12-01');
  assert.deepEqual(a.map(x => [x.type, x.conteneurId, x.montant]), [['relance_solde', ct1, 3000000], ['relance_solde', ct, 3500000]]);
  assert.match(a[0].message, /Merci de régler 3 000 000 F avant cette date, dont 2 000 000 F dus à la commande \(Kia K5 2017, conteneur TSTU0000003, arrivée vers le 10\/12\/2026\) à régler dès maintenant\./);
  assert.match(a[1].message, /Merci de régler le solde de 3 500 000 F avant cette date\./);
  await s.fermer();
});

test('un message déjà envoyé dans la journée : le suivant ne redemande pas ce qu’il demandait', async () => {
  const { s, id } = await prep();
  appliquerSuiviDu11Novembre(s.db, { date: '2026-11-11' });
  const carole = id('Carole Mba');
  const ct2 = s.db.prepare("SELECT id FROM conteneurs WHERE numero = 'TSTU0000002'").get().id;
  const deCarole = () => toutesLesActions(s.db, '2026-12-30').filter(x => x.clientId === carole).map(x => [x.type, x.conteneurId, x.montant]);
  const korea = s.db.prepare("SELECT id FROM conteneurs WHERE numero = 'TSTU0000003'").get().id;
  // conteneur 2 : 2 400 000 (prix d'achat de la 2e i30) + 1 097 000 ; KOREA : 2 095 000
  assert.deepEqual(deCarole(), [['relance_solde', ct2, 3497000], ['relance_solde', korea, 2095000]]);
  s.aujourdhui = '2026-12-30';
  await s.post('/relances', { type: 'solde', client_id: carole, conteneur_id: ct2 }, s.collab);
  assert.deepEqual(deCarole(), [['relance_solde', korea, 2095000]]);
  await s.fermer();
});

test('deux relances à 5 jours d’écart, sans versement entre les deux : la 2e demande ce qui libère vraiment son conteneur', async () => {
  const { s, id } = await prep();
  appliquerSuiviDu11Novembre(s.db, { date: '2026-11-11' });
  const carole = id('Carole Mba');
  const ct2 = s.db.prepare("SELECT id FROM conteneurs WHERE numero = 'TSTU0000002'").get().id;
  const korea = s.db.prepare("SELECT id FROM conteneurs WHERE numero = 'TSTU0000003'").get().id;
  const de = jour => toutesLesActions(s.db, jour).filter(x => x.clientId === carole && x.type === 'relance_solde');
  assert.deepEqual(de('2026-12-26').map(x => [x.conteneurId, x.montant]), [[ct2, 3497000]]);
  s.aujourdhui = '2026-12-26';
  await s.post('/relances', { type: 'solde', client_id: carole, conteneur_id: ct2 }, s.collab);
  // le 31/12, rien n'est versé : l'argent paiera encore la 2e i30 et le conteneur 2 avant KOREA
  const a = await payerLesMessages(s, carole, '2026-12-31');
  assert.deepEqual(a.map(x => [x.conteneurId, x.montant]), [[korea, 2400000 + 1097000 + 2095000]]);
  assert.match(a[0].message, /Merci de régler 5 592 000 F avant cette date, dont 2 400 000 F de prix d’achat \(Hyundai i30 GDI simple, conteneur à venir\) à régler dès maintenant et 1 097 000 F encore dus pour Hyundai i30 GDI simple \(conteneur TSTU0000002\)\./);
  // elle paie ce montant : KOREA arrive, elle est prévenue, et le délai passe sans retard
  verser(s, carole, 5592000, '2026-12-31');
  s.db.prepare("UPDATE conteneurs SET date_arrivee = '2027-01-09' WHERE id = ?").run(korea);
  s.aujourdhui = '2027-01-09';
  await s.post('/relances', { type: 'arrivee', client_id: carole, conteneur_id: korea }, s.collab);
  assert.ok(!toutesLesActions(s.db, '2027-01-25').some(x => x.clientId === carole && x.type === 'retard' && x.conteneurId === korea));
  await s.fermer();
});

test('deux voitures du même modèle dans deux conteneurs : le prix d’achat demandé dit de quelle voiture il s’agit, par son conteneur', async () => {
  const { s, id } = await prep();
  appliquerSuiviDu11Novembre(s.db, { date: '2026-11-11' });
  const carole = id('Carole Mba');
  // 1re i30 dans TSTU0000002 (attendu le 05/01), Maxcruz dans TSTU0000003 (09/01) ; la 2e i30 part dans TSTU0000004, attendu le 02/02
  const ct2 = s.db.prepare("SELECT id FROM conteneurs WHERE numero = 'TSTU0000002'").get().id;
  const ct4 = Number(s.db.prepare("INSERT INTO conteneurs (numero, eta) VALUES ('TSTU0000004', '2027-02-02')").run().lastInsertRowid);
  s.db.prepare("UPDATE vehicules SET conteneur_id = ? WHERE client_id = ? AND modele = 'i30 GDI' AND conteneur_id IS NULL").run(ct4, carole);
  const relance = () => toutesLesActions(s.db, '2026-12-26').find(x => x.clientId === carole && x.type === 'relance_solde' && x.conteneurId === ct2);
  // 6 500 000 versés : il reste 2 400 000 du prix d'achat de la 2e i30, puis 3 597 000 − 2 500 000 = 1 097 000 pour la 1re
  assert.equal(relance().montant, 3497000);
  assert.match(relance().message, /Votre véhicule \(Hyundai i30 GDI simple\) arrive à Libreville vers le 05\/01\/2027, à bord du navire MSC LANA IV - HR643A\. Merci de régler 3 497 000 F avant cette date, dont 2 400 000 F de prix d’achat \(Hyundai i30 GDI simple, conteneur TSTU0000004, arrivée vers le 02\/02\/2027\) à régler dès maintenant\. À prévoir ensuite/);
  // rien de versé : les trois prix d'achat passent d'abord. La i30 du conteneur du message garde son libellé seul.
  s.db.prepare('UPDATE mouvements SET annule = 1 WHERE client_id = ?').run(carole);
  assert.equal(relance().montant, 3900000 + 2500000 + 2500000 + 1097000);
  assert.match(relance().message, /Merci de régler 9 997 000 F avant cette date, dont 8 900 000 F de prix d’achat \(Hyundai Maxcruz 2017, conteneur TSTU0000003, arrivée vers le 09\/01\/2027 ; Hyundai i30 GDI simple ; Hyundai i30 GDI simple, conteneur TSTU0000004, arrivée vers le 02\/02\/2027\) à régler dès maintenant\./);
  await s.fermer();
});

test('« rien d’autre à payer » seulement quand le montant ne contient que ce conteneur', async () => {
  const { s, id, conteneur } = await prep();
  const fabrice = id('Fabrice');
  s.db.prepare('UPDATE mouvements SET annule = 1 WHERE client_id = ?').run(fabrice);
  conteneur({ eta: '2026-12-10' });
  const relance = () => actionsDuJour(s.db, '2026-12-01').find(x => x.clientId === fabrice && x.type === 'relance_solde').message;
  // K5 au forfait, payé en une fois : la douane est comprise, et le montant ne demande que lui
  assert.match(relance(), /Merci de régler le solde de 5 500 000 F avant cette date\. Ce montant comprend la douane : il n'y aura rien d'autre à payer\./);
  // une Kia Morning, sans conteneur, 1 000 000 dus à la commande : l'argent la paie d'abord, elle entre dans le montant
  s.db.prepare(`INSERT INTO vehicules (type, client_id, commande_id, marque, modele, forfait, a_la_commande)
    VALUES ('vente', ?, ?, 'Kia', 'Morning', 3000000, 1000000)`).run(fabrice, commande(s, fabrice));
  assert.match(relance(), /Merci de régler 6 500 000 F avant cette date, dont 1 000 000 F dus à la commande \(Kia Morning, conteneur à venir\) à régler dès maintenant\. Merci de votre confiance\./);
  await s.fermer();
});

test('prix d’achat : le point du compte attend 7 jours après le dernier message du client, quel qu’il soit', async () => {
  const { s, ct, id, conteneur } = await prep();
  const carole = id('Carole Mba');
  conteneur({ eta: '2026-12-10' });
  // la relance de solde du 01/12 demande déjà le prix d'achat de la 2e i30
  s.aujourdhui = '2026-12-01';
  await s.post('/relances', { type: 'solde', client_id: carole, conteneur_id: ct }, s.collab);
  const deCarole = jour => relancesAchat(s.db, jour).filter(x => x.clientId === carole).length;
  assert.deepEqual([deCarole('2026-12-02'), deCarole('2026-12-07'), deCarole('2026-12-08')], [0, 0, 1]);
  await s.fermer();
});
