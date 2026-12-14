import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { demarrer } from './aide.js';
import { compteClient } from '../src/compte.js';
import { actionsDuJour } from '../src/aujourdhui.js';
import { tableauDeBord, pointDuMatin } from '../src/accueil.js';
import { dateLongue, moisEnLettres, fcfa } from '../src/format.js';
import { appliquerSuiviDu11Novembre } from '../scripts/charger-donnees.js';
import { html } from '../src/html.js';
import { barres } from '../src/routes/accueil.js';

test('les polices sont servies par la plateforme, sans connexion', async () => {
  const s = await demarrer();
  for (const f of ['barlow-400', 'barlow-600', 'barlow-condensed-600']) {
    const r = await s.get(`/polices/${f}.woff2`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'font/woff2');
  }
  assert.match(await (await s.get('/style.css')).text(), /@font-face[\s\S]*url\(\/polices\/barlow-condensed-600\.woff2\)/);
  await s.fermer();
});

test('le bandeau : lien d’évitement, menu de navigation, page active marquée', async () => {
  const s = await demarrer();
  const page = await (await s.get('/clients', s.admin)).text();
  assert.match(page, /<a class="evitement" href="#contenu">Aller au contenu<\/a>/);
  assert.match(page, /<nav class="menu" aria-label="Navigation principale">/);
  assert.match(page, /<a href="\/clients" aria-current="page">Clients<\/a>/);
  assert.match(page, /<main id="contenu"><h1>Clients<\/h1>/);
  await s.fermer();
});


const somme = (liste, f = x => x) => liste.reduce((s, x) => s + f(x), 0);

test('dates en toutes lettres', () => {
  assert.equal(dateLongue('2026-12-10'), 'Jeudi 10 décembre 2026');
  assert.equal(dateLongue('2027-01-01'), 'Vendredi 1er janvier 2027');
  assert.equal(moisEnLettres('2026-12'), 'Décembre 2026');
});

test('le tableau de bord sur le jeu de test', async () => {
  const s = await demarrer({ donnees: true });
  appliquerSuiviDu11Novembre(s.db, { date: '2026-11-11' });
  const jour = '2026-11-13';
  const t = tableauDeBord(s.db, jour);

  const argent = { vendu: 0, regle: 0, reste: 0, aPayerMaintenant: 0, enRetard: 0, clientsQuiDoivent: 0, clientsAPayer: 0, clientsEnRetard: 0,
    parNature: { achat: 0, solde: 0, douane: 0, penalite: 0 } };
  for (const { id } of s.db.prepare('SELECT id FROM clients').all()) {
    const c = compteClient(s.db, id, jour);
    const vendu = c.total + c.totalPenalites - c.totalRistournes;
    if (vendu === 0) continue;
    const aPayer = somme(c.lignes.filter(l => l.etat === 'exigible' || l.etat === 'en_retard'), l => l.reste);
    const enRetard = somme(c.lignes.filter(l => l.etat === 'en_retard'), l => l.reste + (l.achatReste ?? 0));
    argent.vendu += vendu; argent.reste += c.reste; argent.regle += vendu - c.reste;
    argent.aPayerMaintenant += aPayer; argent.enRetard += enRetard;
    if (c.reste > 0) argent.clientsQuiDoivent++;
    if (aPayer > 0) argent.clientsAPayer++;
    if (enRetard > 0) argent.clientsEnRetard++;
    for (const l of c.lignes) argent.parNature[l.type] += l.reste;
  }
  assert.deepEqual(t.argent, argent);
  assert.ok(t.argent.reste > 0 && t.argent.aPayerMaintenant > 0);
  assert.equal(t.argent.regle + t.argent.reste, t.argent.vendu);
  assert.equal(somme(Object.values(t.argent.parNature)), t.argent.reste);
  assert.deepEqual(t.actions, actionsDuJour(s.db, jour));

  // les mois : M-2, M-1, M, mouvements non annulés
  const mouvements = s.db.prepare('SELECT * FROM mouvements WHERE annule = 0').all();
  assert.deepEqual(t.mois.map(m => [m.mois, m.enCours]), [['2026-09', false], ['2026-10', false], ['2026-11', true]]);
  for (const m of t.mois) {
    const du = mouvements.filter(x => x.date.startsWith(m.mois));
    assert.equal(m.total, somme(du, x => (x.sens === 'entree' ? x.montant : -x.montant)));
    assert.equal(m.versements, du.filter(x => x.sens === 'entree').length);
  }
  assert.ok(t.mois.at(-1).versements > 0);

  // les conteneurs qui ont une voiture pas remise, par arrivée prévue puis par id
  assert.deepEqual(t.conteneurs.map(c => c.numero), ['TSTU0000001', 'TSTU0000002', 'TSTU0000003']);
  for (const c of t.conteneurs) {
    const { n, stock } = s.db.prepare('SELECT COUNT(*) AS n, SUM(client_id IS NULL) AS stock FROM vehicules WHERE conteneur_id = ? AND annulee = 0').get(c.id);
    assert.deepEqual([c.voitures, c.enStock], [n, stock]);
  }
  const ct3 = t.conteneurs.at(-1);
  assert.deepEqual([ct3.depart, ct3.eta, ct3.arrivee, ct3.joursRestants, ct3.joursDeMer, ct3.dureeTraversee], ['2026-11-08', '2027-01-09', null, 57, 5, 62]);
  assert.equal(t.horsConteneurs + somme(t.conteneurs, c => c.resteDesClients), t.argent.reste);
  assert.deepEqual(t.prochaineArrivee, { numeros: ['TSTU0000001', 'TSTU0000002'], eta: '2027-01-05', dans: 53 });

  // voitures et clients
  assert.equal(t.voitures.total, s.db.prepare('SELECT COUNT(*) AS n FROM vehicules WHERE annulee = 0').get().n);
  assert.equal(somme(t.voitures.parStatut, x => x.n), t.voitures.total);
  assert.ok(t.voitures.stock.length > 0);
  assert.ok(t.clients.premiers.length > 0 && t.clients.premiers.length <= 5);
  assert.equal(t.clients.quiDoivent, t.argent.clientsQuiDoivent);
  t.clients.premiers.forEach((c, i, l) => {
    assert.ok(c.reste > 0 && (i === 0 || l[i - 1].reste >= c.reste));
    assert.equal(c.regle + c.reste, c.vendu);
  });

  // toutes les voitures du conteneur 3 remises : il sort de la liste, ce que doivent encore ses clients passe hors conteneurs
  s.db.prepare("UPDATE vehicules SET statut = 'remise' WHERE conteneur_id = ?").run(ct3.id);
  const apres = tableauDeBord(s.db, jour);
  assert.deepEqual(apres.conteneurs.map(c => c.numero), ['TSTU0000001', 'TSTU0000002']);
  assert.equal(apres.horsConteneurs + somme(apres.conteneurs, c => c.resteDesClients), apres.argent.reste);

  // en retard : le montant et les clients des cartes « retard » de la page Aujourd'hui
  s.db.prepare("UPDATE conteneurs SET date_arrivee = '2027-01-09' WHERE id = ?").run(ct3.id);
  for (const { client_id } of s.db.prepare('SELECT DISTINCT client_id FROM vehicules WHERE conteneur_id = ? AND client_id IS NOT NULL').all(ct3.id))
    s.db.prepare("INSERT INTO relances (type, client_id, conteneur_id, envoye_le, par) VALUES ('arrivee', ?, ?, '2027-01-09', 'eric')").run(client_id, ct3.id);
  const tard = tableauDeBord(s.db, '2027-01-25');
  const retards = tard.actions.filter(a => a.type === 'retard');
  assert.ok(tard.argent.enRetard > 0);
  assert.deepEqual([tard.argent.enRetard, tard.argent.clientsEnRetard], [somme(retards, a => a.montant), new Set(retards.map(a => a.clientId)).size]);
  await s.fermer();
});

test('conteneurs dans les cas limites : arrivé, arrivée prévue dépassée, sans départ, sans arrivée prévue', async () => {
  const s = await demarrer();
  const jour = '2027-01-10';
  const ajouter = (numero, depart, eta, arrivee) => {
    const ct = Number(s.db.prepare('INSERT INTO conteneurs (numero, date_depart, eta, date_arrivee) VALUES (?, ?, ?, ?)').run(numero, depart, eta, arrivee).lastInsertRowid);
    s.db.prepare("INSERT INTO vehicules (type, conteneur_id, marque, modele, statut) VALUES ('perso', ?, 'Kia', ?, 'en_mer')").run(ct, numero);
  };
  ajouter('A', '2026-11-20', '2027-01-15', '2027-01-08'); // arrivé avant la date prévue, voiture pas encore remise
  ajouter('B', '2026-11-20', '2027-01-07', null);         // arrivée prévue dépassée de 3 jours
  ajouter('C', null, '2027-01-09', null);                 // départ pas enregistré
  ajouter('D', '2026-12-20', null, null);                 // sans arrivée prévue
  ajouter('E', '2027-01-05', '2026-12-30', null);         // arrivée prévue avant le départ : une faute de saisie
  const t = tableauDeBord(s.db, jour);
  const ct = Object.fromEntries(t.conteneurs.map(c => [c.numero, c]));
  assert.deepEqual(t.conteneurs.map(c => c.numero), ['E', 'B', 'C', 'A', 'D']);
  assert.deepEqual([ct.A.joursRestants, ct.A.joursDeMer, ct.A.dureeTraversee], [null, null, null]);
  assert.deepEqual([ct.B.joursRestants, ct.B.joursDeMer, ct.B.dureeTraversee], [-3, 48, 48]);
  assert.deepEqual([ct.C.joursRestants, ct.C.joursDeMer, ct.C.dureeTraversee], [-1, null, null]);
  assert.deepEqual([ct.D.joursRestants, ct.D.joursDeMer, ct.D.dureeTraversee], [null, null, null]);
  assert.deepEqual([ct.E.joursDeMer, ct.E.dureeTraversee], [null, null]);
  assert.equal(t.prochaineArrivee, null);
  assert.deepEqual(t.voitures.stock.map(v => [v.libelle, v.conteneur]), [['Kia E', 'E'], ['Kia B', 'B'], ['Kia C', 'C'], ['Kia A', 'A'], ['Kia D', 'D']]);
  assert.deepEqual(t.voitures.parStatut, [{ statut: 'en_mer', libelle: 'En mer', n: 5 }]);
  // base sans client : tout vaut 0 ; les mois passent l'année
  assert.equal(t.argent.vendu + t.argent.reste + t.horsConteneurs + somme(t.conteneurs, c => c.resteDesClients), 0);
  assert.deepEqual(t.mois, [
    { mois: '2026-11', total: 0, versements: 0, enCours: false },
    { mois: '2026-12', total: 0, versements: 0, enCours: false },
    { mois: '2027-01', total: 0, versements: 0, enCours: true }]);
  await s.fermer();
});

test('un client qui a trop payé : son reste vaut 0, il sort des premiers, aucun montant n’est négatif', async () => {
  const s = await demarrer({ donnees: true });
  const avant = tableauDeBord(s.db, s.aujourdhui);
  const premier = avant.clients.premiers[0];
  s.db.prepare(`INSERT INTO mouvements (client_id, sens, montant, date, mode, saisi_par, saisi_le)
    VALUES (?, 'entree', 50000000, ?, 'especes', 'eric', ?)`).run(premier.id, s.aujourdhui, s.aujourdhui);
  const t = tableauDeBord(s.db, s.aujourdhui);
  assert.ok(!t.clients.premiers.some(c => c.id === premier.id));
  assert.equal(t.clients.quiDoivent, avant.clients.quiDoivent - 1);
  // le trop-payé ne compte pas : seul son reste passe dans le réglé
  assert.equal(t.argent.vendu, avant.argent.vendu);
  assert.equal(t.argent.reste, avant.argent.reste - premier.reste);
  assert.ok(t.argent.regle <= t.argent.vendu);
  assert.equal(t.argent.regle + t.argent.reste, t.argent.vendu);
  const { parNature, ...montants } = t.argent;
  assert.ok([...Object.values(montants), ...Object.values(parNature)].every(n => Number.isInteger(n) && n >= 0));
  await s.fermer();
});

test('le point du matin : messages, retard, prochain conteneur', () => {
  const tableau = ({ actions = [], enRetard = 0, clientsEnRetard = 0, prochaineArrivee = null } = {}) =>
    ({ actions, argent: { enRetard, clientsEnRetard, reste: 1234000 }, prochaineArrivee });
  const msg = type => ({ type, message: 'Bonjour' });
  const reste = `Il reste ${fcfa(1234000)} à encaisser.`;
  assert.deepEqual(pointDuMatin(tableau()),
    ['Aucun message à envoyer aujourd’hui.', `Aucun paiement n’est en retard. ${reste}`, 'Aucun conteneur n’est en route.']);
  assert.equal(pointDuMatin(tableau({ actions: [{ type: 'eta_depassee' }, { type: 'a_remettre' }] }))[0],
    'Aucun message à envoyer aujourd’hui ; 2 points à vérifier.');
  assert.equal(pointDuMatin(tableau({ actions: [msg('relance_achat')] }))[0], '1 message à envoyer aujourd’hui : 1 prix d’achat à encaisser.');
  assert.equal(pointDuMatin(tableau({ actions: [...Array(4).fill(msg('relance_achat')), ...Array(4).fill(msg('annonce_depart')), { type: 'eta_depassee' }] }))[0],
    '8 messages à envoyer aujourd’hui : 4 prix d’achat à encaisser et 4 annonces de départ pour le groupe. Et 1 point à vérifier.');
  // dans l'ordre de la page Aujourd'hui, quel que soit l'ordre reçu
  assert.equal(pointDuMatin(tableau({ actions: [msg('annonce_arrivee'), msg('retard'), msg('douane'), msg('retard')] }))[0],
    '4 messages à envoyer aujourd’hui : 2 paiements en retard à relancer, 1 douane à encaisser et 1 annonce d’arrivée pour le groupe.');
  assert.equal(pointDuMatin(tableau({ enRetard: 30000, clientsEnRetard: 1 }))[1], `${fcfa(30000)} en retard, chez 1 client. ${reste}`);
  const arrivee = (numeros, dans) => pointDuMatin(tableau({ prochaineArrivee: { numeros, eta: '2026-12-07', dans } }))[2];
  assert.equal(arrivee(['TSTU0000001'], 25), 'Le prochain conteneur attendu, TSTU0000001, arrive le 07/12/2026, dans 25 jours.');
  assert.equal(arrivee(['TSTU0000001', 'TSTU0000002'], 25), 'Les prochains conteneurs attendus, TSTU0000001 et TSTU0000002, arrivent le 07/12/2026, dans 25 jours.');
  assert.equal(arrivee(['TSTU0000001'], 1), 'Le prochain conteneur attendu, TSTU0000001, arrive le 07/12/2026, dans 1 jour.');
  assert.equal(arrivee(['TSTU0000001'], 0), 'Le prochain conteneur attendu, TSTU0000001, arrive le 07/12/2026, aujourd’hui.');
});

// 30 mots de passe faux sur un compte, venus d'Internet, chacun depuis son bloc d'adresses (comme tests/securite.test.js) ;
// fetch ne laisse pas choisir l'en-tête Host : on passe par node:http.
const rafale = async (s, identifiant) => {
  const avant = console.warn;
  console.warn = () => {};
  try {
    for (let i = 0; i < 30; i++) await new Promise((ok, ko) => {
      const hote = 'transport.mougniertech.com';
      const req = http.request(`${s.url}/connexion`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded',
        host: hote, origin: `https://${hote}`, 'cf-connecting-ip': `2001:db8:c${i.toString(16)}::1`, 'x-forwarded-proto': 'https' } },
      rep => { rep.resume(); rep.on('end', ok); });
      req.on('error', ko);
      req.end(String(new URLSearchParams({ identifiant, mot_de_passe: 'faux' })));
    });
  } finally { console.warn = avant; }
};

test('l’accueil à « / » : bonjour, date, point du matin, reste à encaisser ; Aujourd’hui passe à « /aujourdhui »', async () => {
  const s = await demarrer({ donnees: true });
  const t = tableauDeBord(s.db, s.aujourdhui);
  const r = await s.get('/', s.admin);
  assert.equal(r.status, 200);
  const page = (await r.text()).replaceAll('\u00a0', ' '); // montants en espaces insécables
  for (const attendu of ['Bonjour Eric', dateLongue(s.aujourdhui), ...pointDuMatin(t).map(p => String(html`${p}`)), fcfa(t.argent.reste),
    'href="/aujourdhui"', '<a href="/" aria-current="page">Accueil</a>'])
    assert.ok(page.includes(attendu), attendu);
  assert.doesNotMatch(page, /style="/);

  const aujourdhui = await s.get('/aujourdhui', s.collab);
  assert.equal(aujourdhui.status, 200);
  assert.match(await aujourdhui.text(), /<h1>Aujourd’hui<\/h1>/);
  const ct = s.db.prepare('SELECT MIN(id) AS id FROM conteneurs').get().id;
  const envoye = await s.post('/relances', { type: 'groupe_depart', conteneur_id: ct }, s.collab);
  assert.deepEqual([envoye.status, envoye.headers.get('location')], [302, '/aujourdhui']);
  await s.fermer();
});

test('l’accueil : le partenaire n’y entre pas, la collaboratrice n’y voit ni alerte, ni Marges, ni won', async () => {
  const s = await demarrer({ donnees: true });
  const partenaire = await s.get('/', s.ayaan);
  assert.deepEqual([partenaire.status, partenaire.headers.get('location')], [302, '/partenaire']);
  assert.equal((await s.get('/aujourdhui', s.ayaan)).status, 403);
  await rafale(s, 'eric');
  const collab = await (await s.get('/', s.collab)).text();
  for (const interdit of ['mots de passe faux', 'href="/marges"', '₩', 'style="']) assert.ok(!collab.includes(interdit), interdit);
  const admin = await (await s.get('/', s.admin)).text();
  assert.match(admin, /mots de passe faux/);
  assert.doesNotMatch(admin, /style="/);
  await s.fermer();
});

test('barres : des rect sur 1000, à la suite ; rien quand le total vaut 0', () => {
  assert.equal(String(barres([{ valeur: 1, classe: 'a' }, { valeur: 3, classe: 'b' }], 4)), '<svg class="barres" viewBox="0 0 1000 10" '
    + 'preserveAspectRatio="none" aria-hidden="true"><rect x="0" width="250" height="10" class="a"/><rect x="250" width="750" height="10" class="b"/></svg>');
  assert.equal(barres([{ valeur: 5, classe: 'a' }], 0), '');
});

test('l’accueil : l’argent par nature et par mois, les conteneurs, les voitures sans client, les clients qui doivent', async () => {
  const s = await demarrer({ donnees: true });
  appliquerSuiviDu11Novembre(s.db, { date: '2026-11-11' });
  s.aujourdhui = '2026-11-13';
  const t = tableauDeBord(s.db, s.aujourdhui);
  const page = (await (await s.get('/', s.admin)).text()).replaceAll('\u00a0', ' '); // montants en espaces insécables
  const echappe = texte => String(html`${texte}`);
  assert.ok(t.conteneurs.length > 0 && t.voitures.stock.length > 0 && t.clients.premiers.length > 0);
  // chaque conteneur a sa ligne, avec ce que doivent ses clients
  const ligne = (debut, fin) => page.slice(page.indexOf(debut), page.indexOf(fin, page.indexOf(debut)));
  for (const c of t.conteneurs)
    assert.ok(ligne(`href="/conteneurs/${c.id}">${c.numero}</a>`, '</tr>').includes(fcfa(c.resteDesClients)), c.numero);
  for (const m of t.mois) assert.ok(page.includes(moisEnLettres(m.mois)), m.mois);
  const [premier] = t.clients.premiers;
  assert.ok(ligne(`href="/clients/${premier.id}">${echappe(premier.nom)}</a>`, '</li>').includes(fcfa(premier.reste)));
  assert.ok(page.includes('Voitures sans client (à moi)'));
  assert.ok(page.includes(fcfa(t.argent.parNature.achat)));
  // dans l'ordre de la spec : l'argent, les conteneurs, À faire, puis les voitures et les clients
  const ordre = ['Ce reste, par nature', 'id="conteneurs"', 'id="a-faire"', 'Clients qui doivent le plus'].map(x => page.indexOf(x));
  assert.ok(ordre.every((n, i) => n > 0 && (i === 0 || ordre[i - 1] < n)), String(ordre));
  assert.doesNotMatch(page, /style="|NaN|undefined/);
  await s.fermer();
});

test('l’accueil sur une base vide : des zéros, aucun conteneur, ni NaN ni undefined', async () => {
  const s = await demarrer();
  const r = await s.get('/', s.admin);
  assert.equal(r.status, 200);
  const page = (await r.text()).replaceAll('\u00a0', ' ');
  for (const attendu of ['0 F', '0 %', '<li>Aucun conteneur n’est en route.</li>', '<p class="chapo">Aucun conteneur n’est en route.</p>',
    'Aucun client ne doit d’argent.']) assert.ok(page.includes(attendu), attendu);
  assert.doesNotMatch(page, /NaN|undefined|style="/);
  await s.fermer();
});

test('l’accueil échappe le nom d’un client', async () => {
  const s = await demarrer();
  const ins = (sql, ...p) => Number(s.db.prepare(sql).run(...p).lastInsertRowid);
  const zoe = ins("INSERT INTO clients (nom, cree_le) VALUES ('Zoé <b>&', '2026-11-01')");
  const commande = ins("INSERT INTO commandes (client_id, cree_le) VALUES (?, '2026-11-01')", zoe);
  ins("INSERT INTO vehicules (type, client_id, commande_id, marque, modele, achat, transport) VALUES ('vente', ?, ?, 'Kia', 'Rio', 2000000, 800000)", zoe, commande);
  assert.equal(tableauDeBord(s.db, s.aujourdhui).clients.premiers[0].id, zoe);
  const page = await (await s.get('/', s.admin)).text();
  assert.ok(page.includes(`href="/clients/${zoe}">Zoé &lt;b&gt;&amp;</a>`));
  assert.ok(!page.includes('<b>&'));
  await s.fermer();
});

// Relecture finale : un conteneur en retard n'est pas « pas en route », les alertes restent en haut de la page,
// les voitures « à moi » déjà remises ne comptent plus comme sans client.
test('aucune arrivée à venir : l’accueil nomme les conteneurs en retard ou sans date au lieu de dire qu’aucun n’est en route', async () => {
  const s = await demarrer();
  const jour = '2027-01-10';
  const ajouter = (numero, depart, eta, arrivee, statut = 'en_mer') => {
    const ct = Number(s.db.prepare('INSERT INTO conteneurs (numero, date_depart, eta, date_arrivee) VALUES (?, ?, ?, ?)').run(numero, depart, eta, arrivee).lastInsertRowid);
    s.db.prepare("INSERT INTO vehicules (type, conteneur_id, marque, modele, statut) VALUES ('perso', ?, 'Kia', ?, ?)").run(ct, numero, statut);
    return ct;
  };
  ajouter('B', '2026-11-20', '2027-01-07', null);
  let t = tableauDeBord(s.db, jour);
  assert.deepEqual(t.attente, { depassees: [{ numero: 'B', eta: '2027-01-07' }], sansDate: [] });
  assert.equal(pointDuMatin(t)[2], 'Aucune arrivée prévue à venir : B a dépassé sa date d’arrivée prévue (07/01/2027).');
  ajouter('E', '2027-01-05', '2026-12-30', null);
  ajouter('D', '2026-12-20', null, null);
  const a = ajouter('A', '2026-11-20', null, '2027-01-08', 'arrivee'); // arrivé, sans arrivée prévue saisie
  s.db.prepare("INSERT INTO vehicules (type, conteneur_id, marque, modele, statut) VALUES ('perso', ?, 'Kia', 'remise', 'remise')").run(a);
  t = tableauDeBord(s.db, jour);
  assert.equal(pointDuMatin(t)[2],
    'Aucune arrivée prévue à venir : E et B ont dépassé leur date d’arrivée prévue ; D n’a pas encore de date d’arrivée prévue.');
  // la voiture remise ne compte plus comme sans client, ni dans son conteneur ni dans les voitures
  const ctA = t.conteneurs.find(c => c.numero === 'A');
  assert.deepEqual([ctA.voitures, ctA.enStock], [2, 1]);
  assert.deepEqual([t.voitures.total, t.voitures.sansClient, t.voitures.stock.length], [5, 4, 4]);

  s.aujourdhui = jour;
  await rafale(s, 'eric');
  const page = (await (await s.get('/', s.admin)).text()).replaceAll('\u00a0', ' ');
  assert.ok(!page.includes('Aucun conteneur n’est en route'));
  assert.ok(page.includes('<strong>Date dépassée pour E et B</strong>'));
  // A : arrivé sans arrivée prévue saisie, la colonne donne sa date d'arrivée
  assert.match(page, /href="\/conteneurs\/\d+">A<\/a>[\s\S]*?data-libelle="Arrivée prévue">08\/01\/2027<\/td>/);
  assert.ok(page.includes('dont <b>4 sans client</b>'));
  // les alertes de l'administrateur avant tout le reste
  assert.ok(page.indexOf('mots de passe faux') > 0 && page.indexOf('mots de passe faux') < page.indexOf('Bonjour Eric'));
  await s.fermer();
});

test('le point du matin sans arrivée à venir, et le pourcentage qui ne passe pas seul à la ligne', async () => {
  const tableau = attente => ({ actions: [], argent: { enRetard: 0, clientsEnRetard: 0, reste: 0 }, prochaineArrivee: null, attente });
  assert.equal(pointDuMatin(tableau({ depassees: [], sansDate: ['TSTU0000004'] }))[2],
    'Aucune arrivée prévue à venir : TSTU0000004 n’a pas encore de date d’arrivée prévue.');
  assert.equal(pointDuMatin(tableau({ depassees: [], sansDate: ['A', 'B'] }))[2],
    'Aucune arrivée prévue à venir : A et B n’ont pas encore de date d’arrivée prévue.');
  const s = await demarrer({ donnees: true });
  const page = await (await s.get('/', s.admin)).text();
  assert.doesNotMatch(page, /\d (%)/);
  assert.match(page, /\d\u00a0%/);
  await s.fermer();
});

test('l’accueil : un montant ne se coupe jamais en fin de ligne', async () => {
  const s = await demarrer({ donnees: true });
  appliquerSuiviDu11Novembre(s.db, { date: '2026-11-11' });
  s.aujourdhui = '2026-11-13';
  const t = tableauDeBord(s.db, s.aujourdhui);
  const page = await (await s.get('/', s.admin)).text();
  assert.ok(page.includes(`Il reste ${fcfa(t.argent.reste).replaceAll(' ', '\u00a0')} à encaisser.`));
  assert.doesNotMatch(page, /\d \d{3}(?!\d)|\d F\b/); // ni entre les milliers, ni avant « F »
  await s.fermer();
});
