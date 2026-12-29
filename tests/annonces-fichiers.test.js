import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { demarrer } from './aide.js';
import { retirerMetadonneesJpeg } from '../src/fichiers.js';
import { lireDepot, deposer } from '../src/routes/fichiers.js';

// Un segment JPEG : FF, marqueur, longueur sur 2 octets (elle se compte elle-même), contenu.
const segment = (marqueur, contenu) => {
  const corps = Buffer.from(contenu, 'latin1');
  return Buffer.concat([Buffer.from([0xff, marqueur, (corps.length + 2) >> 8, (corps.length + 2) & 0xff]), corps]);
};
const SOI = Buffer.from([0xff, 0xd8]);
const APP0 = segment(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0');
const EXIF = segment(0xe1, `Exif\0\0MM\0*GPSLatitude 1.23 N GPSLongitude 4.56 E${'x'.repeat(300)}`);
const XMP = segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>GPS</x:xmpmeta>');
const IPTC = segment(0xed, 'Photoshop 3.0\x008BIM GPS');
const COM = segment(0xfe, 'GPS du telephone');
const DQT = segment(0xdb, '\0' + 'q'.repeat(64));
// Dans l'image, FF n'est suivi que de 00 ou d'un RST (D0 à D7) : ces octets-là sont recopiés tels quels.
const SCAN = Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0xff, 0x00, 0xfe, 0, 4, 0x34, 0xff, 0xd0, 0x56]);
const EOI = Buffer.from([0xff, 0xd9]);
const IMAGE = Buffer.concat([SCAN, EOI]);
const JPEG_EXIF = Buffer.concat([SOI, APP0, EXIF, XMP, Buffer.from([0xff]), IPTC, COM, DQT, IMAGE]); // un octet de remplissage avant IPTC

test('retirerMetadonneesJpeg retire l’Exif et garde l’image', () => {
  const propre = retirerMetadonneesJpeg(JPEG_EXIF);
  assert.ok(propre.equals(Buffer.concat([SOI, APP0, DQT, IMAGE])));
  for (const trace of ['Exif', 'GPS', 'xmpmeta', 'Photoshop']) assert.ok(!propre.includes(trace), trace);
  const sansMetadonnees = Buffer.concat([SOI, APP0, DQT, IMAGE]);
  assert.ok(retirerMetadonneesJpeg(sansMetadonnees).equals(sansMetadonnees));
});

test('retirerMetadonneesJpeg : rien ne reste entre deux passes de l’image, ni après sa fin', () => {
  const DHT = segment(0xc4, '\0\xff\xd9' + 'h'.repeat(17)); // FF D9 dans une table n'est pas la fin de l'image
  const progressif = Buffer.concat([SOI, APP0, EXIF, DQT, SCAN, DHT, EXIF, COM, SCAN, EOI]);
  assert.ok(retirerMetadonneesJpeg(progressif).equals(Buffer.concat([SOI, APP0, DQT, SCAN, DHT, SCAN, EOI])));
  // photo « animée » ou double : une deuxième image, avec sa propre position GPS, suit la première
  assert.ok(retirerMetadonneesJpeg(Buffer.concat([JPEG_EXIF, JPEG_EXIF])).equals(Buffer.concat([SOI, APP0, DQT, IMAGE])));
});

test('retirerMetadonneesJpeg laisse passer un fichier qui n’est pas un JPEG', () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('GPS'), Buffer.alloc(50)]);
  const tronque = Buffer.concat([SOI, APP0, EXIF.subarray(0, 40)]); // longueur annoncée au-delà de la fin
  const sansImage = Buffer.concat([SOI, APP0, EXIF]); // jamais de SOS
  const marqueurSansLongueur = Buffer.concat([SOI, Buffer.from([0xff, 0xd9]), EXIF, IMAGE]); // EOI avant l'image
  for (const contenu of [PNG, tronque, sansImage, marqueurSansLongueur, Buffer.alloc(0), Buffer.from([0xff, 0xd8])])
    assert.ok(retirerMetadonneesJpeg(contenu).equals(contenu));
});

test('deposer rattache le fichier à l’annonce et le nettoie avant de l’écrire', async () => {
  const s = await demarrer({
    routesEnPlus: (app, contexte) => app.post('/essai-annonce', lireDepot, (req, res) =>
      res.json(deposer(req, contexte, { annonceId: 1, nettoyer: retirerMetadonneesJpeg, imagesSeulement: true }))),
  });
  s.db.prepare("INSERT INTO annonces (marque, modele, prix, cree_le, par) VALUES ('Kia', 'Picanto', 3500000, '2026-11-10', 'eric')").run();
  const r = await s.deposer('/essai-annonce', JPEG_EXIF, 'IMG_0001.jpg', s.admin, 'image/jpeg');
  assert.equal(r.status, 200);
  const ligne = s.db.prepare('SELECT * FROM fichiers WHERE id = ?').get((await r.json()).id);
  assert.equal(ligne.annonce_id, 1);
  assert.equal(ligne.offre_id, null);
  const surDisque = fs.readFileSync(path.join(s.dossierFichiers, ligne.nom_stocke));
  assert.ok(surDisque.equals(Buffer.concat([SOI, APP0, DQT, IMAGE])));
  assert.equal(ligne.taille, surDisque.length);
  await s.fermer();
});

test('un compte qui a créé une annonce ou traité une demande ne se supprime pas', async () => {
  const s = await demarrer();
  s.db.prepare("INSERT INTO annonces (marque, modele, prix, cree_le, par) VALUES ('Kia', 'Picanto', 3500000, '2026-11-10', 'collab')").run();
  assert.equal((await s.post(`/utilisateurs/${s.collabId}/supprimer`, {}, s.admin)).status, 409);
  // n'importe quel compte : seule compte la trace laissée dans demandes.traitee_par
  s.db.prepare(`INSERT INTO demandes (annonce_id, nom, telephone, etat, recue_le, traitee_le, traitee_par)
    VALUES (1, 'Client Essai', '066123456', 'refusee', '2026-11-10', '2026-11-10', 'george')`).run();
  assert.equal((await s.post(`/utilisateurs/${s.georgeId}/supprimer`, {}, s.admin)).status, 409);
  await s.fermer();
});
