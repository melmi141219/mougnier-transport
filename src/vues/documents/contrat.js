// Le contrat de vente (version 2 : prix d'achat d'abord, échéancier conteneur par conteneur, pluriel).
// Le texte reprend l'acte d'Eric (docs/reference/acte-de-vente-modele.txt), avec les ajouts décidés avec lui.
// Les contrats émis avant (données sans version) gardent exactement leur texte : voir contrat-v1.js.
import { html } from '../../html.js';
import { fcfa, enFrancs, dateFr } from '../../format.js';
import { feuille, cachet } from './feuille.js';
import { rendreContratV1, designation } from './contrat-v1.js';

const VIDE = '........................';
const ou = valeur => valeur ?? VIDE;
const somme = n => html`<span class="montant">${fcfa(n)} CFA</span> (${enFrancs(n)})`;
const minuscule = t => t[0].toLowerCase() + t.slice(1);

function decomposition(vehicules) {
  const cellule = (v, valeur) => html`<td class="montant">${v.forfait || valeur === null ? '—' : fcfa(valeur)}</td>`;
  const base = v => (v.achat ?? 0) + (v.transport ?? 0);
  const seul = vehicules.length === 1 ? vehicules[0] : null;
  return html`<table>
    <tr><th>Poste</th>${vehicules.map(v => html`<th>${seul ? 'Montant (F CFA)' : v.libelle}</th>`)}</tr>
    <tr><td>Prix d’achat du véhicule</td>${vehicules.map(v => cellule(v, v.achat))}</tr>
    <tr><td>Transport jusqu’à Libreville</td>${vehicules.map(v => cellule(v, v.transport))}</tr>
    <tr><td>Douane : 55 % du prix d’achat et du transport${seul ? ` (${fcfa(base(seul))})` : ''}</td>${vehicules.map(v => cellule(v, v.douane))}</tr>
    <tr><td>Frais de service MOUGNIER TRANSPORT</td>${vehicules.map(v => cellule(v, v.fraisService))}</tr>
    <tr><th>Total</th>${vehicules.map(v => html`<th class="montant">${fcfa(v.total)}</th>`)}</tr>
  </table>`;
}

export function rendreContrat(d, doc) {
  if (!d.version) return rendreContratV1(d, doc);
  const c = d.client, e = d.entreprise;
  const pluriel = d.vehicules.length > 1;
  const leVehicule = pluriel ? 'des véhicules' : 'du véhicule';
  const detaille = d.vehicules.some(v => !v.forfait);
  const ristourne = d.echeancier.find(x => x.type === 'ristourne');
  const aPayer = d.echeancier.filter(x => x.type !== 'acompte' && x.type !== 'ristourne' && x.montant > 0);
  const aLigne = type => d.echeancier.some(x => x.type === type);
  // l'ordre prix d'achat → transport → douane ne se dit que d'un véhicule détaillé dont l'échéancier a ces lignes
  const ordre = detaille && (aLigne('achat') || aLigne('douane'))
    ? `règlent d’abord le prix d’achat ${pluriel ? 'des véhicules, puis leur transport' : 'du véhicule, puis son transport'}, puis la douane, dans l’ordre des échéances`
    : aLigne('achat') ? 'règlent d’abord le montant payable à la commande, puis le solde, dans l’ordre des échéances'
    : 'règlent les échéances dans leur ordre';

  return feuille({
    doc, donnees: d,
    actions: doc.etat === 'emis' ? html`<form method="post" action="/documents/${doc.id}/signe"><button>Marquer comme signé</button></form>` : '',
    corps: html`
      <h1>Acte de vente ${pluriel ? 'de véhicules' : 'de véhicule'}${d.acompte > 0 ? ' avec versement d’acompte' : ''}</h1>
      ${d.remplace ? html`<p class="remplace">Le présent acte annule et remplace le contrat n° ${d.remplace}.</p>` : ''}

      <h2>Entre les soussignés</h2>
      <p><strong>Le Vendeur :</strong> MOUGNIER TRANSPORT (MT), entreprise d’importation et de transport établie à Libreville (Gabon),
        représentée par Monsieur Eric Patrick MOUGNIER, en qualité de Directeur. Téléphone / WhatsApp : ${ou(e.tel)}.</p>
      <p><strong>L’Acquéreur :</strong> ${c.nom}, né(e) le ${c.date_naissance ? dateFr(c.date_naissance) : VIDE} à ${ou(c.lieu_naissance)} —
        Nationalité : ${ou(c.nationalite)}. Pièce d’identité (nature et n°) : ${ou(c.piece_identite)}, valable jusqu’au
        ${c.piece_valable_jusqu ? dateFr(c.piece_valable_jusqu) : VIDE}. Adresse : ${ou(c.adresse)} — Téléphone / WhatsApp : ${ou(c.telephone)}.</p>
      <p>Il a été convenu et arrêté ce qui suit.</p>

      <h2>Article 1 — Objet et désignation ${leVehicule}</h2>
      <p>Le Vendeur vend à l’Acquéreur, qui accepte, ${pluriel
        ? 'les véhicules d’occasion importés par les soins du Vendeur, désignés comme suit :'
        : 'un véhicule d’occasion importé par les soins du Vendeur, désigné comme suit :'}</p>
      ${d.vehicules.map(designation)}
      <p>${pluriel
        ? 'L’Acquéreur reconnaît avoir choisi ces véhicules sur la base des photos et informations transmises par le Vendeur. Les véhicules sont des véhicules d’occasion, vendus en l’état.'
        : 'L’Acquéreur reconnaît avoir choisi ce véhicule sur la base des photos et informations transmises par le Vendeur. Le véhicule est un véhicule d’occasion, vendu en l’état.'}</p>

      <h2>Article 2 — Prix et modalités de paiement</h2>
      <p>Le prix de vente est fixé à <strong>${somme(d.total)}</strong>, ${pluriel ? 'véhicules rendus' : 'véhicule rendu'} à Libreville.</p>
      <table>
        <tr><th>Échéance</th><th>Montant (F CFA)</th><th>Moment du paiement</th></tr>
        ${d.echeancier.map(x => html`<tr><td>${x.libelle}</td><td class="montant">${fcfa(x.montant)}</td><td>${x.moment}</td></tr>`)}
        <tr><th>Total</th><th class="montant">${fcfa(d.total)}</th><th></th></tr>
      </table>
      <p>${d.acompte > 0
        ? html`L’Acquéreur a versé au Vendeur, à la date du présent acte, la somme de ${somme(d.acompte)} à titre d’acompte pour l’importation ${leVehicule}.
          Le Vendeur reconnaît l’avoir reçue et en donne quittance par le présent acte.`
        : 'Aucun acompte n’a été versé à la date du présent acte.'}</p>
      ${ristourne ? html`<p>Le Vendeur a accordé à l’Acquéreur une ristourne de ${somme(ristourne.montant)} sur la douane ; elle vient en déduction des sommes à payer.</p>` : ''}
      ${aPayer.length ? html`<p>${d.acompte > 0 || ristourne ? 'Le reste du prix' : 'Le prix'} est payable comme suit :</p>
      <ul>${aPayer.map(x => html`<li>${x.libelle} : ${somme(x.montant)}, ${minuscule(x.moment)}.</li>`)}</ul>`
        : html`<p>Le prix est entièrement payé à la signature du présent acte.</p>`}
      <p>Les versements de l’Acquéreur ${ordre}.
        Tout paiement donne lieu à un reçu signé du Vendeur.</p>
      <p>Ce prix est forfaitaire et comprend l’achat ${leVehicule}, ${pluriel ? 'leur transport jusqu’à Libreville et leur dédouanement' : 'son transport jusqu’à Libreville et son dédouanement'}.${detaille ? ' Il se décompose comme suit :' : ''}</p>
      ${detaille ? decomposition(d.vehicules) : ''}
      <p>Aucun frais de transport ou de douane n’est dû par l’Acquéreur en sus de ce prix, sauf les frais et malus de retard prévus à l’article 5.</p>

      <h2>Article 3 — Importation, arrivée et livraison</h2>
      <p>Le Vendeur se charge de l’achat ${pluriel ? 'de chaque véhicule' : 'du véhicule'}, de son expédition et de son acheminement jusqu’à Libreville.</p>
      <p>La date d’arrivée ${pluriel ? 'de chaque véhicule' : 'du véhicule'} sera communiquée à l’Acquéreur par le Vendeur via la plateforme WhatsApp de MOUGNIER TRANSPORT,
        au numéro indiqué en tête du présent acte. Cette date est donnée à titre indicatif : elle dépend du transport maritime et des
        formalités portuaires et douanières. Le Vendeur informe l’Acquéreur par le même canal de tout changement.</p>
      <p>Les parties conviennent que les messages échangés via WhatsApp entre les numéros indiqués au présent acte valent notification.</p>
      <p>La remise ${pluriel ? 'd’un véhicule, de ses clés et de ses documents' : 'du véhicule, des clés et des documents'} a lieu à Libreville,
        après paiement intégral des sommes qui le concernent et du prix d’achat des autres véhicules commandés par l’Acquéreur.
        ${pluriel ? 'Chaque remise est constatée' : 'Elle est constatée'} par un procès-verbal de livraison signé des deux parties.</p>

      <h2>Article 4 — Transfert de propriété</h2>
      <p>${pluriel ? 'Chaque véhicule' : 'Le véhicule'} reste la propriété du Vendeur jusqu’au paiement intégral des sommes qui le concernent ;
        le transfert de propriété et des risques intervient à sa remise. Les formalités de mutation et d’immatriculation sont à la charge de l’Acquéreur,
        le Vendeur lui remettant les documents nécessaires.</p>

      <h2>Article 5 — Engagements des parties</h2>
      <ol>
        <li>Le Vendeur s’engage à livrer ${pluriel ? 'des véhicules conformes' : 'un véhicule conforme'} à la désignation de l’article 1.</li>
        <li>Si ${pluriel ? 'un' : 'le'} véhicule ne peut pas être livré du fait du Vendeur, celui-ci restitue à l’Acquéreur les sommes versées pour ce véhicule.</li>
        <li>L’Acquéreur s’engage à régler les sommes dues dans un délai de ${d.delaiJours} jours à compter de la notification de l’arrivée ${pluriel ? 'du véhicule concerné' : 'du véhicule'}.</li>
        <li>Passé ce délai, et après une relance restée sans suite, le Vendeur peut remettre ${pluriel ? 'le véhicule concerné' : 'le véhicule'} en vente.
          Les sommes versées pour ce véhicule sont alors restituées à l’Acquéreur, déduction faite des frais justifiés engagés par le Vendeur.</li>
        <li>Tout retard de paiement de l’Acquéreur qui entraîne des frais ou des pénalités liés au dédouanement (magasinage, surestaries,
          pénalités du transitaire) met ces frais à la charge de l’Acquéreur, sur présentation des justificatifs.</li>
        <li>Passé le délai prévu au point 3, toute somme restant due porte un malus de 0,5 % par jour de retard, plafonné à 10 % de cette somme.
          Ce malus s’ajoute aux frais de retard du point 5. MOUGNIER TRANSPORT peut y renoncer en tout ou en partie.</li>
      </ol>

      <h2>Article 6 — Règlement des différends</h2>
      <p>Tout différend né du présent acte est d’abord réglé à l’amiable. À défaut d’accord, il est porté devant les juridictions compétentes de Libreville.</p>

      <h2>Signatures</h2>
      <p>Fait à Libreville, le ${dateFr(d.date)}, en deux (2) exemplaires originaux, un pour chaque partie.</p>
      <table class="signatures">
        <tr><th>Le Vendeur — MOUGNIER TRANSPORT<br>Eric Patrick MOUGNIER, Directeur</th><th>L’Acquéreur<br>${c.nom}</th></tr>
        <tr><td>Signature et cachet, précédés de « Lu et approuvé »${cachet(doc, e)}</td><td>Signature précédée de « Lu et approuvé »</td></tr>
      </table>`,
  });
}
