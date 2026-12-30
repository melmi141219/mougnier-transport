// « À vendre » : les annonces de la page publique /a-vendre (photos, fiche, prix tout compris) et les demandes
// des visiteurs. Ouvert à tous les comptes internes ; les partenaires sont arrêtés par cloisonnerPartenaires.
import { html, champ, choix } from '../html.js';
import { reglage, transaction } from '../db.js';
import { retirerMetadonneesJpeg, supprimerFichier, typeFichier } from '../fichiers.js';
import { lireDepot, deposer } from './fichiers.js';
import { creerVoiture } from './vehicules.js';
import { fcfa, dateFr } from '../format.js';
import { numeroWhatsApp, lienWhatsApp } from '../telephone.js';
import { msgAnnonceGroupe, msgReponseDemande } from '../messages.js';
import { libelleVoiture, libelleStatut, de } from '../libelles.js';
import { Refus, texte, entier, entierFacultatif, montantObligatoire, montantFacultatif } from '../saisie.js';

export const PHOTOS_ANNONCE_MAX = 12;
const ETATS = { brouillon: 'Brouillon', en_ligne: 'En ligne', reservee: 'Réservée', vendue: 'Vendue', retiree: 'Retirée' };
// « Réservée » ne s'atteint qu'en validant une demande.
const PASSAGES = { brouillon: ['en_ligne'], en_ligne: ['retiree', 'vendue'], reservee: ['en_ligne', 'vendue'], retiree: ['en_ligne'], vendue: [] };
// Lisibles sans connexion : la page publique et le message du groupe n'ont de sens que pour celles-là.
const visible = a => a.etat === 'en_ligne' || a.etat === 'reservee';
const ETATS_DEMANDE = { nouvelle: 'À traiter', validee: 'Validée', refusee: 'Refusée' };
// Réservée ou vendue : la voiture liée est celle du client, avec le prix déjà copié dans son forfait.
const figee = a => a.etat === 'reservee' || a.etat === 'vendue';

// Une photo dont on n'a pas su lire les segments garderait sa position GPS : refusée plutôt que publiée telle quelle.
function nettoyerPhoto(contenu) {
  const propre = retirerMetadonneesJpeg(contenu);
  if (propre === contenu && contenu.length) throw new Refus(400, 'Cette photo est abîmée ou incomplète. Enregistrez-la à nouveau, puis renvoyez-la.');
  return propre;
}

function lire(corps) {
  const a = {
    marque: texte(corps.marque, 60), modele: texte(corps.modele, 60), version: texte(corps.version, 60),
    annee: entierFacultatif(corps.annee, 'Année'), kilometrage: entierFacultatif(corps.kilometrage, 'Kilométrage'),
    couleur: texte(corps.couleur, 40), energie_boite: texte(corps.energie_boite, 60), description: texte(corps.description, 1000),
  };
  if (!a.marque || !a.modele) throw new Refus(400, 'La marque et le modèle sont obligatoires.');
  a.prix = montantObligatoire(corps.prix, 'Prix de vente');
  a.a_la_commande = montantFacultatif(corps.a_la_commande, 'À verser à la commande');
  if (a.a_la_commande > a.prix) throw new Refus(400, 'Le montant à verser à la commande ne peut pas dépasser le prix de vente.');
  return a;
}

const champs = (a, voitures) => html`<p class="note">Tout ce qui est écrit ici s’affiche sur la page publique, sauf la voiture liée.</p>
  <div class="grille">
    ${champ('Marque', 'marque', a.marque, { requis: true })}
    ${champ('Modèle', 'modele', a.modele, { requis: true })}
    ${champ('Version', 'version', a.version, { aide: 'simple, full option…' })}
    ${champ('Année', 'annee', a.annee)}
    ${champ('Kilométrage (km)', 'kilometrage', a.kilometrage)}
    ${champ('Couleur', 'couleur', a.couleur)}
    ${champ('Énergie et boîte', 'energie_boite', a.energie_boite, { aide: 'essence, automatique…' })}
    ${champ('Prix de vente (F)', 'prix', a.prix, { requis: true, aide: 'rendu à Libreville, dédouané, tous frais compris' })}
    ${champ('À verser à la commande (F)', 'a_la_commande', a.a_la_commande, { aide: 'facultatif, pas plus que le prix' })}
    ${voitures ? choix('Voiture liée (facultatif)', 'vehicule_id', [['', '— Aucune —'],
      ...voitures.map(v => [v.id, [libelleVoiture(v), v.chassis, libelleStatut(v.statut)].filter(Boolean).join(' — ')])], a.vehicule_id) : ''}
    <label class="champ"><span>Description</span><textarea name="description" rows="4" maxlength="1000">${a.description ?? ''}</textarea><small>1 000 caractères au plus</small></label>
  </div>`;

const tableDemandes = (demandes, voiture) => html`<div class="defile"><table>
  <thead><tr><th>Nom</th><th>Téléphone</th>${voiture ? html`<th>Voiture</th>` : ''}<th>Reçue le</th><th>État</th><th></th></tr></thead>
  <tbody>${demandes.map(d => html`<tr><td>${d.nom}</td><td>${d.telephone}</td>
    ${voiture ? html`<td><a href="/annonces/${d.annonce_id}">${libelleVoiture(d)}</a></td>` : ''}
    <td>${dateFr(d.recue_le)}</td><td>${ETATS_DEMANDE[d.etat]}</td><td><a href="/demandes/${d.id}">Voir la demande</a></td></tr>`)}</tbody>
</table></div>`;

export function routesAnnonces(app, { db, horloge, dossierFichiers }) {
  const trouver = req => {
    const id = entier(req.params.id);
    const a = id && db.prepare('SELECT * FROM annonces WHERE id = ?').get(id);
    if (!a) throw new Refus(404, 'Cette annonce n’existe pas.');
    return a;
  };
  const photosDe = id => db.prepare('SELECT id, nom_origine FROM fichiers WHERE annonce_id = ? AND supprime_le IS NULL ORDER BY id').all(id);
  // Voitures qu'une annonce peut vendre : à moi, sans client, ni annulées ni remises, et pas déjà sur une autre annonce ouverte.
  const voituresLibres = (annonceId = null) => db.prepare(`SELECT v.id, v.marque, v.modele, v.version, v.annee, v.chassis, v.statut
    FROM vehicules v WHERE v.type = 'perso' AND v.client_id IS NULL AND v.annulee = 0 AND v.statut <> 'remise'
      AND NOT EXISTS (SELECT 1 FROM annonces a WHERE a.vehicule_id = v.id AND a.etat IN ('brouillon','en_ligne','reservee','vendue') AND a.id IS NOT ?)
    ORDER BY v.marque, v.modele, v.id`).all(annonceId);
  // garder : la voiture déjà liée reste acceptée, même si elle n'est plus libre (voiture du client après réservation)
  const voitureLiee = (valeur, annonceId, garder) => {
    const id = entierFacultatif(valeur, 'Voiture liée');
    if (id !== null && id !== garder && !voituresLibres(annonceId).some(v => v.id === id))
      throw new Refus(400, 'Cette voiture ne peut pas être liée à l’annonce : seule une voiture à moi, sans client, ni remise ni déjà en vente, peut l’être.');
    return id;
  };

  app.get('/annonces', (req, res) => {
    const demandes = db.prepare(`SELECT d.*, a.marque, a.modele, a.version, a.annee FROM demandes d JOIN annonces a ON a.id = d.annonce_id
      WHERE d.etat = 'nouvelle' ORDER BY d.id`).all();
    const annonces = db.prepare(`SELECT a.*,
        (SELECT COUNT(*) FROM fichiers f WHERE f.annonce_id = a.id AND f.supprime_le IS NULL) AS photos,
        (SELECT COUNT(*) FROM demandes d WHERE d.annonce_id = a.id AND d.etat = 'nouvelle') AS nouvelles
      FROM annonces a ORDER BY a.id DESC`).all();
    res.page('À vendre', html`
      <p class="discret">Les annonces en ligne ou réservées s’affichent sur la <a href="/a-vendre">page publique</a>, ouverte à tous :
        photos, fiche et prix de vente. Un visiteur y envoie une demande, que vous validez ou refusez ici.</p>
      <h2>Demandes à traiter</h2>
      ${demandes.length ? tableDemandes(demandes, true) : html`<p class="discret">Aucune demande à traiter.</p>`}
      <h2>Annonces</h2>
      ${annonces.length ? html`<div class="defile"><table>
        <thead><tr><th>Voiture</th><th>État</th><th class="montant">Prix</th><th>Photos</th><th>Demandes à traiter</th></tr></thead>
        <tbody>${annonces.map(a => html`<tr><td><a href="/annonces/${a.id}">${libelleVoiture(a)}</a></td>
          <td>${ETATS[a.etat]}</td><td class="montant">${fcfa(a.prix)}</td><td>${a.photos}</td><td>${a.nouvelles || ''}</td></tr>`)}</tbody>
      </table></div>` : html`<p class="discret">Aucune annonce pour le moment.</p>`}
      <h2>Nouvelle annonce</h2>
      <form method="post" action="/annonces" class="carte">${champs({}, voituresLibres())}
        <p class="discret">Vous ajoutez les photos sur la page suivante (${PHOTOS_ANNONCE_MAX} au plus).</p>
        <p class="actions"><button class="bouton">Créer l’annonce</button></p></form>`, { actif: '/annonces' });
  });

  app.post('/annonces', (req, res) => {
    const id = db.prepare(`INSERT INTO annonces (marque, modele, version, annee, kilometrage, couleur, energie_boite, description,
        prix, a_la_commande, vehicule_id, cree_le, par)
      VALUES (:marque, :modele, :version, :annee, :kilometrage, :couleur, :energie_boite, :description,
        :prix, :a_la_commande, :vehicule_id, :cree_le, :par)`)
      .run({ ...lire(req.body), vehicule_id: voitureLiee(req.body.vehicule_id), cree_le: horloge(), par: req.utilisateur.identifiant })
      .lastInsertRowid;
    res.redirect(302, `/annonces/${id}`);
  });

  app.get('/annonces/:id', (req, res) => {
    const a = trouver(req);
    const photos = photosDe(a.id);
    const voiture = a.vehicule_id && db.prepare('SELECT * FROM vehicules WHERE id = ?').get(a.vehicule_id);
    const demandes = db.prepare('SELECT * FROM demandes WHERE annonce_id = ? ORDER BY id DESC').all(a.id);
    const voitures = figee(a) ? null : voituresLibres(a.id);
    // la voiture liée reste dans la liste, sinon enregistrer sans y toucher la détacherait
    if (voitures && voiture && !voitures.some(v => v.id === voiture.id)) voitures.unshift(voiture);
    const bouton = vers => vers === 'en_ligne' ? (a.etat === 'brouillon' ? 'Mettre en ligne' : 'Remettre en ligne')
      : vers === 'retiree' ? 'Retirer de la vente' : 'Marquer vendue';
    // ce qui ne se défait pas, ou rouvre une voiture déjà réservée, demande confirmation
    const question = vers => vers === 'vendue' ? 'Marquer cette voiture vendue ? Elle disparaît de la page publique et ne pourra plus être remise en ligne.'
      : vers === 'en_ligne' && a.etat === 'reservee' ? 'Remettre en ligne ? La voiture revient sur la page publique, ouverte à de nouvelles demandes.' : null;
    res.page(libelleVoiture(a), html`
      <section class="carte"><dl class="fiche">
        <dt>État</dt><dd><span class="etat">${ETATS[a.etat]}</span></dd>
        <dt>Prix de vente</dt><dd>${fcfa(a.prix)}</dd>
        <dt>À verser à la commande</dt><dd>${a.a_la_commande ? fcfa(a.a_la_commande) : '—'}</dd>
        <dt>Voiture liée</dt><dd>${voiture ? html`<a href="/vehicules/${voiture.id}">${libelleVoiture(voiture)}</a>` : '—'}</dd>
        <dt>Créée le</dt><dd>${dateFr(a.cree_le)} par ${a.par}</dd>
      </dl>
      <div class="actions">${PASSAGES[a.etat].map(vers => html`<form method="post" action="/annonces/${a.id}/etat"${question(vers) ? html` data-confirmer="${question(vers)}"` : ''}>
          <input type="hidden" name="etat" value="${vers}"><button class="bouton${vers === 'en_ligne' && a.etat !== 'reservee' ? '' : ' secondaire'}">${bouton(vers)}</button></form>`)}
        ${visible(a) ? html`<button type="button" class="bouton secondaire" data-copier="${msgAnnonceGroupe({ libelle: libelleVoiture(a), prix: a.prix, id: a.id, tel: reglage(db, 'entreprise_tel') })}">Copier le message pour le groupe</button>
        <a href="/a-vendre/${a.id}">Voir la page publique de l’annonce</a>` : ''}</div>
      ${a.etat === 'brouillon' ? html`<p class="discret">Le message pour le groupe apparaît ici une fois l’annonce en ligne.</p>` : ''}
      </section>

      <h2>Photos (${photos.length} / ${PHOTOS_ANNONCE_MAX})</h2>
      ${photos.length ? html`<p class="discret">La première photo sert de vignette sur la page publique.</p>
        <div class="photos">${photos.map(p => html`<figure>
        <a href="/fichiers/${p.id}"><img class="vignette" src="/fichiers/${p.id}" alt="${p.nom_origine}"></a>
        <form method="post" action="/annonces/${a.id}/photos/${p.id}/supprimer" data-confirmer="Retirer cette photo ?"><button class="lien">Retirer</button></form></figure>`)}</div>`
        : html`<p class="discret">Pas encore de photo. Il en faut au moins une pour mettre l’annonce en ligne.</p>`}
      ${photos.length < PHOTOS_ANNONCE_MAX ? html`<label class="champ"><span>Ajouter des photos</span>
        <input type="file" accept="image/jpeg,image/png,image/webp" multiple data-depot="/annonces/${a.id}/photos"></label>
        <script src="/depot.js" defer></script>` : ''}

      <h2>Demandes</h2>
      ${demandes.length ? tableDemandes(demandes, false) : html`<p class="discret">Aucune demande pour cette voiture.</p>`}

      <h2>Modifier l’annonce</h2>
      <form method="post" action="/annonces/${a.id}" class="carte">${champs(a, voitures)}
        ${figee(a) ? html`<p class="discret">La voiture liée garde le prix copié à la réservation : changer le prix ici ne le change pas.</p>` : ''}
        <p class="actions"><button class="bouton">Enregistrer</button> <a href="/annonces">Retour aux annonces</a></p></form>`,
    { actif: '/annonces' });
  });

  app.post('/annonces/:id', (req, res) => {
    const ancienne = trouver(req);
    db.prepare(`UPDATE annonces SET marque = :marque, modele = :modele, version = :version, annee = :annee, kilometrage = :kilometrage,
      couleur = :couleur, energie_boite = :energie_boite, description = :description, prix = :prix, a_la_commande = :a_la_commande,
      vehicule_id = :vehicule_id WHERE id = :id`).run({ ...lire(req.body), id: ancienne.id,
      vehicule_id: figee(ancienne) ? ancienne.vehicule_id : voitureLiee(req.body.vehicule_id, ancienne.id, ancienne.vehicule_id) });
    res.redirect(302, `/annonces/${ancienne.id}`);
  });

  app.post('/annonces/:id/etat', (req, res) => {
    const a = trouver(req);
    const vers = String(req.body.etat ?? '');
    if (!PASSAGES[a.etat].includes(vers)) throw new Refus(400, `Passage impossible : l’annonce est « ${ETATS[a.etat]} ».`);
    if (a.etat === 'brouillon' && !photosDe(a.id).length) throw new Refus(400, 'Ajoutez au moins une photo avant de mettre l’annonce en ligne.');
    // réservée, la voiture liée est vendue au client : tant que cette vente vit, la remettre en ligne la vendrait deux fois
    if (a.etat === 'reservee' && vers === 'en_ligne' && a.vehicule_id
      && db.prepare("SELECT 1 FROM vehicules WHERE id = ? AND type = 'vente' AND annulee = 0").get(a.vehicule_id))
      throw new Refus(400, 'La voiture liée est vendue au client qui l’a réservée : la remettre en ligne la vendrait une deuxième fois. Annulez d’abord cette vente (bouton « Annuler cette voiture », administrateur, sur la page de la voiture), ou remettez la voiture « à moi » par script, puis remettez l’annonce en ligne.');
    // réservée puis annulée ou remise « à moi », la voiture liée n'est pas libre au sens des autres annonces, et c'est normal
    if (vers === 'en_ligne' && a.etat !== 'reservee' && a.vehicule_id && !voituresLibres(a.id).some(v => v.id === a.vehicule_id))
      throw new Refus(400, 'La voiture liée est déjà sur une autre annonce ou n’est plus libre : changez la voiture liée d’abord.');
    if (vers === 'vendue' && a.vehicule_id
      && db.prepare("SELECT 1 FROM vehicules WHERE id = ? AND type = 'perso' AND client_id IS NULL").get(a.vehicule_id))
      throw new Refus(400, 'Cette annonce est liée à une voiture à moi qui n’a pas encore de client : validez une demande pour la vendre, ou enlevez d’abord la voiture liée de l’annonce.');
    db.prepare('UPDATE annonces SET etat = ? WHERE id = ?').run(vers, a.id);
    res.redirect(302, `/annonces/${a.id}`);
  });

  app.post('/annonces/:id/photos', lireDepot, (req, res) => {
    const a = trouver(req);
    if (photosDe(a.id).length >= PHOTOS_ANNONCE_MAX) throw new Refus(400, `${PHOTOS_ANNONCE_MAX} photos au plus pour une annonce.`);
    // depot.js réenregistre chaque photo en JPEG : un autre format ne vient que d'un envoi fait sans lui
    if (Buffer.isBuffer(req.body) && req.body.length && typeFichier(req.body)?.mime !== 'image/jpeg')
      throw new Refus(400, 'Seules les photos JPEG sont acceptées ici.');
    deposer(req, { db, horloge, dossierFichiers }, { annonceId: a.id, imagesSeulement: true, nettoyer: nettoyerPhoto });
    res.redirect(302, `/annonces/${a.id}`);
  });

  app.post('/annonces/:id/photos/:fichier/supprimer', (req, res) => {
    const a = trouver(req);
    const photo = photosDe(a.id).find(p => p.id === entier(req.params.fichier));
    if (!photo) throw new Refus(404, 'Cette photo n’existe pas.');
    supprimerFichier(db, dossierFichiers, photo.id, horloge());
    res.redirect(302, `/annonces/${a.id}`);
  });

  const trouverDemande = req => {
    const id = entier(req.params.id);
    const d = id && db.prepare('SELECT * FROM demandes WHERE id = ?').get(id);
    if (!d) throw new Refus(404, 'Cette demande n’existe pas.');
    return d;
  };
  // Même numéro une fois lu par numeroWhatsApp des deux côtés : un numéro vide ou illisible ne ressemble à aucun autre.
  const clientsDuNumero = telephone => {
    const numero = numeroWhatsApp(telephone);
    return numero ? db.prepare('SELECT id, nom, telephone FROM clients ORDER BY nom').all().filter(c => numeroWhatsApp(c.telephone) === numero) : [];
  };

  app.get('/demandes/:id', (req, res) => {
    const d = trouverDemande(req);
    const a = db.prepare('SELECT * FROM annonces WHERE id = ?').get(d.annonce_id);
    const libelle = libelleVoiture(a);
    const lien = lienWhatsApp(d.telephone, msgReponseDemande({ nom: d.nom, libelle, prix: a.prix }));
    const clients = clientsDuNumero(d.telephone);
    const client = d.client_id && db.prepare('SELECT id, nom FROM clients WHERE id = ?').get(d.client_id);
    res.page(`Demande ${de(d.nom)}${d.nom}`, html`
      <section class="carte"><dl class="fiche">
        <dt>Voiture</dt><dd><a href="/annonces/${a.id}">${libelle}</a> — <span class="montant">${fcfa(a.prix)}</span> (annonce ${ETATS[a.etat].toLowerCase()})</dd>
        <dt>Nom</dt><dd>${d.nom}</dd>
        <dt>Téléphone</dt><dd>${d.telephone}</dd>
        <dt>Message</dt><dd>${d.message ?? '—'}</dd>
        <dt>Reçue le</dt><dd>${dateFr(d.recue_le)}</dd>
        <dt>État</dt><dd><span class="etat">${ETATS_DEMANDE[d.etat]}</span>${d.traitee_le ? ` le ${dateFr(d.traitee_le)} par ${d.traitee_par}` : ''}</dd>
        ${client ? html`<dt>Client</dt><dd><a href="/clients/${client.id}">${client.nom}</a> — commande n° ${d.commande_id}</dd>` : ''}
        ${d.motif_refus ? html`<dt>Motif du refus</dt><dd>${d.motif_refus}</dd>` : ''}
      </dl>
      <div class="actions">${lien ? html`<a class="bouton secondaire" href="${lien}" target="_blank" rel="noopener">Répondre sur WhatsApp</a>`
        : html`<span class="etat retard">numéro WhatsApp illisible</span>`}</div></section>
      ${d.etat !== 'nouvelle' ? '' : html`
      <h2>Valider la demande</h2>
      ${a.etat === 'en_ligne' ? html`<form method="post" action="/demandes/${d.id}/valider" class="carte"
        data-confirmer="Valider la demande ? La commande et la voiture sont créées, et l’annonce passe « Réservée ».">
        <p>La validation crée la commande au forfait et la voiture au prix de l’annonce (<span class="montant">${fcfa(a.prix)}</span>), puis l’annonce passe « Réservée ».
          Complétez ensuite la fiche du client et émettez le contrat.</p>
        ${clients.length ? html`<p class="note">${clients.length > 1 ? `${clients.length} clients ont` : 'Un client a'} déjà ce numéro WhatsApp.</p>` : ''}
        ${choix('Client', 'client_id', [...clients.map(c => [c.id, `Rattacher à ce client : ${c.nom} (${c.telephone})`]),
          ['', `Nouveau client : ${d.nom}`]], clients[0]?.id ?? '')}
        <p class="actions"><button class="bouton">Valider</button></p></form>`
        : html`<p class="note">L’annonce est « ${ETATS[a.etat]} » : cette demande ne peut pas être validée. Refusez-la, ou gardez-la
          si la voiture revient en ligne.</p>`}
      <h2>Refuser la demande</h2>
      <form method="post" action="/demandes/${d.id}/refuser" class="carte" data-confirmer="Refuser cette demande ? Elle ne pourra plus être validée.">
        ${champ('Motif (facultatif)', 'motif', '', { aide: 'pour vous seulement : le visiteur ne le voit pas' })}
        <p class="actions"><button class="bouton danger">Refuser</button></p></form>`}
      <p class="actions"><a href="/annonces">Retour aux annonces</a></p>`, { actif: '/annonces' });
  });

  // Tout ou rien : client, commande au forfait, voiture au prix de l'annonce, annonce réservée, demande validée.
  // Tout est relu dans la transaction : une 2e validation, ou une voiture vendue entre-temps, n'écrit rien.
  app.post('/demandes/:id/valider', (req, res) => {
    const clientId = transaction(db, () => {
      const d = trouverDemande(req);
      const a = db.prepare('SELECT * FROM annonces WHERE id = ?').get(d.annonce_id);
      if (d.etat !== 'nouvelle') throw new Refus(409, 'Cette demande est déjà traitée.');
      if (a.etat !== 'en_ligne') throw new Refus(409, `L’annonce est « ${ETATS[a.etat]} » : cette demande ne peut pas être validée.`);
      const jour = horloge();
      let clientId = entierFacultatif(req.body.client_id, 'Client'); // vide : nouveau client
      if (clientId !== null && !clientsDuNumero(d.telephone).some(c => c.id === clientId))
        throw new Refus(400, 'Ce client n’a pas le même numéro WhatsApp que la demande : choisissez un client proposé, ou un nouveau client.');
      if (clientId === null) clientId = Number(db.prepare('INSERT INTO clients (nom, telephone, notes, cree_le) VALUES (?, ?, ?, ?)')
        .run(d.nom, d.telephone, `Demande du site du ${dateFr(d.recue_le)}${d.message ? ` : ${d.message}` : ''}`, jour).lastInsertRowid);
      const commandeId = Number(db.prepare("INSERT INTO commandes (client_id, mode, cree_le) VALUES (?, 'unique', ?)").run(clientId, jour).lastInsertRowid);
      let vehiculeId = a.vehicule_id;
      if (vehiculeId) {
        const { changes } = db.prepare(`UPDATE vehicules SET type = 'vente', client_id = ?, commande_id = ?, forfait = ?, a_la_commande = ?
          WHERE id = ? AND type = 'perso' AND client_id IS NULL AND annulee = 0 AND statut <> 'remise'`)
          .run(clientId, commandeId, a.prix, a.a_la_commande, vehiculeId);
        if (changes !== 1) throw new Refus(409, 'La voiture liée à l’annonce n’est plus libre (elle a un client, ou elle est remise ou annulée) : rien n’a été enregistré. Vendue ou remise, elle ne se vend pas une deuxième fois : retirez l’annonce et refusez la demande. Annulée : liez l’annonce à une autre voiture, ou enlevez la voiture liée, puis validez à nouveau.');
      } else {
        vehiculeId = creerVoiture(db, 'vente', { commande_id: commandeId, marque: a.marque, modele: a.modele, version: a.version, annee: a.annee,
          kilometrage: a.kilometrage, couleur: a.couleur, energie_boite: a.energie_boite, forfait: a.prix, a_la_commande: a.a_la_commande }).id;
      }
      db.prepare("UPDATE annonces SET etat = 'reservee', vehicule_id = ? WHERE id = ?").run(vehiculeId, a.id);
      db.prepare("UPDATE demandes SET etat = 'validee', client_id = ?, commande_id = ?, traitee_le = ?, traitee_par = ? WHERE id = ?")
        .run(clientId, commandeId, jour, req.utilisateur.identifiant, d.id);
      return clientId;
    });
    res.redirect(302, `/clients/${clientId}`);
  });

  app.post('/demandes/:id/refuser', (req, res) => {
    const d = trouverDemande(req);
    if (d.etat !== 'nouvelle') throw new Refus(400, 'Cette demande est déjà traitée : elle ne peut plus être refusée.');
    db.prepare("UPDATE demandes SET etat = 'refusee', motif_refus = ?, traitee_le = ?, traitee_par = ? WHERE id = ?")
      .run(texte(req.body.motif, 200), horloge(), req.utilisateur.identifiant, d.id);
    res.redirect(302, '/annonces');
  });
}
