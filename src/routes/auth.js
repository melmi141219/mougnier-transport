import { html, page, champ } from '../html.js';
import { verifierMotDePasse, hacherMotDePasse, ouvrirSession, fermerSession, jetonSession, cookieSession, estSecurise,
  appareilConnu, cookieNouvelAppareil, jetonAppareil } from '../auth.js';

const ESSAIS_MAX = 5;           // par identifiant ET par visiteur : un inconnu ne bloque que lui-même, jamais le vrai titulaire
const ESSAIS_MAX_ADRESSE = 20;  // par visiteur, tous identifiants confondus : un mot de passe essayé sur beaucoup de comptes
// Par identifiant, tous visiteurs confondus (essais répartis sur des milliers d'adresses) ; ne bloque jamais
// un navigateur où ce compte s'est déjà connecté, ni Tailscale : un inconnu ne peut donc pas en priver son titulaire.
const ESSAIS_MAX_COMPTE = 30;
// Vérifications de mot de passe en cours pour des navigateurs inconnus : au-delà, « réessayez ». Une avalanche d'essais
// ne remplit plus la file de calcul, que partagent les fichiers du site et la connexion des appareils connus.
const CALCULS_MAX = 4;
const FENETRE_MS = 15 * 60000;
const CLES_GARDEES = 10000;     // au-delà, on oublie les échecs anciens
const CLES_MAX = 50000;         // au-delà, on oublie aussi les plus anciens en cours : la mémoire reste bornée quoi qu'il arrive
// Pour un identifiant inconnu, on vérifie quand même un mot de passe : même durée de réponse.
const LEURRE = hacherMotDePasse('aucun compte ne porte ce mot de passe');

// Une adresse IPv6 compte pour tout son bloc /64 : une box en reçoit des milliards, qu'il suffirait de changer à chaque essai.
export function cleVisiteur(ip) {
  const adresse = String(ip ?? '').replace(/%.*$/, '');
  if (!adresse.includes(':')) return adresse;
  const v4 = adresse.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  if (v4) return v4[1];
  const [tete, queue = ''] = adresse.split('::');
  const debut = tete ? tete.split(':') : [], fin = queue ? queue.split(':') : [];
  const groupes = adresse.includes('::') ? [...debut, ...Array(Math.max(0, 8 - debut.length - fin.length)).fill('0'), ...fin] : debut;
  return `${groupes.slice(0, 4).map(g => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
}

export function routesAuth(app, { db, https }) {
  // Heures des échecs récents, propres à cette application : par « identifiant|visiteur », et par visiteur.
  // Les identifiants inventés comptent comme les vrais : la réponse ne dit pas si un compte existe.
  const echecs = new Map();
  const echecsAdresse = new Map();
  const echecsCompte = new Map();       // identifiants inventés : carte bornée
  const echecsComptesReels = new Map(); // comptes qui existent : jamais vidée (autant de clés que de comptes)
  const calculsEnCours = new Map(); // « inconnus » ou « compte:<id> » → vérifications en cours
  const securise = req => estSecurise(req, https);
  // Par le tunnel Cloudflare, l'adresse du visiteur est dans CF-Connecting-IP, que Cloudflare réécrit toujours.
  // Par Tailscale (les appareils d'Eric seulement), l'en-tête pourrait être inventé : réseau de confiance.
  const visiteur = req => cleVisiteur(req.get('cf-connecting-ip') || req.socket.remoteAddress || '');
  const recents = (carte, cle, maintenant) => (carte.get(cle) ?? []).filter(t => maintenant - t < FENETRE_MS);
  const noter = (carte, cle, maintenant) => {
    if (carte.size > CLES_GARDEES) // borne la mémoire : on oublie d'abord les échecs anciens
      for (const [k, h] of carte) if (!h.some(t => maintenant - t < FENETRE_MS)) carte.delete(k);
    for (const k of carte.keys()) { if (carte.size < CLES_MAX) break; carte.delete(k); } // puis les plus anciens
    carte.set(cle, [...recents(carte, cle, maintenant), maintenant]);
  };
  const signalerAttaque = (identifiant, maintenant) => {
    const heure = new Date(maintenant).toISOString();
    if (db.prepare('SELECT 1 FROM alertes_connexion WHERE identifiant = ? AND heure > ?').get(identifiant, new Date(maintenant - FENETRE_MS).toISOString())) return;
    db.prepare('INSERT INTO alertes_connexion (heure, identifiant) VALUES (?, ?)').run(heure, identifiant);
    db.prepare('DELETE FROM alertes_connexion WHERE heure < ?').run(new Date(maintenant - 30 * 86400000).toISOString());
    console.warn(`${heure} connexion : ${ESSAIS_MAX_COMPTE} mots de passe faux en 15 minutes sur le compte « ${identifiant} » ; les navigateurs inconnus attendent.`);
  };
  const oublier = (carte, cle, heure) => {
    const heures = carte.get(cle);
    const i = heures?.lastIndexOf(heure) ?? -1;
    if (i >= 0) heures.splice(i, 1);
  };

  // En deux langues : personne n'est encore identifié, et les partenaires lisent l'anglais.
  const formulaire = (erreur = '') => page({
    titre: 'Connexion',
    contenu: html`${erreur ? html`<p class="alerte">${erreur}</p>` : ''}
      <form method="post" action="/connexion" class="carte etroit">
        ${champ('Identifiant / Username', 'identifiant', '', { requis: true })}
        ${champ('Mot de passe / Password', 'mot_de_passe', '', { type: 'password', requis: true })}
        <button class="bouton">Se connecter / Sign in</button>
      </form>`,
  });

  app.get('/connexion', (req, res) => res.send(formulaire()));

  app.post('/connexion', async (req, res) => {
    // Coupé à 100 caractères (un vrai identifiant en fait 40 au plus) : un identifiant géant ne gonfle pas la mémoire.
    const identifiant = String(req.body.identifiant ?? '').trim().toLowerCase().slice(0, 100);
    const maintenant = Date.now();
    const utilisateur = db.prepare('SELECT id, mot_de_passe FROM utilisateurs WHERE identifiant = ? AND actif = 1').get(identifiant);
    const jeton = utilisateur ? jetonAppareil(req, utilisateur.id) : null;
    const connu = utilisateur ? appareilConnu(db, utilisateur.id, jeton) : false;
    // Un appareil connu est compté pour lui-même, pas pour son adresse : un voisin de box ou de réseau mobile ne le bloque pas.
    const ip = connu ? `appareil:${jeton}` : visiteur(req);
    const paire = `${identifiant}|${ip}`;
    const parCompte = utilisateur ? echecsComptesReels : echecsCompte;
    const parInternet = Boolean(req.get('cf-connecting-ip')); // sans cet en-tête : Tailscale ou le PC lui-même, réseaux de confiance
    if (recents(echecs, paire, maintenant).length >= ESSAIS_MAX || recents(echecsAdresse, ip, maintenant).length >= ESSAIS_MAX_ADRESSE
      || (!connu && parInternet && recents(parCompte, identifiant, maintenant).length >= ESSAIS_MAX_COMPTE))
      return res.status(429).send(formulaire('Trop d’essais, réessayez dans 15 minutes. / Too many attempts, try again in 15 minutes.'));
    // Limite des calculs en cours : pour les inconnus venus d'Internet (au plus 4 ensemble), et 2 par compte pour un appareil
    // connu (un compte valide ne sature pas la file). Tailscale et le PC lui-même ne sont jamais « occupés ».
    const limite = !parInternet ? null : connu ? `compte:${utilisateur.id}` : 'inconnus';
    if (limite && (calculsEnCours.get(limite) ?? 0) >= (connu ? 2 : CALCULS_MAX))
      return res.status(503).send(formulaire('Serveur occupé, réessayez dans un instant. / Server busy, try again in a moment.'));
    // L'essai compte comme un échec AVANT le calcul : des essais envoyés en même temps ne passent pas tous entre les gouttes.
    noter(echecsAdresse, ip, maintenant);
    noter(echecs, paire, maintenant);
    noter(parCompte, identifiant, maintenant);
    // Quelqu'un essaie des mots de passe sur un vrai compte : l'administrateur le voit sur l'accueil et Aujourd'hui (une alerte
    // au plus par compte et par quart d'heure). Rien pour un identifiant inventé : la table resterait bornée.
    if (utilisateur && recents(parCompte, identifiant, maintenant).length === ESSAIS_MAX_COMPTE) signalerAttaque(identifiant, maintenant);

    let bon;
    if (limite) calculsEnCours.set(limite, (calculsEnCours.get(limite) ?? 0) + 1);
    try {
      bon = await verifierMotDePasse(String(req.body.mot_de_passe ?? ''), utilisateur?.mot_de_passe ?? LEURRE);
    } finally {
      if (limite) calculsEnCours.get(limite) > 1 ? calculsEnCours.set(limite, calculsEnCours.get(limite) - 1) : calculsEnCours.delete(limite);
    }
    // Relu après le calcul : un mot de passe changé ou un compte désactivé pendant ces 20 ms n'ouvre pas de session.
    const inchange = bon && utilisateur
      && db.prepare('SELECT 1 FROM utilisateurs WHERE id = ? AND actif = 1 AND mot_de_passe = ?').get(utilisateur.id, utilisateur.mot_de_passe);
    if (!inchange)
      return res.status(401).send(formulaire('Identifiant ou mot de passe incorrect. / Wrong username or password.'));
    oublier(echecsAdresse, ip, maintenant); // réussi : ce n'était pas un échec
    oublier(parCompte, identifiant, maintenant);
    echecs.delete(paire);
    fermerSession(db, jetonSession(req, https)); // la session que ce navigateur remplace : sinon elle reste orpheline
    res.append('Set-Cookie', cookieSession(ouvrirSession(db, utilisateur.id), securise(req)));
    if (!connu) res.append('Set-Cookie', cookieNouvelAppareil(db, utilisateur.id, securise(req)));
    res.redirect(302, '/');
  });

  app.post('/deconnexion', (req, res) => {
    fermerSession(db, jetonSession(req, https));
    res.setHeader('Set-Cookie', cookieSession('', securise(req)));
    res.redirect(302, '/connexion');
  });
}
