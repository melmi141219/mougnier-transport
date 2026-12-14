// L'accueil (maquette 1, « Terrain, l'argent d'abord ») : l'argent, la prochaine arrivée, ce qu'il faut faire aujourd'hui.
// Aucun prix de revient, aucun won, aucun solde de partenaire : tout vient de tableauDeBord.
import { html, brut } from '../html.js';
import { tableauDeBord, pointDuMatin, nombre, et, quand, somme } from '../accueil.js';
import { alertesAdmin } from '../alertes.js';
import { SECTIONS } from './aujourdhui.js';
import { fcfa as francs, dateFr, dateLongue, moisEnLettres } from '../format.js';

// Un montant ne se coupe jamais en fin de ligne : espaces insécables entre les milliers et avant « F ».
const insecables = texte => texte.replace(/(\d) (?=\d{3}(?!\d)|F\b)/g, '$1\u00a0');
const fcfa = n => insecables(francs(n));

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

// [clé de parNature, classe de couleur, libellé, précision]
const NATURES = [
  ['achat', 's-achat', 'Prix d’achat', 'À payer dès la commande.'],
  ['solde', 's-transport', 'Solde des conteneurs', 'Transport et frais, douane comprise pour les forfaits.'],
  ['douane', 's-douane', 'Douane'],
  ['penalite', 's-penalite', 'Pénalités'],
];

// La cellule « Traversée » d'un conteneur : où il en est, et la part du trajet faite (règle de trois, pas un suivi du navire).
function traversee(c) {
  const ou = c.arrivee ? `Arrivé le ${dateFr(c.arrivee)}`
    : c.joursRestants === null ? 'Date d’arrivée à venir'
    : c.joursRestants < 0 ? `Arrivée prévue dépassée de ${nombre(-c.joursRestants, 'jour')}`
    : c.joursRestants === 0 ? 'Arrivée prévue aujourd’hui'
    : `Dans ${nombre(c.joursRestants, 'jour')}`;
  return html`<strong>${ou}</strong>${c.dureeTraversee === null ? ''
    : html`<small>${nombre(c.joursDeMer, 'jour de mer', 'jours de mer')} sur ${c.dureeTraversee}</small>
      <div class="trajet">${barres([{ valeur: c.joursDeMer, classe: 'nuit' }], c.dureeTraversee)}</div>`}${
    !c.depart && !c.arrivee ? html`<small>Départ pas encore enregistré</small>` : ''}`;
}

export function routesAccueil(app, { db, horloge, dossierSauvegardes }) {
  app.get('/', (req, res) => {
    const jour = horloge();
    const t = tableauDeBord(db, jour);
    const { argent: a, prochaineArrivee: p, attente } = t;
    // les alertes de l'administrateur (attaque, sauvegarde) avant tout le reste : elles ne doivent pas passer inaperçues
    const alertes = String(alertesAdmin(db, req.utilisateur, { horloge, dossierSauvegardes }));
    const point = pointDuMatin(t).map(insecables);
    const [phrase1] = point;
    const messages = t.actions.filter(x => x.message).length;
    const groupes = SECTIONS.map(([type, titre]) => [titre, t.actions.filter(x => x.type === type)]).filter(([, g]) => g.length);
    const natures = NATURES.filter(([cle]) => cle !== 'penalite' || a.parNature.penalite > 0);
    const plusGrandMois = Math.max(...t.mois.map(m => m.total));
    const ct = t.conteneurs;
    const { voitures: v, clients: { premiers, quiDoivent } } = t;
    const doiventPremiers = somme(premiers, c => c.reste);
    const plusGrandVendu = Math.max(0, ...premiers.map(c => c.vendu));

    res.page('Accueil', html`<div class="accueil">
${alertes ? html`<div class="cadre alertes">${brut(alertes)}</div>` : ''}
<section class="heros sombre">
  <div class="cadre">
    <h1>Bonjour ${String(req.utilisateur.nom ?? '').trim().split(/\s+/)[0]}</h1>
    <p class="date"><time datetime="${jour}">${dateLongue(jour)}</time></p>
    <ul class="point">${point.map(phrase => html`<li>${phrase}</li>`)}</ul>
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
      ? `${et(p.numeros)}, le ${dateFr(p.eta)}, ${quand(p.dans)}`
      : attente.depassees.length ? `Date dépassée pour ${et(attente.depassees.map(c => c.numero))}`
      : attente.sansDate.length ? `Pas encore de date pour ${et(attente.sansDate)}` : 'Aucun conteneur n’est en route'}</strong></a></li>
    <li><a href="/aujourdhui"><span>À faire aujourd’hui</span> <strong>${nombre(messages, 'message')} à envoyer</strong></a></li>
  </ul>
</nav>

<section class="zone" aria-label="Détail de l’argent">
  <div class="cadre deux">
    <div>
      <h2>Ce reste, par nature</h2>
      <p class="chapo">Les ${fcfa(a.reste)} à encaisser, selon ce qu’ils paient.</p>
      <div class="segments">${barres(natures.map(([cle, classe]) => ({ valeur: a.parNature[cle], classe })), a.reste)}</div>
      <table class="nature">
        <caption class="vh">Reste à encaisser par nature</caption>
        <thead class="vh"><tr><th scope="col">Nature</th><th scope="col">Montant</th><th scope="col">Part du reste</th></tr></thead>
        <tbody>${natures.map(([cle, classe, libelle, precision]) => html`
          <tr><th scope="row"><span class="pastille ${classe}"></span>${libelle}${precision ? html` <small>${precision}</small>` : ''}</th>
            <td class="montant">${fcfa(a.parNature[cle])}</td><td class="part">${pourcent(a.parNature[cle], a.reste)} %</td></tr>`)}
        </tbody>
        <tfoot><tr><th scope="row">Total</th><td class="montant">${fcfa(a.reste)}</td><td class="part">${a.reste > 0 ? '100' : '0'} %</td></tr></tfoot>
      </table>
    </div>
    <div>
      <h2>Encaissé par mois</h2>
      <p class="chapo">${fcfa(somme(t.mois, m => m.total))} reçus en ${nombre(somme(t.mois, m => m.versements), 'versement')} sur ces 3 mois.</p>
      <ol class="mois">${t.mois.map(m => html`
        <li>
          <span class="mois-nom">${moisEnLettres(m.mois)}${m.enCours ? `, au ${dateFr(jour).slice(0, 5)}` : ''}
            <small>${nombre(m.versements, 'versement')}${m.enCours ? ', mois en cours' : ''}</small></span>
          <span class="barre">${barres([{ valeur: m.total, classe: 'nuit' }], plusGrandMois)}</span>
          <span class="montant">${fcfa(m.total)}</span>
        </li>`)}
      </ol>
    </div>
  </div>
</section>

<section class="zone blanc conteneurs" id="conteneurs" aria-labelledby="t-conteneurs">
  <div class="cadre">
    <h2 id="t-conteneurs">Conteneurs</h2>
    ${ct.length ? html`<p class="chapo">${nombre(ct.length, 'conteneur')} en cours, ${nombre(somme(ct, c => c.voitures), 'voiture')}.</p>
    <table role="table">
      <thead role="rowgroup"><tr role="row">
        <th role="columnheader" scope="col">Conteneur et navire</th>
        <th role="columnheader" scope="col">Départ</th>
        <th role="columnheader" scope="col">Arrivée prévue</th>
        <th role="columnheader" scope="col">Traversée</th>
        <th role="columnheader" scope="col">Voitures</th>
        <th role="columnheader" scope="col">Reste dû par les clients</th>
      </tr></thead>
      <tbody role="rowgroup">${ct.map(c => html`
        <tr role="row">
          <th role="rowheader" scope="row"><a class="numero" href="/conteneurs/${c.id}">${c.numero}</a>${c.navire ? html`<small>${c.navire}</small>` : ''}</th>
          <td role="cell" data-libelle="Départ">${c.depart ? dateFr(c.depart) : 'Pas de date'}</td>
          <td role="cell" data-libelle="Arrivée prévue">${c.eta ? dateFr(c.eta) : c.arrivee ? dateFr(c.arrivee) : 'À venir'}</td>
          <td role="cell" class="traversee">${traversee(c)}</td>
          <td role="cell" data-libelle="Voitures">${c.voitures}${c.enStock ? html`<small>dont ${c.enStock} sans client</small>` : ''}</td>
          <td role="cell" data-libelle="Reste dû par les clients" class="montant">${fcfa(c.resteDesClients)}</td>
        </tr>`)}
      </tbody>
      <tfoot role="rowgroup"><tr role="row">
        <th role="rowheader" scope="row">Total</th>
        <td role="cell" class="vide"></td><td role="cell" class="vide"></td><td role="cell" class="vide"></td>
        <td role="cell" data-libelle="Voitures">${somme(ct, c => c.voitures)}${somme(ct, c => c.enStock)
          ? html`<small>dont ${somme(ct, c => c.enStock)} sans client</small>` : ''}</td>
        <td role="cell" data-libelle="Reste dû par les clients" class="montant">${fcfa(somme(ct, c => c.resteDesClients))}</td>
      </tr></tfoot>
    </table>
    ${t.horsConteneurs > 0 ? html`<p class="notes">Les ${fcfa(t.horsConteneurs)} restants ne sont liés à aucun de ces conteneurs.</p>` : ''}`
    : html`<p class="chapo">Aucun conteneur n’est en route.</p>`}
  </div>
</section>

<section class="zone a-faire sombre" id="a-faire" aria-labelledby="t-a-faire">
  <div class="cadre">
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

<section class="zone" aria-label="Voitures et clients">
  <div class="cadre deux">
    <div>
      <h2>Voitures</h2>
      <p class="grand-nombre"><strong>${v.total}</strong> <span>${v.total > 1 ? 'voitures' : 'voiture'}, dont <b>${v.sansClient} sans client</b></span></p>
      ${v.parStatut.length ? html`<ul class="statuts">${v.parStatut.map(x => html`<li><strong>${x.n}</strong><span>${
        // « Commandées », « Arrivées à Libreville » ; « En mer » ne change pas
        x.n > 1 ? x.libelle.replace(/^(\S+e)(?=\s|$)/, '$1s') : x.libelle}</span></li>`)}</ul>` : ''}
      ${v.stock.length ? html`<h3 class="stock-titre" id="t-stock">Voitures sans client (à moi)</h3>
      <table class="stock" aria-labelledby="t-stock">
        <thead><tr><th scope="col">Voiture</th><th scope="col">Conteneur</th><th scope="col">Arrivée prévue</th></tr></thead>
        <tbody>${v.stock.map(x => html`
          <tr><th scope="row"><a href="/vehicules/${x.id}">${x.libelle}</a></th><td>${x.conteneur ?? 'Pas encore dans un conteneur'}</td>
            <td>${x.arrivee ? `Arrivée le ${dateFr(x.arrivee)}` : x.eta ? dateFr(x.eta) : x.conteneur ? 'À venir' : ''}</td></tr>`)}
        </tbody>
      </table>` : ''}
      <p class="suite"><a href="/vehicules">Voir les voitures</a></p>
    </div>
    <div>
      <h2>Clients qui doivent le plus</h2>
      ${premiers.length ? html`<p class="chapo">${premiers.length < quiDoivent
        ? `Les ${premiers.length} premiers sur ${quiDoivent} doivent ${fcfa(doiventPremiers)}, soit ${pourcent(doiventPremiers, a.reste)} % du reste à encaisser.`
        : `${nombre(quiDoivent, 'client')} ${quiDoivent > 1 ? 'doivent' : 'doit'} ${fcfa(doiventPremiers)}, tout le reste à encaisser.`}</p>
      <p class="legende"><span><span class="pastille c-reste"></span>Reste à payer</span> <span><span class="pastille c-recu"></span>Déjà reçu</span></p>
      <ol class="clients">${premiers.map(c => html`
        <li>
          <a class="client-nom" href="/clients/${c.id}">${c.nom}</a><span class="montant"><small>reste</small> ${fcfa(c.reste)}</span>
          <span class="client-barre">${barres([{ valeur: c.reste, classe: 'c-reste' }, { valeur: c.regle, classe: 'c-recu' }], plusGrandVendu)}</span>
          <span class="client-detail">Reçu ${fcfa(c.regle)} sur ${fcfa(c.vendu)}</span>
        </li>`)}
      </ol>
      <p class="suite"><a href="/clients">Voir les ${quiDoivent > 1 ? `${quiDoivent} ` : ''}clients</a></p>`
      : html`<p class="chapo">Aucun client ne doit d’argent.</p>`}
    </div>
  </div>
</section>
</div>`, { actif: '/', pleinePage: true });
  });
}
