// Alertes réservées à l'administrateur, en tête de l'accueil et de la page Aujourd'hui.
import { html } from './html.js';
import { dateFr, joursEntre } from './format.js';
import { derniereSauvegarde } from '../scripts/sauvegarde.js';

// Une sauvegarde qui échoue chaque soir ne doit pas passer inaperçue : l'administrateur le voit ici.
const alerteSauvegarde = (horloge, dossierSauvegardes) => {
  if (!dossierSauvegardes) return '';
  const derniere = derniereSauvegarde(dossierSauvegardes);
  if (derniere && joursEntre(derniere, horloge()) <= 2) return '';
  return html`<p class="alerte">${derniere ? `La dernière sauvegarde date du ${dateFr(derniere)}.` : 'Aucune sauvegarde trouvée.'}
    Vérifiez la tâche « MT Transport - sauvegarde » dans le Planificateur de tâches.</p>`;
};

// Quelqu'un a essayé des mots de passe en série sur un compte, ces 7 derniers jours (heure réelle, pas l'horloge
// des tests : c'est un événement de sécurité, pas une échéance).
const heureLibreville = iso => new Date(iso).toLocaleString('fr-FR', { timeZone: 'Africa/Libreville', dateStyle: 'short', timeStyle: 'short' });
const alerteConnexions = db => {
  const comptes = db.prepare(`SELECT identifiant, COUNT(*) AS fois, MAX(heure) AS derniere FROM alertes_connexion
    WHERE heure > ? GROUP BY identifiant ORDER BY derniere DESC`).all(new Date(Date.now() - 7 * 86400000).toISOString());
  return comptes.map(c => html`<p class="alerte">Quelqu’un essaie des mots de passe sur le compte « ${c.identifiant} » :
    30 mots de passe faux en 15 minutes, ${c.fois > 1 ? `${c.fois} fois cette semaine, ` : ''}la dernière le ${heureLibreville(c.derniere)}.
    Les navigateurs inconnus attendent ; les appareils déjà connus et Tailscale passent toujours.
    Si son mot de passe est faible, que le titulaire le change lui-même dans « Mon mot de passe », depuis un appareil déjà connu.
    Pas depuis Comptes pendant l’attaque : cela efface ses appareils connus, et il ne pourrait plus entrer.</p>`);
};

// Le HTML des alertes de connexion puis de sauvegarde ; vide pour qui n'est pas administrateur.
export function alertesAdmin(db, utilisateur, { horloge, dossierSauvegardes }) {
  if (utilisateur.role !== 'admin') return '';
  return html`${alerteConnexions(db)}${alerteSauvegarde(horloge, dossierSauvegardes)}`;
}
