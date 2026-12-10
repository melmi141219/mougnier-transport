import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { demarrer } from './aide.js';
import { compteClient } from '../src/compte.js';

const idClient = (s, nom) => s.db.prepare('SELECT id FROM clients WHERE nom = ?').get(nom).id;
const commandeDe = (s, nom) => s.db.prepare('SELECT id FROM commandes WHERE client_id = ? ORDER BY id').get(idClient(s, nom)).id;
const emettre = async (s, nom, cookie = s.collab) => {
  const r = await s.post(`/commandes/${commandeDe(s, nom)}/contrat`, {}, cookie);
  return { r, texte: r.status === 302 ? await (await s.get(r.headers.get('location'), s.collab)).text() : await r.text() };
};
const occurrences = (texte, motif) => texte.split(motif).length - 1;
const dernierContrat = s => JSON.parse(s.db.prepare("SELECT donnees FROM documents WHERE type = 'contrat' ORDER BY id DESC").get().donnees);
const echeancier = d => d.echeancier.map(x => [x.type, x.conteneur, x.montant]);
const decomposition = d => d.vehicules.map(x => [x.achat, x.transport, x.douane, x.fraisService, x.total, x.aLaCommande]);
const verrouAchat = (s, modele) => s.db.prepare('SELECT verrou_achat a FROM vehicules WHERE modele = ?').get(modele).a;

test('contrat de Brigitte : montants, échéancier, clauses', async () => {
  const s = await demarrer({ donnees: true });
  s.aujourdhui = '2026-11-20';
  const { r, texte } = await emettre(s, 'Brigitte');
  assert.equal(r.status, 302);
  for (const attendu of ['MT-C-2026-001', '20/11/2026', 'Brigitte', 'Sportage', '8 036 000', 'huit millions trente-six mille',
    '3 300 000', '1 600 000', '2 695 000', '441 000', '3 270 000', '2 041 000', 'vendu en l’état', 'Corée du Sud',
    'communiqués ultérieurement', 'dans un délai de 10 jours', '0,5 % par jour de retard, plafonné à 10 %',
    'magasinage, surestaries', 'sauf les frais et malus de retard prévus à l’article 5', 'Acte de vente de véhicule avec',
    'Reste du prix d’achat', 'Transport et frais — conteneur communiqué ultérieurement', 'Douane — conteneur communiqué ultérieurement',
    'Dès la fin des démarches du transitaire, avant la remise du véhicule', 'le prix d’achat du véhicule, puis son transport, puis la douane',
    'Le véhicule reste la propriété du Vendeur jusqu’au paiement intégral des sommes qui le concernent',
    'Eric Patrick MOUGNIER', 'juridictions compétentes de Libreville', 'Lu et approuvé'])
    assert.ok(texte.includes(attendu), attendu);
  // 3 270 000 versés paient d'abord le prix d'achat (3 300 000) : il en reste 30 000, puis le transport et la douane
  assert.deepEqual(echeancier(dernierContrat(s)), [['acompte', null, 3270000], ['achat', null, 30000], ['solde', null, 2041000], ['douane', null, 2695000]]);
  await s.fermer();
});

test('le prix est verrouillé : modifier la fiche ne change ni le solde ni le contrat émis', async () => {
  const s = await demarrer({ donnees: true });
  const { r, texte } = await emettre(s, 'Brigitte');
  const v = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'Sportage'").get().id;
  await s.post('/vehicules/' + v, { marque: 'Kia', modele: 'Sportage', version: 'full option', achat: '3 500 000', transport: '1 600 000' }, s.collab);
  await s.post('/clients/' + idClient(s, 'Brigitte'), { nom: 'Brigitte MODIFIÉE' }, s.collab);
  assert.equal(compteClient(s.db, idClient(s, 'Brigitte MODIFIÉE'), s.aujourdhui).total, 8036000);
  assert.equal(await (await s.get(r.headers.get('location'), s.collab)).text(), texte);
  await s.fermer();
});

test('ré-émettre remplace l’ancien contrat et reprend les prix à jour', async () => {
  const s = await demarrer({ donnees: true });
  const premier = await emettre(s, 'Brigitte');
  const v = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'Sportage'").get().id;
  await s.post('/vehicules/' + v, { marque: 'Kia', modele: 'Sportage', achat: '3 500 000', transport: '1 600 000' }, s.collab);
  const second = await emettre(s, 'Brigitte');
  assert.ok(second.texte.includes('MT-C-2026-002'));
  assert.ok(second.texte.includes('annule et remplace le contrat n° MT-C-2026-001'));
  assert.ok(second.texte.includes('8 364 000'));
  assert.equal(compteClient(s.db, idClient(s, 'Brigitte'), s.aujourdhui).total, 8364000);
  // le prix d'achat est reverrouillé lui aussi : 3 500 000 + 1 600 000 + 9 % (459 000), douane 2 805 000
  assert.equal(verrouAchat(s, 'Sportage'), 3500000);
  const d = dernierContrat(s);
  assert.deepEqual(decomposition(d), [[3500000, 1600000, 2805000, 459000, 8364000, 3500000]]);
  assert.deepEqual(echeancier(d), [['acompte', null, 3270000], ['achat', null, 230000], ['solde', null, 2059000], ['douane', null, 2805000]]);
  assert.deepEqual(s.db.prepare("SELECT numero, etat FROM documents WHERE type = 'contrat' ORDER BY id").all().map(x => ({ ...x })),
    [{ numero: 'MT-C-2026-001', etat: 'remplace' }, { numero: 'MT-C-2026-002', etat: 'emis' }]);
  assert.match(await (await s.get(premier.r.headers.get('location'), s.collab)).text(), /Remplacé/);
  await s.fermer();
});

test('pas de contrat pour un contrat papier, une commande vide ou inconnue', async () => {
  const s = await demarrer({ donnees: true });
  assert.equal((await emettre(s, 'Lucien')).r.status, 409);
  await s.post(`/clients/${idClient(s, 'Gaston')}/commandes`, { mode: 'deux' }, s.collab);
  assert.equal((await emettre(s, 'Gaston')).r.status, 409);
  assert.equal((await s.post('/commandes/9999/contrat', {}, s.collab)).status, 404);
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM documents').get().n, 0);
  await s.fermer();
});

test('forfait (Fabrice) : acompte, un seul solde, pas de ligne douane ni de décomposition', async () => {
  const s = await demarrer({ donnees: true });
  const { texte } = await emettre(s, 'Fabrice');
  for (const attendu of ['5 500 000', 'cinq millions cinq cent mille', '2 000 000', '3 500 000', 'Solde — conteneur TSTU0000003', 'ESSAI000000000003', 'TSTU0000003'])
    assert.ok(texte.includes(attendu), attendu);
  assert.deepEqual(echeancier(dernierContrat(s)), [['acompte', null, 2000000], ['solde', 'TSTU0000003', 3500000]]);
  assert.ok(!texte.includes('Dès la fin des démarches du transitaire'));
  assert.ok(!texte.includes('Frais de service'));
  // ni prix d'achat ni douane dans l'échéancier : la phrase sur leur ordre n'a pas lieu d'être
  assert.ok(texte.includes('<h1>Acte de vente de véhicule avec versement d’acompte</h1>'));
  assert.ok(texte.includes('<p>Les versements de l’Acquéreur règlent les échéances dans leur ordre.'));
  assert.ok(!texte.includes('puis la douane'));
  await s.fermer();
});

test('plusieurs voitures (Carole) : une désignation par voiture, total 19 844 000', async () => {
  const s = await demarrer({ donnees: true });
  const { texte } = await emettre(s, 'Carole Mba');
  assert.equal(occurrences(texte, 'N° de châssis'), 3);
  for (const attendu of ['19 844 000', 'dix-neuf millions huit cent quarante-quatre mille', '6 500 000', 'les véhicules', 'Acte de vente de véhicules'])
    assert.ok(texte.includes(attendu), attendu);
  // 6 500 000 = 3 900 000 + 2 500 000 + 100 000 des trois prix d'achat ; Maxcruz 5 995 000 − 3 900 000 ; i30 2 × (3 597 000 − 2 500 000)
  assert.deepEqual(echeancier(dernierContrat(s)), [['acompte', null, 6500000], ['achat', null, 2400000], ['solde', 'TSTU0000003', 2095000],
    ['douane', 'TSTU0000003', 3025000], ['solde', null, 2194000], ['douane', null, 3630000]]);
  // la Maxcruz est seule dans son conteneur, les deux i30 sont ensemble (conteneur communiqué ultérieurement)
  const remise = 'Dès la fin des démarches du transitaire, avant la remise';
  assert.deepEqual(dernierContrat(s).echeancier.filter(x => x.type === 'douane').map(x => [x.conteneur, x.moment]),
    [['TSTU0000003', `${remise} du véhicule`], [null, `${remise} des véhicules de ce conteneur`]]);
  await s.fermer();
});

test('deux commandes : les versements couvrent d’abord la plus ancienne', async () => {
  const s = await demarrer();
  await s.post('/clients', { nom: 'Paul' }, s.collab);
  const paul = idClient(s, 'Paul');
  for (const forfait of ['1 000 000', '2 000 000']) {
    await s.post(`/clients/${paul}/commandes`, { mode: 'unique' }, s.collab);
    const cmd = s.db.prepare('SELECT MAX(id) id FROM commandes').get().id;
    await s.post('/vehicules', { type: 'vente', commande_id: cmd, marque: 'Kia', modele: 'Morning', forfait }, s.collab);
  }
  await s.post(`/clients/${paul}/mouvements`, { sens: 'entree', montant: '1 500 000', date: '2026-11-10', mode: 'especes' }, s.collab);
  const [a, b] = s.db.prepare('SELECT id FROM commandes ORDER BY id').all().map(c => c.id);
  await s.post(`/commandes/${a}/contrat`, {}, s.collab);
  await s.post(`/commandes/${b}/contrat`, {}, s.collab);
  const donnees = s.db.prepare("SELECT donnees FROM documents WHERE type = 'contrat' ORDER BY id").all().map(d => JSON.parse(d.donnees));
  assert.deepEqual(donnees.map(d => [d.total, d.acompte, d.echeancier.at(-1).montant]), [[1000000, 1000000, 0], [2000000, 500000, 1500000]]);
  await s.fermer();
});

test('le contrat échappe ce que l’on a saisi', async () => {
  const s = await demarrer();
  await s.post('/clients', { nom: '<img src=x onerror=alert(1)>' }, s.collab);
  await s.post(`/clients/${s.db.prepare('SELECT id FROM clients').get().id}/commandes`, { mode: 'unique' }, s.collab);
  await s.post('/vehicules', { type: 'vente', commande_id: 1, marque: 'Kia', modele: '<b>K5</b>', forfait: '5 500 000' }, s.collab);
  const r = await s.post('/commandes/1/contrat', {}, s.collab);
  const texte = await (await s.get(r.headers.get('location'), s.collab)).text();
  assert.ok(!texte.includes('<img src=x'));
  assert.ok(!texte.includes('<b>K5</b>'));
  await s.fermer();
});

test('marquer un contrat comme signé', async () => {
  const s = await demarrer({ donnees: true });
  await emettre(s, 'Fabrice');
  const doc = s.db.prepare('SELECT id FROM documents').get().id;
  assert.equal((await s.post(`/documents/${doc}/signe`, {}, s.collab)).status, 302);
  assert.equal(s.db.prepare('SELECT etat FROM documents WHERE id = ?').get(doc).etat, 'signe');
  assert.equal((await s.post('/documents/9999/signe', {}, s.collab)).status, 404);
  await s.fermer();
});

test('remise refusée tant qu’il reste à payer, acceptée ensuite avec un procès-verbal', async () => {
  const s = await demarrer({ donnees: true });
  const fabrice = idClient(s, 'Fabrice');
  const k5 = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'K5'").get().id;
  s.aujourdhui = '2026-12-20';
  assert.equal((await s.post(`/vehicules/${k5}/remise`, { date: '2026-12-20' }, s.collab)).status, 409); // pas encore dédouanée
  s.db.prepare("UPDATE vehicules SET statut = 'dedouanee' WHERE id = ?").run(k5);
  const refus = await s.post(`/vehicules/${k5}/remise`, { date: '2026-12-20' }, s.collab);
  assert.equal(refus.status, 409);
  assert.match(await refus.text(), /Il reste 3 500 000 F à payer avant de remettre cette voiture : elle ne peut pas encore être remise\./); // une seule voiture : rien d’autre à nommer
  await s.post(`/clients/${fabrice}/mouvements`, { sens: 'entree', montant: '3 500 000', date: '2026-12-20', mode: 'especes' }, s.collab);
  assert.equal((await s.post(`/vehicules/${k5}/remise`, { date: 'demain' }, s.collab)).status, 400);
  const ok = await s.post(`/vehicules/${k5}/remise`, { date: '2026-12-20' }, s.collab);
  assert.equal(ok.status, 302);
  assert.equal(s.db.prepare('SELECT statut FROM vehicules WHERE id = ?').get(k5).statut, 'remise');
  const pv = await (await s.get(ok.headers.get('location'), s.collab)).text();
  for (const attendu of ['MT-PV-2026-001', 'Procès-verbal de livraison', 'Fabrice', 'ESSAI000000000003', '20/12/2026', 'des clés et des documents'])
    assert.ok(pv.includes(attendu), attendu);
  assert.equal((await s.post(`/vehicules/${k5}/remise`, { date: '2026-12-21' }, s.collab)).status, 409); // déjà remise
  await s.fermer();
});

test('une voiture à moi se récupère sans procès-verbal', async () => {
  const s = await demarrer({ donnees: true });
  const pride = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'Pride'").get().id;
  assert.equal((await s.post(`/vehicules/${pride}/remise`, { date: '2026-12-20' }, s.collab)).status, 302);
  assert.equal(s.db.prepare('SELECT statut FROM vehicules WHERE id = ?').get(pride).statut, 'remise');
  assert.equal(s.db.prepare('SELECT COUNT(*) n FROM documents').get().n, 0);
  await s.fermer();
});

// Référence produite par le code d’avant la version 2 du contrat (tests/references) : un contrat signé ne change pas de texte.
test('un ancien contrat (données sans version) s’affiche au caractère près comme avant', async () => {
  const s = await demarrer();
  s.db.prepare("UPDATE reglages SET valeur = '0' WHERE cle = 'cachet_actif'").run(); // la signature scannée n’est pas dans le dépôt
  const reference = nom => fs.readFileSync(new URL(`./references/${nom}`, import.meta.url), 'utf8');
  for (const [nom, { etat, donnees }] of Object.entries(JSON.parse(reference('contrats-v1.json')))) {
    const id = Number(s.db.prepare("INSERT INTO documents (type, numero, etat, donnees, cree_le, par) VALUES ('contrat', ?, ?, ?, ?, 'collab')")
      .run(donnees.numero, etat, JSON.stringify(donnees), donnees.date).lastInsertRowid);
    const r = await s.get(`/documents/${id}`, s.collab);
    assert.equal(r.status, 200, nom);
    assert.equal(await r.text(), reference(`contrat-v1-${nom}.html`), nom);
  }
  s.db.prepare("UPDATE reglages SET valeur = '1' WHERE cle = 'cachet_actif'").run();
  assert.match(await (await s.get('/documents/1', s.collab)).text(), /class="cachet"/);
  await s.fermer();
});

test('deux conteneurs (Alice) : prix d’achat, puis transport et douane conteneur par conteneur, au pluriel', async () => {
  const s = await demarrer({ donnees: true });
  const ct = numero => s.db.prepare('SELECT id FROM conteneurs WHERE numero = ?').get(numero).id;
  s.db.prepare("UPDATE conteneurs SET eta = '2027-01-04' WHERE numero = 'TSTU0000001'").run();
  s.db.prepare("UPDATE conteneurs SET eta = '2027-02-02' WHERE numero = 'TSTU0000003'").run();
  s.db.prepare("UPDATE vehicules SET conteneur_id = ? WHERE modele = 'Avante'").run(ct('TSTU0000001'));
  s.db.prepare("UPDATE vehicules SET conteneur_id = ? WHERE modele = 'Santa Fe'").run(ct('TSTU0000003'));
  s.aujourdhui = '2026-12-09';
  const { texte } = await emettre(s, 'Alice');
  const d = dernierContrat(s);
  assert.equal(d.version, 2);
  // 4 090 000 = 1 800 000 (Avante) + 2 290 000 (Santa Fe) ; Avante 2 834 000 − 1 800 000 ; Santa Fe 5 014 000 − 3 000 000
  assert.deepEqual(echeancier(d), [['acompte', null, 4090000], ['achat', null, 710000], ['solde', 'TSTU0000001', 1034000],
    ['douane', 'TSTU0000001', 1430000], ['solde', 'TSTU0000003', 2014000], ['douane', 'TSTU0000003', 2530000]]);
  assert.equal(d.echeancier.reduce((t, x) => t + x.montant, 0), d.total);
  assert.equal(d.total, 11808000);
  assert.deepEqual(d.vehicules.map(v => v.aLaCommande), [1800000, 3000000]);
  assert.equal(occurrences(texte, 'à l’arrivée de ce conteneur à Libreville'), 2);
  // une voiture par conteneur : « du véhicule », même si le contrat en a deux
  assert.equal(occurrences(texte, 'dès la fin des démarches du transitaire, avant la remise du véhicule.'), 2);
  assert.ok(!texte.includes('des véhicules de ce conteneur'));
  for (const attendu of ['Acte de vente de véhicules avec', 'Transport et frais — conteneur TSTU0000001', 'Douane — conteneur TSTU0000003',
    'Reste du prix d’achat',
    'Les versements de l’Acquéreur règlent d’abord le prix d’achat des véhicules, puis leur transport, puis la douane, dans l’ordre des échéances.',
    'après paiement intégral des sommes qui le concernent et du prix d’achat des autres véhicules commandés par l’Acquéreur',
    'Chaque véhicule reste la propriété du Vendeur', 'leur transport jusqu’à Libreville et leur dédouanement',
    'les sommes versées pour ce véhicule', 'remettre le véhicule concerné en vente', 'notification de l’arrivée du véhicule concerné',
    '<span class="montant">11 808 000 F CFA</span>'])
    assert.ok(texte.includes(attendu), attendu);
  await s.fermer();
});

test('nouveau contrat aux mêmes prix : aucun verrou ne change, ni le total, ni l’échéancier, ni la décomposition', async () => {
  const s = await demarrer({ donnees: true });
  await emettre(s, 'Brigitte');
  const verrous = () => ({ ...s.db.prepare("SELECT verrou_hors_douane h, verrou_douane d, verrou_achat a FROM vehicules WHERE modele = 'Sportage'").get() });
  assert.deepEqual(verrous(), { h: 5341000, d: 2695000, a: 3300000 });
  const v = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'Sportage'").get().id;
  await s.post('/vehicules/' + v, { marque: 'Kia', modele: 'Sportage', version: 'full option', achat: '3 500 000', transport: '1 600 000' }, s.collab);
  const r = await s.post(`/commandes/${commandeDe(s, 'Brigitte')}/contrat`, { prix: 'garder' }, s.collab);
  const texte = await (await s.get(r.headers.get('location'), s.collab)).text();
  const [avant, apres] = s.db.prepare("SELECT donnees FROM documents WHERE type = 'contrat' ORDER BY id").all().map(x => JSON.parse(x.donnees));
  assert.deepEqual(verrous(), { h: 5341000, d: 2695000, a: 3300000 });
  assert.equal(compteClient(s.db, idClient(s, 'Brigitte'), s.aujourdhui).total, 8036000);
  assert.deepEqual([apres.total, echeancier(apres)], [avant.total, echeancier(avant)]);
  assert.deepEqual(decomposition(apres), [[3300000, 1600000, 2695000, 441000, 8036000, 3300000]]);
  assert.ok(texte.includes('annule et remplace le contrat n° MT-C-2026-001'));
  assert.ok(!texte.includes('3 500 000'));
  await s.fermer();
});

test('mêmes prix : un prix d’achat pas encore verrouillé l’est une fois, une voiture ajoutée est verrouillée normalement', async () => {
  const s = await demarrer({ donnees: true });
  await emettre(s, 'Fabrice');
  // comme après la reprise : un forfait sous contrat sans verrou_achat, dont Eric saisit ensuite le montant à la commande
  s.db.prepare("UPDATE vehicules SET verrou_achat = NULL, a_la_commande = 3000000, forfait = 6000000 WHERE modele = 'K5'").run();
  await s.post('/vehicules', { type: 'vente', commande_id: commandeDe(s, 'Fabrice'), marque: 'Kia', modele: 'Morning', forfait: '2 000 000', a_la_commande: '500 000' }, s.collab);
  const r = await s.post(`/commandes/${commandeDe(s, 'Fabrice')}/contrat`, { prix: 'garder' }, s.collab);
  assert.equal(r.status, 302);
  assert.deepEqual(s.db.prepare('SELECT modele, verrou_hors_douane h, verrou_douane d, verrou_achat a FROM vehicules WHERE client_id = ? ORDER BY id')
    .all(idClient(s, 'Fabrice')).map(x => ({ ...x })), [{ modele: 'K5', h: 5500000, d: 0, a: 3000000 }, { modele: 'Morning', h: 2000000, d: 0, a: 500000 }]);
  // 2 000 000 versés : 2 000 000 sur les 3 000 000 dus à la commande de la K5 ; reste 1 000 000 + 500 000 (Morning)
  const d = dernierContrat(s);
  assert.deepEqual([d.total, echeancier(d)], [7500000, [['acompte', null, 2000000], ['achat', null, 1500000], ['solde', 'TSTU0000003', 2500000], ['solde', null, 1500000]]]);
  assert.match(await (await s.get(r.headers.get('location'), s.collab)).text(), /Montant payable à la commande/);
  await s.fermer();
});

test('contrat papier : le prix d’achat est verrouillé avec le reste du prix', async () => {
  const s = await demarrer({ donnees: true });
  await s.post(`/commandes/${commandeDe(s, 'Brigitte')}/papier`, {}, s.collab);
  assert.equal(s.db.prepare("SELECT verrou_achat a FROM vehicules WHERE modele = 'Sportage'").get().a, 3300000);
  await s.fermer();
});

test('la fiche propose un nouveau contrat aux mêmes prix ou aux prix recalculés', async () => {
  const s = await demarrer({ donnees: true });
  const fiche = async () => (await s.get(`/clients/${idClient(s, 'Brigitte')}`, s.collab)).text();
  assert.match(await fiche(), />Émettre le contrat</);
  await emettre(s, 'Brigitte');
  const texte = await fiche();
  assert.match(texte, /name="prix" value="garder">\s*<button[^>]*>Nouveau contrat, mêmes prix</);
  assert.match(texte, />Nouveau contrat, prix recalculés</);
  assert.doesNotMatch(texte, />Émettre/);
  await s.fermer();
});

test('mêmes prix après un changement du transport : la décomposition reste celle du contrat remplacé', async () => {
  const s = await demarrer({ donnees: true });
  await emettre(s, 'Brigitte');
  const v = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'Sportage'").get().id;
  await s.post('/vehicules/' + v, { marque: 'Kia', modele: 'Sportage', version: 'full option', achat: '3 300 000', transport: '1 800 000' }, s.collab);
  const r = await s.post(`/commandes/${commandeDe(s, 'Brigitte')}/contrat`, { prix: 'garder' }, s.collab);
  const texte = await (await s.get(r.headers.get('location'), s.collab)).text();
  assert.deepEqual(decomposition(dernierContrat(s)), [[3300000, 1600000, 2695000, 441000, 8036000, 3300000]]);
  assert.ok(texte.includes('du transport (4 900 000 F)'));
  assert.ok(!texte.includes('1 800 000'));
  await s.fermer();
});

// Le chemin de la mise en service : un ancien contrat (sans version), et un prix d’achat modifié avant la reprise de verrou_achat.
test('mêmes prix sur un ancien contrat : décomposition et prix d’achat repris du contrat, pas de l’achat du jour', async () => {
  const s = await demarrer({ donnees: true });
  const { donnees } = JSON.parse(fs.readFileSync(new URL('./references/contrats-v1.json', import.meta.url), 'utf8')).brigitte;
  s.db.prepare("INSERT INTO documents (type, numero, commande_id, donnees, cree_le, par) VALUES ('contrat', ?, ?, ?, ?, 'collab')")
    .run(donnees.numero, commandeDe(s, 'Brigitte'), JSON.stringify(donnees), donnees.date);
  // prix verrouillés par ce contrat (3 300 000 + 1 600 000), achat passé ensuite à 3 500 000, que la reprise a pris
  s.db.prepare("UPDATE vehicules SET verrou_hors_douane = 5341000, verrou_douane = 2695000, achat = 3500000, verrou_achat = 3500000 WHERE modele = 'Sportage'").run();
  const r = await s.post(`/commandes/${commandeDe(s, 'Brigitte')}/contrat`, { prix: 'garder' }, s.collab);
  assert.equal(r.status, 302);
  const d = dernierContrat(s);
  assert.deepEqual(decomposition(d), [[3300000, 1600000, 2695000, 441000, 8036000, 3300000]]);
  assert.equal(verrouAchat(s, 'Sportage'), 3300000);
  // 3 270 000 versés : il reste 30 000 du prix d'achat du contrat
  assert.deepEqual(echeancier(d), [['acompte', null, 3270000], ['achat', null, 30000], ['solde', null, 2041000], ['douane', null, 2695000]]);
  await s.fermer();
});

test('mêmes prix refusé quand ni les coûts du jour ni le contrat remplacé ne redonnent le prix verrouillé', async () => {
  const s = await demarrer({ donnees: true });
  await emettre(s, 'Carole Mba');
  // la Maxcruz est annulée : la 1re i30, sans châssis, prend son rang dans le contrat remplacé ; son transport change
  s.db.prepare("UPDATE vehicules SET annulee = 1 WHERE modele = 'Maxcruz'").run();
  s.db.prepare("UPDATE vehicules SET transport = 900000 WHERE id = (SELECT MIN(id) FROM vehicules WHERE modele = 'i30 GDI' AND client_id = ?)")
    .run(idClient(s, 'Carole Mba'));
  const r = await s.post(`/commandes/${commandeDe(s, 'Carole Mba')}/contrat`, { prix: 'garder' }, s.collab);
  assert.equal(r.status, 409);
  assert.match(await r.text(), /prix recalculés/);
  assert.equal(s.db.prepare("SELECT COUNT(*) n FROM documents WHERE type = 'contrat' AND etat <> 'remplace'").get().n, 1);
  await s.fermer();
});

test('une ristourne n’est pas quittancée comme un versement : elle a sa propre ligne', async () => {
  const s = await demarrer({ donnees: true });
  await emettre(s, 'Brigitte');
  const v = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'Sportage'").get().id;
  s.db.prepare('UPDATE vehicules SET douane_reelle = 2000000 WHERE id = ?').run(v);
  assert.equal((await s.post(`/vehicules/${v}/ristourne`, { montant: '500 000', motif: 'facture du transitaire' }, s.admin)).status, 302);
  const r = await s.post(`/commandes/${commandeDe(s, 'Brigitte')}/contrat`, { prix: 'garder' }, s.collab);
  const texte = await (await s.get(r.headers.get('location'), s.collab)).text();
  const d = dernierContrat(s);
  // 3 270 000 versés + 500 000 de ristourne paient le prix d'achat (3 300 000) et 470 000 du transport
  assert.equal(d.acompte, 3270000);
  assert.deepEqual(echeancier(d), [['acompte', null, 3270000], ['ristourne', null, 500000], ['solde', null, 1571000], ['douane', null, 2695000]]);
  assert.equal(d.echeancier.reduce((t, x) => t + x.montant, 0), d.total);
  assert.ok(texte.includes('la somme de <span class="montant">3 270 000 F CFA</span>'));
  assert.ok(texte.includes('une ristourne de <span class="montant">500 000 F CFA</span>'));
  assert.ok(!texte.includes('3 770 000'));
  assert.ok(!texte.includes('Ristourne accordée sur la douane : '));
  await s.fermer();
});

test('deux contrats ne quittancent jamais deux fois le même argent', async () => {
  const s = await demarrer();
  await s.post('/clients', { nom: 'Irène' }, s.collab);
  const irene = idClient(s, 'Irène');
  const commander = async (modele, achat, transport) => {
    await s.post(`/clients/${irene}/commandes`, { mode: 'deux' }, s.collab);
    const cmd = s.db.prepare('SELECT MAX(id) id FROM commandes').get().id;
    await s.post('/vehicules', { type: 'vente', commande_id: cmd, marque: 'Hyundai', modele, achat, transport }, s.collab);
    return cmd;
  };
  const c1 = await commander('Avante', '1 800 000', '800 000');
  await s.post(`/clients/${irene}/mouvements`, { sens: 'entree', montant: '3 000 000', date: '2026-11-10', mode: 'especes' }, s.collab);
  await s.post(`/commandes/${c1}/contrat`, {}, s.collab);
  s.aujourdhui = '2026-11-20';
  const c2 = await commander('Santa Fe', '3 000 000', '1 600 000');
  await s.post(`/commandes/${c2}/contrat`, {}, s.collab);
  const [d1, d2] = s.db.prepare("SELECT donnees FROM documents WHERE type = 'contrat' ORDER BY id").all().map(d => JSON.parse(d.donnees));
  // dans le compte, le prix d'achat de la Santa Fe (20/11) prend 1 200 000 avant le solde de l'Avante ;
  // mais les 3 000 000 reçus sont déjà quittancés par le 1er contrat, toujours valable
  assert.deepEqual([d1.acompte, d2.acompte], [3000000, 0]);
  assert.deepEqual(echeancier(d2), [['achat', null, 3000000], ['solde', null, 2014000], ['douane', null, 2530000]]);
  assert.equal(d2.echeancier.reduce((t, x) => t + x.montant, 0), d2.total);
  await s.fermer();
});

test('commande passée après l’arrivée d’un autre conteneur, douane pas encore facturée : le prix d’achat versé est l’acompte', async () => {
  const s = await demarrer();
  await s.post('/clients', { nom: 'Irène' }, s.collab);
  const irene = idClient(s, 'Irène');
  const commander = async (modele, achat, transport) => {
    await s.post(`/clients/${irene}/commandes`, { mode: 'deux' }, s.collab);
    const cmd = s.db.prepare('SELECT MAX(id) id FROM commandes').get().id;
    await s.post('/vehicules', { type: 'vente', commande_id: cmd, marque: 'Hyundai', modele, achat, transport }, s.collab);
    return cmd;
  };
  const ct = Number(s.db.prepare("INSERT INTO conteneurs (numero, eta, date_arrivee) VALUES ('TSTU0000001', '2026-12-01', '2026-12-01')").run().lastInsertRowid);
  await commander('Avante', '1 800 000', '800 000');
  s.db.prepare("UPDATE vehicules SET conteneur_id = ? WHERE modele = 'Avante'").run(ct);
  await s.post(`/clients/${irene}/mouvements`, { sens: 'entree', montant: '2 834 000', date: '2026-12-05', mode: 'especes' }, s.collab);
  s.aujourdhui = '2026-12-15';
  const c2 = await commander('Santa Fe', '3 000 000', '1 600 000');
  await s.post(`/clients/${irene}/mouvements`, { sens: 'entree', montant: '3 000 000', date: '2026-12-18', mode: 'especes' }, s.collab);
  s.aujourdhui = '2026-12-19';
  const r = await s.post(`/commandes/${c2}/contrat`, {}, s.collab);
  assert.equal(r.status, 302);
  // avant : acompte 2 014 000, « Reste du prix d’achat » 3 000 000, transport 0
  assert.deepEqual(echeancier(dernierContrat(s)), [['acompte', null, 3000000], ['solde', null, 2014000], ['douane', null, 2530000]]);
  await s.fermer();
});

test('contrat papier puis nouvelle commande : l’argent que couvre le contrat papier n’est pas quittancé une 2e fois', async () => {
  const s = await demarrer({ donnees: true });
  const lucien = idClient(s, 'Lucien');
  s.aujourdhui = '2026-11-20';
  await s.post(`/clients/${lucien}/commandes`, { mode: 'deux' }, s.collab);
  const cmd = s.db.prepare('SELECT MAX(id) id FROM commandes').get().id;
  await s.post('/vehicules', { type: 'vente', commande_id: cmd, marque: 'Kia', modele: 'Picanto', achat: '1 000 000', transport: '500 000' }, s.collab);
  // dans le compte, le prix d'achat de la Picanto (20/11) passe avant le solde de l'Aveo (sans date) et y prend 600 000 ;
  // or ces 600 000 font partie des 2 000 000 que le contrat papier de l'Aveo couvre déjà (1 400 000 + 600 000)
  const picanto = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'Picanto'").get().id;
  assert.equal(compteClient(s.db, lucien, s.aujourdhui).lignes.find(l => l.type === 'achat' && l.vehiculeIds[0] === picanto).paye, 600000);
  const r = await s.post(`/commandes/${cmd}/contrat`, {}, s.collab);
  assert.equal(r.status, 302);
  const d = dernierContrat(s);
  assert.equal(d.acompte, 0);
  const texte = await (await s.get(r.headers.get('location'), s.collab)).text();
  assert.ok(texte.includes('<h1>Acte de vente de véhicule</h1>')); // pas « avec versement d’acompte »
  assert.ok(texte.includes('Les versements de l’Acquéreur règlent d’abord le prix d’achat du véhicule, puis son transport, puis la douane'));
  // Picanto : 1 000 000 + 500 000 + 9 % (135 000) = 1 635 000 hors douane, douane 55 % de 1 500 000 = 825 000
  assert.deepEqual(echeancier(d), [['achat', null, 1000000], ['solde', null, 635000], ['douane', null, 825000]]);
  assert.equal(d.echeancier.reduce((t, x) => t + x.montant, 0), d.total);
  await s.fermer();
});

test('contrat papier d’une commande plus récente : réémettre le contrat de la plus ancienne lui garde son acompte', async () => {
  const s = await demarrer();
  await s.post('/clients', { nom: 'Paul' }, s.collab);
  const paul = idClient(s, 'Paul');
  const commander = async (modele, achat) => {
    await s.post(`/clients/${paul}/commandes`, { mode: 'deux' }, s.collab);
    const cmd = s.db.prepare('SELECT MAX(id) id FROM commandes').get().id;
    await s.post('/vehicules', { type: 'vente', commande_id: cmd, marque: 'Kia', modele, achat, transport: '500 000' }, s.collab);
    await s.post(`/clients/${paul}/mouvements`, { sens: 'entree', montant: achat, date: s.aujourdhui, mode: 'especes' }, s.collab);
    return cmd;
  };
  const c1 = await commander('Morning', '2 000 000');
  assert.equal((await s.post(`/commandes/${c1}/contrat`, {}, s.collab)).status, 302);
  s.aujourdhui = '2026-11-15';
  assert.equal((await s.post(`/commandes/${await commander('Picanto', '1 000 000')}/papier`, {}, s.collab)).status, 302);
  s.aujourdhui = '2026-11-20';
  assert.equal((await s.post(`/commandes/${c1}/contrat`, { prix: 'garder' }, s.collab)).status, 302);
  // le contrat papier de la Picanto couvre son prix d'achat (1 000 000), pas celui de la Morning, déjà payé et quittancé
  // (avant : acompte 540 000, et 1 460 000 de prix d'achat redemandés à la signature)
  assert.deepEqual(echeancier(dernierContrat(s)), [['acompte', null, 2000000], ['solde', null, 725000], ['douane', null, 1375000]]);
  await s.fermer();
});

test('« payable comme suit » ne liste pas de ligne à 0 ; tout payé, le contrat le dit en une phrase', async () => {
  let s = await demarrer({ donnees: true });
  // K5 payable en entier à la commande : son solde vaut 0, il reste dans le tableau (dernière ligne de solde), pas dans la liste
  s.db.prepare("UPDATE vehicules SET a_la_commande = 5500000 WHERE modele = 'K5'").run();
  let { texte } = await emettre(s, 'Fabrice');
  assert.deepEqual(echeancier(dernierContrat(s)), [['acompte', null, 2000000], ['achat', null, 3500000], ['solde', 'TSTU0000003', 0]]);
  assert.ok(texte.includes('<li>Montant payable à la commande : <span class="montant">3 500 000 F CFA</span>'));
  assert.ok(!texte.includes('Solde — conteneur TSTU0000003 : '));
  assert.ok(!texte.includes('zéro'));
  assert.ok(texte.includes('<p>Les versements de l’Acquéreur règlent d’abord le montant payable à la commande, puis le solde, dans l’ordre des échéances.'));
  await s.fermer();

  s = await demarrer();
  await s.post('/clients', { nom: 'Paul' }, s.collab);
  await s.post(`/clients/${idClient(s, 'Paul')}/commandes`, { mode: 'unique' }, s.collab);
  await s.post('/vehicules', { type: 'vente', commande_id: commandeDe(s, 'Paul'), marque: 'Kia', modele: 'Morning', forfait: '1 000 000' }, s.collab);
  await s.post(`/clients/${idClient(s, 'Paul')}/mouvements`, { sens: 'entree', montant: '1 000 000', date: '2026-11-10', mode: 'especes' }, s.collab);
  ({ texte } = await emettre(s, 'Paul'));
  assert.deepEqual(echeancier(dernierContrat(s)), [['acompte', null, 1000000], ['solde', null, 0]]);
  assert.ok(texte.includes('<p>Le prix est entièrement payé à la signature du présent acte.</p>'));
  assert.ok(!texte.includes('payable comme suit'));
  assert.ok(!texte.includes('<ul>'));
  assert.ok(!texte.includes('zéro'));
  await s.fermer();
});
