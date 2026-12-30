// Page publique des voitures à vendre (/a-vendre), ouverte à tous sans connexion : les annonces en ligne ou réservées,
// leurs photos, et le formulaire de demande. Montée avant exigerConnexion : chaque route répond elle-même, ne pose ni ne lit
// aucun cookie, et ne lit que des colonnes d'annonces et de fichiers, et le téléphone de l'entreprise (jamais vehicules, clients, commandes ni offres).
import fs from 'node:fs';
import { html, page, champ } from '../html.js';
import { lireFichier } from '../fichiers.js';
import { fcfa, milliers } from '../format.js';
import { libelleVoiture } from '../libelles.js';
import { reglage } from '../db.js';
import { afficherNumero, numeroWhatsApp } from '../telephone.js';
import { texte, entier } from '../saisie.js';
import { cleVisiteur } from './auth.js';

export const DEMANDES_PAR_HEURE = 5; // par visiteur venu d'Internet
export const DEMANDES_PAR_JOUR = 50; // en tout
const HEURE_MS = 3600000;
// Les seules colonnes lues : ni la voiture liée, ni l'auteur de l'annonce.
const COLONNES = 'id, marque, modele, version, annee, kilometrage, couleur, energie_boite, description, prix, a_la_commande, etat';
const VISIBLE = "etat IN ('en_ligne', 'reservee')";
const km = n => `${milliers(n)} km`;

export function routesVitrine(app, { db, horloge, dossierFichiers }) {
  const annonce = id => (id ? db.prepare(`SELECT ${COLONNES} FROM annonces WHERE id = ? AND ${VISIBLE}`).get(id) : undefined);
  const photos = id => db.prepare("SELECT id FROM fichiers WHERE annonce_id = ? AND supprime_le IS NULL AND type_mime LIKE 'image/%' ORDER BY id").all(id);
  // lu à chaque page : le numéro se change dans Réglages
  const numeroMT = () => {
    const tel = reglage(db, 'entreprise_tel'), numero = numeroWhatsApp(tel);
    return numero ? html`<a class="telephone" href="https://wa.me/${numero}">${afficherNumero(tel)}</a>` : tel;
  };
  const envois = new Map(); // visiteur → heures de ses demandes enregistrées dans l'heure, en mémoire seulement

  // le logo ramène à la liste : « / » mènerait un visiteur à la page de connexion
  const repondre = (res, statut, titre, contenu) => res.status(statut).send(page({ titre, contenu, accueil: '/a-vendre' }));
  const introuvable = res => repondre(res, 404, 'Voitures à vendre', html`<p>Cette voiture n’est plus en vente.</p>
    <p><a href="/a-vendre">Voir les voitures à vendre</a></p>`);
  // Aucune erreur ne sort d'ici vers le gestionnaire commun : n'importe qui pourrait remplir le journal en boucle.
  const garde = traiter => (req, res) => {
    try { traiter(req, res); } catch (erreur) {
      console.error(`/a-vendre : erreur inattendue (${erreur?.code ?? erreur?.name})`); // rien de ce que le visiteur a tapé
      if (!res.headersSent) repondre(res, 500, 'Voitures à vendre', html`<p class="alerte">Une erreur est survenue. Rien n’a été enregistré.</p>`);
    }
  };

  // saisie : les valeurs tapées, réaffichées avec l'alerte quand la demande est refusée.
  const fiche = (res, a, { statut = 200, erreur = null, saisie = {} } = {}) => {
    const libelle = libelleVoiture(a);
    const galerie = photos(a.id);
    const details = [['Année', a.annee], ['Kilométrage', a.kilometrage != null ? km(a.kilometrage) : null], ['Couleur', a.couleur],
      ['Énergie et boîte', a.energie_boite]].filter(([, valeur]) => valeur != null);
    repondre(res, statut, libelle, html`
      ${galerie.length ? html`<div class="photos galerie">${galerie.map(p =>
        html`<a class="fluide" href="/a-vendre/photos/${p.id}"><img src="/a-vendre/photos/${p.id}" alt="${libelle}" loading="lazy"></a>`)}</div>` : ''}
      <section class="carte">
        <p class="prix">${fcfa(a.prix)}</p>
        <p class="discret">rendu à Libreville, dédouané, tous frais compris</p>
        ${a.a_la_commande ? html`<p>À verser à la commande : <span class="prix">${fcfa(a.a_la_commande)}</span>.</p>` : ''}
        ${details.length ? html`<dl class="fiche">${details.map(([nom, valeur]) => html`<dt>${nom}</dt><dd>${valeur}</dd>`)}</dl>` : ''}
        ${a.description ? html`<p>${a.description}</p>` : ''}
      </section>
      <section class="carte" id="demande">${a.etat === 'en_ligne' ? html`
        <h2>Je veux cette voiture</h2>
        ${erreur ? html`<p class="alerte">${erreur}</p>` : ''}
        <form class="formulaire" method="post" action="/a-vendre/${a.id}/demande#demande">
          ${champ('Votre nom', 'nom', saisie.nom, { requis: true })}
          ${champ('Votre numéro WhatsApp', 'telephone', saisie.telephone, { type: 'tel', requis: true, aide: 'Nous vous écrivons sur ce numéro.' })}
          <label class="champ"><span>Message (facultatif)</span>
            <textarea name="message" rows="4" maxlength="1000">${saisie.message ?? ''}</textarea></label>
          <div class="piege" aria-hidden="true"><label>Site web <input type="text" name="site" tabindex="-1" autocomplete="off"></label></div>
          <p class="actions"><button class="bouton">Envoyer ma demande</button></p>
          <p class="discret">Votre demande ne vous engage pas encore : nous vous écrivons sur WhatsApp pour la confirmer et préparer le contrat.</p>
        </form>` : html`<p>Cette voiture est réservée. D’autres arrivent : écrivez-nous sur WhatsApp au ${numeroMT()}.</p>`}
      </section>
      <p><a href="/a-vendre">Voir les autres voitures</a></p>`);
  };

  app.get('/a-vendre', garde((req, res) => {
    const annonces = db.prepare(`SELECT ${COLONNES}, (SELECT MIN(f.id) FROM fichiers f WHERE f.annonce_id = annonces.id
        AND f.supprime_le IS NULL AND f.type_mime LIKE 'image/%') AS photo
      FROM annonces WHERE ${VISIBLE} ORDER BY etat = 'reservee', id DESC`).all();
    repondre(res, 200, 'Voitures à vendre', html`
      <p>Voitures importées de Corée par MOUGNIER TRANSPORT. Prix rendu à Libreville, dédouané, tous frais compris.</p>
      ${annonces.length ? html`<ul class="annonces">${annonces.map(a => html`<li class="carte">
        <a href="/a-vendre/${a.id}">${a.photo ? html`<img src="/a-vendre/photos/${a.photo}" alt="${libelleVoiture(a)}" loading="lazy">` : ''}
          <h2>${libelleVoiture(a)}</h2></a>
        ${a.kilometrage != null ? html`<p>${km(a.kilometrage)}</p>` : ''}
        <p class="prix">${fcfa(a.prix)}</p>
        ${a.etat === 'reservee' ? html`<span class="etat">Réservée</span>` : ''}</li>`)}</ul>`
        : html`<p class="note">Aucune voiture à vendre pour le moment. Écrivez-nous sur WhatsApp au ${numeroMT()}.</p>`}`);
  }));

  app.get('/a-vendre/merci', garde((req, res) => repondre(res, 200, 'Demande envoyée', html`
    <p>Merci. Nous avons bien reçu votre demande. MOUGNIER TRANSPORT vous écrit sur WhatsApp pour la confirmer.</p>
    <p><a href="/a-vendre">Voir les autres voitures</a></p>`)));

  // Une seule requête décide : une photo, non supprimée, d'une annonce visible. Tout le reste (document de transport,
  // photo d'une proposition, d'un brouillon, PDF) reçoit le même 404, sans dire si le fichier existe.
  app.get('/a-vendre/photos/:id', garde((req, res) => {
    const id = entier(req.params.id);
    const visible = id && db.prepare(`SELECT f.id FROM fichiers f JOIN annonces a ON a.id = f.annonce_id
      WHERE f.id = ? AND f.supprime_le IS NULL AND f.type_mime LIKE 'image/%' AND a.etat IN ('en_ligne', 'reservee')`).get(id);
    const trouve = visible && lireFichier(db, dossierFichiers, id);
    if (!trouve) return res.status(404).type('text/plain').send('Photo introuvable.');
    res.set({ 'Content-Type': trouve.ligne.type_mime, 'Cache-Control': 'private, max-age=86400' }); // sans le nom d'origine
    res.send(fs.readFileSync(trouve.chemin));
  }));

  app.get('/a-vendre/:id', garde((req, res) => {
    const a = annonce(entier(req.params.id));
    return a ? fiche(res, a) : introuvable(res);
  }));

  // l'adresse que laisse une demande refusée (400, 429) : rouverte plus tard, elle mène à la fiche, pas à la connexion
  app.get('/a-vendre/:id/demande', (req, res) => res.redirect(302, `/a-vendre/${entier(req.params.id) ?? ''}`));

  app.post('/a-vendre/:id/demande', garde((req, res) => {
    const merci = () => res.redirect(303, '/a-vendre/merci');
    if (texte(req.body.site)) return merci(); // champ piège : seul un robot le remplit, rien n'est enregistré
    const a = annonce(entier(req.params.id));
    if (!a) return introuvable(res);
    if (a.etat !== 'en_ligne') return fiche(res, a, { statut: 409 }); // réservée entre-temps : la fiche le dit
    const saisie = { nom: texte(req.body.nom, 80), telephone: texte(req.body.telephone, 40), message: texte(req.body.message, 1000) };
    const refus = (statut, erreur) => fiche(res, a, { statut, erreur, saisie });
    const numero = numeroWhatsApp(saisie.telephone);
    if (!saisie.nom) return refus(400, 'Indiquez votre nom.');
    if (!numero) return refus(400, 'Ce numéro n’est pas lisible. Exemple : 077 00 00 00.');
    // Par le tunnel Cloudflare, CF-Connecting-IP porte l'adresse du visiteur. Sans lui : le PC ou Tailscale, réseaux de confiance.
    const ip = req.get('cf-connecting-ip');
    const visiteur = ip ? cleVisiteur(ip) : null;
    const maintenant = Date.now();
    const recentes = visiteur ? (envois.get(visiteur) ?? []).filter(t => maintenant - t < HEURE_MS) : [];
    if (recentes.length >= DEMANDES_PAR_HEURE)
      return refus(429, html`Trop de demandes envoyées depuis cette connexion. Réessayez dans une heure, ou écrivez-nous sur WhatsApp au ${numeroMT()}.`);
    const jour = horloge();
    if (db.prepare('SELECT COUNT(*) AS n FROM demandes WHERE recue_le = ?').get(jour).n >= DEMANDES_PAR_JOUR)
      return refus(429, html`Le site reçoit beaucoup de demandes aujourd’hui. Écrivez-nous sur WhatsApp au ${numeroMT()}.`);
    // Double appui, formulaire renvoyé, numéro tapé autrement : une seule demande à traiter par numéro et par voiture.
    // Après les limites : sinon, une fois bloqué, le 303 ou le 429 dirait quel numéro attend déjà cette voiture.
    if (db.prepare("SELECT telephone FROM demandes WHERE annonce_id = ? AND etat = 'nouvelle'").all(a.id)
      .some(d => numeroWhatsApp(d.telephone) === numero)) return merci();
    db.prepare('INSERT INTO demandes (annonce_id, nom, telephone, message, recue_le) VALUES (?, ?, ?, ?, ?)')
      .run(a.id, saisie.nom, saisie.telephone, saisie.message, jour);
    if (visiteur) {
      // seules les demandes enregistrées comptent (50 au plus par jour) : la carte reste petite sans autre borne
      for (const [cle, heures] of envois) if (maintenant - heures.at(-1) >= HEURE_MS) envois.delete(cle);
      envois.set(visiteur, [...recentes, maintenant]);
    }
    merci();
  }));
}
