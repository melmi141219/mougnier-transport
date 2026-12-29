// Demande d'un visiteur : validée en vraie commande (client, commande au forfait, voiture au prix de l'annonce) en une
// seule transaction, ou refusée ; les nouvelles demandes s'affichent sur Aujourd'hui et sur l'Accueil.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrer } from './aide.js';
import { prixVehicule } from '../src/calc.js';
import { compteClient } from '../src/compte.js';
import { actionsDuJour } from '../src/aujourdhui.js';
import { tableauDeBord } from '../src/accueil.js';

const ANNONCE = { marque: 'Kia', modele: 'Picanto', version: 'full option', annee: 2019, kilometrage: 85000, couleur: 'Rouge',
  energie_boite: 'Essence, automatique', description: 'Très propre.', prix: 6500000, a_la_commande: 2000000, etat: 'en_ligne', vehicule_id: null };
const creerAnnonce = (s, champs = {}) => Number(s.db.prepare(`INSERT INTO annonces (marque, modele, version, annee, kilometrage, couleur,
    energie_boite, description, prix, a_la_commande, etat, vehicule_id, cree_le, par)
  VALUES (:marque, :modele, :version, :annee, :kilometrage, :couleur, :energie_boite, :description, :prix, :a_la_commande, :etat,
    :vehicule_id, '2026-11-01', 'collab')`).run({ ...ANNONCE, ...champs }).lastInsertRowid);
const creerDemande = (s, annonceId, { nom = 'Client Essai', telephone = '066 12 34 56', message = 'Bonjour, est-elle disponible ?' } = {}) =>
  Number(s.db.prepare(`INSERT INTO demandes (annonce_id, nom, telephone, message, recue_le) VALUES (?, ?, ?, ?, '2026-11-09')`)
    .run(annonceId, nom, telephone, message).lastInsertRowid);
const creerClient = (s, nom, telephone) => Number(s.db.prepare("INSERT INTO clients (nom, telephone, cree_le) VALUES (?, ?, '2026-11-01')")
  .run(nom, telephone).lastInsertRowid);
const ligne = (s, table, id) => s.db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
const nombre = (s, table) => s.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
const compter = s => ['clients', 'commandes', 'vehicules'].map(t => nombre(s, t));
const valider = (s, id, clientId = '', cookie = s.collab) => s.post(`/demandes/${id}/valider`, { client_id: String(clientId) }, cookie);
const option = id => new RegExp(`<option value="${id}" `);

test('valider : nouveau client, nouvelle voiture au forfait de l’annonce', async () => {
  const s = await demarrer();
  const annonce = creerAnnonce(s);
  const id = creerDemande(s, annonce);
  const fiche = await s.get(`/demandes/${id}`, s.collab);
  assert.equal(fiche.status, 200);
  const page = await fiche.text();
  assert.doesNotMatch(page, /style="/);
  for (const morceau of ['Client Essai', '066 12 34 56', 'Bonjour, est-elle disponible ?', '09/11/2026', 'Kia Picanto full option 2019',
    '6 500 000 F', 'Nouveau client', 'Valider', 'Refuser', `action="/demandes/${id}/valider"`, `action="/demandes/${id}/refuser"`,
    '<h1>Demande de Client Essai</h1>',
    `<form method="post" action="/demandes/${id}/refuser" class="carte" data-confirmer="Refuser cette demande ? Elle ne pourra plus être validée.">`])
    assert.ok(page.includes(morceau), morceau);
  assert.equal(page.split('<span class="montant">6 500 000 F</span>').length, 3); // le prix ne se coupe pas en fin de ligne
  // la réponse WhatsApp est prête, rien ne part tout seul
  const lien = page.match(/href="https:\/\/wa\.me\/24166123456\?text=([^"]+)"[^>]*>Répondre sur WhatsApp</);
  assert.ok(lien, 'lien Répondre sur WhatsApp');
  assert.equal(decodeURIComponent(lien[1].replaceAll('&amp;', '&')), 'Bonjour Client Essai, ici MOUGNIER TRANSPORT. Nous avons bien reçu votre demande'
    + ' pour la Kia Picanto full option 2019, à 6 500 000 F rendu à Libreville, dédouané, tous frais compris.'
    + ' Pouvez-vous nous confirmer votre commande ? Nous préparerons ensuite le contrat.');

  const r = await valider(s, id);
  assert.equal(r.status, 302);
  const d = ligne(s, 'demandes', id);
  assert.equal(r.headers.get('location'), `/clients/${d.client_id}`);
  const client = ligne(s, 'clients', d.client_id);
  assert.deepEqual([client.nom, client.telephone, client.notes, client.cree_le],
    ['Client Essai', '066 12 34 56', 'Demande du site du 09/11/2026 : Bonjour, est-elle disponible ?', s.aujourdhui]);
  const commande = ligne(s, 'commandes', d.commande_id);
  assert.deepEqual([commande.client_id, commande.mode, commande.cree_le], [client.id, 'unique', s.aujourdhui]);
  const a = ligne(s, 'annonces', annonce);
  assert.equal(a.etat, 'reservee');
  const v = ligne(s, 'vehicules', a.vehicule_id);
  assert.deepEqual([v.type, v.client_id, v.commande_id, v.marque, v.modele, v.version, v.annee, v.kilometrage, v.couleur, v.energie_boite,
    v.forfait, v.a_la_commande, v.statut, v.chassis, v.achat],
  ['vente', client.id, commande.id, 'Kia', 'Picanto', 'full option', 2019, 85000, 'Rouge', 'Essence, automatique',
    6500000, 2000000, 'commandee', null, null]);
  assert.equal(prixVehicule(v).total, 6500000);
  assert.equal(compteClient(s.db, client.id, s.aujourdhui).total, 6500000);
  assert.deepEqual([d.etat, d.traitee_le, d.traitee_par], ['validee', s.aujourdhui, 'collab']);
  // la page de la demande validée mène au client, et ne propose plus de valider ni de refuser
  const apres = await (await s.get(`/demandes/${id}`, s.collab)).text();
  assert.match(apres, new RegExp(`href="/clients/${client.id}"`));
  assert.doesNotMatch(apres, /action="\/demandes\/\d+\/(valider|refuser)"/);
  await s.fermer();
});

test('valider : la voiture à moi liée devient la vente du client, sans doublon, et quitte le stock sans client', async () => {
  const s = await demarrer({ donnees: true });
  const pride = s.db.prepare("SELECT * FROM vehicules WHERE type = 'perso' AND modele = 'Pride'").get();
  assert.ok(pride.conteneur_id);
  assert.ok(tableauDeBord(s.db, s.aujourdhui).voitures.stock.some(x => x.id === pride.id));
  const annonce = creerAnnonce(s, { vehicule_id: pride.id, a_la_commande: null });
  const id = creerDemande(s, annonce);
  const avant = nombre(s, 'vehicules');
  assert.equal((await valider(s, id)).status, 302);
  const d = ligne(s, 'demandes', id);
  const v = ligne(s, 'vehicules', pride.id);
  assert.deepEqual([v.type, v.client_id, v.commande_id, v.forfait, v.a_la_commande, v.conteneur_id, v.statut, v.chassis],
    ['vente', d.client_id, d.commande_id, 6500000, null, pride.conteneur_id, pride.statut, pride.chassis]);
  assert.equal(nombre(s, 'vehicules'), avant);
  assert.deepEqual([ligne(s, 'annonces', annonce).etat, ligne(s, 'annonces', annonce).vehicule_id], ['reservee', pride.id]);
  assert.equal(prixVehicule(v).total, 6500000);
  assert.ok(!tableauDeBord(s.db, s.aujourdhui).voitures.stock.some(x => x.id === pride.id));
  await s.fermer();
});

test('valider : client existant au même numéro, jamais deux numéros vides ou illisibles', async () => {
  const s = await demarrer();
  const meme = creerClient(s, 'Client Meme Numero', '+241 66 12 34 56');
  const sansNumero = creerClient(s, 'Client Sans Numero', null);
  const illisible = creerClient(s, 'Client Numero Illisible', 'pas de numéro');
  const autre = creerClient(s, 'Client Autre', '077 00 00 01');
  const annonce = creerAnnonce(s);
  const id = creerDemande(s, annonce);
  const page = await (await s.get(`/demandes/${id}`, s.collab)).text();
  assert.match(page, option(meme));
  // le client au même numéro est présélectionné : « Valider » sans toucher au choix ne crée pas de doublon
  assert.match(page, new RegExp(`<option value="${meme}" selected>`));
  assert.doesNotMatch(page, /<option value="" selected>/);
  for (const exclu of [sansNumero, illisible, autre]) assert.doesNotMatch(page, option(exclu), String(exclu));
  // une demande au numéro illisible ne ressemble à aucun client, même sans numéro
  const bizarre = creerDemande(s, annonce, { nom: 'Visiteur Bizarre', telephone: 'pas de numéro' });
  const pageBizarre = await (await s.get(`/demandes/${bizarre}`, s.collab)).text();
  for (const exclu of [meme, sansNumero, illisible, autre]) assert.doesNotMatch(pageBizarre, option(exclu), String(exclu));

  const avant = compter(s);
  for (const [demande, client] of [[id, autre], [id, sansNumero], [bizarre, sansNumero], [bizarre, illisible], [id, 'abc'], [id, 9999]]) {
    const r = await valider(s, demande, client);
    assert.equal(r.status, 400, `${demande} ${client}`);
  }
  assert.deepEqual(compter(s), avant);
  assert.equal(ligne(s, 'demandes', id).etat, 'nouvelle');
  assert.equal(ligne(s, 'annonces', annonce).etat, 'en_ligne');

  const r = await valider(s, id, meme);
  assert.deepEqual([r.status, r.headers.get('location')], [302, `/clients/${meme}`]);
  assert.equal(nombre(s, 'clients'), avant[0]);
  assert.equal(ligne(s, 'commandes', ligne(s, 'demandes', id).commande_id).client_id, meme);
  await s.fermer();
});

test('double validation impossible : une seule voiture, une seule commande', async () => {
  const s = await demarrer();
  const annonce = creerAnnonce(s);
  const premiere = creerDemande(s, annonce);
  const seconde = creerDemande(s, annonce, { nom: 'Autre Visiteur', telephone: '066 00 00 02' });
  assert.equal((await valider(s, premiere)).status, 302);
  const apres = compter(s);
  for (const id of [premiere, seconde]) {
    const r = await valider(s, id);
    assert.equal(r.status, 409, String(id));
  }
  // une annonce qui n'est pas en ligne, même sans voiture liée : 409, et elle garde son état
  for (const etat of ['retiree', 'vendue', 'brouillon']) {
    const fermee = creerAnnonce(s, { etat });
    assert.equal((await valider(s, creerDemande(s, fermee))).status, 409, etat);
    assert.equal(ligne(s, 'annonces', fermee).etat, etat);
  }
  assert.deepEqual(compter(s), apres);
  assert.deepEqual(compter(s), [1, 1, 1]);
  assert.equal(ligne(s, 'demandes', seconde).etat, 'nouvelle');
  // la page de l'autre demande ne propose plus de la valider, seulement de la refuser
  const page = await (await s.get(`/demandes/${seconde}`, s.collab)).text();
  assert.doesNotMatch(page, /action="\/demandes\/\d+\/valider"/);
  assert.match(page, /action="\/demandes\/\d+\/refuser"/);
  await s.fermer();
});

test('voiture liée déjà vendue ou remise entre-temps : 409, et rien n’est écrit', async () => {
  const s = await demarrer({ donnees: true });
  const { id: libre, statut } = s.db.prepare("SELECT id, statut FROM vehicules WHERE type = 'perso' AND version = 'full option'").get();
  const annonce = creerAnnonce(s, { vehicule_id: libre });
  const id = creerDemande(s, annonce);
  const avant = compter(s);
  const alice = s.db.prepare("SELECT id FROM clients WHERE nom = 'Alice'").get().id;
  for (const changement of ["UPDATE vehicules SET statut = 'remise' WHERE id = ?", 'UPDATE vehicules SET annulee = 1 WHERE id = ?',
    `UPDATE vehicules SET type = 'vente', client_id = ${alice} WHERE id = ?`]) {
    s.db.prepare(changement).run(libre);
    const r = await valider(s, id);
    assert.equal(r.status, 409, changement);
    assert.match(await r.text(), /n’est plus libre/);
    assert.deepEqual(compter(s), avant, changement);
    assert.equal(ligne(s, 'demandes', id).etat, 'nouvelle');
    assert.deepEqual([ligne(s, 'annonces', annonce).etat, ligne(s, 'annonces', annonce).vehicule_id], ['en_ligne', libre]);
    s.db.prepare("UPDATE vehicules SET statut = ?, annulee = 0, type = 'perso', client_id = NULL WHERE id = ?").run(statut, libre);
  }
  assert.equal((await valider(s, id)).status, 302); // la voiture redevenue libre : la même demande passe
  await s.fermer();
});

test('réservée : pas de remise en ligne tant que la vente vit, donc jamais deux voitures pour une annonce', async () => {
  const s = await demarrer();
  const annonce = creerAnnonce(s);
  const premiere = creerDemande(s, annonce);
  assert.equal((await valider(s, premiere)).status, 302);
  const voiture = ligne(s, 'annonces', annonce).vehicule_id;
  const clientA = ligne(s, 'demandes', premiere).client_id;
  const remettre = () => s.post(`/annonces/${annonce}/etat`, { etat: 'en_ligne' }, s.collab);
  const refus = await remettre();
  assert.equal(refus.status, 400);
  assert.match(await refus.text(), /Annuler cette voiture/);
  assert.equal(ligne(s, 'annonces', annonce).etat, 'reservee');
  // la vente annulée par l'administrateur, l'annonce revient en ligne ; la voiture annulée liée bloque la validation
  assert.equal((await s.post(`/vehicules/${voiture}/annuler`, {}, s.admin)).status, 302);
  assert.equal((await remettre()).status, 302);
  const seconde = creerDemande(s, annonce, { nom: 'Autre Visiteur', telephone: '066 00 00 02' });
  const bloquee = await valider(s, seconde);
  assert.equal(bloquee.status, 409);
  const message = await bloquee.text();
  assert.match(message, /ne se vend pas une deuxième fois/);
  assert.match(message, /Annulée : liez l’annonce à une autre voiture, ou enlevez la voiture liée/);
  // la voiture annulée enlevée de l'annonce : une seule vente vivante, et le premier client ne doit plus rien
  const champs = { marque: 'Kia', modele: 'Picanto', version: 'full option', annee: '2019', prix: '6 500 000', a_la_commande: '2 000 000' };
  assert.equal((await s.post(`/annonces/${annonce}`, { ...champs, vehicule_id: '' }, s.collab)).status, 302);
  assert.equal((await valider(s, seconde)).status, 302);
  assert.equal(s.db.prepare("SELECT COUNT(*) AS n FROM vehicules WHERE type = 'vente' AND annulee = 0").get().n, 1);
  assert.equal(compteClient(s.db, clientA, s.aujourdhui).total, 0);
  assert.equal(compteClient(s.db, ligne(s, 'demandes', seconde).client_id, s.aujourdhui).total, 6500000);
  await s.fermer();
});

test('un client en double créé par une demande se supprime, une fois sa voiture passée au vrai client', async () => {
  const s = await demarrer();
  const vrai = creerClient(s, 'Client Essai', '066 12 34 56');
  const commande = Number(s.db.prepare("INSERT INTO commandes (client_id, mode, cree_le) VALUES (?, 'unique', '2026-11-01')").run(vrai).lastInsertRowid);
  const annonce = creerAnnonce(s);
  const id = creerDemande(s, annonce);
  assert.equal((await valider(s, id, '')).status, 302); // « Nouveau client » choisi par erreur
  const double = ligne(s, 'demandes', id).client_id;
  assert.notEqual(double, vrai);
  const voiture = ligne(s, 'annonces', annonce).vehicule_id;
  assert.equal((await s.post(`/vehicules/${voiture}/reaffecter`, { commande_id: String(commande) }, s.admin)).status, 302);
  assert.equal((await s.post(`/clients/${double}/supprimer`, {}, s.admin)).status, 302);
  assert.equal(ligne(s, 'clients', double), undefined);
  const d = ligne(s, 'demandes', id);
  assert.deepEqual([d.etat, d.client_id, d.commande_id], ['validee', null, null]);
  await s.fermer();
});

test('refuser : avec ou sans motif, et seulement une demande à traiter', async () => {
  const s = await demarrer();
  const annonce = creerAnnonce(s);
  const id = creerDemande(s, annonce);
  const sansMotif = creerDemande(s, annonce, { nom: 'Autre Visiteur', telephone: '066 00 00 02' });
  const r = await s.post(`/demandes/${id}/refuser`, { motif: 'Déjà vendue par téléphone' }, s.collab);
  assert.deepEqual([r.status, r.headers.get('location')], [302, '/annonces']);
  const d = ligne(s, 'demandes', id);
  assert.deepEqual([d.etat, d.motif_refus, d.traitee_le, d.traitee_par, d.client_id], ['refusee', 'Déjà vendue par téléphone', s.aujourdhui, 'collab', null]);
  assert.match(await (await s.get(`/demandes/${id}`, s.collab)).text(), /Refusée[\s\S]*Déjà vendue par téléphone/);
  assert.equal((await s.post(`/demandes/${sansMotif}/refuser`, { motif: '' }, s.collab)).status, 302);
  assert.equal(ligne(s, 'demandes', sansMotif).motif_refus, null);
  assert.match(await (await s.get(`/demandes/${sansMotif}`, s.collab)).text(), /<h1>Demande d’Autre Visiteur<\/h1>/);
  // refusée, elle ne se valide pas, même l'annonce encore en ligne
  assert.equal((await valider(s, id)).status, 409);
  assert.deepEqual(compter(s), [0, 0, 0]);
  // déjà refusée, ou validée : ni refusée à nouveau, ni validée
  const validee = creerDemande(s, annonce, { nom: 'Troisieme Visiteur', telephone: '066 00 00 03' });
  assert.equal((await valider(s, validee)).status, 302);
  for (const deja of [id, validee]) assert.equal((await s.post(`/demandes/${deja}/refuser`, { motif: 'x' }, s.collab)).status, 400, String(deja));
  assert.equal((await valider(s, id)).status, 409);
  assert.deepEqual([ligne(s, 'demandes', id).motif_refus, ligne(s, 'demandes', validee).etat], ['Déjà vendue par téléphone', 'validee']);
  for (const chemin of ['/demandes/999', '/demandes/abc']) assert.equal((await s.get(chemin, s.collab)).status, 404, chemin);
  assert.equal((await s.post('/demandes/999/refuser', {}, s.collab)).status, 404);
  await s.fermer();
});

test('Aujourd’hui et Accueil : une demande à traiter, puis plus rien une fois traitée', async () => {
  const s = await demarrer();
  const annonce = creerAnnonce(s);
  const id = creerDemande(s, annonce, { nom: '<b>Client Essai</b>' });
  const actions = actionsDuJour(s.db, s.aujourdhui);
  assert.deepEqual(actions, [{ type: 'demande_site', demandeId: id, titre: '<b>Client Essai</b> — demande pour Kia Picanto full option 2019', montant: 6500000 }]);
  const jour = await (await s.get('/aujourdhui', s.collab)).text();
  assert.match(jour, /<h2>Demandes du site à traiter \(1\)<\/h2>/);
  const carte = jour.split('<section class="carte">').find(c => c.includes('demande pour Kia Picanto'));
  assert.ok(carte.includes('&lt;b&gt;Client Essai&lt;/b&gt; — demande pour Kia Picanto full option 2019'));
  assert.ok(carte.includes('6 500 000 F'));
  assert.match(carte, new RegExp(`<a href="/demandes/${id}">Voir la demande</a>`));
  assert.doesNotMatch(carte, /Marquer comme envoyé|data-copier/);
  assert.doesNotMatch(jour, /<b>Client Essai/);
  const accueil = await (await s.get('/', s.collab)).text();
  assert.match(accueil, /<h3>Demandes du site à traiter \(1\)<\/h3>[\s\S]*&lt;b&gt;Client Essai&lt;\/b&gt; — demande pour Kia Picanto/);
  // en tête : avant les relances
  assert.equal((await import('../src/routes/aujourdhui.js')).SECTIONS[0][0], 'demande_site');

  assert.equal((await s.post(`/demandes/${id}/refuser`, {}, s.collab)).status, 302);
  const autre = creerDemande(s, annonce, { nom: 'Autre Visiteur', telephone: '066 00 00 02' });
  assert.equal(actionsDuJour(s.db, s.aujourdhui).length, 1);
  assert.equal((await valider(s, autre)).status, 302);
  assert.deepEqual(actionsDuJour(s.db, s.aujourdhui).filter(a => a.type === 'demande_site'), []);
  assert.doesNotMatch(await (await s.get('/aujourdhui', s.collab)).text(), /Demandes du site à traiter/);
  assert.doesNotMatch(await (await s.get('/', s.collab)).text(), /Demandes du site à traiter/);
  await s.fermer();
});

test('partenaires refusés sur les demandes', async () => {
  const s = await demarrer();
  const annonce = creerAnnonce(s);
  const id = creerDemande(s, annonce);
  for (const cookie of [s.ayaan, s.george]) {
    assert.equal((await s.get(`/demandes/${id}`, cookie)).status, 403);
    assert.equal((await valider(s, id, '', cookie)).status, 403);
    assert.equal((await s.post(`/demandes/${id}/refuser`, { motif: 'x' }, cookie)).status, 403);
  }
  assert.equal(ligne(s, 'demandes', id).etat, 'nouvelle');
  assert.deepEqual(compter(s), [0, 0, 0]);
  await s.fermer();
});
