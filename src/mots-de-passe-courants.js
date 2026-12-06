// Les mots de passe que les listes d'attaque essaient en premier : mots courants (français, anglais, d'ici), suivis
// d'un nombre ou d'une année, suites de chiffres ou de lettres, touches voisines du clavier, motif répété.
// Seuls ceux de 10 caractères ou plus comptent : les plus courts sont déjà refusés. Comparés en minuscules.
const MOTS = [
  'motdepasse', 'mot2passe', 'password', 'passw0rd', 'azerty', 'qwerty', 'azertyuiop', 'qwertyuiop', 'qsdfghjklm', 'wxcvbn',
  'bonjour', 'bonsoir', 'soleil', 'iloveyou', 'jetaime', 'jetaimebeaucoup', 'mamanjetaime', 'bienvenue', 'welcome', 'secret',
  'admin', 'administrateur', 'utilisateur', 'user', 'root', 'test', 'toto', 'changeme', 'letmein', 'master',
  'gabon', 'libreville', 'owendo', 'akanda', 'mougnier', 'mougniertech', 'mougniertransport', 'transport', 'voiture', 'coree',
  'korea', 'seoul', 'toyota', 'hyundai', 'kia', 'football', 'princesse', 'chouchou', 'doudou', 'loulou', 'cheri', 'cherie',
  'dieu', 'jesus', 'jesuschrist', 'jesusestseigneur', 'dieuestbon', 'dieuestgrand', 'dieumerci', 'amen', 'famille', 'maman',
  'papa', 'nicolas', 'michael', 'monkey', 'dragon', 'sunshine', 'superman', 'batman', 'pokemon', 'marseille', 'paris',
  'barcelona', 'realmadrid', 'arsenal', 'chelsea', 'liverpool', 'manchester', 'qwerty123', 'azerty123', '1q2w3e4r', '1q2w3e4r5t',
  '1qaz2wsx', '1qaz2wsx3edc', 'zaq12wsx', 'qazwsx', 'a1b2c3d4', 'a1b2c3d4e5', 'abc', 'abcdef', 'abcdefgh',
];
const ANNEES = Array.from({ length: 2030 - 1960 }, (_, i) => String(1960 + i));
const SUFFIXES = ['', '1', '12', '123', '1234', '12345', '123456', '1234567', '12345678', '!', '1!', '123!', '@123', '01',
  '00', '007', '2', '11', '21', '22', '69', '77', '241', '@', '#', '*', ...ANNEES];

export const MOTS_DE_PASSE_COURANTS = new Set(MOTS.flatMap(mot => SUFFIXES.map(fin => mot + fin)).filter(m => m.length >= 10));

const SUITES = ['0123456789012345678901234567890', 'abcdefghijklmnopqrstuvwxyzabcdefghij'];
const DEBUTS = ['123456789101112131415', '1q2w3e4r5t6y7u8i9o0p', 'q1w2e3r4t5y6u7i8o9p0'];
const BASES = new Set(MOTS);
const LEET = { '@': 'a', 4: 'a', 0: 'o', 3: 'e', 1: 'i', $: 's' };
const dansUneSuite = m => SUITES.some(suite => suite.includes(m) || [...suite].reverse().join('').includes(m));

export function estCourant(motDePasse) {
  const m = String(motDePasse).toLowerCase().replace(/\s+/g, '');
  const base = m.replace(/[\d\W_]+$/, '');                 // gabon2025!, libreville@2025 : le mot seul
  const lisible = base.replace(/[@4031$]/g, c => LEET[c]); // p@ssw0rd : password
  const coeur = m.replace(/^[a-z]|[a-z]$/g, '');           // 123456789a : 123456789
  return MOTS_DE_PASSE_COURANTS.has(m) || BASES.has(base) || BASES.has(lisible)
    || /^(.{1,4})\1+$/.test(m)                             // aaaaaaaaaa, 1212121212, abcabcabcabc
    || dansUneSuite(m)                                     // 1234567890, 0987654321
    || (/^\d+$/.test(coeur) && dansUneSuite(coeur))
    || DEBUTS.some(d => d.startsWith(m));                  // 12345678910, q1w2e3r4t5
}
