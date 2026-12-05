import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrer } from './aide.js';
import { html, brut } from '../src/html.js';
import { hacherMotDePasse, hacherMotDePasseAsync, verifierMotDePasse, creerUtilisateur, plafonnerSessions, estSecurise } from '../src/auth.js';
import { ouvrirBase } from '../src/db.js';

test('html échappe les valeurs, pas le gabarit', () => {
  assert.equal(String(html`<b>${'<script>"x"</script>'}</b>`), '<b>&lt;script&gt;&quot;x&quot;&lt;/script&gt;</b>');
  assert.equal(String(html`<ul>${['a', 'b'].map(x => html`<li>${x}</li>`)}</ul>`), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(String(html`<p>${brut('<i>ok</i>')}${null}${undefined}${false}${0}</p>`), '<p><i>ok</i>0</p>');
  assert.equal(String(html`<a title="${"l'été"}">x</a>`), '<a title="l&#39;été">x</a>');
});

test('mot de passe : haché avec un sel, vérifié', async () => {
  const h = hacherMotDePasse('correct horse 42');
  assert.equal(await verifierMotDePasse('correct horse 42', h), true);
  assert.equal(await verifierMotDePasse('autre', h), false);
  assert.equal(await verifierMotDePasse('correct horse 42', 'nimporte quoi'), false);
  assert.notEqual(h, hacherMotDePasse('correct horse 42'));
});

test('hacher un nouveau mot de passe sans figer le serveur donne une empreinte qui se vérifie', async () => {
  const calcul = hacherMotDePasseAsync('nouveau mot de passe 7');
  assert.ok(calcul instanceof Promise);
  const h = await calcul;
  assert.equal(await verifierMotDePasse('nouveau mot de passe 7', h), true);
  assert.notEqual(h, await hacherMotDePasseAsync('nouveau mot de passe 7')); // sel différent
});

test('vérifier un mot de passe ne fige pas le serveur : les autres demandes passent pendant le calcul', async () => {
  const h = hacherMotDePasse('correct horse 42');
  let autreDemande = false;
  setImmediate(() => { autreDemande = true; });
  const verification = verifierMotDePasse('correct horse 42', h);
  assert.ok(verification instanceof Promise);
  assert.equal(await verification, true);
  assert.ok(autreDemande);
});

test('creerUtilisateur refuse un mot de passe de moins de 10 caractères', () => {
  const db = ouvrirBase(':memory:');
  assert.throws(() => creerUtilisateur(db, { identifiant: 'a', nom: 'A', role: 'admin', motDePasse: 'court' }), /10 caractères/);
  assert.ok(creerUtilisateur(db, { identifiant: 'a', nom: 'A', role: 'admin', motDePasse: 'assez-long-1' }) > 0);
});

test('sans session, tout renvoie vers /connexion', async () => {
  const s = await demarrer();
  for (const chemin of ['/', '/clients', '/reglages']) {
    const r = await s.get(chemin);
    assert.equal(r.status, 302, chemin);
    assert.equal(r.headers.get('location'), '/connexion');
  }
  assert.equal((await s.get('/connexion')).status, 200);
  await s.fermer();
});

test('connexion réussie : cookie de session protégé, puis accès', async () => {
  const s = await demarrer();
  const ok = await s.post('/connexion', { identifiant: 'eric', mot_de_passe: 'motdepasse-admin' });
  assert.equal(ok.status, 302);
  const cookie = ok.headers.get('set-cookie');
  assert.match(cookie, /^mt_session=[0-9a-f]{64};/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  const accueil = await s.get('/', cookie.split(';')[0]);
  assert.equal(accueil.status, 200);
  assert.match(await accueil.text(), /Aujourd/);
  await s.fermer();
});

test('mauvais mot de passe ou identifiant inconnu : même refus', async () => {
  const s = await demarrer();
  const a = await s.post('/connexion', { identifiant: 'eric', mot_de_passe: 'faux' });
  const b = await s.post('/connexion', { identifiant: 'inconnu', mot_de_passe: 'faux' });
  assert.equal(a.status, 401);
  assert.equal(b.status, 401);
  assert.equal(a.headers.get('set-cookie'), null);
  await s.fermer();
});

test('5 échecs bloquent l’identifiant', async () => {
  const s = await demarrer();
  for (let i = 0; i < 5; i++) await s.post('/connexion', { identifiant: 'eric', mot_de_passe: 'faux' });
  assert.equal((await s.post('/connexion', { identifiant: 'eric', mot_de_passe: 'motdepasse-admin' })).status, 429);
  assert.equal((await s.post('/connexion', { identifiant: 'collab', mot_de_passe: 'motdepasse-collab' })).status, 302);
  await s.fermer();
});

// Derrière Cloudflare, l'adresse du visiteur arrive dans l'en-tête CF-Connecting-IP.
const essaiDepuis = s => (identifiant, mot_de_passe, ip, cookie = null) => fetch(s.url + '/connexion', {
  method: 'POST', redirect: 'manual', body: new URLSearchParams({ identifiant, mot_de_passe }),
  headers: { 'content-type': 'application/x-www-form-urlencoded', origin: s.url, 'cf-connecting-ip': ip, ...(cookie ? { cookie } : {}) } });

test('30 échecs sur un compte, depuis des adresses toutes différentes, le bloquent, sauf sur un appareil où il s’est déjà connecté', async () => {
  const s = await demarrer();
  const essai = essaiDepuis(s);
  const premiere = await essai('eric', 'motdepasse-admin', '198.51.100.1');
  assert.equal(premiere.status, 302);
  const appareil = premiere.headers.getSetCookie().find(c => c.startsWith('mt_appareil_'))?.split(';')[0];
  assert.ok(appareil, 'la connexion réussie marque l’appareil');
  for (let i = 0; i < 30; i++) assert.equal((await essai('eric', 'faux', `2001:db8:${i}::1`)).status, 401); // 30 blocs /64 différents
  assert.equal((await essai('eric', 'motdepasse-admin', '198.51.100.2')).status, 429); // un appareil inconnu attend
  assert.equal((await essai('eric', 'motdepasse-admin', '198.51.100.3', appareil)).status, 302); // ton téléphone entre
  for (let i = 0; i < 30; i++) await essai('personne', 'faux', `2001:db8:a${i}::1`);
  assert.equal((await essai('personne', 'faux', '198.51.100.9')).status, 429); // même réponse pour un compte inventé
  await s.fermer();
});

const cookieAppareil = reponse => reponse.headers.getSetCookie().find(c => c.startsWith('mt_appareil_'))?.split(';')[0];
const bloquerCompte = async (essai, identifiant) => { // 30 échecs répartis sur 30 blocs /64 : le plafond par compte est atteint
  for (let i = 0; i < 30; i++) await essai(identifiant, 'faux', `2001:db8:f${i.toString(16)}::1`);
};

test('appareils connus : un cookie par compte (PC partagé), et Tailscale passe toujours', async () => {
  const s = await demarrer();
  const essai = essaiDepuis(s);
  const pourEric = cookieAppareil(await essai('eric', 'motdepasse-admin', '198.51.100.1'));
  const pourCollab = cookieAppareil(await essai('collab', 'motdepasse-collab', '198.51.100.1', pourEric));
  assert.notEqual(pourEric.split('=')[0], pourCollab.split('=')[0]); // deux cookies distincts sur le même navigateur
  await bloquerCompte(essai, 'eric');
  assert.equal((await essai('eric', 'motdepasse-admin', '198.51.100.1', `${pourEric}; ${pourCollab}`)).status, 302);
  const parTailscale = await s.post('/connexion', { identifiant: 'eric', mot_de_passe: 'motdepasse-admin' }); // sans CF-Connecting-IP
  assert.equal(parTailscale.status, 302);
  await s.fermer();
});

test('un appareil connu n’est pas bloqué par quelqu’un qui partage son adresse Internet', async () => {
  const s = await demarrer();
  const essai = essaiDepuis(s);
  const appareil = cookieAppareil(await essai('eric', 'motdepasse-admin', '41.158.0.10'));
  for (let i = 0; i < 20; i++) await essai(`inconnu${i}`, 'faux', '41.158.0.10'); // même box, même NAT d'opérateur
  for (let i = 0; i < 5; i++) await essai('eric', 'faux', '41.158.0.10');
  assert.equal((await essai('eric', 'motdepasse-admin', '41.158.0.10')).status, 429); // un autre navigateur attend
  assert.equal((await essai('eric', 'motdepasse-admin', '41.158.0.10', appareil)).status, 302); // le tien entre
  await s.fermer();
});

test('changer le mot de passe ou désactiver le compte retire leur passe-droit aux anciens appareils', async () => {
  const s = await demarrer();
  const essai = essaiDepuis(s);
  const ancien = cookieAppareil(await essai('collab', 'motdepasse-collab', '198.51.100.7'));
  assert.equal((await s.post(`/utilisateurs/${s.collabId}/mot-de-passe`, { nouveau: 'nouveau-motdepasse' }, s.admin)).status, 302);
  await bloquerCompte(essai, 'collab');
  assert.equal((await essai('collab', 'nouveau-motdepasse', '198.51.100.8', ancien)).status, 429);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM appareils WHERE utilisateur_id = ?').get(s.collabId).n, 0);
  await s.fermer();
});

test('au plus 20 appareils gardés par compte, les plus récents', async () => {
  const s = await demarrer();
  const essai = essaiDepuis(s);
  for (let i = 0; i < 25; i++) assert.equal((await essai('collab', 'motdepasse-collab', `198.51.100.${i}`)).status, 302);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM appareils WHERE utilisateur_id = ?').get(s.collabId).n, 20);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM sessions WHERE utilisateur_id = ?').get(s.collabId).n, 20); // idem pour les sessions
  await s.fermer();
});

test('trop de vérifications en cours : un navigateur inconnu est prié de réessayer, un appareil connu passe', async () => {
  const s = await demarrer();
  const essai = essaiDepuis(s);
  const appareil = cookieAppareil(await essai('eric', 'motdepasse-admin', '198.51.100.1'));
  const flot = Array.from({ length: 40 }, (_, i) => essai(`inconnu${i}`, 'faux', `2001:db8:c${i.toString(16)}::1`));
  const eric = essai('eric', 'motdepasse-admin', '198.51.100.2', appareil);
  const statuts = (await Promise.all(flot)).map(r => r.status);
  assert.ok(statuts.includes(503), `aucun 503 : ${statuts}`);
  assert.equal((await eric).status, 302);
  await s.fermer();
});

test('pendant une avalanche venue d’Internet, Tailscale et le PC lui-même ne sont jamais « occupés »', async () => {
  const s = await demarrer();
  const essai = essaiDepuis(s);
  const flot = Array.from({ length: 40 }, (_, i) => essai(`inconnu${i}`, 'faux', `2001:db8:d${i.toString(16)}::1`));
  const parTailscale = Array.from({ length: 5 }, () => s.post('/connexion', { identifiant: 'collab', mot_de_passe: 'motdepasse-collab' }));
  await Promise.all(flot);
  assert.deepEqual((await Promise.all(parTailscale)).map(r => r.status), [302, 302, 302, 302, 302]);
  await s.fermer();
});

test('se reconnecter dans le même navigateur ferme la session qu’il remplace', async () => {
  const s = await demarrer();
  const avant = s.db.prepare('SELECT COUNT(*) n FROM sessions WHERE utilisateur_id = ?').get(s.collabId).n;
  const r = await fetch(s.url + '/connexion', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ identifiant: 'collab', mot_de_passe: 'motdepasse-collab' }),
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: s.url, cookie: s.collab } });
  assert.equal(r.status, 302);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM sessions WHERE utilisateur_id = ?').get(s.collabId).n, avant); // une remplacée, pas une de plus
  assert.equal((await s.get('/', s.collab)).status, 302); // l'ancienne ne sert plus
  await s.fermer();
});

test('un formulaire mal formé est refusé sans remplir le journal du serveur', async () => {
  const s = await demarrer();
  const erreurs = [];
  const avant = console.error;
  console.error = (...x) => erreurs.push(x);
  try {
    for (const type of ['application/x-www-form-urlencoded; charset=utf-16', 'application/x-www-form-urlencoded; charset=koi8-r'])
      assert.equal((await fetch(s.url + '/connexion', { method: 'POST', body: 'a=b', headers: { 'content-type': type, origin: s.url } })).status, 415);
  } finally { console.error = avant; }
  assert.equal(erreurs.length, 0);
  await s.fermer();
});

test('cookie et HSTS sécurisés par défaut : seul le PC lui-même (localhost) reste en http simple', () => {
  const req = (host, proto) => ({ get: nom => ({ host, 'x-forwarded-proto': proto })[nom] });
  assert.equal(estSecurise(req('transport.mougniertech.com', undefined), false), true); // même sans l'en-tête de Cloudflare
  assert.equal(estSecurise(req('mt-srv01.exemple.ts.net', 'https'), false), true);
  assert.equal(estSecurise(req('127.0.0.1:3210', undefined), false), false);
  assert.equal(estSecurise(req('localhost:3210', undefined), false), false);
  assert.equal(estSecurise(req('127.0.0.1:3210', undefined), true), true); // MT_HTTPS=1
});

test('5 échecs ne bloquent que ce visiteur pour cet identifiant : le vrai titulaire entre d’ailleurs, et rien ne dit si le compte existe', async () => {
  const s = await demarrer();
  const essai = essaiDepuis(s);
  for (let i = 0; i < 5; i++) assert.equal((await essai('eric', 'faux', '203.0.113.7')).status, 401);
  assert.equal((await essai('eric', 'motdepasse-admin', '203.0.113.7')).status, 429); // ce visiteur reste bloqué
  assert.equal((await essai('eric', 'motdepasse-admin', '198.51.100.4')).status, 302); // Eric, depuis chez lui, entre
  for (let i = 0; i < 5; i++) assert.equal((await essai('personne', 'faux', '203.0.113.8')).status, 401);
  assert.equal((await essai('personne', 'faux', '203.0.113.8')).status, 429); // même réponse que pour un vrai compte
  await s.fermer();
});

test('https : le navigateur est prié de toujours revenir en https (HSTS), et une session dure 7 jours', async () => {
  const s = await demarrer();
  const parHttps = await fetch(s.url + '/connexion', { headers: { 'x-forwarded-proto': 'https' } });
  assert.equal(parHttps.headers.get('strict-transport-security'), 'max-age=31536000');
  assert.equal((await fetch(s.url + '/connexion')).headers.get('strict-transport-security'), null); // en http local : rien
  const connexion = await s.post('/connexion', { identifiant: 'collab', mot_de_passe: 'motdepasse-collab' });
  assert.match(connexion.headers.get('set-cookie'), /Max-Age=604800;?/);
  const expire = s.db.prepare("SELECT MAX(expire_le) AS e FROM sessions").get().e;
  assert.ok(new Date(expire) - Date.now() <= 7 * 86400000 + 60000);
  await s.fermer();
});

test('les sessions ouvertes avant le passage à 7 jours sont ramenées à 7 jours', () => {
  const db = ouvrirBase(':memory:');
  const id = creerUtilisateur(db, { identifiant: 'x', nom: 'X', role: 'admin', motDePasse: 'mot-de-passe-long' });
  const dans = jours => new Date(Date.now() + jours * 86400000).toISOString();
  for (const jours of [29, 3]) db.prepare('INSERT INTO sessions (jeton, utilisateur_id, expire_le) VALUES (?, ?, ?)').run(`j${jours}`, id, dans(jours));
  plafonnerSessions(db);
  const [longue, courte] = ['j29', 'j3'].map(j => new Date(db.prepare('SELECT expire_le FROM sessions WHERE jeton = ?').get(j).expire_le) - Date.now());
  assert.ok(longue <= 7 * 86400000 + 60000 && longue > 6.9 * 86400000);
  assert.ok(courte < 3.1 * 86400000); // une session plus courte n'est pas allongée
});

test('des essais envoyés tous en même temps : jamais plus de 5 vérifications pour un visiteur, ni le bon mot de passe trouvé', async () => {
  const s = await demarrer();
  const essai = essaiDepuis(s);
  const rafale = await Promise.all(Array.from({ length: 30 }, (_, i) => essai('eric', i === 25 ? 'motdepasse-admin' : 'faux', '203.0.113.9')));
  const statuts = rafale.map(r => r.status);
  assert.ok(statuts.filter(x => x === 401).length <= 5, String(statuts));
  assert.ok(!statuts.includes(302), String(statuts));
  for (let i = 0; i < 5; i++) await essai('eric', 'faux', '203.0.113.9'); // puis un par un : le compteur tient
  assert.equal((await essai('eric', 'motdepasse-admin', '203.0.113.9')).status, 429);
  await s.fermer();
});

test('une adresse IPv6 compte pour tout son bloc /64 : changer la fin de l’adresse ne remet pas le compteur à zéro', async () => {
  const s = await demarrer();
  const essai = essaiDepuis(s);
  for (let i = 0; i < 20; i++) assert.equal((await essai(`inconnu${i}`, 'faux', `2001:db8:1:2::${(i + 1).toString(16)}`)).status, 401);
  assert.equal((await essai('collab', 'motdepasse-collab', '2001:db8:1:2:ffff::9')).status, 429);
  assert.equal((await essai('collab', 'motdepasse-collab', '2001:db8:1:3::1')).status, 302); // un autre bloc passe
  await s.fermer();
});

test('20 échecs depuis une même adresse bloquent tous les identifiants, pas les autres visiteurs', async () => {
  const s = await demarrer();
  const essai = essaiDepuis(s);
  for (let i = 0; i < 20; i++) assert.equal((await essai(`inconnu${i}`, 'faux', '203.0.113.7')).status, 401);
  assert.equal((await essai('collab', 'motdepasse-collab', '203.0.113.7')).status, 429); // même un bon mot de passe
  assert.equal((await essai('collab', 'motdepasse-collab', '198.51.100.4')).status, 302); // un autre visiteur passe
  await s.fermer();
});

test('session expirée ou utilisateur désactivé = déconnecté', async () => {
  const s = await demarrer();
  s.db.prepare('UPDATE utilisateurs SET actif = 0 WHERE identifiant = ?').run('collab');
  assert.equal((await s.get('/', s.collab)).status, 302);
  s.db.prepare("UPDATE sessions SET expire_le = '2000-01-01'").run();
  assert.equal((await s.get('/', s.admin)).status, 302);
  await s.fermer();
});

test('déconnexion : la session ne marche plus', async () => {
  const s = await demarrer();
  assert.equal((await s.post('/deconnexion', {}, s.admin)).status, 302);
  assert.equal((await s.get('/', s.admin)).status, 302);
  await s.fermer();
});

test('un POST venu d’un autre site est refusé', async () => {
  const s = await demarrer();
  const r = await fetch(s.url + '/deconnexion', { method: 'POST', redirect: 'manual', headers: { cookie: s.admin, origin: 'https://ailleurs.example' } });
  assert.equal(r.status, 403);
  assert.equal((await s.get('/', s.admin)).status, 200); // la session n'a pas été fermée
  await s.fermer();
});

test('la base ne garde pas le jeton de session en clair', async () => {
  const s = await demarrer();
  const jeton = s.admin.split('=')[1];
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM sessions WHERE jeton = ?').get(jeton).n, 0);
  await s.fermer();
});

test('pages servies avec des en-têtes de protection', async () => {
  const s = await demarrer();
  const r = await s.get('/connexion');
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'DENY');
  assert.equal(r.headers.get('x-powered-by'), null);
  await s.fermer();
});
