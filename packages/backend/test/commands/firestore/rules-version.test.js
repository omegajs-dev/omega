/**
 * Test: the generated rules stamp is the rules SCHEMA version, RULES_VERSION,
 * a constant that moves only when the generated rule semantics move, so a
 * release never rewrites a consumer's rules files for nothing. The two rules
 * files carry it differently: `database.rules.json` regenerates a marker block,
 * while `firestore.rules` is COMPILED and the stamp rides the artifact's header.
 * Both read the one constant, whose home is src/cli/utils/compile-rules.js.
 *
 * Run (from packages/backend): npm test -- test/commands/firestore/rules-version.test.js
 */
const fs = require('fs');
const path = require('path');
const jetpack = require('fs-jetpack');
const targetChecks = require('../../../dist/cli/utils/target-checks.js');
const { RULES_VERSION } = targetChecks;
const { BRAND_RULES_SEED, compileRules } = require('../../../dist/cli/utils/compile-rules.js');
const RealtimeRulesFileTest = require('../../../dist/cli/commands/setup-tests/realtime-rules-file.js');
const { driveChecks } = require('../../lib/_target-checks.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

const SETUP_SOURCE = path.join(__dirname, '..', '..', '..', 'dist', 'cli', 'utils', 'target-checks.js');
const COMPILER_SOURCE = path.join(__dirname, '..', '..', '..', 'dist', 'cli', 'utils', 'compile-rules.js');

// The generator (target-checks' getRulesFile) only touches `main.default`, so
// a bare main is enough to run it: no project, no config, no emulator.
// `default.version` is the package-version channel, so a sentinel there proves
// the stamp does not read it.
const PACKAGE_VERSION_SENTINEL = '9.9.9-sentinel';

function generateRules() {
  const main = {
    firebaseProjectPath: process.cwd(),
    argv: {},
    options: {},
    default: { version: PACKAGE_VERSION_SENTINEL },
  };

  targetChecks.getRulesFile(main);

  return main.default;
}

describe('Generated rules stamp: the rules schema version, not the package version', () => {
  test('the-realtime-marker-block-carries-the-schema-version-stamp', async () => {
    const generated = generateRules();
    const stamp = `// ========== OMEGA Rules (v${RULES_VERSION}) ==========`;

    assert.strictEqual(typeof RULES_VERSION, 'string', 'RULES_VERSION must be exported by the generator');
    assert.strictEqual(generated.databaseRulesWhole.includes(stamp), true, `database.rules.json must carry ${stamp}`);
    assert.strictEqual(generated.databaseRulesWhole.includes('(v0.0.0)'), false, 'the template placeholder must be replaced');
  });

  test('the-compiled-firestore-artifact-stamps-the-same-constant', async () => {
    const { compiled } = compileRules({ brandSource: jetpack.read(BRAND_RULES_SEED) });

    assert.strictEqual(compiled.includes(`rules schema v${RULES_VERSION}`), true, `the compiled artifact must carry the v${RULES_VERSION} stamp`);
    assert.strictEqual(compiled.includes('OMEGA Rules (v'), false, 'the compiled model carries no marker block');
  });

  test('the-stamp-never-reads-the-package-version', async () => {
    const generated = generateRules();
    const { compiled } = compileRules({ brandSource: jetpack.read(BRAND_RULES_SEED) });

    assert.strictEqual(generated.databaseRulesWhole.includes(PACKAGE_VERSION_SENTINEL), false, 'database.rules.json must not stamp the package version');
    assert.strictEqual(compiled.includes(PACKAGE_VERSION_SENTINEL), false, 'the compiled artifact must not stamp the package version');
    assert.strictEqual(fs.readFileSync(COMPILER_SOURCE, 'utf8').includes("package.json').version"), false, 'the compiler must not read the package version');
  });

  test('the-target-check-expects-the-same-stamp', async () => {
    // Source-level: the check lives inside runTargetChecks(), which needs a
    // real project to execute. If it drifts back to the package version it
    // never matches what the generator writes, and the checks rewrite
    // database.rules.json on every single boot, the exact churn this pins.
    const source = fs.readFileSync(SETUP_SOURCE, 'utf8');
    const line = source.split('\n').find((l) => l.includes('rulesVersionRegex ='));

    assert.strictEqual(!!line, true, 'the rulesVersionRegex assignment must exist in target-checks.js');
    assert.strictEqual(line.includes('RULES_VERSION'), true, 'the version check must build its regex from RULES_VERSION');
    assert.strictEqual(line.includes('self.default.version'), false, 'the version check must not read the package version');
    assert.strictEqual(/RULES_VERSION.*require\('\.\/compile-rules'\)/.test(source), true, 'RULES_VERSION must come from the compiler, not a second copy');
  });

  test('a-realtime-rules-file-with-no-family-block-stops-the-run-untouched', async (t) => {
    const targetPath = mkTmp('omega-realtime-no-block-');
    const contents = '{\n  "rules": {\n    "sessions": { ".read": false }\n  }\n}\n';
    jetpack.write(path.join(targetPath, 'database.rules.json'), contents);

    const { exitCode, output } = await driveChecks(t, [RealtimeRulesFileTest], targetPath, {
      prepare: (main) => {
        main.default = {};
        targetChecks.getRulesFile(main);
      },
    });

    assert.strictEqual(exitCode, 1, 'the run stops with exit 1');
    assert.ok(output.includes('database.rules.json has no "// ========== OMEGA Rules (vX.Y.Z) ==========" block: add the template\'s block, or delete the file so the next verb writes it'), `the stop names the missing block, got: ${output}`);
    assert.strictEqual(jetpack.read(path.join(targetPath, 'database.rules.json')), contents, 'the file is byte for byte as before');
  });
});
