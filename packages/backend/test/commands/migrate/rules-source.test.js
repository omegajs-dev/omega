/**
 * Test: the brand-source half of `omega migrate:rules`, `migrateBrandRulesSource`.
 * It converts the two older firestore.rules shapes onto today's source: the
 * early marker block, and the v2 hook era with the helpers v3 renamed. String
 * work against temp dirs, no project, no emulator.
 *
 * Run (from packages/backend): npm test -- test/commands/migrate/rules-source.test.js
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { compileRules } = require('../../../dist/cli/utils/compile-rules.js');
const { hasRetiredHookEra, migrateBrandRulesSource } = require('../../../dist/cli/utils/rules-migration.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

// The dash the shipped rules files are written with.
const DASH = String.fromCharCode(0x2014);

// A marker-era consumer file: the brand's own rules above the managed block.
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
  '      allow write: if belongsTo(uid) && !isWritingProtectedUserField();',
  '    }',
  '    // ========== End OMEGA Rules ==========',
  '  }',
  '}',
  '',
].join('\n');

// A v2 (0.36.0) consumer file: the hook era. `protectedFields()` still carries
// the shipped default; `canWriteUser()` carries the brand's own code, and calls
// a helper v3 renamed.
const HOOK_ERA_SOURCE = [
  '// ============================================================================',
  `// YOUR Firestore rules. This file is the SOURCE and it is yours ${DASH} @omega.js/backend`,
  '// never rewrites it (it only appends a framework hook back if one goes missing).',
  '//',
  '//   isAuthenticated()   authUid()            authEmail()',
  '//   belongsTo(id)       isAdmin()            emailVerified()',
  '// ============================================================================',
  'rules_version = \'2\';',
  'service cloud.firestore {',
  '  match /databases/{database}/documents {',
  '    // ─── Your rules ──────────────────────────────────────────────────────────',
  '    match /leaderboards/{id} {',
  '      allow read: if true;',
  '      allow write: if isAdmin();',
  '    }',
  '',
  '    // ─── Framework hooks ─────────────────────────────────────────────────────',
  '    // Both are REQUIRED. The compiler lints for them; a missing hook is',
  '    // re-seeded with the default below and reported loudly.',
  '',
  '    // Top-level `users/{uid}` keys ONLY your backend may write.',
  '    //   e.g. return [\'xp\', \'credits\'];',
  '    function protectedFields() {',
  '      return [];',
  '    }',
  '',
  '    // Extra condition ANDed into the framework\'s `users/{uid}` write rule.',
  '    //   e.g. return emailVerified();',
  '    function canWriteUser() {',
  '      return emailVerified() && incomingData().keys().hasAny([\'profile\']);',
  '    }',
  '  }',
  '}',
  '',
].join('\n');

/**
 * A target root holding only the brand's rules source.
 * @param {string} prefix - Temp dir prefix.
 * @param {string} brandSource - The brand's firestore.rules.
 * @returns {string} The target root.
 */
function seedTarget(prefix, brandSource) {
  const targetPath = mkTmp(prefix);

  jetpack.write(path.join(targetPath, 'firestore.rules'), brandSource);

  return targetPath;
}

describe('migrate:rules: the brand source converted onto today\'s shape', () => {
  // Migration off the v2 hook era: a default-bodied hook is deleted, a hook
  // with the brand's own code is KEPT as a plain function and reported, and
  // calls to renamed helpers are fixed, since an undefined function won't load.
  test('a-hook-era-source-drops-default-hooks-and-keeps-a-customized-one', async () => {
    const targetPath = seedTarget('omega-rules-hooks-', HOOK_ERA_SOURCE);

    const result = migrateBrandRulesSource({ projectDir: targetPath });
    const migrated = jetpack.read(path.join(targetPath, 'firestore.rules'));

    assert.strictEqual(result.migrated, true, 'the hook era must be detected');
    assert.deepStrictEqual(result.strippedHooks, ['protectedFields'], 'the default-bodied hook must be reported as stripped');
    assert.deepStrictEqual(result.keptHooks, ['canWriteUser'], 'the customized hook must be reported as kept');

    assert.strictEqual(migrated.includes('function protectedFields('), false, 'the default-bodied hook must be gone');
    assert.match(migrated, /function canWriteUser\(\) \{/, 'the customized hook must survive as a plain function');
    assert.match(migrated, /getIncomingData\(\)\.keys\(\)\.hasAny\(\['profile'\]\)/, 'the brand\'s own condition must survive, with only its renamed calls rewritten');
    assert.match(migrated, /Kept from the retired `canWriteUser\(\)` framework hook/, 'the kept function must say why it is still there');
    assert.match(migrated, /isEmailVerified\(\)/, 'a call to a renamed helper must be renamed with it');
    assert.strictEqual(/\bemailVerified\(\)/.test(migrated.replace(/isEmailVerified/g, '')), false, 'no call to the old name may survive');

    assert.match(migrated, /match \/leaderboards\/\{id\}/, 'the brand\'s own rules must survive the migration');
    assert.strictEqual(migrated.includes('─── Framework hooks ───'), false, 'the hook section header must go with the hooks');
    assert.strictEqual(migrated.includes('Both are REQUIRED'), false, 'the hook-era instructions must go with them');
    assert.match(migrated, /MERGE-BY-MATCH/, 'the stale header must be replaced with the current one');

    // Idempotent: a second run has nothing left to do.
    const second = migrateBrandRulesSource({ projectDir: targetPath });
    assert.strictEqual(second.migrated, false, 'the migration must run once');
    assert.strictEqual(jetpack.read(path.join(targetPath, 'firestore.rules')), migrated, 'a second run must not touch the file');

    // And the question SETTLES: the kept function is the brand's own code now,
    // so a migrated file stops answering "unmigrated" and re-warning forever.
    assert.strictEqual(hasRetiredHookEra(migrated), false, 'a migrated file must stop reporting as unmigrated');

    // And what it produced compiles.
    const { compiled } = compileRules({ brandSource: migrated });
    assert.match(compiled, /match \/leaderboards\/\{id\}/, 'the compiled artifact carries the brand rules');
    assert.match(compiled, /match \/notifications\/\{token\}/, 'the compiled artifact carries the framework rules');
  });

  // A marker-era file converts ONCE, custom region intact, markers gone.
  test('legacy-marker-file-migrates-once-and-keeps-the-custom-region', async () => {
    const targetPath = seedTarget('omega-rules-legacy-', LEGACY_SOURCE);

    const first = migrateBrandRulesSource({ projectDir: targetPath });
    const migrated = jetpack.read(path.join(targetPath, 'firestore.rules'));

    assert.strictEqual(first.migrated, true, 'the legacy marker block must be detected');
    assert.match(migrated, /match \/leaderboards\/\{id\}/, 'the brand\'s custom region must be preserved');
    assert.strictEqual(migrated.includes('OMEGA Rules (v'), false, 'the managed marker block must be gone');
    assert.strictEqual(migrated.includes('End OMEGA Rules'), false, 'the closing marker must be gone too');
    assert.strictEqual(migrated.includes('function protectedFields('), false, 'the migration must seed no hooks: they are retired');

    const second = migrateBrandRulesSource({ projectDir: targetPath });
    assert.strictEqual(second.migrated, false, 'migration must run once');
    assert.strictEqual(jetpack.read(path.join(targetPath, 'firestore.rules')), migrated, 'a second run must not touch the file');

    // The migrated file still compiles, and the framework half comes back.
    const compiled = compileRules({ brandSource: migrated }).compiled;
    assert.match(compiled, /match \/leaderboards\/\{id\}/, 'the compiled artifact carries the brand rules');
    assert.match(compiled, /match \/notifications\/\{token\}/, 'the compiled artifact carries the framework rules');
  });
});
