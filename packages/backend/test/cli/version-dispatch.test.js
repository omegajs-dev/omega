/**
 * Test: `omega --version` dispatches the version command
 * ([#81](https://github.com/Omega-JS-Stack/omega/issues/81) parity sweep).
 *
 * The dispatcher matches raw argv tokens verbatim, so the alias list must
 * carry the literal `--version` every sibling CLI accepts. A single-dash
 * `-version` is a token nobody types and no sibling documents.
 *
 * Run (from packages/backend): npm test -- test/cli/version-dispatch.test.js
 */
const { COMMANDS, matchCommand } = require('../../dist/cli/command-table.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const versionEntry = COMMANDS.find((command) => command.name === 'version');

describe('The version verb answers the flag spellings the siblings accept', () => {
  test('double-dash-version-dispatches', async () => {
    assert.strictEqual(Boolean(matchCommand(versionEntry, { '--version': true })), true, '`omega --version` resolves to the version command, like every sibling CLI');
  });

  test('short-forms-still-dispatch', async () => {
    assert.strictEqual(Boolean(matchCommand(versionEntry, { '-v': true })), true, '`omega -v` still resolves');
    assert.strictEqual(Boolean(matchCommand(versionEntry, { v: true })), true, '`omega v` still resolves');
  });
});
