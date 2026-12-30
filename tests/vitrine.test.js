// Page publique /a-vendre : lue sans connexion et sans fuite ; les demandes des visiteurs, sans doublon ni robot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { demarrer } from './aide.js';
import { creerApp } from '../src/app.js';
import { ouvrirBase } from '../src/db.js';
import { enregistrerFichier, supprimerFichier } from '../src/fichiers.js';
import { DEMANDES_PAR_HEURE, DEMANDES_PAR_JOUR } from '../src/routes/vitrine.js';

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

const segment = (marqueur, contenu) => {
  const corps = Buffer.from(contenu, 'latin1');
  return Buffer.concat([Buffer.from([0xff, marqueur, (corps.length + 2) >> 8, (corps.length + 2) & 0xff]), corps]);
};
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe0, 'JFIF\0\x01\x01\0\0\x01\0\x01\0\0'),
  Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 0x3f, 0, 0x12, 0x34, 0xff, 0xd9])]);
const PDF = Buffer.from('%PDF-1.7\n%%EOF\n');

const ANNONCE = { marque: 'Kia', modele: 'Picanto', version: 'full option', annee: 2019, kilometrage: 85000, couleur: 'Rouge',
  energie_boite: 'Essence, automatique', description: 'Très propre.', prix: 4500000, a_la_commande: 1500000, etat: 'en_ligne', vehicule_id: null };
const creerAnnonce = (s, champs = {}) => Number(s.db.prepare(`INSERT INTO annonces (marque, modele, version, annee, kilometrage, couleur,
    energie_boite, description, prix, a_la_commande, etat, vehicule_id, cree_le, par)
  VALUES (:marque, :modele, :version, :annee, :kilometrage, :couleur, :energie_boite, :description, :prix, :a_la_commande, :etat,
    :vehicule_id, '2026-11-01', 'collab')`).run({ ...ANNONCE, ...champs }).lastInsertRowid);
const ajouterPhoto = (s, annonceId, contenu = JPEG) => enregistrerFichier(s.db, s.dossierFichiers,
  { contenu, nomOrigine: 'IMG_0001.jpg', deposePar: s.collabId, annonceId, aujourdhui: s.aujourdhui }).id;
const DEMANDE = { nom: 'Client Essai', telephone: '066 12 34 56', message: 'Bonjour, est-elle toujours disponible ?' };
const demander = (s, id, champs = {}, entetes = parInternet()) =>
  envoyer(s, `/a-vendre/${id}/demande`, { methode: 'POST', entetes, champs: { ...DEMANDE, ...champs } });
const demandes = s => s.db.prepare('SELECT * FROM demandes ORDER BY id').all();
const lire = (s, chemin) => envoyer(s, chemin, { entetes: parInternet() });
// d'un seul tenant sur un téléphone, et un appui ouvre WhatsApp
const NUMERO = '<a class="telephone" href="https://wa.me/24177229998">+241 77 22 99 98</a>.';
const RESERVEE = `Cette voiture est réservée. D’autres arrivent : écrivez-nous sur WhatsApp au ${NUMERO}`;
const INTROUVABLE = 'Cette voiture n’est plus en vente.';

test('la page publique se lit sans connexion : en ligne puis réservées, sans cookie ni style en ligne', async () => {
  const s = await demarrer();
  const vide = await lire(s, '/a-vendre');
  assert.equal(vide.statut, 200);
  assert.ok(vide.texte.includes(`Aucune voiture à vendre pour le moment. Écrivez-nous sur WhatsApp au ${NUMERO}`));
  const ids = {};
  for (const etat of ['reservee', 'brouillon', 'en_ligne', 'vendue', 'retiree']) ids[etat] = creerAnnonce(s, { modele: `Modele-${etat}`, etat });
  const sansPhoto = creerAnnonce(s, { modele: 'SansPhoto', kilometrage: null });
  const photo = ajouterPhoto(s, ids.en_ligne);
  ajouterPhoto(s, ids.en_ligne);
  const r = await lire(s, '/a-vendre');
  assert.equal(r.statut, 200);
  assert.equal(r.entetes['set-cookie'], undefined);
  assert.doesNotMatch(r.texte, /style="/);
  assert.match(r.texte, /<h1>Voitures à vendre<\/h1>/);
  assert.ok(r.texte.includes('Voitures importées de Corée par MOUGNIER TRANSPORT. Prix rendu à Libreville, dédouané, tous frais compris.'));
  // les plus récentes d'abord, les réservées après, avec leur badge ; la 1re photo sert de vignette
  assert.match(r.texte, new RegExp(`href="/a-vendre/${sansPhoto}"[\\s\\S]*href="/a-vendre/${ids.en_ligne}"><img src="/a-vendre/photos/${photo}" `
    + `alt="Kia Modele-en_ligne full option 2019" loading="lazy">[\\s\\S]*85 000 km[\\s\\S]*<p class="prix">4 500 000 F</p>`
    + `[\\s\\S]*href="/a-vendre/${ids.reservee}"[\\s\\S]*<span class="etat">Réservée</span>`));
  assert.doesNotMatch(r.texte, new RegExp(`href="/a-vendre/${sansPhoto}"><img`)); // pas de photo : une carte sans image
  for (const etat of ['brouillon', 'vendue', 'retiree']) assert.ok(!r.texte.includes(`Modele-${etat}`), etat);
  // la fiche : toutes les photos, le détail, le prix et l'avance, et le formulaire
  const fiche = await lire(s, `/a-vendre/${ids.en_ligne}`);
  assert.equal(fiche.statut, 200);
  assert.equal(fiche.entetes['set-cookie'], undefined);
  assert.doesNotMatch(fiche.texte, /style="/);
  assert.equal(fiche.texte.match(/<img [^>]*src="\/a-vendre\/photos\/\d+"/g).length, 2);
  for (const morceau of ['<h1>Kia Modele-en_ligne full option 2019</h1>', 'Rouge', 'Essence, automatique', 'Très propre.', '85 000 km',
    '<p class="prix">4 500 000 F</p>', 'rendu à Libreville, dédouané, tous frais compris',
    'À verser à la commande : <span class="prix">1 500 000 F</span>.', 'Je veux cette voiture', 'Votre nom', 'Votre numéro WhatsApp',
    'Nous vous écrivons sur ce numéro.', 'Message (facultatif)', 'Envoyer ma demande',
    'Votre demande ne vous engage pas encore : nous vous écrivons sur WhatsApp pour la confirmer et préparer le contrat.',
    `action="/a-vendre/${ids.en_ligne}/demande#demande"`, 'tabindex="-1"', 'autocomplete="off"'])
    assert.ok(fiche.texte.includes(morceau), morceau);
  assert.match(fiche.texte, /class="piege"[\s\S]*name="site"/);
  // sans avance ni kilométrage, rien de vide n'est affiché
  const simple = await lire(s, `/a-vendre/${creerAnnonce(s, { a_la_commande: null, kilometrage: null })}`);
  assert.doesNotMatch(simple.texte, /À verser à la commande|Kilométrage/);
  await s.fermer();
});

test('galerie de la fiche : chaque photo entière, et un appui l’ouvre en grand', async () => {
  const s = await demarrer();
  const id = creerAnnonce(s);
  const photo = ajouterPhoto(s, id);
  const fiche = await lire(s, `/a-vendre/${id}`);
  assert.ok(fiche.texte.includes(`<a class="fluide" href="/a-vendre/photos/${photo}"><img src="/a-vendre/photos/${photo}" `
    + 'alt="Kia Picanto full option 2019" loading="lazy"></a>'), fiche.texte);
  assert.ok(fiche.texte.includes('<div class="photos galerie">')); // au téléphone, elles défilent de côté : le prix reste en haut
  const css = await (await s.get('/style.css')).text();
  assert.match(css, /max-width: 599px\), \(max-height: 499px\) \{\s*\.galerie \{[^}]*overflow-x: auto/); // debout ou couché
  // la bande a la hauteur de sa plus haute photo : bornée, une photo en hauteur ne laisse pas un vide au-dessus du prix
  assert.match(css, /max-height: 499px\) \{[^@]*\.galerie \.fluide img \{[^}]*width: auto;[^}]*max-height: \d+vmin/);
  const regles = css.match(/\.(photos|galerie) \.fluide[^{]*\{[^}]*\}/g);
  assert.ok(regles?.length, 'règle .photos .fluide');
  assert.doesNotMatch(regles.join(''), /aspect-ratio|object-fit/); // une photo en hauteur n'est pas rognée
  await s.fermer();
});

test('le numéro montré aux visiteurs et dans les messages à copier est celui des Réglages', async () => {
  const s = await demarrer();
  const reservee = creerAnnonce(s, { etat: 'reservee' });
  s.db.prepare("INSERT INTO catalogue (marque, modele, achat, transport) VALUES ('Kia', 'Picanto', 1000000, 500000)").run();
  const numero = tel => s.db.prepare("UPDATE reglages SET valeur = ? WHERE cle = 'entreprise_tel'").run(tel);
  numero('066123456');
  assert.ok((await lire(s, `/a-vendre/${reservee}`)).texte.includes('<a class="telephone" href="https://wa.me/24166123456">+241 66 12 34 56</a>.'));
  for (const chemin of [`/annonces/${reservee}`, '/catalogue']) {
    const texte = await (await s.get(chemin, s.collab)).text();
    assert.match(texte, /MOUGNIER TRANSPORT, \+241 66 12 34 56\."/, chemin);
    assert.doesNotMatch(texte, /77 22 99 98\."/, chemin);
  }
  numero('066123456 / 077229998'); // deux numéros : affichés tels quels, sans lien faux
  assert.ok((await lire(s, `/a-vendre/${reservee}`)).texte.includes('écrivez-nous sur WhatsApp au 066123456 / 077229998.'));
  await s.fermer();
});

test('chaque page publique ramène à la liste, jamais à la page de connexion', async () => {
  const s = await demarrer();
  const enLigne = creerAnnonce(s), reservee = creerAnnonce(s, { etat: 'reservee' });
  for (const chemin of ['/a-vendre', `/a-vendre/${enLigne}`, `/a-vendre/${reservee}`, '/a-vendre/merci', '/a-vendre/999']) {
    const r = await lire(s, chemin);
    assert.ok(r.texte.includes('<a class="marque" href="/a-vendre">'), chemin);
    assert.doesNotMatch(r.texte, /href="\/"/, chemin);
  }
  for (const id of [enLigne, reservee])
    assert.ok((await lire(s, `/a-vendre/${id}`)).texte.includes('<a href="/a-vendre">Voir les autres voitures</a>'), String(id));
  // une demande refusée laisse l'adresse …/demande : rouverte plus tard, elle mène à la fiche
  for (const [chemin, vers] of [[`/a-vendre/${enLigne}/demande`, `/a-vendre/${enLigne}`], ['/a-vendre/abc/demande', '/a-vendre/']]) {
    const r = await lire(s, chemin);
    assert.deepEqual([r.statut, r.entetes.location], [302, vers], chemin);
  }
  await s.fermer();
});

test('aucune fuite : ni la voiture liée, ni un client, ni une demande, ni l’auteur de l’annonce', async () => {
  const s = await demarrer();
  const voiture = Number(s.db.prepare(`INSERT INTO vehicules (type, marque, modele, chassis, achat, achat_reel_won, notes)
    VALUES ('perso', 'MARQUE-SECRETE', 'MODELE-SECRET', 'ESSAIFUITE0000001', 1234567, 7654321, 'NOTE-SECRETE')`).run().lastInsertRowid);
  const client = Number(s.db.prepare("INSERT INTO clients (nom, telephone, cree_le) VALUES ('CLIENT-SECRET', '066999999', '2026-11-01')")
    .run().lastInsertRowid);
  const id = creerAnnonce(s, { vehicule_id: voiture });
  ajouterPhoto(s, id);
  s.db.prepare(`INSERT INTO demandes (annonce_id, nom, telephone, message, recue_le)
    VALUES (?, 'DEMANDEUR-SECRET', '066888888', 'MESSAGE-SECRET', '2026-11-10')`).run(id);
  // une annonce réservée : sa voiture liée est passée en vente, avec le client et sa commande
  const commande = Number(s.db.prepare("INSERT INTO commandes (client_id, cree_le) VALUES (?, '2026-11-05')").run(client).lastInsertRowid);
  const vendue = Number(s.db.prepare(`INSERT INTO vehicules (type, client_id, commande_id, marque, modele, chassis, achat, achat_reel_won, notes)
    VALUES ('vente', ?, ?, 'MARQUE-SECRETE', 'MODELE-SECRET', 'ESSAIFUITE0000002', 1234567, 7654321, 'NOTE-SECRETE')`)
    .run(client, commande).lastInsertRowid);
  const reservee = creerAnnonce(s, { etat: 'reservee', vehicule_id: vendue });
  const secrets = ['MARQUE-SECRETE', 'MODELE-SECRET', 'ESSAIFUITE', '1 234 567', '1234567', '7 654 321', '7654321', 'NOTE-SECRETE',
    'CLIENT-SECRET', '066999999', 'DEMANDEUR-SECRET', '066888888', 'MESSAGE-SECRET', '₩', 'collab'];
  const pages = [await lire(s, '/a-vendre'), await lire(s, `/a-vendre/${id}`), await lire(s, '/a-vendre/merci'),
    await demander(s, id, { nom: '' }), await lire(s, `/a-vendre/${reservee}`), await demander(s, reservee)];
  assert.deepEqual(pages.map(p => p.statut), [200, 200, 200, 400, 200, 409]);
  for (const [i, p] of pages.entries())
    for (const secret of secrets) assert.ok(!p.texte.includes(secret), `page ${i} : ${secret}`);
  await s.fermer();
});

test('photo publique : seulement celle d’une annonce visible, et le même 404 pour tout le reste', async () => {
  const s = await demarrer();
  const enLigne = creerAnnonce(s), reservee = creerAnnonce(s, { etat: 'reservee' }), brouillon = creerAnnonce(s, { etat: 'brouillon' });
  const visible = ajouterPhoto(s, enLigne);
  const r = await fetch(`${s.url}/a-vendre/photos/${visible}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.equal(r.headers.get('content-disposition'), null);
  assert.equal(r.headers.get('cache-control'), 'private, max-age=86400');
  assert.equal(r.headers.get('set-cookie'), null);
  assert.ok(Buffer.from(await r.arrayBuffer()).equals(JPEG));
  assert.equal((await fetch(`${s.url}/a-vendre/photos/${ajouterPhoto(s, reservee)}`)).status, 200);

  const supprimee = ajouterPhoto(s, enLigne);
  supprimerFichier(s.db, s.dossierFichiers, supprimee, s.aujourdhui);
  const pdfAnnonce = ajouterPhoto(s, enLigne, PDF);
  const offre = Number(s.db.prepare(`INSERT INTO offres (fournisseur_id, marque, modele, prix_won, cree_le)
    VALUES (?, 'Kia', 'Morning', 9000000, '2026-11-01')`).run(s.ayaanId).lastInsertRowid);
  const photoOffre = enregistrerFichier(s.db, s.dossierFichiers,
    { contenu: JPEG, nomOrigine: 'offre.jpg', deposePar: s.ayaanId, offreId: offre, aujourdhui: s.aujourdhui }).id;
  const conteneur = Number(s.db.prepare("INSERT INTO conteneurs (numero) VALUES ('ESSAI0000001')").run().lastInsertRowid);
  const piece = Number(s.db.prepare(`INSERT INTO pieces (conteneur_id, type, etat, maj_par, maj_le)
    VALUES (?, 'bl_final', 'envoye', 'george', '2026-11-01')`).run(conteneur).lastInsertRowid);
  const pdfPiece = enregistrerFichier(s.db, s.dossierFichiers,
    { contenu: PDF, nomOrigine: 'BL.pdf', deposePar: s.georgeId, pieceId: piece, aujourdhui: s.aujourdhui }).id;
  const photoBrouillon = ajouterPhoto(s, brouillon);
  const vendue = creerAnnonce(s);
  const photoVendue = ajouterPhoto(s, vendue);
  s.db.prepare("UPDATE annonces SET etat = 'vendue' WHERE id = ?").run(vendue);
  const reponses = [];
  for (const id of [photoBrouillon, supprimee, pdfAnnonce, photoOffre, pdfPiece, photoVendue, 99999, 'abc']) {
    const refus = await envoyer(s, `/a-vendre/photos/${id}`, { entetes: parInternet() });
    assert.equal(refus.statut, 404, String(id));
    reponses.push([refus.entetes['content-type'], refus.texte]);
  }
  assert.match(reponses[0][0], /^text\/plain/);
  for (const reponse of reponses) assert.deepEqual(reponse, reponses[0]);
  await s.fermer();
});

test('demande envoyée : une ligne « nouvelle », puis la page de remerciement', async () => {
  const s = await demarrer();
  const id = creerAnnonce(s);
  const r = await demander(s, id);
  assert.deepEqual([r.statut, r.entetes.location], [303, '/a-vendre/merci']);
  assert.equal(r.entetes['set-cookie'], undefined);
  const [d] = demandes(s);
  assert.deepEqual({ annonce_id: d.annonce_id, nom: d.nom, telephone: d.telephone, message: d.message, etat: d.etat, recue_le: d.recue_le },
    { annonce_id: id, nom: 'Client Essai', telephone: '066 12 34 56', message: DEMANDE.message, etat: 'nouvelle', recue_le: s.aujourdhui });
  const merci = await lire(s, '/a-vendre/merci');
  assert.equal(merci.statut, 200);
  for (const morceau of ['<h1>Demande envoyée</h1>',
    'Merci. Nous avons bien reçu votre demande. MOUGNIER TRANSPORT vous écrit sur WhatsApp pour la confirmer.',
    '<a href="/a-vendre">Voir les autres voitures</a>'])
    assert.ok(merci.texte.includes(morceau), morceau);
  await s.fermer();
});

test('même numéro tapé autrement, ou double appui : une seule demande par voiture', async () => {
  const s = await demarrer();
  const id = creerAnnonce(s), autre = creerAnnonce(s);
  for (const telephone of ['+241 06 61 23 45 6', '0024166123456', '66 12 34 56', '066.12.34.56']) {
    const r = await demander(s, id, { telephone });
    assert.deepEqual([r.statut, r.entetes.location], [303, '/a-vendre/merci'], telephone);
  }
  assert.equal(demandes(s).length, 1);
  assert.equal(demandes(s)[0].telephone, '+241 06 61 23 45 6');
  // une autre voiture, un autre numéro : de nouvelles demandes
  assert.equal((await demander(s, autre)).statut, 303);
  assert.equal((await demander(s, id, { telephone: '077 00 00 01' })).statut, 303);
  assert.equal(demandes(s).length, 3);
  // une demande déjà refusée n'empêche pas d'en envoyer une nouvelle
  s.db.prepare("UPDATE demandes SET etat = 'refusee' WHERE id = 1").run();
  assert.equal((await demander(s, id)).statut, 303);
  assert.equal(demandes(s).length, 4);
  await s.fermer();
});

test('champ piège rempli : la réponse d’un succès, et rien d’enregistré', async () => {
  const s = await demarrer();
  const id = creerAnnonce(s);
  const r = await demander(s, id, { site: 'https://robot.example' });
  assert.deepEqual([r.statut, r.entetes.location], [303, '/a-vendre/merci']);
  assert.equal(demandes(s).length, 0);
  await s.fermer();
});

test('saisie refusée : la fiche revient avec l’alerte et les valeurs tapées, échappées', async () => {
  const s = await demarrer();
  const id = creerAnnonce(s);
  const sansNom = await demander(s, id, { nom: '  ', telephone: '066123456"<b>', message: '<script>x</script>' });
  assert.equal(sansNom.statut, 400);
  assert.ok(sansNom.texte.includes('<p class="alerte">Indiquez votre nom.</p>'));
  assert.ok(sansNom.texte.includes('value="066123456&quot;&lt;b&gt;"'));
  assert.ok(sansNom.texte.includes('&lt;script&gt;x&lt;/script&gt;</textarea>'));
  assert.doesNotMatch(sansNom.texte, /"<b>|<script>x/);
  assert.match(sansNom.texte, /Je veux cette voiture/);
  for (const telephone of ['12', '0661234', '+33 6', 'abcdefghi', '']) {
    const illisible = await demander(s, id, { telephone });
    assert.equal(illisible.statut, 400, telephone);
    assert.ok(illisible.texte.includes('Ce numéro n’est pas lisible. Exemple : 077 00 00 00.'), telephone);
    assert.ok(illisible.texte.includes('value="Client Essai"'), telephone);
  }
  assert.equal(demandes(s).length, 0);
  await s.fermer();
});

test('trop de demandes : par visiteur venu d’Internet, et pour la journée', async () => {
  const s = await demarrer();
  const id = creerAnnonce(s);
  const numero = i => `0660000${String(i).padStart(2, '0')}`;
  for (let i = 1; i <= DEMANDES_PAR_HEURE; i++) assert.equal((await demander(s, id, { telephone: numero(i) })).statut, 303, String(i));
  const trop = await demander(s, id, { telephone: numero(6) });
  assert.equal(trop.statut, 429);
  assert.ok(trop.texte.includes(`Trop de demandes envoyées depuis cette connexion. Réessayez dans une heure, ou écrivez-nous sur WhatsApp au ${NUMERO}`));
  assert.ok(trop.texte.includes(`value="${numero(6)}"`)); // la saisie n'est pas perdue
  // le même bloc IPv6 compte pour un seul visiteur ; une autre adresse passe
  assert.equal((await demander(s, id, { telephone: numero(7) }, parInternet('198.51.100.21'))).statut, 303);
  for (let i = 8; i <= 12; i++) assert.equal((await demander(s, id, { telephone: numero(i) }, parInternet(`2001:db8:1:2::${i}`))).statut, 303);
  assert.equal((await demander(s, id, { telephone: numero(13) }, parInternet('2001:db8:1:2:ffff::1'))).statut, 429);
  // sans CF-Connecting-IP (le PC ou Tailscale) : pas de limite par visiteur
  for (let i = 14; i <= 21; i++) assert.equal((await s.post(`/a-vendre/${id}/demande`, { ...DEMANDE, telephone: numero(i) })).status, 303);
  assert.equal(demandes(s).length, 19);
  // au-delà de 50 demandes reçues aujourd'hui, plus rien n'entre, d'où qu'elle vienne
  const inserer = s.db.prepare("INSERT INTO demandes (annonce_id, nom, telephone, recue_le) VALUES (?, 'Client Essai', ?, ?)");
  inserer.run(id, '066111111', '2026-11-09'); // hier : ne compte pas
  for (let i = demandes(s).length; i <= DEMANDES_PAR_JOUR; i++) inserer.run(id, `07700${String(i).padStart(4, '0')}`, s.aujourdhui);
  const local = await s.post(`/a-vendre/${id}/demande`, { ...DEMANDE, telephone: numero(31) });
  const internet = await demander(s, id, { telephone: numero(30) }, parInternet('203.0.113.5'));
  for (const [statut, texte] of [[local.status, await local.text()], [internet.statut, internet.texte]]) {
    assert.equal(statut, 429);
    assert.ok(texte.includes(`Le site reçoit beaucoup de demandes aujourd’hui. Écrivez-nous sur WhatsApp au ${NUMERO}`));
  }
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM demandes WHERE recue_le = ?').get(s.aujourdhui).n, DEMANDES_PAR_JOUR);
  await s.fermer();
});

test('au-delà d’une limite, un numéro déjà en attente reçoit aussi 429 : la réponse ne dit pas qui attend', async () => {
  const s = await demarrer();
  const id = creerAnnonce(s);
  const attente = '066 55 44 33';
  assert.equal((await demander(s, id, { telephone: attente }, parInternet('198.51.100.30'))).statut, 303);
  for (let i = 1; i <= DEMANDES_PAR_HEURE; i++)
    assert.equal((await demander(s, id, { telephone: `0661100${String(i).padStart(2, '0')}` })).statut, 303, String(i));
  for (const telephone of ['+241 66 55 44 33', '066 11 22 33'])
    assert.equal((await demander(s, id, { telephone })).statut, 429, telephone);
  // la journée pleine : même réponse pour tous, d'où qu'ils viennent
  const inserer = s.db.prepare("INSERT INTO demandes (annonce_id, nom, telephone, recue_le) VALUES (?, 'Client Essai', ?, ?)");
  for (let i = demandes(s).length; i < DEMANDES_PAR_JOUR; i++) inserer.run(id, `07700${String(i).padStart(4, '0')}`, s.aujourdhui);
  for (const telephone of [attente, '066 11 22 34']) {
    assert.equal((await demander(s, id, { telephone }, parInternet('203.0.113.9'))).statut, 429, telephone);
    assert.equal((await s.post(`/a-vendre/${id}/demande`, { ...DEMANDE, telephone })).status, 429, telephone);
  }
  assert.equal(demandes(s).length, DEMANDES_PAR_JOUR);
  await s.fermer();
});

test('voiture réservée : visible avec son badge, sans formulaire, et une demande reçoit 409', async () => {
  const s = await demarrer();
  const id = creerAnnonce(s, { etat: 'reservee' });
  const fiche = await lire(s, `/a-vendre/${id}`);
  assert.equal(fiche.statut, 200);
  assert.ok(fiche.texte.includes(RESERVEE));
  assert.doesNotMatch(fiche.texte, /Envoyer ma demande|name="nom"/);
  const r = await demander(s, id);
  assert.equal(r.statut, 409);
  assert.ok(r.texte.includes(RESERVEE));
  assert.equal(demandes(s).length, 0);
  await s.fermer();
});

test('voiture introuvable : 404 lisible, jamais la page de connexion ni une panne', async () => {
  const s = await demarrer();
  const ids = ['brouillon', 'vendue', 'retiree'].map(etat => creerAnnonce(s, { etat }));
  for (const chemin of ['/a-vendre/999', '/a-vendre/abc', '/a-vendre/0', ...ids.map(id => `/a-vendre/${id}`)]) {
    const r = await lire(s, chemin);
    assert.equal(r.statut, 404, chemin);
    assert.ok(r.texte.includes(INTROUVABLE), chemin);
    assert.ok(r.texte.includes('<a href="/a-vendre">Voir les voitures à vendre</a>'), chemin);
  }
  for (const id of [999, 'abc', ...ids]) {
    const r = await demander(s, id);
    assert.equal(r.statut, 404, String(id));
    assert.ok(r.texte.includes(INTROUVABLE), String(id));
  }
  assert.equal(demandes(s).length, 0);
  await s.fermer();
});

test('une demande envoyée depuis un autre site est refusée', async () => {
  const s = await demarrer();
  const id = creerAnnonce(s);
  const r = await demander(s, id, {}, { ...parInternet(), origin: 'https://ailleurs.example' });
  assert.equal(r.statut, 403);
  assert.equal(demandes(s).length, 0);
  await s.fermer();
});

test('toutes les autres pages restent fermées à un visiteur anonyme', async () => {
  const s = await demarrer();
  const app = creerApp(ouvrirBase(':memory:'), { dossierFichiers: 'inutilise' });
  const chemins = app.router.stack.filter(l => l.route?.methods.get).map(l => l.route.path);
  assert.ok(chemins.length >= 30, `${chemins.length} pages seulement`);
  const publiques = chemins.filter(c => c === '/connexion' || c.startsWith('/a-vendre'));
  assert.deepEqual(publiques.sort(), ['/a-vendre', '/a-vendre/:id', '/a-vendre/:id/demande', '/a-vendre/merci', '/a-vendre/photos/:id', '/connexion']);
  for (const chemin of chemins.filter(c => !publiques.includes(c))) {
    assert.equal(typeof chemin, 'string', String(chemin));
    const r = await envoyer(s, chemin.replace(/:\w+/g, '1'), { entetes: parInternet() });
    assert.deepEqual([r.statut, r.entetes.location], [302, '/connexion'], chemin);
  }
  await s.fermer();
});
