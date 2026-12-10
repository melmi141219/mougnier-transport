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
