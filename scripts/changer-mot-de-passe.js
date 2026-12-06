// Change le mot de passe d'un compte, par exemple quand l'administrateur a oublié le sien :
//   node scripts/changer-mot-de-passe.js <identifiant>
// Le nouveau mot de passe est demandé au clavier et ne s'affiche pas. Les sessions ouvertes du compte sont fermées,
// et ses appareils connus oubliés.
import readline from 'node:readline';
import { config } from '../src/config.js';
import { ouvrirBase, transaction } from '../src/db.js';
import { validerMotDePasse, hacherMotDePasse, oublierAppareils } from '../src/auth.js';

function demanderSecret(question) {
  return new Promise(resolve => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    process.stdout.write(question);
    rl._writeToOutput = () => {}; // n'affiche pas la frappe
    rl.question('', reponse => { rl.close(); process.stdout.write('\n'); resolve(reponse); });
  });
}

const identifiant = String(process.argv[2] ?? '').trim().toLowerCase();
if (!identifiant) {
  console.error('Usage : node scripts/changer-mot-de-passe.js <identifiant>');
  process.exit(1);
}
try {
  const db = ouvrirBase(config.fichierBase);
  const compte = db.prepare('SELECT id FROM utilisateurs WHERE identifiant = ?').get(identifiant);
  if (!compte) throw new Error(`aucun compte « ${identifiant} ».`);
  const motDePasse = await demanderSecret('Nouveau mot de passe (10 caractères au moins) : ');
  validerMotDePasse(motDePasse, false, identifiant);
  if (motDePasse !== await demanderSecret('Encore une fois : ')) throw new Error('les deux saisies sont différentes.');
  transaction(db, () => {
    db.prepare('UPDATE utilisateurs SET mot_de_passe = ? WHERE id = ?').run(hacherMotDePasse(motDePasse), compte.id);
    db.prepare('DELETE FROM sessions WHERE utilisateur_id = ?').run(compte.id);
    oublierAppareils(db, compte.id); // un téléphone perdu ne garde pas son passe-droit
  });
  console.log(`Mot de passe de « ${identifiant} » changé. Connecte-toi avec le nouveau.`);
} catch (erreur) {
  console.error(`Mot de passe non changé : ${erreur.message}`);
  process.exit(1);
}
