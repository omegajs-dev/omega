/**
 * A failed pre-flight health check ends the run before any suite, naming the
 * step: the verb's run of the suites against a hosting URL nothing answers on
 * prints its failure once, on the `Pre-flight health check:` line, answers 1, and
 * never starts the runner. The run's own facts give the rest of the config, so
 * no emulator boots.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, freePort, captureConsole } = require('@omega.js/backend/test');
const TestCommand = require('../../dist/cli/commands/test.js');
const { readRunFacts } = require('../../dist/vendor/devkit/test/run-facts.js');
const { backendTarget, MARK_SUITE } = require('./_backend-target.js');

describe('the pre-flight health check', () => {
  test('a stack that never answers ends the run before any suite, naming the step', async (t) => {
    const deadUrl = `http://127.0.0.1:${await freePort()}`;
    // A target whose one suite marks that it ran; the runner would start here.
    const root = backendTarget({ 'test/mark.test.js': MARK_SUITE });
    const lines = captureConsole(t, ['log', 'error']);
    // The runner host this case boots opens firebase-admin apps of its own, ended with the case.
    t.after(() => Promise.all(require('firebase-admin').apps.map((app) => app.delete())));

    const command = new TestCommand({ firebaseProjectPath: root, argv: {}, options: {} });
    const config = { ...readRunFacts().config, apiUrl: deadUrl };
    const code = await command.runSuites(config, { root, paths: [], filter: null });

    const printed = lines.map(stripVTControlCharacters);
    const named = printed.filter((line) => line.includes(deadUrl));
    assert.equal(code, 1, 'a failed health check answers 1');
    assert.equal(named.length, 1, `the failure prints once:\n${printed.join('\n')}`);
    assert.ok(named[0].includes('Pre-flight health check: '), `and that line names the step:\n${printed.join('\n')}`);
    assert.equal(fs.existsSync(path.join(root, 'suite-ran.txt')), false, 'no suite ran');
  });
});
