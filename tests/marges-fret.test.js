// Fret réel d'un conteneur (lu sur le BIETC) : il remplace le fret habituel pour ce conteneur seulement,
// et la douane estimée de la page Marges suit. Données d'exemple uniquement (coûts par défaut de src/db.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrer } from './aide.js';

// Conteneur d'exemple TSTU0000003 : 5 voitures à bord (Maxcruz, Tivoli, K5, Veloster, Pride).
// Coûts par défaut : fret 5 000 USD, 585 F le dollar, chargement 400 000 ₩, 100 000 ₩ par voiture, 0,4365 F le won.
// Frais en Corée par voiture : (400 000 / 5 + 100 000) × 0,4365 = 78 570 F.
// Fret habituel : 5 000 × 585 / 5 = 585 000 F → transport 663 570 F. Fret réel 4 200 $ : 491 400 F → transport 569 970 F.
test('fret réel d’un conteneur : remplace le fret habituel pour ce conteneur, et la douane estimée baisse', async () => {
  const s = await demarrer({ donnees: true });
  const ct = s.db.prepare("SELECT id FROM conteneurs WHERE numero = 'TSTU0000003'").get().id;
  const k5 = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'K5'").get().id;
  s.db.prepare('UPDATE vehicules SET achat_reel_fcfa = 3000000 WHERE id = ?').run(k5); // prix réel d'exemple
  const ligneK5 = page => page.slice(page.indexOf(`/vehicules/${k5}"`), page.indexOf('</tr>', page.indexOf(`/vehicules/${k5}"`)));

  let page = await (await s.get('/marges', s.admin)).text();
  assert.match(ligneK5(page), /663 570 F/);
  assert.match(ligneK5(page), /1 971 750 F<br><small class="discret">estimée/); // 55 % de (3 000 000 + 585 000)

  assert.equal((await s.post(`/marges/conteneurs/${ct}`, { frais_coree_won: '', fret_usd: '4 200' }, s.collab)).status, 403);
  assert.equal((await s.post(`/marges/conteneurs/${ct}`, { frais_coree_won: '', fret_usd: 'beaucoup' }, s.admin)).status, 400);
  for (const invraisemblable of ['42 000', '2 457 000 F', '300']) // un zéro de trop, des francs CFA, trop peu
    assert.equal((await s.post(`/marges/conteneurs/${ct}`, { frais_coree_won: '', fret_usd: invraisemblable }, s.admin)).status, 400, invraisemblable);
  assert.equal(s.db.prepare('SELECT fret_usd FROM conteneurs WHERE id = ?').get(ct).fret_usd, null);
  assert.equal((await s.post(`/marges/conteneurs/${ct}`, { frais_coree_won: '', fret_usd: '4 200' }, s.admin)).status, 302);
  assert.equal(s.db.prepare('SELECT fret_usd FROM conteneurs WHERE id = ?').get(ct).fret_usd, 4200);

  page = await (await s.get('/marges', s.admin)).text();
  assert.match(ligneK5(page), /569 970 F<br><small class="discret">conteneur de 5 voitures, fret réel/);
  assert.match(ligneK5(page), /1 920 270 F<br><small class="discret">estimée/); // 55 % de (3 000 000 + 491 400)
  assert.match(page, /name="fret_usd" value="4200"/);
  const autre = s.db.prepare("SELECT id FROM vehicules WHERE modele = 'Grand Starex' LIMIT 1").get().id; // autre conteneur : inchangé
  // 5 000 × 585 / 3 voitures = 975 000, + (400 000 / 3 + 100 000) × 0,4365 = 101 850 de frais en Corée
  assert.match(page.slice(page.indexOf(`/vehicules/${autre}"`)), /^[^]*?1 076 850 F<br><small class="discret">conteneur de 3 voitures<\/small>/);

  assert.equal((await s.post(`/marges/conteneurs/${ct}`, { frais_coree_won: '', fret_usd: '' }, s.admin)).status, 302); // vide : fret habituel
  assert.equal(s.db.prepare('SELECT fret_usd FROM conteneurs WHERE id = ?').get(ct).fret_usd, null);
  await s.fermer();
});
