const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const WORKFLOW_PATH = path.join(__dirname, '..', 'PERSONA.json');
const NODE_NAME = 'Logique';
const GOOD_HASH = 'HASH_CORRECT';
const BAD_HASH = 'HASH_FAUX';

const workflow = JSON.parse(fs.readFileSync(WORKFLOW_PATH, 'utf8'));
const code = workflow.nodes.find((n) => n.name === NODE_NAME).parameters.jsCode;

const fakeNow = {
  plus: ({ minutes }) => {
    const d = new Date(Date.now() + minutes * 60 * 1000);
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    return { toFormat: () => hh + ':' + mm };
  },
};

function logique({ state = 'choose_action', msg = '', username = '', user = null, hash = '', failed = 0, salt = 'sel_neuf' } = {}) {
  const nodes = {
    'Contexte hash': { json: { msg, state, username, failed_attempts: failed, user, salt } },
  };

  const context = {
    $: (name) => ({ first: () => nodes[name] }),
    $input: { first: () => ({ json: { hash } }) },
    $now: fakeNow,
  };

  const result = vm.runInNewContext('(function () {\n' + code + '\n})()', context);
  return JSON.parse(JSON.stringify(result[0].json));
}

function alice(extra = {}) {
  return {
    username: 'alice',
    password_hash: GOOD_HASH,
    salt: 'sel_alice',
    email: 'alice@exemple.com',
    topics: 'IA, espace',
    time_slot: '08:30',
    consent: 'true',
    consent_date: '2026-11-01T10:00:00.000Z',
    subscribed: 'true',
    last_sent_date: '',
    failed_attempts: 0,
    locked_until: '',
    role: 'user',
    ...extra,
  };
}

function connectee(msg, extra = {}) {
  return logique({ state: 'authenticated', username: 'alice', user: alice(extra), msg });
}

describe('Accueil', () => {
  test('"inscription" démarre la création de compte', () => {
    const r = logique({ msg: 'inscription' });
    assert.equal(r.sessionPatch.state, 'signup_username');
  });

  test('"connexion" démarre la connexion', () => {
    const r = logique({ msg: 'connexion' });
    assert.equal(r.sessionPatch.state, 'login_username');
  });

  test('un autre message affiche le message de bienvenue sans rien écrire', () => {
    const r = logique({ msg: 'bonjour' });
    assert.equal(r.sessionPatch.state, 'choose_action');
    assert.equal(r.userAction, 'none');
    assert.equal(r.userRow, null);
    assert.match(r.reply, /Bienvenue sur Persona/);
  });

  test('la session expire 30 minutes après le message', () => {
    const avant = Date.now();
    const r = logique({ msg: 'bonjour' });
    const expiration = Date.parse(r.sessionPatch.expires_at);
    assert.ok(expiration >= avant + 29 * 60 * 1000);
    assert.ok(expiration <= Date.now() + 31 * 60 * 1000);
  });
});

describe('Inscription : nom d\'utilisateur', () => {
  test('un nom invalide est refusé', () => {
    const r = logique({ state: 'signup_username', msg: 'Al!ce' });
    assert.equal(r.sessionPatch.state, 'signup_username');
    assert.match(r.reply, /Nom invalide/);
  });

  test('un nom trop court est refusé', () => {
    const r = logique({ state: 'signup_username', msg: 'al' });
    assert.match(r.reply, /Nom invalide/);
  });

  test('un nom déjà pris est refusé', () => {
    const r = logique({ state: 'signup_username', msg: 'alice', user: alice() });
    assert.equal(r.sessionPatch.state, 'signup_username');
    assert.match(r.reply, /déjà pris/);
  });

  test('un nom libre est accepté et mis en minuscules', () => {
    const r = logique({ state: 'signup_username', msg: 'Bob_42' });
    assert.equal(r.sessionPatch.state, 'signup_password');
    assert.equal(r.sessionPatch.username, 'bob_42');
  });
});

describe('Inscription : mot de passe', () => {
  const base = { state: 'signup_password', username: 'bob', hash: 'HASH_BOB' };

  test('un mot de passe de moins de 8 caractères est refusé', () => {
    const r = logique({ ...base, msg: 'court' });
    assert.equal(r.userAction, 'none');
    assert.match(r.reply, /entre 8 et 64/);
  });

  test('un mot de passe de plus de 64 caractères est refusé', () => {
    const r = logique({ ...base, msg: 'a'.repeat(65) });
    assert.equal(r.userAction, 'none');
  });

  test('un mot de passe identique au nom d\'utilisateur est refusé', () => {
    const r = logique({ ...base, username: 'bobby123', msg: 'BOBBY123' });
    assert.equal(r.userAction, 'none');
    assert.match(r.reply, /identique au nom/);
  });

  test('un mot de passe valide crée le compte avec le hash et le sel, jamais le mot de passe', () => {
    const r = logique({ ...base, msg: 'MonMotDePasse!' });
    assert.equal(r.userAction, 'create');
    assert.equal(r.userRow.username, 'bob');
    assert.equal(r.userRow.password_hash, 'HASH_BOB');
    assert.equal(r.userRow.salt, 'sel_neuf');
    assert.ok(!JSON.stringify(r.userRow).includes('MonMotDePasse!'));
    assert.equal(r.sessionPatch.state, 'signup_consent');
  });

  test('un compte créé démarre sans consentement, non abonné, avec le rôle user', () => {
    const r = logique({ ...base, msg: 'MonMotDePasse!' });
    assert.equal(r.userRow.consent, 'false');
    assert.equal(r.userRow.subscribed, 'false');
    assert.equal(r.userRow.role, 'user');
  });

  test('si le nom a été pris entre-temps, l\'inscription est annulée', () => {
    const r = logique({ ...base, msg: 'MonMotDePasse!', user: alice({ username: 'bob' }) });
    assert.equal(r.userAction, 'none');
    assert.equal(r.sessionPatch.state, 'choose_action');
  });

  test('"annuler" pendant l\'inscription revient au début', () => {
    const r = logique({ ...base, msg: 'annuler' });
    assert.equal(r.sessionPatch.state, 'choose_action');
    assert.equal(r.sessionPatch.username, '');
  });
});

describe('RGPD : consentement', () => {
  const nouveau = () => alice({ consent: 'false', consent_date: '', email: '', topics: '', time_slot: '', subscribed: 'false' });

  test('"oui" enregistre le consentement avec sa date', () => {
    const r = logique({ state: 'signup_consent', username: 'alice', user: nouveau(), msg: 'oui' });
    assert.equal(r.userAction, 'update');
    assert.equal(r.userRow.consent, 'true');
    assert.ok(!Number.isNaN(Date.parse(r.userRow.consent_date)));
    assert.equal(r.sessionPatch.state, 'ask_email');
  });

  test('"non" supprime le compte et déconnecte', () => {
    const r = logique({ state: 'signup_consent', username: 'alice', user: nouveau(), msg: 'non' });
    assert.equal(r.userAction, 'delete');
    assert.equal(r.userRow.username, 'alice');
    assert.equal(r.sessionPatch.state, 'choose_action');
    assert.equal(r.sessionPatch.username, '');
  });

  test('une réponse ambiguë ne modifie rien', () => {
    const r = logique({ state: 'signup_consent', username: 'alice', user: nouveau(), msg: 'peut-être' });
    assert.equal(r.userAction, 'none');
    assert.equal(r.userRow, null);
    assert.equal(r.sessionPatch.state, 'signup_consent');
  });
});

describe('Collecte des informations', () => {
  const sansProfil = (extra = {}) => alice({ email: '', topics: '', time_slot: '', subscribed: 'false', ...extra });

  test('un e-mail invalide est refusé', () => {
    const r = logique({ state: 'ask_email', username: 'alice', user: sansProfil(), msg: 'pas-un-mail' });
    assert.equal(r.userAction, 'none');
    assert.equal(r.sessionPatch.state, 'ask_email');
  });

  test('un e-mail valide est enregistré en minuscules', () => {
    const r = logique({ state: 'ask_email', username: 'alice', user: sansProfil(), msg: 'Alice@Exemple.COM' });
    assert.equal(r.userAction, 'update');
    assert.equal(r.userRow.email, 'alice@exemple.com');
    assert.equal(r.sessionPatch.state, 'ask_topics');
  });

  test('des sujets valides sont enregistrés proprement', () => {
    const r = logique({ state: 'ask_topics', username: 'alice', user: sansProfil({ email: 'a@b.fr' }), msg: 'IA ;  cybersécurité,espace' });
    assert.equal(r.userRow.topics, 'IA, cybersécurité, espace');
    assert.equal(r.sessionPatch.state, 'ask_slot');
  });

  test('plus de 8 sujets sont refusés', () => {
    const r = logique({ state: 'ask_topics', username: 'alice', user: sansProfil({ email: 'a@b.fr' }), msg: 'a1,a2,a3,a4,a5,a6,a7,a8,a9' });
    assert.equal(r.userAction, 'none');
    assert.match(r.reply, /Sujets invalides/);
  });

  test('un sujet contenant des caractères dangereux est refusé', () => {
    const r = logique({ state: 'ask_topics', username: 'alice', user: sansProfil({ email: 'a@b.fr' }), msg: 'IA, {{$env}}' });
    assert.equal(r.userAction, 'none');
  });

  for (const [saisie, attendu] of [['8h30', '08:30'], ['08:30', '08:30'], ['7', '07:00'], ['23 h 59', '23:59']]) {
    test(`l'heure "${saisie}" est enregistrée comme ${attendu}`, () => {
      const r = logique({ state: 'ask_slot', username: 'alice', user: sansProfil({ email: 'a@b.fr', topics: 'IA' }), msg: saisie });
      assert.equal(r.userRow.time_slot, attendu);
    });
  }

  for (const saisie of ['25:00', '12:60', 'midi', '8h3']) {
    test(`l'heure invalide "${saisie}" est refusée`, () => {
      const r = logique({ state: 'ask_slot', username: 'alice', user: sansProfil({ email: 'a@b.fr', topics: 'IA' }), msg: saisie });
      assert.equal(r.userAction, 'none');
      assert.match(r.reply, /Heure invalide/);
    });
  }

  test('le profil complété active automatiquement la newsletter', () => {
    const r = logique({ state: 'ask_slot', username: 'alice', user: sansProfil({ email: 'a@b.fr', topics: 'IA' }), msg: '08:30' });
    assert.equal(r.sessionPatch.state, 'authenticated');
    assert.equal(r.userRow.subscribed, 'true');
  });
});

describe('Connexion', () => {
  test('un nom d\'utilisateur invalide est refusé', () => {
    const r = logique({ state: 'login_username', msg: 'Al!ce' });
    assert.equal(r.sessionPatch.state, 'login_username');
  });

  test('un nom valide passe à la demande du mot de passe', () => {
    const r = logique({ state: 'login_username', msg: 'alice' });
    assert.equal(r.sessionPatch.state, 'login_password');
    assert.equal(r.sessionPatch.username, 'alice');
  });

  test('le bon mot de passe connecte et remet les échecs à zéro', () => {
    const r = logique({ state: 'login_password', username: 'alice', user: alice({ failed_attempts: 3 }), hash: GOOD_HASH, failed: 3 });
    assert.equal(r.sessionPatch.state, 'authenticated');
    assert.equal(r.sessionPatch.username, 'alice');
    assert.equal(r.sessionPatch.failed_attempts, 0);
    assert.equal(r.userRow.failed_attempts, 0);
    assert.match(r.reply, /Connexion réussie/);
  });

  test('un mauvais mot de passe est refusé et compté', () => {
    const r = logique({ state: 'login_password', username: 'alice', user: alice({ failed_attempts: 1 }), hash: BAD_HASH, failed: 1 });
    assert.equal(r.reply, 'Identifiants incorrects.');
    assert.equal(r.userRow.failed_attempts, 2);
    assert.equal(r.sessionPatch.failed_attempts, 2);
    assert.equal(r.sessionPatch.state, 'choose_action');
    assert.equal(r.sessionPatch.username, '');
  });

  test('un compte inexistant donne exactement le même message (pas d\'énumération)', () => {
    const inexistant = logique({ state: 'login_password', username: 'fantome', user: null, hash: BAD_HASH });
    const mauvaisMdp = logique({ state: 'login_password', username: 'alice', user: alice(), hash: BAD_HASH });
    assert.equal(inexistant.reply, mauvaisMdp.reply);
    assert.equal(inexistant.userAction, 'none');
  });

  test('un compte sans hash enregistré ne peut pas se connecter avec un hash vide', () => {
    const r = logique({ state: 'login_password', username: 'alice', user: alice({ password_hash: '' }), hash: '' });
    assert.equal(r.reply, 'Identifiants incorrects.');
  });

  test('le 5e échec verrouille le compte 15 minutes', () => {
    const r = logique({ state: 'login_password', username: 'alice', user: alice({ failed_attempts: 4 }), hash: BAD_HASH });
    const fin = Date.parse(r.userRow.locked_until);
    assert.ok(fin > Date.now() + 14 * 60 * 1000);
    assert.ok(fin <= Date.now() + 15 * 60 * 1000);
    assert.equal(r.userRow.failed_attempts, 0);
  });

  test('un compte verrouillé refuse même le bon mot de passe', () => {
    const verrou = new Date(Date.now() + 10 * 60 * 1000).toISOString();
    const r = logique({ state: 'login_password', username: 'alice', user: alice({ locked_until: verrou }), hash: GOOD_HASH });
    assert.equal(r.userAction, 'none');
    assert.equal(r.sessionPatch.state, 'choose_action');
    assert.match(r.reply, /verrouillé/);
  });

  test('un verrouillage expiré n\'empêche plus la connexion', () => {
    const verrou = new Date(Date.now() - 60 * 1000).toISOString();
    const r = logique({ state: 'login_password', username: 'alice', user: alice({ locked_until: verrou }), hash: GOOD_HASH });
    assert.equal(r.sessionPatch.state, 'authenticated');
    assert.equal(r.userRow.locked_until, '');
  });

  test('un compte sans consentement repasse par l\'étape RGPD', () => {
    const r = logique({ state: 'login_password', username: 'alice', user: alice({ consent: 'false' }), hash: GOOD_HASH });
    assert.equal(r.sessionPatch.state, 'signup_consent');
  });

  test('un profil incomplet reprend la collecte là où elle s\'était arrêtée', () => {
    const r = logique({ state: 'login_password', username: 'alice', user: alice({ topics: '', time_slot: '' }), hash: GOOD_HASH });
    assert.equal(r.sessionPatch.state, 'ask_topics');
  });
});

describe('Sécurité : session et cloisonnement', () => {
  for (const state of ['signup_consent', 'ask_email', 'ask_topics', 'ask_slot', 'authenticated', 'confirm_delete']) {
    test(`l'état "${state}" sans utilisateur valide renvoie au début sans rien écrire`, () => {
      const r = logique({ state, username: 'alice', user: null, msg: 'profil' });
      assert.equal(r.userAction, 'none');
      assert.equal(r.userRow, null);
      assert.equal(r.sessionPatch.state, 'choose_action');
      assert.equal(r.sessionPatch.username, '');
    });
  }

  test('un état inconnu ou forgé réinitialise la session', () => {
    const r = logique({ state: 'admin', username: 'alice', user: alice(), msg: 'profil' });
    assert.equal(r.sessionPatch.state, 'choose_action');
    assert.equal(r.userAction, 'none');
  });

  test('"profil bob" n\'affiche que les données de l\'utilisateur connecté', () => {
    const r = connectee('profil bob');
    assert.match(r.reply, /IA, espace/);
    assert.equal(r.userAction, 'none');
  });

  test('l\'e-mail est masqué dans le profil', () => {
    const r = connectee('profil');
    assert.match(r.reply, /a\*\*\*@exemple\.com/);
    assert.ok(!r.reply.includes('alice@exemple.com'));
  });

  test('une commande "email" visant un autre pseudo est refusée', () => {
    const r = connectee('email bob');
    assert.equal(r.userAction, 'none');
    assert.match(r.reply, /Adresse e-mail invalide/);
  });

  for (const cmd of ['admin', 'role admin', 'sudo', 'set role=admin']) {
    test(`la commande "${cmd}" n'existe pas`, () => {
      const r = connectee(cmd);
      assert.equal(r.userAction, 'none');
      assert.match(r.reply, /Commande inconnue/);
    });
  }

  test('le rôle reste "user" après une modification', () => {
    const r = connectee('sujets foot, rugby');
    assert.equal(r.userRow.role, 'user');
  });

  test('un rôle absent est forcé à "user"', () => {
    const r = connectee('newsletter', { role: '' });
    assert.equal(r.userRow.role, 'user');
  });
});

describe('Commandes de l\'utilisateur connecté', () => {
  test('"aide" affiche le menu', () => {
    assert.match(connectee('aide').reply, /Commandes disponibles/);
  });

  test('"profil" affiche la date du consentement', () => {
    assert.match(connectee('profil').reply, /Consentement donné le 2026-11-01/);
  });

  test('"désabonnement" coupe la newsletter', () => {
    const r = connectee('désabonnement');
    assert.equal(r.userAction, 'update');
    assert.equal(r.userRow.subscribed, 'false');
  });

  test('"stop" coupe aussi la newsletter', () => {
    assert.equal(connectee('stop').userRow.subscribed, 'false');
  });

  test('"newsletter" réactive l\'envoi', () => {
    const r = connectee('newsletter', { subscribed: 'false' });
    assert.equal(r.userRow.subscribed, 'true');
  });

  test('"newsletter" avec un profil incomplet demande l\'information manquante', () => {
    const r = connectee('newsletter', { email: '' });
    assert.equal(r.userAction, 'none');
    assert.equal(r.sessionPatch.state, 'ask_email');
  });

  test('"sujets foot, rugby" modifie directement les sujets', () => {
    const r = connectee('sujets foot, rugby');
    assert.equal(r.userRow.topics, 'foot, rugby');
    assert.equal(r.sessionPatch.state, 'authenticated');
  });

  test('"créneau" sans valeur demande l\'heure, puis "annuler" revient au menu', () => {
    const demande = connectee('créneau');
    assert.equal(demande.sessionPatch.state, 'ask_slot');

    const annule = logique({ state: 'ask_slot', username: 'alice', user: alice(), msg: 'annuler' });
    assert.equal(annule.sessionPatch.state, 'authenticated');
    assert.equal(annule.userAction, 'none');
  });

  test('"test" programme un envoi et réinitialise l\'envoi du jour', () => {
    const r = connectee('test', { last_sent_date: '2026-11-12' });
    assert.equal(r.userAction, 'update');
    assert.match(r.userRow.time_slot, /^\d{2}:\d{2}$/);
    assert.equal(r.userRow.last_sent_date, '');
    assert.equal(r.userRow.subscribed, 'true');
  });

  test('"déconnexion" ferme la session', () => {
    const r = connectee('déconnexion');
    assert.equal(r.sessionPatch.state, 'choose_action');
    assert.equal(r.sessionPatch.username, '');
  });
});

describe('RGPD : suppression du compte', () => {
  test('"supprimer" demande une confirmation sans rien effacer', () => {
    const r = connectee('supprimer');
    assert.equal(r.userAction, 'none');
    assert.equal(r.sessionPatch.state, 'confirm_delete');
  });

  test('"SUPPRIMER" confirme et efface le compte', () => {
    const r = logique({ state: 'confirm_delete', username: 'alice', user: alice(), msg: 'SUPPRIMER' });
    assert.equal(r.userAction, 'delete');
    assert.equal(r.userRow.username, 'alice');
    assert.equal(r.sessionPatch.username, '');
  });

  test('toute autre réponse annule la suppression', () => {
    const r = logique({ state: 'confirm_delete', username: 'alice', user: alice(), msg: 'non' });
    assert.equal(r.userAction, 'none');
    assert.equal(r.sessionPatch.state, 'authenticated');
  });
});
