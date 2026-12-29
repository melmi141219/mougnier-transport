import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { demarrer } from './aide.js';
import { PHOTOS_ANNONCE_MAX } from '../src/routes/annonces.js';

// Une photo de téléphone : JPEG avec un segment Exif qui porte une position GPS, puis l'image.
const segment = (marqueur, contenu) => {
  const corps = Buffer.from(contenu, 'latin1');
  return Buffer.concat([Buffer.from([0xff, marqueur, (corps.length + 2) >> 8, (corps.length + 2) & 0xff]), corps]);
};
const JPEG_EXIF = Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'),
  segment(0xe1, 'Exif\0\0MM\0*GPSLatitude 1.23 N GPSLongitude 4.56 E'),
  Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9])]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50)]);

const ANNONCE = {
  marque: 'Kia', modele: 'Picanto', version: 'full option', annee: '2019', kilometrage: '85 000', couleur: 'Rouge',
  energie_boite: 'Essence, automatique', description: 'Très propre.', prix: '4 500 000', a_la_commande: '1 500 000',
};
const creer = async (s, champs = {}) => Number((await s.post('/annonces', { ...ANNONCE, ...champs }, s.collab)).headers.get('location').split('/').pop());
const annonce = (s, id) => s.db.prepare('SELECT * FROM annonces WHERE id = ?').get(id);
const changer = (s, id, etat) => s.post(`/annonces/${id}/etat`, { etat }, s.collab);
const photo = (s, id, contenu = JPEG_EXIF, type = 'image/jpeg') => s.deposer(`/annonces/${id}/photos`, contenu, 'IMG_0001.jpg', s.collab, type);
const nombre = (s, sql, ...p) => s.db.prepare(sql).get(...p).n;
const option = id => new RegExp(`<option value="${id}" `);

test('créer une annonce : brouillon, puis fiche', async () => {
  const s = await demarrer({ donnees: true });
  const r = await s.post('/annonces', ANNONCE, s.collab);
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /^\/annonces\/\d+$/);
  const id = Number(r.headers.get('location').split('/').pop());
  const { etat, par, prix, a_la_commande, kilometrage, cree_le, vehicule_id } = annonce(s, id);
  assert.deepEqual({ etat, par, prix, a_la_commande, kilometrage, cree_le, vehicule_id },
    { etat: 'brouillon', par: 'collab', prix: 4500000, a_la_commande: 1500000, kilometrage: 85000, cree_le: '2026-11-10', vehicule_id: null });
  const fiche = await s.get(r.headers.get('location'), s.collab);
  assert.equal(fiche.status, 200);
  const texte = await fiche.text();
  assert.match(texte, /<h1>Kia Picanto full option 2019<\/h1>/);
  assert.match(texte, /Brouillon/);
  assert.match(texte, /<textarea name="description" rows="4" maxlength="1000">Très propre\.<\/textarea>/); // texte public : relu en entier
  const liste = await (await s.get('/annonces', s.admin)).text();
  assert.match(liste, /<h2>Demandes à traiter<\/h2>/);
  assert.match(liste, new RegExp(`<a href="/annonces/${id}">Kia Picanto full option 2019</a>`));
  assert.match(liste, /href="\/a-vendre"/);
  assert.match(liste, /<a href="\/catalogue">Gamme<\/a><\/li><li><a href="\/annonces" aria-current="page">À vendre<\/a>/);
  await s.fermer();
});

test('refus de saisie : rien n’est écrit', async () => {
  const s = await demarrer({ donnees: true });
  const vente = s.db.prepare("SELECT id FROM vehicules WHERE type = 'vente' LIMIT 1").get().id;
  for (const [champs, message] of [
    [{ marque: '' }, /La marque et le modèle sont obligatoires\./],
    [{ prix: '0' }, /Prix de vente : montant illisible/],
    [{ prix: '' }, /Prix de vente : montant illisible/],
    [{ a_la_commande: '4 500 001' }, /ne peut pas dépasser le prix de vente/],
    [{ vehicule_id: String(vente) }, /Cette voiture ne peut pas être liée/],
    [{ vehicule_id: '99999' }, /Cette voiture ne peut pas être liée/],
  ]) {
    const r = await s.post('/annonces', { ...ANNONCE, ...champs }, s.collab);
    assert.equal(r.status, 400, JSON.stringify(champs));
    assert.match(await r.text(), message);
  }
  assert.equal(nombre(s, 'SELECT COUNT(*) n FROM annonces'), 0);
  const id = await creer(s);
  assert.equal((await s.post(`/annonces/${id}`, { ...ANNONCE, prix: '0' }, s.collab)).status, 400);
  assert.equal(annonce(s, id).prix, 4500000);
  assert.equal((await s.post('/annonces/999/etat', { etat: 'en_ligne' }, s.collab)).status, 404);
  await s.fermer();
});

test('photos : JPEG seulement, nettoyées, 12 au plus', async () => {
  const s = await demarrer();
  const id = await creer(s);
  const r = await photo(s, id);
  assert.deepEqual([r.status, r.headers.get('location')], [302, `/annonces/${id}`]);
  const premiere = s.db.prepare('SELECT * FROM fichiers WHERE annonce_id = ?').get(id);
  const surDisque = fs.readFileSync(path.join(s.dossierFichiers, premiere.nom_stocke));
  assert.equal(premiere.type_mime, 'image/jpeg');
  for (const trace of ['Exif', 'GPS']) assert.ok(!surDisque.includes(trace), trace);
  for (const [contenu, type] of [[PNG, 'image/png'], [Buffer.from('%PDF-1.7\n%%EOF\n'), 'application/pdf']]) {
    const refus = await photo(s, id, contenu, type);
    assert.equal(refus.status, 400, type);
    assert.match(await refus.text(), /Seules les photos JPEG sont acceptées ici\./);
  }
  // une photo dont on ne sait pas lire les segments garderait sa position GPS : refusée, jamais publiée telle quelle
  const abimee = await photo(s, id, Buffer.concat([JPEG_EXIF.subarray(0, 20), Buffer.from([0]), JPEG_EXIF.subarray(20)]));
  assert.equal(abimee.status, 400);
  assert.match(await abimee.text(), /Cette photo est abîmée/);
  assert.equal(nombre(s, 'SELECT COUNT(*) n FROM fichiers WHERE annonce_id = ?', id), 1);
  for (let i = 2; i <= PHOTOS_ANNONCE_MAX; i++) assert.equal((await photo(s, id)).status, 302);
  const treizieme = await photo(s, id);
  assert.equal(treizieme.status, 400);
  assert.match(await treizieme.text(), /12 photos au plus/);
  assert.equal(nombre(s, 'SELECT COUNT(*) n FROM fichiers WHERE annonce_id = ? AND supprime_le IS NULL', id), 12);
  const pleine = await (await s.get(`/annonces/${id}`, s.collab)).text();
  assert.match(pleine, /Photos \(12 \/ 12\)/);
  assert.doesNotMatch(pleine, /data-depot/);
  // retirer une photo : le fichier quitte le disque ; une photo d'une autre annonce ne se retire pas d'ici
  const autre = await creer(s);
  await photo(s, autre);
  const sienne = s.db.prepare('SELECT id FROM fichiers WHERE annonce_id = ?').get(autre).id;
  assert.equal((await s.post(`/annonces/${id}/photos/${sienne}/supprimer`, {}, s.collab)).status, 404);
  assert.equal((await s.post(`/annonces/${id}/photos/${premiere.id}/supprimer`, {}, s.collab)).status, 302);
  assert.ok(s.db.prepare('SELECT supprime_le FROM fichiers WHERE id = ?').get(premiere.id).supprime_le);
  assert.ok(!fs.existsSync(path.join(s.dossierFichiers, premiere.nom_stocke)));
  assert.match(await (await s.get(`/annonces/${id}`, s.collab)).text(), /Photos \(11 \/ 12\)[\s\S]*data-depot="\/annonces\/\d+\/photos"/);
  await s.fermer();
});

test('publier exige une photo, transitions permises seulement', async () => {
  const s = await demarrer();
  const id = await creer(s);
  const sansPhoto = await changer(s, id, 'en_ligne');
  assert.equal(sansPhoto.status, 400);
  assert.match(await sansPhoto.text(), /au moins une photo/);
  assert.equal(annonce(s, id).etat, 'brouillon');
  await photo(s, id);
  const suite = [['en_ligne', 302], ['brouillon', 400], ['reservee', 400], ['n_importe', 400], ['retiree', 302], ['vendue', 400],
    ['en_ligne', 302], ['vendue', 302], ['en_ligne', 400], ['retiree', 400]];
  for (const [vers, statut] of suite) assert.equal((await changer(s, id, vers)).status, statut, vers);
  assert.equal(annonce(s, id).etat, 'vendue');
  // « réservée » ne s'atteint qu'en validant une demande ; de là, retour en ligne ou vente
  for (const [vers, statut, apres] of [['retiree', 400, 'reservee'], ['en_ligne', 302, 'en_ligne'], ['vendue', 302, 'vendue']]) {
    s.db.prepare("UPDATE annonces SET etat = 'reservee' WHERE id = ?").run(id);
    assert.equal((await changer(s, id, vers)).status, statut, vers);
    assert.equal(annonce(s, id).etat, apres, vers);
  }
  await s.fermer();
});

test('message pour le groupe et lien vers la page publique, seulement quand elle est visible', async () => {
  const s = await demarrer();
  const id = await creer(s);
  for (const etat of ['brouillon', 'retiree', 'vendue']) {
    s.db.prepare('UPDATE annonces SET etat = ? WHERE id = ?').run(etat, id);
    assert.doesNotMatch(await (await s.get(`/annonces/${id}`, s.collab)).text(), /data-copier|href="\/a-vendre\/\d/, etat);
  }
  s.db.prepare("UPDATE annonces SET etat = 'en_ligne' WHERE id = ?").run(id);
  const fiche = await (await s.get(`/annonces/${id}`, s.collab)).text();
  assert.ok(fiche.includes(`data-copier="Kia Picanto full option 2019 — 4 500 000 F rendu à Libreville, dédouané, tous frais compris.`
    + ` Photos et commande : https://transport.mougniertech.com/a-vendre/${id}. MOUGNIER TRANSPORT, +241 77 22 99 98."`), fiche);
  assert.match(fiche, new RegExp(`href="/a-vendre/${id}"`));
  await s.fermer();
});

test('voitures proposées au lien : à moi, sans client, ni remise ni déjà en vente', async () => {
  const s = await demarrer({ donnees: true });
  const voiture = sql => s.db.prepare(sql).get().id;
  const libre = voiture("SELECT id FROM vehicules WHERE type = 'perso' AND version = 'full option'");
  const enVente = voiture("SELECT id FROM vehicules WHERE type = 'perso' AND version = 'simple'");
  const remise = voiture("SELECT id FROM vehicules WHERE type = 'perso' AND modele = 'Pride'");
  const vente = voiture("SELECT id FROM vehicules WHERE type = 'vente' LIMIT 1");
  s.db.prepare("UPDATE vehicules SET statut = 'remise' WHERE id = ?").run(remise);
  const liee = await creer(s, { vehicule_id: String(enVente) });
  assert.equal(annonce(s, liee).vehicule_id, enVente);
  s.db.prepare("UPDATE annonces SET etat = 'en_ligne' WHERE id = ?").run(liee);
  const formulaire = await (await s.get('/annonces', s.collab)).text();
  assert.match(formulaire, option(libre));
  for (const exclue of [enVente, remise, vente]) assert.doesNotMatch(formulaire, option(exclue), String(exclue));
  assert.equal((await s.post('/annonces', { ...ANNONCE, vehicule_id: String(enVente) }, s.collab)).status, 400);
  // son annonce garde la voiture, et peut la changer pour une voiture libre
  assert.match(await (await s.get(`/annonces/${liee}`, s.collab)).text(), new RegExp(`<option value="${enVente}" selected>`));
  assert.equal((await s.post(`/annonces/${liee}`, { ...ANNONCE, prix: '4 800 000', vehicule_id: String(enVente) }, s.collab)).status, 302);
  assert.deepEqual([annonce(s, liee).prix, annonce(s, liee).vehicule_id], [4800000, enVente]);
  // retirée, l'annonce libère sa voiture
  s.db.prepare("UPDATE annonces SET etat = 'retiree' WHERE id = ?").run(liee);
  assert.match(await (await s.get('/annonces', s.collab)).text(), option(enVente));
  // réservée : la voiture, déjà vendue au client, garde son forfait et reste liée
  s.db.prepare("UPDATE vehicules SET forfait = 4800000 WHERE id = ?").run(vente);
  s.db.prepare("UPDATE annonces SET etat = 'reservee', vehicule_id = ? WHERE id = ?").run(vente, liee);
  assert.equal((await s.post(`/annonces/${liee}`, { ...ANNONCE, prix: '5 000 000', vehicule_id: '' }, s.collab)).status, 302);
  assert.deepEqual([annonce(s, liee).prix, annonce(s, liee).vehicule_id], [5000000, vente]);
  assert.equal(s.db.prepare('SELECT forfait FROM vehicules WHERE id = ?').get(vente).forfait, 4800000);
  await s.fermer();
});

test('les demandes à traiter s’affichent, échappées, avec un lien vers chacune', async () => {
  const s = await demarrer();
  const id = await creer(s);
  const demande = Number(s.db.prepare(`INSERT INTO demandes (annonce_id, nom, telephone, message, recue_le)
    VALUES (?, '<b>Client Essai</b>', '066123456', 'Bonjour', '2026-11-10')`).run(id).lastInsertRowid);
  s.db.prepare(`INSERT INTO demandes (annonce_id, nom, telephone, etat, recue_le) VALUES (?, 'Client Refuse', '066000000', 'refusee', '2026-11-09')`).run(id);
  const liste = await (await s.get('/annonces', s.collab)).text();
  assert.match(liste, /<h2>Demandes à traiter<\/h2>[\s\S]*&lt;b&gt;Client Essai&lt;\/b&gt;[\s\S]*066123456[\s\S]*Kia Picanto[\s\S]*10\/11\/2026/);
  assert.match(liste, new RegExp(`href="/demandes/${demande}"`));
  assert.doesNotMatch(liste, /<b>Client Essai/);
  assert.doesNotMatch(liste, /Client Refuse/);
  const fiche = await (await s.get(`/annonces/${id}`, s.collab)).text();
  assert.match(fiche, /&lt;b&gt;Client Essai&lt;\/b&gt;[\s\S]*À traiter/);
  assert.match(fiche, /Client Refuse[\s\S]*Refusée/);
  await s.fermer();
});

test('partenaires refusés, et aucun style en ligne', async () => {
  const s = await demarrer();
  for (const cookie of [s.ayaan, s.george]) {
    assert.equal((await s.get('/annonces', cookie)).status, 403);
    assert.equal((await s.post('/annonces', ANNONCE, cookie)).status, 403);
  }
  assert.equal(nombre(s, 'SELECT COUNT(*) n FROM annonces'), 0);
  const id = await creer(s);
  await photo(s, id);
  for (const chemin of ['/annonces', `/annonces/${id}`]) {
    const r = await s.get(chemin, s.admin);
    assert.equal(r.status, 200, chemin);
    assert.doesNotMatch(await r.text(), /style="/, chemin);
  }
  await s.fermer();
});

test('vendue : une voiture à moi sans client ne se vend pas d’ici, et une annonce vendue garde sa voiture', async () => {
  const s = await demarrer({ donnees: true });
  const libre = s.db.prepare("SELECT id FROM vehicules WHERE type = 'perso' AND version = 'full option'").get().id;
  const id = await creer(s, { vehicule_id: String(libre) });
  await photo(s, id);
  assert.equal((await changer(s, id, 'en_ligne')).status, 302);
  const refus = await changer(s, id, 'vendue');
  assert.equal(refus.status, 400);
  assert.match(await refus.text(), /validez une demande/);
  assert.equal(annonce(s, id).etat, 'en_ligne');
  // vendue par un autre chemin (script), la voiture n'est plus proposée à une nouvelle annonce
  s.db.prepare("UPDATE annonces SET etat = 'vendue' WHERE id = ?").run(id);
  assert.doesNotMatch(await (await s.get('/annonces', s.collab)).text(), option(libre));
  // la voiture a son client : l'annonce peut passer vendue
  s.db.prepare("UPDATE annonces SET etat = 'en_ligne' WHERE id = ?").run(id);
  s.db.prepare("UPDATE vehicules SET type = 'vente', client_id = (SELECT id FROM clients LIMIT 1) WHERE id = ?").run(libre);
  assert.equal((await changer(s, id, 'vendue')).status, 302);
  await s.fermer();
});

test('remettre en ligne : refusé si une autre annonce a pris la voiture, qui reste liée', async () => {
  const s = await demarrer({ donnees: true });
  const x = s.db.prepare("SELECT id FROM vehicules WHERE type = 'perso' AND version = 'full option'").get().id;
  const a = await creer(s, { vehicule_id: String(x) });
  await photo(s, a);
  assert.equal((await changer(s, a, 'en_ligne')).status, 302);
  assert.equal((await changer(s, a, 'retiree')).status, 302);
  const b = await creer(s, { vehicule_id: String(x) });
  assert.equal(annonce(s, b).vehicule_id, x);
  await photo(s, b);
  assert.equal((await changer(s, b, 'en_ligne')).status, 302);
  const refus = await changer(s, a, 'en_ligne');
  assert.equal(refus.status, 400);
  assert.match(await refus.text(), /déjà sur une autre annonce ou n’est plus libre/);
  assert.equal(annonce(s, a).etat, 'retiree');
  // la fiche de A montre toujours sa voiture, et l'enregistrer ne la détache pas
  assert.match(await (await s.get(`/annonces/${a}`, s.collab)).text(), new RegExp(`<option value="${x}" selected>`));
  assert.equal((await s.post(`/annonces/${a}`, { ...ANNONCE, prix: '4 700 000', vehicule_id: String(x) }, s.collab)).status, 302);
  assert.deepEqual([annonce(s, a).prix, annonce(s, a).vehicule_id], [4700000, x]);
  await s.fermer();
});

test('réservée : pas de remise en ligne tant que la vente au client vit ; annulée, la voiture reste liée', async () => {
  const s = await demarrer({ donnees: true });
  const vente = s.db.prepare("SELECT id FROM vehicules WHERE type = 'vente' AND client_id IS NOT NULL LIMIT 1").get().id;
  const id = await creer(s);
  s.db.prepare("UPDATE annonces SET etat = 'reservee', vehicule_id = ? WHERE id = ?").run(vente, id);
  const refus = await changer(s, id, 'en_ligne');
  assert.equal(refus.status, 400);
  assert.match(await refus.text(), /Annuler cette voiture/);
  assert.equal(annonce(s, id).etat, 'reservee');
  s.db.prepare('UPDATE vehicules SET annulee = 1 WHERE id = ?').run(vente);
  assert.equal((await changer(s, id, 'en_ligne')).status, 302);
  assert.match(await (await s.get(`/annonces/${id}`, s.collab)).text(), new RegExp(`<option value="${vente}" selected>`));
  assert.equal((await s.post(`/annonces/${id}`, { ...ANNONCE, prix: '4 900 000', vehicule_id: String(vente) }, s.collab)).status, 302);
  assert.deepEqual([annonce(s, id).prix, annonce(s, id).vehicule_id], [4900000, vente]);
  await s.fermer();
});

test('les gestes qu’on ne défait pas demandent confirmation', async () => {
  const s = await demarrer();
  const id = await creer(s);
  await photo(s, id);
  assert.equal((await changer(s, id, 'en_ligne')).status, 302);
  const fiche = async () => (await s.get(`/annonces/${id}`, s.collab)).text();
  const formulaire = (page, morceau) => page.split('<form ').find(f => f.includes(morceau)) ?? '';
  const enLigne = await fiche();
  assert.match(formulaire(enLigne, 'value="vendue"'),
    /data-confirmer="Marquer cette voiture vendue \? Elle disparaît de la page publique et ne pourra plus être remise en ligne\."/);
  assert.doesNotMatch(formulaire(enLigne, 'value="retiree"'), /data-confirmer/); // se défait : retour en ligne
  assert.match(formulaire(enLigne, '/supprimer"'), /data-confirmer="Retirer cette photo \?"/);
  // réservée : « Remettre en ligne » n'est plus le bouton principal, et il demande confirmation
  s.db.prepare("UPDATE annonces SET etat = 'reservee' WHERE id = ?").run(id);
  const remettre = formulaire(await fiche(), 'value="en_ligne"');
  assert.match(remettre, /data-confirmer="Remettre en ligne \?/);
  assert.match(remettre, /<button class="bouton secondaire">Remettre en ligne<\/button>/);
  // retirée : remettre en ligne reste le geste principal, sans question
  s.db.prepare("UPDATE annonces SET etat = 'retiree' WHERE id = ?").run(id);
  const retiree = formulaire(await fiche(), 'value="en_ligne"');
  assert.match(retiree, /<button class="bouton">Remettre en ligne<\/button>/);
  assert.doesNotMatch(retiree, /data-confirmer/);
  await s.fermer();
});
