/**
 * Test: the two firestore rules checks `omega test` and `omega dev` run, and the
 * run-alone `omega migrate:rules`. The checks know one firebase.json value,
 * `dist/firestore.rules`: any other stops the run and writes nothing, since
 * repointing it changes what the live project enforces. They seed a missing or
 * empty brand source and never rewrite a written one. The verb is what converts
 * an older source and repoints firebase.json. Each check runs through the real
 * driver (src/cli/index.js), against temp trees.
 *
 * Run (from packages/backend): npm test -- test/commands/migrate/rules-deferral.test.js
 */
const path = require('path');
const jetpack = require('fs-jetpack');

const { driveChecks } = require('../../lib/_target-checks.js');
const FirestoreRulesFileTest = require('../../../dist/cli/commands/setup-tests/firestore-rules-file.js');
const FirestoreRulesInJsonTest = require('../../../dist/cli/commands/setup-tests/firestore-rules-in-json.js');
const MigrateRulesCommand = require('../../../dist/cli/commands/migrate-rules.js');
const {
  BRAND_RULES_FILE,
  BRAND_RULES_SEED,
  COMPILED_RULES_FILE,
  compileRules,
} = require('../../../dist/cli/utils/compile-rules.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, captureConsole } = require('@omega.js/backend/test');

// A legacy consumer file: the brand's own rules above the managed block.
const LEGACY_SOURCE = [
  'rules_version = \'2\';',
  'service cloud.firestore {',
  '  match /databases/{database}/documents {',
  '    // Custom rules',
  '    match /leaderboards/{id} {',
  '      allow read: if true;',
  '      allow write: if isAdmin();',
  '    }',
  '',
  '    // ========== OMEGA Rules (v1.0.0) ==========',
  '    match /users/{uid} {',
  '      allow read: if belongsTo(uid);',
  '      allow write: if belongsTo(uid);',
  '    }',
  '    // ========== End OMEGA Rules ==========',
  '  }',
  '}',
  '',
].join('\n');

/**
 * A target root carrying a rules source and a firebase.json.
 * @param {string} prefix - Temp dir prefix.
 * @param {?string} source - The brand's firestore.rules contents, or null for none.
 * @param {object} firebaseJSON - The firebase.json to write.
 * @returns {string} The target root.
 */
function seedTarget(prefix, source, firebaseJSON) {
  const targetPath = mkTmp(prefix);

  if (source !== null) {
    jetpack.write(path.join(targetPath, BRAND_RULES_FILE), source);
  }
  jetpack.write(path.join(targetPath, 'firebase.json'), JSON.stringify(firebaseJSON, null, 2));

  return targetPath;
}

/** Both authored files, as bytes: the checks' blast radius. */
function snapshot(targetPath) {
  return {
    rules: jetpack.read(path.join(targetPath, BRAND_RULES_FILE)),
    firebaseJSON: jetpack.read(path.join(targetPath, 'firebase.json')),
  };
}

describe('firestore rules checks: one firebase.json value, a source never rewritten', () => {
  test('a-firebase-json-naming-another-rules-file-stops-the-run-and-writes-nothing', async (t) => {
    const targetPath = seedTarget('omega-rules-stop-', LEGACY_SOURCE, { firestore: { rules: BRAND_RULES_FILE } });
    const before = snapshot(targetPath);

    const { exitCode, output } = await driveChecks(t, [FirestoreRulesInJsonTest, FirestoreRulesFileTest], targetPath);

    assert.strictEqual(exitCode, 1, `the run must stop with exit 1, got ${exitCode}: ${output}`);
    assert.ok(output.includes('firebase.json points firestore.rules at "firestore.rules"; omega compiles and deploys dist/firestore.rules.'), `the stop must name the value and dist/firestore.rules, got: ${output}`);
    assert.deepStrictEqual(snapshot(targetPath), before, 'firestore.rules and firebase.json are byte for byte as before');
  });

  test('a-fresh-tree-is-pointed-at-the-artifact-and-seeded', async (t) => {
    const targetPath = seedTarget('omega-rules-fresh-', null, {});

    const { exitCode } = await driveChecks(t, [FirestoreRulesInJsonTest, FirestoreRulesFileTest], targetPath);

    assert.strictEqual(exitCode, null, 'a fresh tree is healed, never stopped');
    assert.strictEqual(jetpack.read(path.join(targetPath, 'firebase.json'), 'json').firestore.rules, COMPILED_RULES_FILE, 'firebase.json is pointed at the compiled artifact');
    assert.strictEqual(jetpack.read(path.join(targetPath, BRAND_RULES_FILE)), jetpack.read(BRAND_RULES_SEED), 'the brand source is seeded');
  });

  test('a-written-source-is-left-byte-for-byte-and-compiled', async (t) => {
    const seed = jetpack.read(BRAND_RULES_SEED);
    const lineEnd = seed.indexOf('\n', seed.indexOf('// ─── Your rules ─'));
    const source = `${seed.slice(0, lineEnd + 1)}    match /posts/{id} {\n      allow read: if true;\n    }\n${seed.slice(lineEnd + 1)}`;
    const targetPath = seedTarget('omega-rules-own-', source, { firestore: { rules: COMPILED_RULES_FILE } });

    const { exitCode } = await driveChecks(t, [FirestoreRulesInJsonTest, FirestoreRulesFileTest], targetPath);

    assert.strictEqual(exitCode, null, 'a tree on today\'s shape passes');
    assert.strictEqual(jetpack.read(path.join(targetPath, BRAND_RULES_FILE)), source, 'the brand source is byte for byte as before');
    assert.strictEqual(jetpack.read(path.join(targetPath, COMPILED_RULES_FILE)), compileRules({ brandSource: source }).compiled, 'dist/firestore.rules is its compile');
  });

  test('an-empty-source-is-seeded-and-compiled', async (t) => {
    const targetPath = seedTarget('omega-rules-empty-', '', { firestore: { rules: COMPILED_RULES_FILE } });

    const { exitCode } = await driveChecks(t, [FirestoreRulesInJsonTest, FirestoreRulesFileTest], targetPath);

    assert.strictEqual(exitCode, null, 'an empty source is healed, never stopped');
    assert.strictEqual(jetpack.read(path.join(targetPath, BRAND_RULES_FILE)), jetpack.read(BRAND_RULES_SEED), 'the empty source now holds the seed');
    assert.strictEqual(jetpack.exists(path.join(targetPath, COMPILED_RULES_FILE)), 'file', 'and dist/firestore.rules is written');
  });

  test('the-migration-verb-converts-the-source-and-repoints-firebase-json', async () => {
    const targetPath = seedTarget('omega-rules-verb-', LEGACY_SOURCE, { firestore: { rules: BRAND_RULES_FILE } });

    const command = new MigrateRulesCommand({ firebaseProjectPath: targetPath, argv: {}, options: {} });
    await command.execute();

    const source = jetpack.read(path.join(targetPath, BRAND_RULES_FILE));

    assert.strictEqual(source.includes('OMEGA Rules (v1.0.0)'), false, 'the marker block is migrated out of the brand source');
    assert.match(source, /match \/leaderboards\/\{id\}/, "the brand's own rules survive the migration");
    assert.strictEqual(jetpack.read(path.join(targetPath, 'firebase.json'), 'json').firestore.rules, COMPILED_RULES_FILE, 'firebase.json is repointed at the compiled artifact');
    assert.strictEqual(jetpack.exists(path.join(targetPath, COMPILED_RULES_FILE)), 'file', 'the compiled artifact is written');
  });

  test('the-migration-verb-repoints-a-firebase-json-that-holds-a-comment-and-leaves-the-rest-of-its-text', async () => {
    const targetPath = seedTarget('omega-rules-verb-comment-', LEGACY_SOURCE, {});
    const firebaseJSON = path.join(targetPath, 'firebase.json');
    // A layout no JSON writer makes: only an edit of the one value gives it back
    const textNaming = (rules) => `{\n  // the brand's own note\n  "firestore": { "rules": "${rules}", "indexes": "indexes.json" }, // and one beside it\n  "functions": {"source":"dist"}\n}\n`;
    jetpack.write(firebaseJSON, textNaming(BRAND_RULES_FILE));

    await new MigrateRulesCommand({ firebaseProjectPath: targetPath, argv: {}, options: {} }).execute();

    assert.strictEqual(jetpack.read(firebaseJSON), textNaming(COMPILED_RULES_FILE));
  });

  test('the-migration-verb-says-a-target-has-no-firebase-json-and-answers-1', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const targetPath = mkTmp('omega-rules-verb-none-');

    const code = await new MigrateRulesCommand({ firebaseProjectPath: targetPath, argv: {}, options: {} }).execute();

    assert.strictEqual(code, 1);
    assert.match(lines.join('\n'), /No firebase\.json/);
  });

  test('the-migration-verb-is-idempotent', async () => {
    const targetPath = seedTarget('omega-rules-verb-twice-', LEGACY_SOURCE, { firestore: { rules: BRAND_RULES_FILE } });
    const command = new MigrateRulesCommand({ firebaseProjectPath: targetPath, argv: {}, options: {} });

    await command.execute();
    const first = snapshot(targetPath);

    await command.execute();
    const second = snapshot(targetPath);

    assert.strictEqual(second.rules, first.rules, 'a second run leaves the brand source alone');
    assert.strictEqual(second.firebaseJSON, first.firebaseJSON, 'a second run leaves firebase.json alone');
  });
});
