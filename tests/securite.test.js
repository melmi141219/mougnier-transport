// Corrections du test du site depuis Internet (06/12/2026) : mots de passe courants, alerte d'attaque,
// origine et nom d'hôte contrôlés, cookie __Host-, en-têtes de protection, file de calcul.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { demarrer } from './aide.js';
import { validerMotDePasse } from '../src/auth.js';

const PUBLIC = 'transport.mougniertech.com';

// fetch ne laisse pas choisir l'en-tête Host : on passe par node:http.
const envoyer = (s, chemin, { methode = 'GET', entetes = {}, champs = null } = {}) => new Promise((ok, ko) => {
  const corps = champs ? String(new URLSearchParams(champs)) : '';
  const req = http.request(s.url + chemin, {
    method: methode,
    headers: { ...(champs ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...entetes },
  }, rep => {
    let texte = '';
    rep.setEncoding('utf8');
    rep.on('data', d => { texte += d; });
    rep.on('end', () => ok({ statut: rep.statusCode, entetes: rep.headers, texte }));
  });
  req.on('error', ko);
  req.end(corps);
});
// Une requête comme Cloudflare la transmet : nom public, adresse du visiteur dans CF-Connecting-IP.
const parInternet = (ip = '198.51.100.20') => ({ host: PUBLIC, origin: `https://${PUBLIC}`, 'cf-connecting-ip': ip, 'x-forwarded-proto': 'https' });

test('les mots de passe courants sont refusés, même avec des majuscules', () => {
  for (const courant of ['1234567890', 'azertyuiop', 'AZERTYUIOP', 'motdepasse', 'MotDePasse123', 'password123', 'qwerty1234',
    'libreville2026', 'gabon12345', 'aaaaaaaaaaaa', '1212121212', '0987654321', 'abcdefghijk'])
    assert.throws(() => validerMotDePasse(courant), /trop courant/, courant);
  assert.throws(() => validerMotDePasse('AZERTYUIOP', true), /too common/);
});

test('les formes courantes avec année et symbole, lettres déguisées ou suites prolongées sont refusées', () => {
  for (const courant of ['12345678910', '123456789a', 'P@ssw0rd123', 'Gabon2025!', 'Libreville@2025', 'Mougnier2026!',
    'Bonjour2024!', 'q1w2e3r4t5', 'abcabcabcabc', '123123123123', 'azerazerazer'])
    assert.throws(() => validerMotDePasse(courant), /trop courant/, courant);
});

test('un mot de passe qui contient l’identifiant est refusé', () => {
  assert.throws(() => validerMotDePasse('george-du-port-7', true, 'george'), /username/);
  assert.throws(() => validerMotDePasse('Marie2026!xyz', false, 'marie'), /identifiant/);
  assert.throws(() => validerMotDePasse('ali-pirogue-31', false, 'ali'), /identifiant/); // 3 lettres comptent
  assert.doesNotThrow(() => validerMotDePasse('assez-long-1', false, 'a')); // un identifiant d'une lettre ne compte pas
});

test('un mot de passe solide passe toujours', () => {
  for (const solide of ['correct horse 42', 'mangue-pirogue-tonnerre', 'motdepasse-admin', 'Kia K5 bleu nuit', 'pirogue-mangue-31', 'assez-long-1'])
    assert.doesNotThrow(() => validerMotDePasse(solide, false, 'eric'), solide);
});

test('les trois écrans refusent un mot de passe qui contient l’identifiant', async () => {
  const s = await demarrer();
  const creation = await s.post('/utilisateurs', { identifiant: 'marie', nom: 'Marie', role: 'collaborateur', mot_de_passe: 'marie-pirogue-31' }, s.admin);
  assert.equal(creation.status, 400);
  assert.match(await creation.text(), /identifiant/);
  const idCollab = s.db.prepare("SELECT id FROM utilisateurs WHERE identifiant = 'collab'").get().id;
  const parAdmin = await s.post(`/utilisateurs/${idCollab}/mot-de-passe`, { nouveau: 'collab-pirogue-31' }, s.admin);
  assert.equal(parAdmin.status, 400);
  assert.match(await parAdmin.text(), /identifiant/);
  const lui = await s.post('/mon-mot-de-passe', { actuel: 'motdepasse-george', nouveau: 'george-port-busan' }, s.george);
  assert.equal(lui.status, 400);
  assert.match(await lui.text(), /username/);
  await s.fermer();
});

test('page Comptes : un mot de passe courant ne crée pas le compte', async () => {
  const s = await demarrer();
  const r = await s.post('/utilisateurs', { identifiant: 'nouveau', nom: 'Nouveau', role: 'collaborateur', mot_de_passe: '1234567890' }, s.admin);
  assert.equal(r.status, 400);
  assert.match(await r.text(), /trop courant/);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM utilisateurs WHERE identifiant = 'nouveau'").get().n, 0);
  await s.fermer();
});

test('30 mots de passe faux sur un vrai compte : une alerte pour l’administrateur, une seule, et rien pour un compte inventé', async () => {
  const s = await demarrer();
  const journal = [];
  const avant = console.warn;
  console.warn = (...x) => journal.push(x.join(' '));
  try {
    for (let i = 0; i < 35; i++) await envoyer(s, '/connexion', { methode: 'POST', entetes: parInternet(`2001:db8:e${i.toString(16)}::1`), champs: { identifiant: 'eric', mot_de_passe: 'faux' } });
    for (let i = 0; i < 31; i++) await envoyer(s, '/connexion', { methode: 'POST', entetes: parInternet(`2001:db8:b${i.toString(16)}::1`), champs: { identifiant: 'personne', mot_de_passe: 'faux' } });
  } finally { console.warn = avant; }
  assert.equal(journal.length, 1, journal.join('\n'));
  assert.match(journal[0], /« eric »/);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM alertes_connexion').get().n, 1);
  assert.match(await (await s.get('/aujourdhui', s.admin)).text(), /mots de passe faux[\s\S]*« eric »|« eric »[\s\S]*mots de passe faux/);
  assert.doesNotMatch(await (await s.get('/aujourdhui', s.collab)).text(), /mots de passe faux/); // la collaboratrice ne le voit pas
  await s.fermer();
});

// n mots de passe faux sur un compte, chacun depuis son propre bloc d'adresses ; renvoie les console.warn émis.
const rafale = async (s, identifiant, n, prefixe = 'c') => {
  const journal = [];
  const avant = console.warn;
  console.warn = (...x) => journal.push(x.join(' '));
  try {
    for (let i = 0; i < n; i++) await envoyer(s, '/connexion', { methode: 'POST', entetes: parInternet(`2001:db8:${prefixe}${i.toString(16)}::1`), champs: { identifiant, mot_de_passe: 'faux' } });
  } finally { console.warn = avant; }
  return journal;
};
const nbAlertes = s => s.db.prepare('SELECT COUNT(*) n FROM alertes_connexion').get().n;
const ilYa = minutes => new Date(Date.now() - minutes * 60000).toISOString();

test('alerte : rien à 29 mots de passe faux, l’alerte au 30e', async () => {
  const s = await demarrer();
  assert.equal((await rafale(s, 'eric', 29)).length, 0);
  assert.equal(nbAlertes(s), 0);
  assert.equal((await rafale(s, 'eric', 1, 'd')).length, 1);
  assert.equal(nbAlertes(s), 1);
  await s.fermer();
});

test('alerte : une seule par compte et par quart d’heure, une nouvelle après', async () => {
  const recente = await demarrer();
  recente.db.prepare("INSERT INTO alertes_connexion (heure, identifiant) VALUES (?, 'eric')").run(ilYa(5));
  assert.equal((await rafale(recente, 'eric', 30)).length, 0);
  assert.equal(nbAlertes(recente), 1);
  await recente.fermer();
  const ancienne = await demarrer();
  ancienne.db.prepare("INSERT INTO alertes_connexion (heure, identifiant) VALUES (?, 'eric')").run(ilYa(16));
  assert.equal((await rafale(ancienne, 'eric', 30)).length, 1);
  assert.equal(nbAlertes(ancienne), 2);
  await ancienne.fermer();
});

test('alerte : le bandeau montre 7 jours, la table s’efface après 30 jours', async () => {
  const s = await demarrer();
  s.db.prepare("INSERT INTO alertes_connexion (heure, identifiant) VALUES (?, 'eric')").run(ilYa(8 * 1440));
  assert.doesNotMatch(await (await s.get('/aujourdhui', s.admin)).text(), /mots de passe faux/);
  s.db.prepare("INSERT INTO alertes_connexion (heure, identifiant) VALUES (?, 'collab')").run(ilYa(31 * 1440));
  await rafale(s, 'eric', 30);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM alertes_connexion WHERE identifiant = 'collab'").get().n, 0);
  assert.equal(nbAlertes(s), 2); // celle de 8 jours et la nouvelle
  await s.fermer();
});

test('alerte : le bandeau ne conseille pas de changer le mot de passe depuis Comptes pendant l’attaque', async () => {
  const s = await demarrer();
  await rafale(s, 'eric', 30);
  const page = await (await s.get('/aujourdhui', s.admin)).text();
  assert.match(page, /Mon mot de passe/);
  assert.doesNotMatch(page, /changez le mot de passe de ce compte dans Comptes/);
  await s.fermer();
});

test('origine : un formulaire envoyé depuis http:// est refusé sur l’adresse publique, https:// passe', async () => {
  const s = await demarrer();
  const http_ = await envoyer(s, '/deconnexion', { methode: 'POST', entetes: { ...parInternet(), origin: `http://${PUBLIC}` } });
  assert.equal(http_.statut, 403);
  const https_ = await envoyer(s, '/deconnexion', { methode: 'POST', entetes: parInternet() });
  assert.equal(https_.statut, 302);
  await s.fermer();
});

test('origine : X-Forwarded-Host écrit par le visiteur ne fait plus passer un autre site', async () => {
  const s = await demarrer();
  const r = await envoyer(s, '/deconnexion', { methode: 'POST', entetes: { ...parInternet(), origin: 'https://ailleurs.example', 'x-forwarded-host': 'ailleurs.example' } });
  assert.equal(r.statut, 403);
  await s.fermer();
});

test('origine : le port compte, pas seulement le nom', async () => {
  const s = await demarrer();
  const port = Number(new URL(s.url).port);
  const r = await envoyer(s, '/deconnexion', { methode: 'POST', entetes: { cookie: s.admin, origin: `http://127.0.0.1:${port + 1}` } });
  assert.equal(r.statut, 403);
  await s.fermer();
});

test('nom d’hôte : la plateforme ne répond qu’à son adresse publique, à Tailscale et au PC lui-même', async () => {
  const s = await demarrer();
  const port = new URL(s.url).port;
  for (const host of [PUBLIC, 'mt-srv01.exemple.ts.net', `127.0.0.1:${port}`, `localhost:${port}`])
    assert.equal((await envoyer(s, '/connexion', { entetes: { host } })).statut, 200, host);
  for (const host of ['ailleurs.example', `ailleurs.example:${port}`, 'transport.mougniertech.com.ailleurs.example', 'ts.net.ailleurs.example',
    'transport-mougniertech.com', 'attaquets.net', 'piege-localhost', 'x127.0.0.1'])
    assert.equal((await envoyer(s, '/connexion', { entetes: { host } })).statut, 421, host);
  assert.equal((await envoyer(s, '/style.css', { entetes: { host: 'ailleurs.example' } })).statut, 421); // avant les fichiers du site
  await s.fermer();
});

test('cookie de session : préfixe __Host- en https, ancien nom ignoré là ; le PC lui-même garde mt_session', async () => {
  const s = await demarrer();
  const connexion = await envoyer(s, '/connexion', { methode: 'POST', entetes: parInternet(), champs: { identifiant: 'collab', mot_de_passe: 'motdepasse-collab' } });
  assert.equal(connexion.statut, 302);
  const session = connexion.entetes['set-cookie'].find(c => c.startsWith('__Host-mt_session='));
  assert.ok(session, String(connexion.entetes['set-cookie']));
  assert.match(session, /; Path=\/;/);
  assert.match(session, /; Secure/);
  assert.doesNotMatch(session, /Domain=/i);
  const jeton = session.split(';')[0].split('=')[1];
  assert.equal((await envoyer(s, '/', { entetes: { ...parInternet(), cookie: `__Host-mt_session=${jeton}` } })).statut, 200);
  assert.equal((await envoyer(s, '/', { entetes: { ...parInternet(), cookie: `mt_session=${jeton}` } })).statut, 302); // posé par un autre sous-domaine : ignoré
  const sortie = await envoyer(s, '/deconnexion', { methode: 'POST', entetes: { ...parInternet(), cookie: `__Host-mt_session=${jeton}` } });
  assert.match(String(sortie.entetes['set-cookie']), /^__Host-mt_session=; Path=\/;.*Max-Age=0/);
  assert.equal((await envoyer(s, '/', { entetes: { ...parInternet(), cookie: `__Host-mt_session=${jeton}` } })).statut, 302); // fermée
  const locale = await s.post('/connexion', { identifiant: 'collab', mot_de_passe: 'motdepasse-collab' });
  assert.match(locale.headers.get('set-cookie'), /^mt_session=/);
  await s.fermer();
});

test('changer son mot de passe en https garde la session en cours et ferme les autres', async () => {
  const s = await demarrer();
  const ouvrir = async ip => (await envoyer(s, '/connexion', { methode: 'POST', entetes: parInternet(ip), champs: { identifiant: 'collab', mot_de_passe: 'motdepasse-collab' } }))
    .entetes['set-cookie'].find(c => c.startsWith('__Host-mt_session=')).split(';')[0];
  const ici = await ouvrir('198.51.100.31');
  const ailleurs = await ouvrir('198.51.100.32');
  const r = await envoyer(s, '/mon-mot-de-passe', { methode: 'POST', entetes: { ...parInternet('198.51.100.31'), cookie: ici }, champs: { actuel: 'motdepasse-collab', nouveau: 'mangue-pirogue-tonnerre' } });
  assert.equal(r.statut, 302, r.texte);
  assert.equal((await envoyer(s, '/', { entetes: { ...parInternet(), cookie: ici } })).statut, 200);
  assert.equal((await envoyer(s, '/', { entetes: { ...parInternet(), cookie: ailleurs } })).statut, 302);
  await s.fermer();
});

test('en https, se reconnecter ferme la session remplacée, et 5 faux « mot de passe actuel » ferment la session', async () => {
  const s = await demarrer();
  const ouvrir = async (cookie = '') => (await envoyer(s, '/connexion', { methode: 'POST', entetes: { ...parInternet(), ...(cookie ? { cookie } : {}) }, champs: { identifiant: 'collab', mot_de_passe: 'motdepasse-collab' } }))
    .entetes['set-cookie'].find(c => c.startsWith('__Host-mt_session=')).split(';')[0];
  const premiere = await ouvrir();
  await ouvrir(premiere);
  assert.equal((await envoyer(s, '/', { entetes: { ...parInternet(), cookie: premiere } })).statut, 302);
  const session = await ouvrir();
  for (let i = 0; i < 5; i++)
    await envoyer(s, '/mon-mot-de-passe', { methode: 'POST', entetes: { ...parInternet(), cookie: session }, champs: { actuel: 'faux', nouveau: 'mangue-pirogue-tonnerre' } });
  assert.equal((await envoyer(s, '/', { entetes: { ...parInternet(), cookie: session } })).statut, 302);
  await s.fermer();
});

test('en-têtes de protection en plus : Permissions-Policy, COOP et CORP, sur les pages et les fichiers du site', async () => {
  const s = await demarrer();
  for (const chemin of ['/connexion', '/style.css']) {
    const r = await s.get(chemin);
    assert.equal(r.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=(), payment=(), usb=()', chemin);
    assert.equal(r.headers.get('cross-origin-opener-policy'), 'same-origin', chemin);
    assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin', chemin);
  }
  await s.fermer();
});

test('le serveur prend 8 fils de calcul : 4 vérifications de mot de passe ne bloquent pas les fichiers du site', () => {
  const sortie = execFileSync(process.execPath, ['--input-type=module', '-e',
    `import ${JSON.stringify(new URL('../src/fils.js', import.meta.url).href)}; console.log(process.env.UV_THREADPOOL_SIZE);`], { encoding: 'utf8' });
  assert.equal(sortie.trim(), '8');
  // Et server.js l'importe avant tout le reste (les tests ne peuvent pas démarrer server.js, qui ouvre la vraie base).
  const premierImport = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8').split('\n').find(l => l.startsWith('import'));
  assert.match(premierImport, /^import '\.\/fils\.js';/);
});
