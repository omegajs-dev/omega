// Build-layer test for the verb log lane: `omega test` tees its whole run to
// <projectRoot>/logs/test.log, and takes off only the tee layer its own attach
// pushed, so a tee underneath it keeps receiving after the verb returns.

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, verbEnv, startTestVerb, timedOutOutput, VERB_TIMEOUT, VERB_CASE_TIMEOUT } = require('@omega.js/extension/test');
const { runTestVerbUnderOuterTee } = require('../../../dist/vendor/devkit/test/run-verb-under-tee.js');
const { extensionTarget, CLI_RUN } = require('../../lib/_extension-target.js');

const COMMANDS = path.join(__dirname, '..', '..', '..', 'dist', 'commands');
const PREFIX = 'extension-test-verb-';

// The one case the scratch target's own suite holds: its `✓` line is the runner's, passed on by the verb.
const MARKER_CASE = 'verb-log marker';

describe('verb logs: a target run tees to logs/test.log', () => {
  test('the runner\'s case line lands in logs/test.log, colored on the terminal and ANSI-free in the file', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = extensionTarget({
      'test/build/marker.test.js': `const { test } = require('@omega.js/extension/test');\n\ntest(${JSON.stringify(MARKER_CASE)}, () => {});\n`,
    });
    // verbEnv drops CI, under which the tee declines; NO_COLOR goes too, since the colour is what the file must strip.
    const verb = startTestVerb(CLI_RUN, dir, ['test/build/marker.test.js'], { env: verbEnv({ FORCE_COLOR: '1' }, (key) => key === 'NO_COLOR'), timeout: VERB_TIMEOUT });
    const { status, timedOut } = await verb.done;
    const terminal = verb.output();
    const logPath = path.join(dir, 'logs', 'test.log');
    const file = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : null;

    assert.strictEqual(timedOut, false, timedOutOutput('omega test', VERB_TIMEOUT, terminal));
    assert.strictEqual(status, 0, terminal);
    assert.notStrictEqual(file, null, `no logs/test.log after the run: ${terminal}`);
    assert.ok(file.split('\n').some((line) => line.trim() === `✓ ${MARKER_CASE}`), `expected the case line in ${JSON.stringify(file)}`);
    assert.ok(terminal.includes('\x1B['), `expected ANSI colour on the terminal: ${JSON.stringify(terminal)}`);
    assert.ok(!file.includes('\x1B['), `expected no ANSI in the file: ${JSON.stringify(file)}`);
  });
});

describe('verb logs: the live run is teed to logs/test.log', () => {
  const step = steps();

  // The verb takes off only the layer its own attach pushed: a declined
  // attach pushes none, and a blind pop would eat the tee underneath.
  test('a verb whose attach declined leaves the outer tee receiving (no-match exit)', step(async () => {
    const { outer, exitCodes } = await runTestVerbUnderOuterTee({ commands: COMMANDS, prefix: PREFIX, positionals: ['test/does-not-exist.test.js'] });
    assert.deepStrictEqual(exitCodes, [1]);
    assert.strictEqual(outer.includes('after the verb'), true);
  }));

  test('a verb whose attach declined leaves the outer tee receiving (green exit)', step(async () => {
    const { outer, exitCodes } = await runTestVerbUnderOuterTee({ commands: COMMANDS, prefix: PREFIX, positionals: [] });
    assert.deepStrictEqual(exitCodes, [0]);
    assert.strictEqual(outer.includes('after the verb'), true);
  }));
});
