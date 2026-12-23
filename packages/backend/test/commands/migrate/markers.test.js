/**
 * Test: `omega migrate:markers`, the one-time pre-family marker conversion.
 * Evergreen verbs speak ONLY the family marker grammar
 * (`<comment> ========== <Label> ==========`). A tree carried over from BEM may
 * hold a pre-family shape (the `{{ backend-manager }}` placeholder, the
 * `# BEM>>>` gitignore block, the `///---backend-manager---///` rules block, the
 * interim `///---omega---///` flavor) that no evergreen path matches. This verb
 * converts them ONCE, run alone, and then goes quiet. Temp trees only.
 *
 * Run (from packages/backend): npm test -- test/commands/migrate/markers.test.js
 */
const path = require('path');
const jetpack = require('fs-jetpack');

const MigrateMarkersCommand = require('../../../dist/cli/commands/migrate-markers.js');
const { migratePreFamilyMarkerFile } = require('../../../dist/cli/utils/rules-migration.js');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, captureConsole } = require('@omega.js/backend/test');

// The BEM-era .gitignore block, byte-exact: BEM's own fix() deleted the whole
// matched block, CONTENT INCLUDED (`/# BEM>>>([\s\S]*?)# <<<BEM\n?/g`).
const PRE_FAMILY_GITIGNORE = [
  '# My own ignores',
  'secrets.local',
  '',
  '# BEM>>>',
  'node_modules/',
  '.firebase/',
  '# <<<BEM',
  '',
  'coverage/',
  '',
].join('\n');

/**
 * A pre-family firestore.rules: the brand's own rules above the managed block,
 * every divider present (what BEM's template actually wrote).
 * @param {string} owner - The open marker's owner (`backend-manager` or `omega`).
 * @returns {string}
 */
function preFamilyFirestore(owner) {
  return [
    'rules_version = \'2\';',
    'service cloud.firestore {',
    '  match /databases/{database}/documents {',
    '    // Custom rules',
    '    match /leaderboards/{id} {',
    '      allow read: if true;',
    '      allow write: if isAdmin();',
    '    }',
    '',
    `    ///---${owner}---///`,
    '    ///---version=1.2.3---///',
    '    match /users/{uid} {',
    '      allow read: if belongsTo(uid);',
    '      allow write: if belongsTo(uid);',
    '    }',
    '    ///--------tests--------///',
    '    // match /test-cases/write/admin {',
    '    //   allow write: if isAdmin();',
    '    // }',
    '    ///------resources------///',
    '    // https://fireship.io/snippets/firestore-rules-recipes/',
    '    ///---------end---------///',
    '',
    '  }',
    '}',
    '',
  ].join('\n');
}

// The hand-written placeholder flavor: whitespace-tolerant, and the ONLY thing
// marking where the managed block belongs.
const PLACEHOLDER_FIRESTORE = [
  'rules_version = \'2\';',
  'service cloud.firestore {',
  '  match /databases/{database}/documents {',
  '    match /leaderboards/{id} {',
  '      allow read: if true;',
  '    }',
  '',
  '    {{ backend-manager }}',
  '  }',
  '}',
  '',
].join('\n');

// database.rules.json's flavor of format 3/4: open + version + end only (it
// never carried the tests/resources dividers).
const PRE_FAMILY_REALTIME = [
  '{',
  '  "rules": {',
  '    ///---omega---///',
  '    ///---version=2.1.0---///',
  '',
  '    "sessions": {',
  '      ".read": false,',
  '      ".write": false',
  '    },',
  '    ///---------end---------///',
  '  }',
  '}',
  '',
].join('\n');

const PLACEHOLDER_REALTIME = [
  '{',
  '  "rules": {',
  '    {{ backend-manager }}',
  '  }',
  '}',
  '',
].join('\n');

/**
 * A backend target root carrying whatever files the case needs.
 * @param {string} prefix - Temp dir prefix.
 * @param {object} files - Relative path → contents.
 * @returns {string} The target root.
 */
function seedTarget(prefix, files) {
  const targetPath = jetpack.tmpDir({ prefix: prefix }).path();

  jetpack.write(path.join(targetPath, 'firebase.json'), JSON.stringify({ firestore: { rules: 'dist/firestore.rules' } }, null, 2));

  for (const [name, contents] of Object.entries(files)) {
    jetpack.write(path.join(targetPath, name), contents);
  }

  return targetPath;
}

/** Run the verb against a target root, exactly as the dispatcher does. */
async function migrate(targetPath) {
  const command = new MigrateMarkersCommand({ firebaseProjectPath: targetPath, argv: {}, options: {} });
  return command.execute();
}

/** Read a target file. */
function read(targetPath, name) {
  return jetpack.read(path.join(targetPath, name));
}

describe('migrate:markers — pre-family markers converted ONCE, then quiet', () => {
  test('the-bem-gitignore-block-is-deleted-content-included', async () => {
    const targetPath = seedTarget('omega-markers-gitignore-', { '.gitignore': PRE_FAMILY_GITIGNORE });

    await migrate(targetPath);
    const after = read(targetPath, '.gitignore');

    assert.strictEqual(after.includes('# BEM>>>'), false, 'the BEM open marker is gone');
    assert.strictEqual(after.includes('# <<<BEM'), false, 'the BEM close marker is gone');
    assert.strictEqual(after.includes('.firebase/'), false, "the block's CONTENT goes with it (BEM's own fix() semantic)");
    assert.match(after, /secrets\.local/, "the consumer's own lines above the block survive");
    assert.match(after, /coverage\//, "the consumer's own lines below the block survive");

    jetpack.remove(targetPath);
  });

  test('a-backend-manager-firestore-block-becomes-the-v3-seed', async () => {
    const targetPath = seedTarget('omega-markers-fs-bem-', { 'firestore.rules': preFamilyFirestore('backend-manager') });

    await migrate(targetPath);
    const after = read(targetPath, 'firestore.rules');

    assert.strictEqual(after.includes('///---backend-manager---///'), false, 'the open marker is gone');
    assert.strictEqual(after.includes('///---version=1.2.3---///'), false, 'the version stamp is gone');
    assert.strictEqual(after.includes('///--------tests--------///'), false, 'the tests divider is gone');
    assert.strictEqual(after.includes('///------resources------///'), false, 'the resources divider is gone');
    assert.strictEqual(after.includes('///---------end---------///'), false, 'the end marker is gone');
    assert.strictEqual(after.includes('belongsTo(uid)'), false, 'the framework-owned block is dropped, not kept');
    assert.match(after, /match \/leaderboards\/\{id\}/, "the brand's own rules survive");
    assert.match(after, /YOUR Firestore rules/, 'the result lands in the current seed shape');

    jetpack.remove(targetPath);
  });

  test('the-omega-interim-firestore-flavor-migrates-the-same-way', async () => {
    const targetPath = seedTarget('omega-markers-fs-omega-', { 'firestore.rules': preFamilyFirestore('omega') });

    await migrate(targetPath);
    const after = read(targetPath, 'firestore.rules');

    assert.strictEqual(after.includes('///---omega---///'), false, 'the interim open marker is gone');
    assert.strictEqual(after.includes('///---------end---------///'), false, 'the end marker is gone');
    assert.match(after, /match \/leaderboards\/\{id\}/, "the brand's own rules survive");

    jetpack.remove(targetPath);
  });

  test('a-firestore-placeholder-becomes-the-v3-seed', async () => {
    const targetPath = seedTarget('omega-markers-fs-placeholder-', { 'firestore.rules': PLACEHOLDER_FIRESTORE });

    await migrate(targetPath);
    const after = read(targetPath, 'firestore.rules');

    assert.strictEqual(after.includes('backend-manager'), false, 'the placeholder is gone');
    assert.match(after, /match \/leaderboards\/\{id\}/, "the brand's own rules survive");
    assert.match(after, /YOUR Firestore rules/, 'the result lands in the current seed shape');

    jetpack.remove(targetPath);
  });

  test('a-realtime-trio-becomes-the-family-pair-carrying-its-version', async () => {
    const targetPath = seedTarget('omega-markers-db-', { 'database.rules.json': PRE_FAMILY_REALTIME });

    await migrate(targetPath);
    const after = read(targetPath, 'database.rules.json');

    assert.match(after, /^ {4}\/\/ ========== OMEGA Rules \(v2\.1\.0\) ==========$/m, 'the open+version PAIR collapses to one family open line at the original indent, version carried');
    assert.match(after, /^ {4}\/\/ ========== End OMEGA Rules ==========$/m, 'the end marker becomes the family close at the original indent');
    assert.strictEqual(after.includes('///---'), false, 'no pre-family marker survives');
    assert.match(after, /"sessions"/, "the block's content is preserved");

    jetpack.remove(targetPath);
  });

  test('a-realtime-placeholder-becomes-the-templates-managed-block', async () => {
    const targetPath = seedTarget('omega-markers-db-placeholder-', { 'database.rules.json': PLACEHOLDER_REALTIME });

    await migrate(targetPath);
    const after = read(targetPath, 'database.rules.json');

    assert.strictEqual(after.includes('backend-manager'), false, 'the placeholder is gone');
    assert.match(after, /\/\/ ========== OMEGA Rules \(v0\.0\.0\) ==========/, 'the whole managed block lands at v0.0.0, so the setup checks converge the core next run');
    assert.match(after, /\/\/ ========== End OMEGA Rules ==========/, 'the block is closed by the family marker');
    assert.match(after, /"sessions"/, "the template's core rules came with it");

    jetpack.remove(targetPath);
  });

  test('a-firebase-json-with-a-comment-stops-no-conversion', async () => {
    const targetPath = seedTarget('omega-markers-comment-', {
      'firebase.json': '{\n  // the brand\'s own note\n  "firestore": { "rules": "dist/firestore.rules" }\n}\n',
      'database.rules.json': PRE_FAMILY_REALTIME,
    });

    const code = await migrate(targetPath);

    assert.strictEqual(code, undefined, 'the run is no failure');
    assert.match(read(targetPath, 'database.rules.json'), /\/\/ ========== OMEGA Rules \(v2\.1\.0\) ==========/);
  });

  test('a-second-run-writes-nothing', async () => {
    const targetPath = seedTarget('omega-markers-twice-', {
      '.gitignore': PRE_FAMILY_GITIGNORE,
      'firestore.rules': preFamilyFirestore('backend-manager'),
      'database.rules.json': PRE_FAMILY_REALTIME,
    });
    const names = ['.gitignore', 'firestore.rules', 'database.rules.json'];

    await migrate(targetPath);
    const first = names.map((name) => ({
      contents: read(targetPath, name),
      mtime: jetpack.inspect(path.join(targetPath, name), { times: true }).modifyTime.getTime(),
    }));

    await migrate(targetPath);

    for (const [index, name] of names.entries()) {
      assert.strictEqual(read(targetPath, name), first[index].contents, `${name} is byte-identical after a second run`);
      assert.strictEqual(jetpack.inspect(path.join(targetPath, name), { times: true }).modifyTime.getTime(), first[index].mtime, `${name} was not re-written on the second run`);
    }

    jetpack.remove(targetPath);
  });

  // `omega test` stops while firebase.json names the old rules file, so it is
  // the next step only once that key is on the compiled artifact.
  for (const [named, rules, next] of [
    ['the old rules file', 'firestore.rules', 'npx omega migrate:rules'],
    ['the compiled artifact', 'dist/firestore.rules', 'npx omega test'],
  ]) {
    test(`the next step is ${next} while firebase.json names ${named}`, async (t) => {
      const lines = captureConsole(t);
      const targetPath = seedTarget('omega-markers-next-', {
        'firebase.json': JSON.stringify({ firestore: { rules } }),
        'firestore.rules': preFamilyFirestore('omega'),
      });

      await migrate(targetPath);
      const steps = stripVTControlCharacters(lines.join('\n')).match(/npx omega [\w:]*\w/g);

      assert.deepStrictEqual(steps, [next]);
    });
  }

  test('a-clean-target-reports-clean-and-exits-zero', async () => {
    const targetPath = seedTarget('omega-markers-clean-', {
      '.gitignore': '# ========== Default Values ==========\nnode_modules/\n',
      'database.rules.json': jetpack.read(path.resolve(__dirname, '../../../templates/database.rules.json')),
    });
    const before = read(targetPath, '.gitignore');

    const code = await migrate(targetPath);

    assert.strictEqual(read(targetPath, '.gitignore'), before, 'a family-grammar tree is left byte-untouched');
    assert.strictEqual(code, undefined, 'a clean target is not an error');

    jetpack.remove(targetPath);
  });

  test('a-dollar-sequence-in-brand-rules-survives-the-splice', async () => {
    // `$$`, `$&`, `` $` `` and `$'` are replacement-string directives: fed
    // to String.replace as the REPLACEMENT, a brand's own text gets rewritten
    // on its way into the seed.
    const source = [
      'rules_version = \'2\';',
      'service cloud.firestore {',
      '  match /databases/{database}/documents {',
      '    // price is $$5, discount is $& off',
      '    match /prices/{id} {',
      '      allow read: if true;',
      '    }',
      '',
      '    {{ backend-manager }}',
      '  }',
      '}',
      '',
    ].join('\n');

    const migrated = migratePreFamilyMarkerFile(source);

    assert.match(migrated, /\/\/ price is \$\$5, discount is \$& off/, `the brand's own text must survive byte-intact, got: ${migrated.slice(migrated.indexOf('price') - 40, migrated.indexOf('price') + 60)}`);
  });
});
