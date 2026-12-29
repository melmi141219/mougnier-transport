import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ouvrirBase, reglage, definirReglage } from '../src/db.js';

test('ouvrirBase crée le schéma et les réglages, deux fois sans erreur', () => {
  const db = ouvrirBase(':memory:');
  assert.equal(reglage(db, 'delai_jours'), '10');
  definirReglage(db, 'delai_jours', '15');
  assert.equal(reglage(db, 'delai_jours'), '15');
  // clé étrangère : pas de mouvement pour un client inexistant
  assert.throws(() => db.prepare(
    "INSERT INTO mouvements (client_id,sens,montant,date,mode,saisi_par,saisi_le) VALUES (999,'entree',1,'2026-01-01','especes','x','x')"
  ).run());
});

test('base d’avant le prix d’achat d’abord : colonnes ajoutées et prix d’achat repris une seule fois', () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-prix-achat-'));
  const fichier = path.join(dossier, 'ancienne.db');
  let db = ouvrirBase(fichier);
  db.exec('ALTER TABLE vehicules DROP COLUMN a_la_commande; ALTER TABLE vehicules DROP COLUMN verrou_achat;'); // l'ancien schéma
  const voiture = db.prepare(`INSERT INTO vehicules (type, marque, modele, achat, transport, forfait, verrou_hors_douane, verrou_douane)
    VALUES ('vente', 'Kia', ?, ?, ?, ?, ?, ?)`);
  voiture.run('Calculée', 3400000, 700000, null, 4142000, 2090000); // verrouillée à 3 100 000 + 700 000, achat passé ensuite à 3 400 000
  voiture.run('Achat au-dessus du verrou', 5000000, 800000, null, 4000000, 2000000);
  voiture.run('Forfait', 3000000, null, 4000000, 4000000, 0); // un forfait ne retombe jamais sur l'achat
  voiture.run('Sans contrat', 2000000, 800000, null, null, null);
  db.close();

  const lire = () => db.prepare('SELECT modele, a_la_commande, verrou_achat FROM vehicules ORDER BY id').all().map(v => ({ ...v }));
  db = ouvrirBase(fichier);
  const attendu = [
    { modele: 'Calculée', a_la_commande: null, verrou_achat: 3400000 },
    { modele: 'Achat au-dessus du verrou', a_la_commande: null, verrou_achat: 4000000 },
    { modele: 'Forfait', a_la_commande: null, verrou_achat: null },
    { modele: 'Sans contrat', a_la_commande: null, verrou_achat: null }];
  assert.deepEqual(lire(), attendu);
  db.prepare("UPDATE vehicules SET achat = 3700000 WHERE modele = 'Calculée'").run();
  db.close();

  db = ouvrirBase(fichier); // seconde ouverture : la reprise ne se refait pas
  assert.deepEqual(lire(), attendu);
  db.close();
  fs.rmSync(dossier, { recursive: true, force: true });
});

test('base d’avant le catalogue public : annonces, demandes et fichiers.annonce_id ajoutés une seule fois', () => {
  const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-annonces-'));
  const fichier = path.join(dossier, 'ancienne.db');
  let db = ouvrirBase(fichier);
  db.exec('DROP TABLE demandes; DROP TABLE annonces; ALTER TABLE fichiers DROP COLUMN annonce_id;'); // l'ancien schéma
  db.prepare("INSERT INTO utilisateurs (identifiant, nom, role, mot_de_passe) VALUES ('eric', 'Eric', 'admin', 'x')").run();
  db.prepare(`INSERT INTO fichiers (nom_stocke, nom_origine, type_mime, taille, depose_par, depose_le)
    VALUES ('a.jpg', 'a.jpg', 'image/jpeg', 1, 1, '2026-11-10')`).run();
  db.close();

  const version = db => db.prepare('PRAGMA schema_version').get().schema_version;
  db = ouvrirBase(fichier);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('annonces', 'demandes') ORDER BY name").all().map(t => t.name),
    ['annonces', 'demandes']);
  assert.equal(db.prepare('SELECT annonce_id FROM fichiers').get().annonce_id, null); // le fichier d'avant est gardé
  assert.throws(() => db.prepare('UPDATE fichiers SET annonce_id = 999').run(), /FOREIGN KEY/);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  const avant = version(db);
  db.close();

  db = ouvrirBase(fichier); // seconde ouverture : rien ne change
  assert.equal(version(db), avant);
  db.close();
  fs.rmSync(dossier, { recursive: true, force: true });
});

test('annonces et demandes : prix nul, avance au-dessus du prix et état inconnu refusés', () => {
  const db = ouvrirBase(':memory:');
  db.prepare("INSERT INTO annonces (marque, modele, prix, cree_le, par) VALUES ('Kia', 'Picanto', 3500000, '2026-11-10', 'eric')").run();
  assert.equal(db.prepare('SELECT etat FROM annonces').get().etat, 'brouillon');
  const annonce = (prix, aLaCommande, etat = 'en_ligne') => db.prepare(`INSERT INTO annonces (marque, modele, prix, a_la_commande, etat, cree_le, par)
    VALUES ('Kia', 'Picanto', ?, ?, ?, '2026-11-10', 'eric')`).run(prix, aLaCommande, etat);
  annonce(3500000, 3500000); // avance égale au prix : acceptée
  for (const [prix, aLaCommande, etat] of [[0, null], [-1, null], [3500000, 3500001], [3500000, 0], [3500000, null, 'perdue']])
    assert.throws(() => annonce(prix, aLaCommande, etat), /CHECK/, `${prix} ${aLaCommande} ${etat}`);

  db.prepare("INSERT INTO demandes (annonce_id, nom, telephone, recue_le) VALUES (1, 'Client Essai', '066123456', '2026-11-10')").run();
  assert.equal(db.prepare('SELECT etat FROM demandes').get().etat, 'nouvelle');
  assert.throws(() => db.prepare("INSERT INTO demandes (annonce_id, nom, telephone, etat, recue_le) VALUES (1, 'X', '066123456', 'perdue', '2026-11-10')").run(), /CHECK/);
  assert.throws(() => db.prepare("INSERT INTO demandes (annonce_id, nom, telephone, recue_le) VALUES (999, 'X', '066123456', '2026-11-10')").run(), /FOREIGN KEY/);
  db.close();
});
