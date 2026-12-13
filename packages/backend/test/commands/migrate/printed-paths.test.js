/**
 * Test: `omega migrate:rules` and `omega migrate:markers` print each file of the
 * target as its user can paste it: from the brand root when the verb was typed
 * there, which hands the target's run that folder, and by its bare name when it was
 * typed in the target. Each run is the verb in a process of its own, over a scratch target.
 *
 * Run (from packages/backend): npm test -- test/commands/migrate/printed-paths.test.js
 */
const path = require('node:path');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, run, verbEnv, writeTree } = require('@omega.js/backend/test');
const { typedFromEnv } = require('../../../dist/vendor/devkit/typed-path.js');

const COMMANDS = path.resolve(__dirname, '..', '..', '..', 'dist', 'cli', 'commands');

// A rules file under a family marker, and the two under the older grammar `migrate:markers` reads.
const FAMILY_RULES = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    // ========== OMEGA Rules (v1.0.0) ==========
    match /users/{uid} { allow read: if belongsTo(uid); }
    // ========== End OMEGA Rules ==========
  }
}
`;
const OLDER_RULES = FAMILY_RULES.replace(/ {4}\/\/ =+ OMEGA[\s\S]*End OMEGA Rules =+/, '    {{ backend-manager }}');
const OLDER_REALTIME = '{\n  "rules": {\n    {{ backend-manager }}\n  }\n}\n';

// Each verb's command file, the target it converts, and the files its lines must name.
const VERBS = [
  ['migrate:rules', 'migrate-rules.js', {
    'firebase.json': JSON.stringify({ firestore: { rules: 'firestore.rules' } }),
    'firestore.rules': FAMILY_RULES,
  }, ['dist/firestore.rules', 'firebase.json', 'firestore.rules']],
  ['migrate:markers', 'migrate-markers.js', {
    'firebase.json': JSON.stringify({ firestore: { rules: 'dist/firestore.rules' } }),
    '.gitignore': '# BEM>>>\nnode_modules/\n# <<<BEM\n',
    'firestore.rules': OLDER_RULES,
    'database.rules.json': OLDER_REALTIME,
  }, ['.gitignore', 'database.rules.json', 'firestore.rules']],
];

// Every file a verb's output names; `points firestore.rules at` is firebase.json's key.
const filesNamed = (output) => [...new Set(output.replaceAll('points firestore.rules at', '')
  .match(/[\w./-]*(?:firestore\.rules|firebase\.json|\.gitignore|database\.rules\.json)/g))].sort();

describe('the migrate verbs\' printed paths', () => {
  for (const [verb, command, files, named] of VERBS) {
    /** The files <verb> names, run in a fresh target of a brand, on the env <handed> answers for the two folders. */
    const namesOn = (handed) => {
      const brand = writeTree(Object.fromEntries(Object.entries(files).map(([file, text]) => [`targets/backend/${file}`, text])), 'omega-migrate-paths-');
      const target = path.join(brand, 'targets', 'backend');
      const script = `const Command = require(${JSON.stringify(path.join(COMMANDS, command))});
new Command({ firebaseProjectPath: process.cwd(), argv: {}, options: {} }).execute().then((code) => { process.exitCode = code; });`;
      const { status, output } = run(process.execPath, ['-e', script], { cwd: target, env: verbEnv({ NO_COLOR: '1', ...handed(brand, target) }) });
      assert.strictEqual(status, 0, output);
      return filesNamed(stripVTControlCharacters(output));
    };

    test(`${verb}, typed at a brand root, names every file from there, and typed in the target by its bare name`, () => {
      assert.deepStrictEqual(namesOn(typedFromEnv), named.map((file) => `targets/backend/${file}`).sort());
      assert.deepStrictEqual(namesOn(() => ({})), named);
    });
  }
});
