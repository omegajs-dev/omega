/**
 * Test: a `database.rules.json` with no omega block stops the target checks, which name what
 * to add. The scaffold that writes the block and keeps it at today's version is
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

describe('A Realtime rules file with no omega block', () => {
  test('a-realtime-rules-file-with-no-family-block-stops-the-run-untouched', async (t) => {
    const targetPath = mkTmp('omega-realtime-no-block-');
    const contents = '{\n  "rules": {\n    "sessions": { ".read": false }\n  }\n}\n';
    jetpack.write(path.join(targetPath, 'database.rules.json'), contents);

    const { exitCode, output } = await driveChecks(t, [RealtimeRulesFileTest], targetPath);

    assert.strictEqual(exitCode, 1, 'the run stops with exit 1');
    assert.ok(output.includes('database.rules.json has no "// ========== OMEGA Rules (vX.Y.Z) ==========" block: add the template\'s block, or delete the file so the next verb writes it'), `the stop names the missing block, got: ${output}`);
    assert.strictEqual(jetpack.read(path.join(targetPath, 'database.rules.json')), contents, 'the file is byte for byte as before');
  });
});
