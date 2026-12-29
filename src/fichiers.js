// Fichiers déposés (photos des propositions et des annonces, documents de transport) : rangés hors de public/, sous un nom tiré
// au hasard, reconnus par leurs premiers octets et jamais par leur nom. Le nom d'origine ne sert qu'à l'affichage.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Refus } from './saisie.js';

export const DEPOTS_PAR_JOUR = 200;
const MEGA = 1024 * 1024;

const TYPES = [
  { mime: 'image/jpeg', extension: 'jpg', reconnaitre: b => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: 'image/png', extension: 'png', reconnaitre: b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { mime: 'image/webp', extension: 'webp', reconnaitre: b => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP' },
  { mime: 'application/pdf', extension: 'pdf', reconnaitre: b => b.toString('latin1', 0, 5) === '%PDF-' },
];
const NOM_STOCKE = /^[0-9a-f]{32}\.(jpg|png|webp|pdf)$/;

const MESSAGES = {
  fr: {
    vide: 'Le fichier est vide.',
    inconnu: 'Ce fichier n’est ni une photo (JPEG, PNG, WebP) ni un PDF.',
    photosSeulement: 'Seules les photos (JPEG, PNG, WebP) sont acceptées ici.',
    photoLourde: 'Photo trop lourde : 6 Mo au plus.',
    pdfLourd: 'PDF trop lourd : 15 Mo au plus.',
    limite: `Limite de ${DEPOTS_PAR_JOUR} fichiers par jour atteinte. Réessayez demain.`,
  },
  en: {
    vide: 'The file is empty.',
    inconnu: 'This file is neither a photo (JPEG, PNG, WebP) nor a PDF.',
    photosSeulement: 'Only photos (JPEG, PNG, WebP) are accepted here.',
    photoLourde: 'Photo too large: 6 MB at most.',
    pdfLourd: 'PDF too large: 15 MB at most.',
    limite: `Limit of ${DEPOTS_PAR_JOUR} files per day reached. Try again tomorrow.`,
  },
};

export function typeFichier(contenu) {
  const type = TYPES.find(t => t.reconnaitre(contenu));
  return type ? { mime: type.mime, extension: type.extension } : null;
}

// Retirés d'une photo publiée : APP1 (Exif, dont la position GPS, et XMP), APP13 (IPTC) et les commentaires (COM).
const METADONNEES_JPEG = new Set([0xe1, 0xed, 0xfe]);

// Parcourt les segments d'un JPEG jusqu'à la fin de sa première image et retire ses métadonnées ; ce qui suit cette fin
// (deuxième image, vidéo d'une photo « animée ») n'est pas gardé. Un fichier qui n'est pas un JPEG bien formé est rendu
// sans changement : le même objet, à l'appelant de le refuser.
export function retirerMetadonneesJpeg(contenu) {
  if (contenu[0] !== 0xff || contenu[1] !== 0xd8) return contenu;
  const gardes = [contenu.subarray(0, 2)];
  let i = 2, image = false;
  while (contenu[i] === 0xff) {
    while (contenu[i + 1] === 0xff) i++; // octets de remplissage avant un marqueur
    const marqueur = contenu[i + 1];
    if (marqueur === 0xd9 && image) return Buffer.concat([...gardes, contenu.subarray(i, i + 2)]);
    // hors de l'image, seuls viennent des segments avec longueur (C0 à FE, sauf RST0-7, SOI et EOI)
    if (!(marqueur >= 0xc0 && marqueur <= 0xfe) || (marqueur >= 0xd0 && marqueur <= 0xd9) || i + 4 > contenu.length) return contenu;
    let fin = i + 2 + contenu.readUInt16BE(i + 2);
    if (fin < i + 4 || fin > contenu.length) return contenu;
    if (marqueur === 0xda) { // SOS : l'image suit, où FF n'est suivi que de 00 ou d'un RST
      image = true;
      while (fin < contenu.length && (contenu[fin] !== 0xff || contenu[fin + 1] === 0 || (contenu[fin + 1] & 0xf8) === 0xd0)) fin++;
    }
    if (!METADONNEES_JPEG.has(marqueur)) gardes.push(contenu.subarray(i, fin));
    i = fin;
  }
  return contenu;
}

// Dernier segment du nom (ni dossier ni lecteur), sans caractère de contrôle, 120 caractères au plus.
function nettoyerNom(nom, extension) {
  const propre = String(nom ?? '').split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 120);
  return propre || `document.${extension}`;
}

// Tout est contrôlé avant d'écrire quoi que ce soit : un fichier refusé ne laisse rien sur le disque.
export function enregistrerFichier(db, dossier, { contenu, nomOrigine, deposePar, offreId = null, pieceId = null, annonceId = null,
  aujourdhui, imagesSeulement = false, anglais = false }) {
  const textes = MESSAGES[anglais ? 'en' : 'fr'];
  if (!dossier) throw new Error('Dossier des fichiers non configuré (MT_FILES_DIR).');
  if (!contenu?.length) throw new Refus(400, textes.vide);
  const type = typeFichier(contenu);
  if (!type) throw new Refus(400, textes.inconnu);
  const pdf = type.mime === 'application/pdf';
  if (pdf && imagesSeulement) throw new Refus(400, textes.photosSeulement);
  if (contenu.length > (pdf ? 15 : 6) * MEGA) throw new Refus(400, pdf ? textes.pdfLourd : textes.photoLourde);
  // Les fichiers supprimés comptent aussi : sinon déposer puis supprimer en boucle remplirait le disque et les sauvegardes.
  const deja = db.prepare('SELECT COUNT(*) AS n FROM fichiers WHERE depose_par = ? AND depose_le = ?').get(deposePar, aujourdhui).n;
  if (deja >= DEPOTS_PAR_JOUR) throw new Refus(429, textes.limite);

  const nomStocke = `${crypto.randomBytes(16).toString('hex')}.${type.extension}`;
  const chemin = path.join(dossier, nomStocke);
  fs.mkdirSync(dossier, { recursive: true });
  fs.writeFileSync(chemin, contenu, { flag: 'wx' }); // wx : n'écrase jamais un fichier existant
  try {
    const id = db.prepare(`INSERT INTO fichiers (nom_stocke, nom_origine, type_mime, taille, offre_id, piece_id, annonce_id, depose_par, depose_le)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(nomStocke, nettoyerNom(nomOrigine, type.extension), type.mime, contenu.length,
      offreId, pieceId, annonceId, deposePar, aujourdhui).lastInsertRowid;
    return { id: Number(id) };
  } catch (erreur) {
    fs.rmSync(chemin, { force: true });
    throw erreur;
  }
}

// null si le fichier n'existe pas, a été supprimé, manque sur le disque, ou si sa ligne a été trafiquée.
export function lireFichier(db, dossier, id) {
  const ligne = db.prepare('SELECT * FROM fichiers WHERE id = ? AND supprime_le IS NULL').get(id);
  if (!dossier || !ligne || !NOM_STOCKE.test(ligne.nom_stocke)) return null;
  const chemin = path.join(dossier, ligne.nom_stocke);
  return fs.existsSync(chemin) ? { ligne, chemin } : null;
}

// Retire le fichier du disque ; la ligne reste, marquée supprimée (même si le fichier manquait déjà).
// Renvoie false si rien n'était à supprimer.
export function supprimerFichier(db, dossier, id, aujourdhui) {
  const ligne = db.prepare('SELECT nom_stocke FROM fichiers WHERE id = ? AND supprime_le IS NULL').get(id);
  if (!ligne) return false;
  db.prepare('UPDATE fichiers SET supprime_le = ? WHERE id = ?').run(aujourdhui, id);
  if (dossier && NOM_STOCKE.test(ligne.nom_stocke)) fs.rmSync(path.join(dossier, ligne.nom_stocke), { force: true });
  return true;
}
