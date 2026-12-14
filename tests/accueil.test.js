import { test } from 'node:test';
import assert from 'node:assert/strict';
import { demarrer } from './aide.js';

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
