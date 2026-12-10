import { html } from '../../html.js';
import { fcfa, enFrancs, enLettres, dateFr } from '../../format.js';
import { libelleMode, de } from '../../libelles.js';
import { feuille, cachet } from './feuille.js';

// Les voitures du client à l'émission : « de son véhicule : A », « de ses deux véhicules : A et B » (en chiffres au-delà de dix).
// Les reçus émis avant n'ont pas la liste : « de son véhicule », comme alors.
function sesVehicules(liste = []) {
  if (liste.length < 2) return liste.length ? `de son véhicule : ${liste[0]}` : 'de son véhicule';
  return `de ses ${liste.length <= 10 ? enLettres(liste.length) : liste.length} véhicules : ${liste.slice(0, -1).join(', ')} et ${liste.at(-1)}`;
}

export function rendreRecu(donnees, doc) {
  const d = donnees;
  // totauxAu : totaux figés au versement (reçus faits après coup), sinon ceux du jour d'émission. « après ce versement »
  // et pas « au <date> » : deux versements du même jour donneraient deux totaux différents à la même date.
  const au = d.totauxAu ? 'après ce versement' : 'à ce jour';
  return feuille({
    doc, donnees,
    corps: html`
      <h1>Reçu de versement</h1>
      <p>MOUGNIER TRANSPORT reconnaît avoir reçu ${de(d.client.nom)}<strong>${d.client.nom}</strong> la somme de
        <strong><span class="montant">${fcfa(d.montant)} CFA</span></strong> (${enFrancs(d.montant)}), pour l’importation ${sesVehicules(d.vehicules)}.</p>
      <table>
        <tr><th>Date du versement</th><td>${dateFr(d.date)}</td></tr>
        ${doc.cree_le !== d.date ? html`<tr><th>Reçu établi le</th><td>${dateFr(doc.cree_le)}</td></tr>` : ''}
        <tr><th>Mode de paiement</th><td>${libelleMode(d.mode)}</td></tr>
        ${d.reference ? html`<tr><th>Référence</th><td>${d.reference}</td></tr>` : ''}
        <tr><th>Frais de transfert</th><td>${d.fraisEnvoi ? `Versement avec frais : ${fcfa(d.fraisEnvoi)} de frais d’envoi compris` : d.avecFrais ? 'Versement avec frais (90 000 F par million compris)' : 'Versement sans frais'}</td></tr>
        <tr><th>Total reçu ${au}</th><td class="montant">${fcfa(d.totalRecu)}</td></tr>
        ${d.ristournes ? html`<tr><th>Ristourne accordée sur la douane</th><td class="montant">${fcfa(d.ristournes)}</td></tr>` : ''}
        <tr><th>${d.credit ? `Crédit du client ${au}` : `Reste à payer ${au}`}</th><td class="montant">${fcfa(d.credit || d.reste)}</td></tr>
      </table>
      <table class="signatures">
        <tr><th>Pour MOUGNIER TRANSPORT — ${d.par}</th><th>Le client — ${d.client.nom}</th></tr>
        <tr><td>${cachet(doc, d.entreprise)}</td><td></td></tr>
      </table>`,
  });
}
