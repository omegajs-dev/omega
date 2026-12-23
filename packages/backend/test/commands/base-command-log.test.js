/**
 * Test: every `BaseCommand.log()` line carries `[@omega.js/backend:<verb>]`,
 * and data output (`print`) carries nothing, so `--raw` pipes to `jq`.
 * A REAL verb (`cwd`) runs through the dispatcher, since the verb reaching the
 * tag is the wiring under test. The last group prints the CLI's own objects: none shows the env it runs on.
 * Run (from packages/backend): npm test -- test/commands/base-command-log.test.js
 */
const fs = require('fs');
const path = require('path');
const util = require('util');
const childProcess = require('child_process');
const jetpack = require('fs-jetpack');

const BuildCommand = require('../../dist/cli/commands/build.js');
const FirestoreCommand = require('../../dist/cli/commands/firestore.js');
const { getTests } = require('../../dist/cli/commands/setup-tests/index.js');
const Main = require('../../dist/cli/index.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, ownEnv, captureWrites } = require('@omega.js/backend/test');

const RUN = path.join(__dirname, '..', '..', 'dist', 'cli', 'run.js');

// The devkit logger may open the line with its `[HH:MM:SS]` stamp; the tag is
// the first thing after it.
const TAGGED = /^(\[\d{2}:\d{2}:\d{2}\] )?\[@omega\.js\/backend:cwd\] cwd: /;

/** Text without ANSI colour codes. */
function plain(text) {
  return text.replace(/\x1B\[[0-9;]*m/g, '');
}

describe('BaseCommand.log: every verb line carries [@omega.js/backend:<verb>]', () => {
  test('a-verbs-log-line-carries-the-backend-tag-named-after-the-verb', async () => {
    const dir = fs.realpathSync(mkTmp('omega-base-command-log-'));

    try {
      const result = childProcess.spawnSync(process.execPath, [RUN, 'cwd'], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, FORCE_COLOR: '0' },
      });
      const lines = plain(`${result.stdout}`).split('\n').filter((line) => line.includes('cwd: '));

      assert.strictEqual(result.status, 0, `the verb exits clean: ${result.stderr}`);
      assert.strictEqual(lines.length, 1, `the verb printed its one line: ${result.stdout}`);
      assert.match(lines[0], TAGGED, 'the line opens with the backend tag named after the verb');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('a-log-of-an-empty-string-prints-a-blank-line', async (t) => {
    const dir = fs.realpathSync(mkTmp('omega-base-command-log-'));
    const command = new BuildCommand({ firebaseProjectPath: dir, argv: { _: ['build'] }, options: { build: true } });

    try {
      const writes = captureWrites(t);
      await command.log('');

      assert.strictEqual(plain(writes.stdout.join('')), '\n', 'a spacer is a blank line, never a bare tag');
    } finally {
      jetpack.remove(dir);
    }
  });

  test('raw-data-output-is-bare-json-on-stdout-while-a-log-line-stays-tagged', async (t) => {
    const command = new FirestoreCommand({ argv: { _: ['firestore:get'] }, options: {} });
    const writes = captureWrites(t);
    await command.output({ a: 1 }, { raw: true });
    const data = { stdout: writes.stdout.splice(0).join(''), stderr: writes.stderr.splice(0).join('') };
    await command.log('text');

    assert.strictEqual(data.stdout, '{"a":1}\n', 'the raw document alone, ready for jq');
    assert.strictEqual(data.stderr, '', 'nothing rides stderr beside it');
    assert.match(plain(writes.stdout.join('')), /^(\[\d{2}:\d{2}:\d{2}\] )?\[@omega\.js\/backend:firestore\] text\n$/, 'a text line keeps the verb tag');
  });

  test('every-verb-inherits-output-indented-without-raw', async (t) => {
    const command = new BuildCommand({ argv: { _: ['build'] }, options: {} });
    const writes = captureWrites(t);
    await command.output({ a: 1 }, {});

    assert.strictEqual(writes.stdout.join(''), '{\n  "a": 1\n}\n', 'a verb with no output of its own prints indented JSON');
  });

});

// Booleans and check names alone in here: a failure must not print what these cases guard.
describe('a printed CLI object never shows the env it runs on', () => {
  const MARKER = 'marker-only-the-env-holds';
  const env = ownEnv({ GH_TOKEN: MARKER });
  const prints = (value) => util.inspect(value, { depth: Infinity, maxArrayLength: null, maxStringLength: null }).includes(MARKER);

  test('a-command-built-with-an-env', () => {
    const command = new BuildCommand({ argv: { _: ['build'] }, options: {}, env });

    assert.strictEqual(command.env === env, true, 'the command runs on that env');
    assert.strictEqual(prints(command), false, 'a printed command holds no env value');
  });

  test('a-setup-check-built-over-a-plain-main-that-carries-an-env', () => {
    const checks = getTests({ main: { firebaseProjectPath: mkTmp('omega-printed-check-'), env } });

    assert.ok(checks.length > 0, 'the registry built its checks');
    assert.deepStrictEqual(checks.filter(prints).map((check) => check.constructor.name), [], 'no printed check holds an env value');
  });

  test('a-main-that-ran-a-verb', async (t) => {
    const main = new Main();

    captureWrites(t);
    await main.process(['node', 'script', 'cwd'], { argv: { _: ['cwd'] }, env });

    assert.strictEqual(main.env === env, true, 'the dispatcher runs on that env');
    assert.strictEqual(prints(main), false, 'a printed Main holds no env value');
  });
});
