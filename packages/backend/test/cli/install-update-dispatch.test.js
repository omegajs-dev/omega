/**
 * Test: `omega -u` dispatches update
 * ([#81](https://github.com/Omega-JS-Stack/omega/issues/81) parity sweep).
 *
 * Every router framework spells this `update: ['-u', '--update']`. Backend's table is its own
 * design but the accepted argv tokens are a cross-framework contract — a verb
 * a sibling answers must answer here too. The dispatcher matches raw argv
 * tokens verbatim, so the alias list carries the literal dashes.
 *
 * Run (from packages/backend): npm test -- test/cli/install-update-dispatch.test.js
 */
const { COMMANDS, matchCommand } = require('../../dist/cli/command-table.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const updateEntry = COMMANDS.find((command) => command.name === 'update');

describe('The update verb answers the flag spellings the siblings accept', () => {
  test('update-short-and-long-flags-dispatch', async () => {
    assert.strictEqual(Boolean(matchCommand(updateEntry, { '-u': true })), true, '`omega -u` resolves to the update command, like every sibling CLI');
    assert.strictEqual(Boolean(matchCommand(updateEntry, { '--update': true })), true, '`omega --update` resolves to the update command');
    assert.strictEqual(Boolean(matchCommand(updateEntry, { outdated: true })), false, '`omega outdated` is retired: a bare update installs');
    assert.strictEqual(Boolean(matchCommand(updateEntry, { out: true })), false, '`omega out` is retired with it');
  });
});
