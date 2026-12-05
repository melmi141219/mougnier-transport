// Mots de passe (scrypt), sessions et contrôles d'accès.
import crypto from 'node:crypto';

const DUREE_SESSION_JOURS = 7; // sans la porte Cloudflare, un téléphone perdu ne reste pas connecté un mois
// Les partenaires en Corée : ils n'atteignent que leur espace, en anglais (voir cloisonnerPartenaires).
export const ROLES_PARTENAIRES = ['fournisseur', 'transporteur'];
const ROLES = ['admin', 'collaborateur', ...ROLES_PARTENAIRES];
export const estPartenaire = utilisateur => ROLES_PARTENAIRES.includes(utilisateur?.role);

export function hacherMotDePasse(motDePasse) {
  const sel = crypto.randomBytes(16);
  return `scrypt$${sel.toString('hex')}$${crypto.scryptSync(String(motDePasse), sel, 64).toString('hex')}`;
}

// Versions asynchrones, pour les routes qu'un visiteur peut appeler en boucle :
// pendant le calcul (environ 20 ms), le serveur continue de répondre aux autres.
const scrypt = (motDePasse, sel, longueur) => new Promise((resolve, reject) =>
  crypto.scrypt(String(motDePasse), sel, longueur, (erreur, cle) => (erreur ? reject(erreur) : resolve(cle))));

export async function hacherMotDePasseAsync(motDePasse) {
  const sel = crypto.randomBytes(16);
  return `scrypt$${sel.toString('hex')}$${(await scrypt(motDePasse, sel, 64)).toString('hex')}`;
}

export async function verifierMotDePasse(motDePasse, stocke) {
  const [algo, sel, hache] = String(stocke).split('$');
  if (algo !== 'scrypt' || !sel || !hache) return false;
  const attendu = Buffer.from(hache, 'hex');
  return crypto.timingSafeEqual(await scrypt(motDePasse, Buffer.from(sel, 'hex'), attendu.length), attendu);
}

export function validerMotDePasse(motDePasse, anglais = false) {
  if (typeof motDePasse !== 'string' || motDePasse.length < 10)
    throw new Error(anglais ? 'The password must be at least 10 characters long.' : 'Le mot de passe doit faire au moins 10 caractères.');
}

export function creerUtilisateur(db, { identifiant, nom, role, motDePasse }) {
  validerMotDePasse(motDePasse);
  const id = String(identifiant ?? '').trim().toLowerCase();
  if (!id || !String(nom ?? '').trim()) throw new Error('Identifiant et nom sont obligatoires.');
  if (!ROLES.includes(role)) throw new Error('Rôle inconnu.');
  if (db.prepare('SELECT 1 FROM utilisateurs WHERE identifiant = ?').get(id)) throw new Error('Cet identifiant existe déjà.');
  return Number(db.prepare('INSERT INTO utilisateurs (identifiant, nom, role, mot_de_passe) VALUES (?, ?, ?, ?)')
    .run(id, String(nom).trim(), role, hacherMotDePasse(motDePasse)).lastInsertRowid);
}

// La base ne garde que l'empreinte du jeton : une sauvegarde volée ne donne pas de session.
const empreinte = jeton => crypto.createHash('sha256').update(String(jeton)).digest('hex');

export function ouvrirSession(db, utilisateurId) {
  const jeton = crypto.randomBytes(32).toString('hex');
  const expire = new Date(Date.now() + DUREE_SESSION_JOURS * 86400000).toISOString();
  db.prepare('INSERT INTO sessions (jeton, utilisateur_id, expire_le) VALUES (?, ?, ?)').run(empreinte(jeton), utilisateurId, expire);
  // les 20 plus récentes seulement : des connexions en boucle ne remplissent pas la base
  db.prepare(`DELETE FROM sessions WHERE utilisateur_id = ? AND rowid NOT IN
    (SELECT rowid FROM sessions WHERE utilisateur_id = ? ORDER BY expire_le DESC, rowid DESC LIMIT 20)`).run(utilisateurId, utilisateurId);
  return jeton;
}

// Au démarrage : une session ouverte quand elles duraient plus longtemps est ramenée à la durée actuelle.
export function plafonnerSessions(db) {
  const limite = new Date(Date.now() + DUREE_SESSION_JOURS * 86400000).toISOString();
  db.prepare('UPDATE sessions SET expire_le = ? WHERE expire_le > ?').run(limite, limite);
}

export function fermerSession(db, jeton) {
  if (jeton) db.prepare('DELETE FROM sessions WHERE jeton = ?').run(empreinte(jeton));
}

// Après un changement de mot de passe : seule la session de l'appareil en cours reste ouverte.
export function fermerAutresSessions(db, req) {
  db.prepare('DELETE FROM sessions WHERE utilisateur_id = ? AND jeton <> ?')
    .run(req.utilisateur.id, empreinte(lireCookie(req, 'mt_session')));
}

export function lireCookie(req, nom) {
  for (const morceau of String(req.headers.cookie ?? '').split(';')) {
    const [cle, ...valeur] = morceau.trim().split('=');
    if (cle === nom) return valeur.join('=');
  }
  return null;
}

export function cookieSession(jeton, securise) {
  return `mt_session=${jeton}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${jeton ? DUREE_SESSION_JOURS * 86400 : 0}${securise ? '; Secure' : ''}`;
}

// Sécurisé par défaut : seul le PC lui-même (localhost, 127.0.0.1) est servi en http simple.
// Ne dépend donc pas de l'en-tête X-Forwarded-Proto qu'un frontal pourrait un jour oublier.
export function estSecurise(req, https) {
  return Boolean(https) || req.get('x-forwarded-proto') === 'https' || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.get('host') ?? '');
}

// Appareil connu : un navigateur où ce compte s'est déjà connecté. Un cookie par compte (mt_appareil_<id>) :
// sur un PC partagé, la connexion d'un autre compte n'efface pas la sienne. Il n'est envoyé qu'à /connexion.
export const jetonAppareil = (req, utilisateurId) => lireCookie(req, `mt_appareil_${utilisateurId}`);
const APPAREILS_PAR_COMPTE = 20;

export function appareilConnu(db, utilisateurId, jeton) {
  return Boolean(jeton) && Boolean(db.prepare('SELECT 1 FROM appareils WHERE empreinte = ? AND utilisateur_id = ?').get(empreinte(jeton), utilisateurId));
}

export function cookieNouvelAppareil(db, utilisateurId, securise) {
  const jeton = crypto.randomBytes(32).toString('hex');
  db.prepare('INSERT INTO appareils (empreinte, utilisateur_id, cree_le) VALUES (?, ?, ?)').run(empreinte(jeton), utilisateurId, new Date().toISOString());
  // les 20 plus récents seulement : des connexions en boucle ne remplissent pas la base
  db.prepare(`DELETE FROM appareils WHERE utilisateur_id = ? AND rowid NOT IN
    (SELECT rowid FROM appareils WHERE utilisateur_id = ? ORDER BY cree_le DESC, rowid DESC LIMIT ?)`).run(utilisateurId, utilisateurId, APPAREILS_PAR_COMPTE);
  return `mt_appareil_${utilisateurId}=${jeton}; Path=/connexion; HttpOnly; SameSite=Strict; Max-Age=${365 * 86400}${securise ? '; Secure' : ''}`;
}

// Mot de passe changé ou compte désactivé : les anciens navigateurs perdent leur passe-droit.
export function oublierAppareils(db, utilisateurId) {
  db.prepare('DELETE FROM appareils WHERE utilisateur_id = ?').run(utilisateurId);
}

export function exigerConnexion(db) {
  const chercher = db.prepare(`
    SELECT u.id, u.identifiant, u.nom, u.role FROM sessions s JOIN utilisateurs u ON u.id = s.utilisateur_id
    WHERE s.jeton = ? AND s.expire_le > ? AND u.actif = 1`);
  return (req, res, next) => {
    const jeton = lireCookie(req, 'mt_session');
    const utilisateur = jeton ? chercher.get(empreinte(jeton), new Date().toISOString()) : null;
    if (!utilisateur) return res.redirect(302, '/connexion');
    req.utilisateur = utilisateur;
    next();
  };
}

// Refus par défaut, à monter avant toute route : un partenaire n'atteint que son espace (/partenaire…), les fichiers
// (/fichiers/…), son mot de passe et la déconnexion. Une route ajoutée plus tard lui est donc refusée sans qu'on y pense.
// Dans l'autre sens, un compte interne n'entre pas dans l'espace partenaire.
export function cloisonnerPartenaires(req, res, next) {
  // Express ne tient compte ni de la casse ni d'une barre finale : on compare l'adresse comme lui.
  const adresse = req.path.toLowerCase();
  const chemin = adresse.length > 1 && adresse.endsWith('/') ? adresse.slice(0, -1) : adresse;
  const espacePartenaire = chemin === '/partenaire' || chemin.startsWith('/partenaire/'); // /partenaires, avec un s, est une page interne
  if (!estPartenaire(req.utilisateur))
    return espacePartenaire ? res.refuser(403, 'Cette page est réservée aux partenaires.') : next();
  const lecture = req.method === 'GET' || req.method === 'HEAD';
  // Sous /fichiers/, un partenaire ne fait que lire : une action interne ajoutée là plus tard lui reste fermée.
  if (espacePartenaire || (chemin.startsWith('/fichiers/') && lecture) || chemin === '/mon-mot-de-passe' || chemin === '/deconnexion') return next();
  if (chemin === '/' && lecture) return res.redirect(302, '/partenaire');
  res.refuser(403, 'You do not have access to this page.');
}

// Dans l'espace partenaire, chaque page est réservée à un seul des deux rôles partenaires.
export const exigerRole = role => (req, res, next) =>
  req.utilisateur?.role === role ? next() : res.refuser(403, 'You do not have access to this page.');

export function exigerAdmin(req, res, next) {
  if (req.utilisateur?.role !== 'admin') return res.refuser(403, 'Cette action est réservée à l’administrateur.');
  next();
}

// Refuse un formulaire envoyé depuis un autre site (en plus du cookie SameSite=Strict).
export function verifierOrigine(req, res, next) {
  const origine = req.get('origin');
  if (req.method === 'GET' || req.method === 'HEAD' || !origine) return next();
  let hote = null;
  try { hote = new URL(origine).host; } catch { /* origine illisible : refus */ }
  if (hote && (hote === req.get('host') || hote === req.get('x-forwarded-host'))) return next();
  res.status(403).type('text/plain').send('Requête refusée : elle ne vient pas de la plateforme.');
}
