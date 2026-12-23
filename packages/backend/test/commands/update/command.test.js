/**
 * `mgr update` wiring pin — the verb is the SHARED devkit implementation
 * (npu-outdated semantics, 7-day release-age quarantine); @omega.js/backend
 * only wires it into the colon-style CLI. Pins: the built command class
 * loads from dist (so the vendored devkit module resolves), the dispatcher
 * routes update and its flag spellings, and the offline core behaves (install
 * selection over the rows a registry would answer, no network).
 */

const path = require('path');
const table = require('../../../dist/cli/command-table.js');
const { BOOLEAN_FLAGS } = require('../../../dist/cli/flags.js');
const { parseArgv } = require('../../../dist/vendor/devkit/argv.js');
const UpdateCommand = require('../../../dist/cli/commands/update.js');
const devkitUpdate = require('../../../dist/vendor/devkit/update.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

describe('Update command — devkit-shared verb wired into the @omega.js/backend CLI', () => {
  test('dist-command-loads-and-exposes-execute', async () => {
    assert.strictEqual(typeof UpdateCommand, 'function', 'dist/cli/commands/update.js exports the command class');
    assert.strictEqual(typeof UpdateCommand.prototype.execute, 'function', 'command class implements execute()');
  });

  test('dry-run-reaches-runUpdate-and-a-bare-run-installs', async () => {
    const commandFile = path.join(__dirname, '..', '..', '..', 'dist', 'cli', 'commands', 'update.js');

    // The command destructures runUpdate at load, so the stub lands before a fresh require
    async function run(args) {
      const original = devkitUpdate.runUpdate;
      const seen = [];
      devkitUpdate.runUpdate = async (options) => { seen.push(options); };
      delete require.cache[commandFile];
      try {
        const Command = require(commandFile);
        await new Command({ firebaseProjectPath: __dirname, argv: parseArgv(args, { booleans: BOOLEAN_FLAGS }), options: {} }).execute();
      } finally {
        devkitUpdate.runUpdate = original;
        delete require.cache[commandFile];
      }
      assert.strictEqual(seen.length, 1, 'the command called runUpdate once');
      return seen[0];
    }

    assert.strictEqual((await run(['update', '--dry-run'])).dryRun, true);
    assert.strictEqual(Boolean((await run(['update'])).dryRun), false, 'a bare run is not a dry run');
  });

  test('dispatcher-routes-update', async () => {
    const update = table.COMMANDS.find((command) => command.name === 'update');
    assert.ok(update, 'the command table carries the update verb');

    for (const token of ['update', '-u', '--update']) {
      assert.strictEqual(table.matchCommand(update, { [token]: true }), true, `\`omega ${token}\` dispatches update`);
    }
  });

  test('core-semantics-hold-offline (quarantine + major hold)', async () => {
    const day = (daysAgo) => new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString();

    assert.strictEqual(devkitUpdate.DEFAULT_MIN_AGE_DAYS, 7, 'quarantine default is 7 days');

    const rows = [{
      name: 'fresh', group: 'prod', spec: '^1.0.0', current: '1.0.0', installed: '1.0.0',
      wanted: '1.1.0', latest: '1.1.0', versions: ['1.0.0', '1.1.0'], bump: 'minor',
      time: { '1.1.0': day(2) }, error: null,
    }, {
      name: 'breaking', group: 'prod', spec: '^1.0.0', current: '1.0.0', installed: '1.0.0',
      wanted: '1.0.0', latest: '2.0.0', versions: ['1.0.0', '2.0.0'], bump: 'major',
      time: { '2.0.0': day(90) }, error: null,
    }];

    const selection = devkitUpdate.selectUpdates(rows, { minAge: 7 });
    assert.strictEqual(selection.updates.length, 0, 'fresh release quarantined, major held');
    assert.strictEqual(selection.quarantined[0].name, 'fresh');
    assert.strictEqual(selection.majorsHeld[0].name, 'breaking');
  });
});
