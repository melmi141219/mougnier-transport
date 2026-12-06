// Importé en premier par server.js, avant que Node crée sa file de calcul (au premier hachage ou à la première lecture
// de fichier) : 8 fils au lieu de 4. Les 4 vérifications de mot de passe permises aux navigateurs inconnus
// n'occupent ainsi jamais tous les fils, et les fichiers du site comme la connexion des appareils connus passent.
process.env.UV_THREADPOOL_SIZE ??= '8';
