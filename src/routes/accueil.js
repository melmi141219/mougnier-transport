// L'accueil (maquette 1, « Terrain, l'argent d'abord ») : l'argent, la prochaine arrivée, ce qu'il faut faire aujourd'hui.
// Aucun prix de revient, aucun won, aucun solde de partenaire : tout vient de tableauDeBord.
import { html } from '../html.js';
import { tableauDeBord, pointDuMatin, nombre, et, quand } from '../accueil.js';
import { alertesAdmin } from '../alertes.js';
import { SECTIONS } from './aujourdhui.js';
import { fcfa, dateFr, dateLongue } from '../format.js';

// Barres horizontales : la règle de sécurité du site refuse les style="width:…", les longueurs sont donc des attributs
// d'un <svg>. Chaque part suit la précédente, sa couleur vient de sa classe (public/style.css).
export function barres(parts, sur) {
  if (!(sur > 0)) return '';
  let x = 0;
  const rects = parts.map(({ valeur, classe }) => {
    const largeur = Math.max(0, Math.round(valeur / sur * 1000));
    const rect = html`<rect x="${x}" width="${largeur}" height="10" class="${classe}"/>`;
    x += largeur;
    return rect;
  });
  return html`<svg class="barres" viewBox="0 0 1000 10" preserveAspectRatio="none" aria-hidden="true">${rects}</svg>`;
}

// « 40,5 », à une décimale ; « 0 » quand il n'y a rien sur quoi compter
const pourcent = (n, sur) => (sur > 0 ? (n / sur * 100).toFixed(1).replace('.', ',') : '0');

export function routesAccueil(app, { db, horloge, dossierSauvegardes }) {
  app.get('/', (req, res) => {
    const jour = horloge();
    const t = tableauDeBord(db, jour);
    const { argent: a, prochaineArrivee: p } = t;
    const [phrase1] = pointDuMatin(t);
    const messages = t.actions.filter(x => x.message).length;
    const groupes = SECTIONS.map(([type, titre]) => [titre, t.actions.filter(x => x.type === type)]).filter(([, g]) => g.length);

    res.page('Accueil', html`<div class="accueil">
<section class="heros sombre">
  <div class="cadre">
    <h1>Bonjour ${String(req.utilisateur.nom ?? '').trim().split(/\s+/)[0]}</h1>
    <p class="date"><time datetime="${jour}">${dateLongue(jour)}</time></p>
    <ul class="point">${pointDuMatin(t).map(phrase => html`<li>${phrase}</li>`)}</ul>
    <div class="heros-grille">
      <div>
        <h2>Reste à encaisser</h2>
        <p class="chiffre-heros">${fcfa(a.reste)}</p>
        <p class="sous-heros">Dû par ${nombre(a.clientsQuiDoivent, 'client')}, sur ${fcfa(a.vendu)} vendus.</p>
      </div>
      <div>
        <div class="recu-tete">
          <h3>Déjà reçu sur ce qui est vendu</h3>
          <p class="pct">${pourcent(a.regle, a.vendu)} %</p>
        </div>
        <div class="jauge">${barres([{ valeur: a.regle, classe: 'j-recu' }], a.vendu)}</div>
        <p class="jauge-montants"><span><strong>${fcfa(a.regle)}</strong> reçus</span> <span><strong>${fcfa(a.vendu)}</strong> vendus</span></p>
        <div class="tuile">
          <h3>À payer dès maintenant</h3>
          <p class="tuile-chiffre">${fcfa(a.aPayerMaintenant)}</p>
          <p class="tuile-note">${a.clientsAPayer ? `Dû maintenant par ${nombre(a.clientsAPayer, 'client')}.` : 'Rien à payer pour l’instant.'}</p>
        </div>
        <p class="retard">En retard : <strong class="montant">${fcfa(a.enRetard)}</strong> ${a.enRetard
          ? html`<span class="etat-retard">chez ${nombre(a.clientsEnRetard, 'client')}</span>` : html`<span class="etat-ok">Aucun retard</span>`}</p>
      </div>
    </div>
  </div>
</section>

<nav class="reperes" aria-label="Repères du jour">
  <ul class="cadre">
    <li><a href="#conteneurs"><span>Prochaine arrivée prévue</span> <strong>${p
      ? `${et(p.numeros)}, le ${dateFr(p.eta)}, ${quand(p.dans)}` : 'Aucun conteneur n’est en route'}</strong></a></li>
    <li><a href="/aujourdhui"><span>À faire aujourd’hui</span> <strong>${nombre(messages, 'message')} à envoyer</strong></a></li>
  </ul>
</nav>

<section class="zone a-faire sombre" id="a-faire" aria-labelledby="t-a-faire">
  <div class="cadre">
    ${alertesAdmin(db, req.utilisateur, { horloge, dossierSauvegardes })}
    <div class="a-faire-tete">
      <div>
        <h2 id="t-a-faire">À faire aujourd’hui</h2>
        <p class="chapo">${phrase1}</p>
      </div>
      <a class="bouton-or" href="/aujourdhui">Voir les messages</a>
    </div>
    ${groupes.length ? html`<div class="deux">${groupes.map(([titre, g]) => html`<div>
      <h3>${titre} (${g.length})</h3>
      <ul class="messages">${g.slice(0, 5).map(x => html`<li><strong>${x.titre}</strong>${x.montant
        ? html`<span class="montant">${fcfa(x.montant)}</span>` : ''}</li>`)}${g.length > 5
        ? html`<li class="autres">et ${nombre(g.length - 5, 'autre')}</li>` : ''}</ul>
    </div>`)}</div>` : html`<p class="chapo">Rien à faire aujourd’hui.</p>`}
  </div>
</section>
</div>`, { actif: '/', pleinePage: true });
  });
}
