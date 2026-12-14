/**
 * Test: which of the seed's failures the verb prints as one `Pre-flight accounts:`
 * line. The emulator's own refusals are (reset.test.js proves both); any other
 * error is a fault in the code or the set-up, and keeps its type and its stack.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { seedAccounts, PreflightError } = require('../../../dist/cli/utils/test-run.js');

describe('a seed failure the verb does not know', () => {
  test('is thrown on whole: a TypeError, and the refusal of a firebase-admin that is not the emulator\'s', async () => {
    await assert.rejects(seedAccounts(null, {}, []), (error) => error instanceof TypeError);

    const stranger = { app: () => ({ options: { projectId: 'demo-stranger' } }), database: () => null };
    await assert.rejects(seedAccounts(stranger, {}, []), (error) => !(error instanceof PreflightError) && /not made by emulatorAdmin/.test(error.message));
  });
});
