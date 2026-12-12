/**
 * A failed pre-flight health check ends the run before any suite, naming the
 * step: the verb's seed of a stack whose hosting URL nothing answers on prints
 * its failure once, on the `Pre-flight health check:` line, and answers 1, so
 * runScopes starts no runner. The run's own facts give the rest of the config,
 * so no emulator boots.
 */
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, freePort, captureConsole } = require('@omega.js/backend/test');
const TestCommand = require('../../dist/cli/commands/test.js');
const { readRunFacts } = require('../../dist/vendor/devkit/test/run-facts.js');

describe('the pre-flight health check', () => {
  test('a stack that never answers ends the run before any suite, naming the step', async (t) => {
    const deadUrl = `http://127.0.0.1:${await freePort()}`;
    const lines = captureConsole(t, ['log', 'error']);
    // The runner host this case boots opens firebase-admin apps of its own, ended with the case.
    t.after(() => Promise.all(require('firebase-admin').apps.map((app) => app.delete())));

    const config = { ...readRunFacts().config, apiUrl: deadUrl };
    const command = new TestCommand({ firebaseProjectPath: config.projectDir, argv: {}, options: {} });
    const code = (await command.seedStack(config, [])).exitCode;

    const printed = lines.map(stripVTControlCharacters);
    const named = printed.filter((line) => line.includes(deadUrl));
    assert.equal(code, 1, 'a failed health check answers 1');
    assert.equal(named.length, 1, `the failure prints once:\n${printed.join('\n')}`);
    assert.ok(named[0].includes('Pre-flight health check: '), `and that line names the step:\n${printed.join('\n')}`);
  });
});
