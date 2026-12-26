/**
 * Test: a `database.rules.json` with no omega block, or with a name of the block a second time
 * outside it, stops the target checks, which name what to do. The scaffold that writes the
 * block, keeps it at today's version and warns of the same faults is
 * test/scaffold/ensure-target.test.js.
 *
 * Run (from packages/backend): npm test -- test/commands/firestore/realtime-block.test.js
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const RealtimeRulesFileTest = require('../../../dist/cli/commands/setup-tests/realtime-rules-file.js');
const { driveChecks } = require('../../lib/_target-checks.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp } = require('@omega.js/backend/test');

/** A rules file: omega's block, and one rule of the brand's own beside it. */
const besideBlock = (name) => `{
  "rules": {
    // ========== OMEGA Rules (v1.0.0) ==========
    "sessions": { ".read": false },
    "gatherings": { ".read": false },
    // ========== End OMEGA Rules ==========
    "${name}": { ".read": false }
  }
}
`;

/** Drive the check over a target with these rules: how it ended, and the file after it. */
async function driveOver(t, contents) {
  const file = path.join(mkTmp('omega-realtime-block-'), 'database.rules.json');
  jetpack.write(file, contents);

  const { exitCode, output } = await driveChecks(t, [RealtimeRulesFileTest], path.dirname(file));
  return { exitCode, output, after: jetpack.read(file) };
}

describe('The target checks over a Realtime rules file', () => {
  test('a-realtime-rules-file-with-no-family-block-stops-the-run-untouched', async (t) => {
    const contents = '{\n  "rules": {\n    "sessions": { ".read": false }\n  }\n}\n';

    const { exitCode, output, after } = await driveOver(t, contents);

    assert.strictEqual(exitCode, 1, 'the run stops with exit 1');
    assert.ok(output.includes('database.rules.json has no "// ========== OMEGA Rules (vX.Y.Z) ==========" block: add the template\'s block, or delete the file so the next verb writes it'), `the stop names the missing block, got: ${output}`);
    assert.strictEqual(after, contents, 'the file is byte for byte as before');
  });

  test('a-name-of-the-block-that-stands-outside-it-too-stops-the-run-untouched', async (t) => {
    const contents = besideBlock('gatherings');

    const { exitCode, output, after } = await driveOver(t, contents);

    assert.strictEqual(exitCode, 1, 'the run stops with exit 1');
    assert.ok(output.includes('database.rules.json holds "gatherings" twice, in omega\'s block and outside it, and Firebase refuses such a file: take your own out, or give it another name'), `the stop names the doubled rule, got: ${output}`);
    assert.strictEqual(after, contents, 'the file is byte for byte as before');
  });

  test('a-rule-of-the-brands-own-under-another-name-lets-the-run-go-on', async (t) => {
    const { exitCode, output } = await driveOver(t, besideBlock('clubs'));

    assert.strictEqual(exitCode, null, output);
  });
});
