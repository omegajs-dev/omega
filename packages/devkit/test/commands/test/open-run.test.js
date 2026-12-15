/**
 * `openTestRun`, the opening every `omega test` verb shares: a refused line
 * changes nothing, an accepted one answers the read arguments with the
 * environment at `testing` and `logs/test.log` attached.
 *
 * Each run is a child in a target folder of its own, since the opening edits
 * the process environment and its stdout.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, ownEnv, runOk, writeTree } = require('@omega.js/devkit/test');
const { CI_FLAGS } = require('@omega.js/devkit/ci');

const SRC = path.join(__dirname, '..', '..', '..', 'src');

/**
 * A verb's first lines: what it was answered, what its logger was handed, the
 * environment and extended flag it left on its env, and what became of process.env.
 * @param {boolean} own - Whether it hands the opening an env of its own, else none
 * @returns {string}
 */
const verb = (own) => `
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { parseArgv } = require(${JSON.stringify(path.join(SRC, 'argv.js'))});
const { openTestRun } = require(${JSON.stringify(path.join(SRC, 'test', 'open-run.js'))});

const said = [];
const logger = {};
for (const level of ['log', 'info', 'warn', 'error']) logger[level] = (...words) => said.push([level, words.join(' ')]);

const before = { ...process.env };
const env = ${own ? '{ ...process.env }' : 'process.env'};
const answer = openTestRun(parseArgv(process.argv.slice(2), { booleans: ['extended'] }), {
  root: __dirname,
  logger,
  extendedLines: ['Real pages are fetched.', 'Real keys are read.'],
  ${own ? 'env,' : ''}
});
console.log('printed after the opening');
fs.writeFileSync(path.join(__dirname, 'seen.json'), JSON.stringify({
  answer, said, environment: env.OMEGA_ENVIRONMENT, extended: env.TEST_EXTENDED_MODE ?? null, processKept: isDeepStrictEqual({ ...process.env }, before),
}));
`;

/** Open a run on `args` in a target folder of its own: what the verb saw, and the log it left (null when none). */
const openRun = (...args) => openRunOn(verb(false), args);

/** openRun with the verb's source as `source`. */
function openRunOn(source, args) {
  const root = writeTree({ 'verb.js': source }, 'omega-open-run-');
  const env = { ...ownEnv([...CI_FLAGS, 'TEST_EXTENDED_MODE']), OMEGA_ENVIRONMENT: 'development' };
  runOk(process.execPath, [path.join(root, 'verb.js'), 'test', ...args], { cwd: root, env });

  const log = path.join(root, 'logs', 'test.log');
  return {
    ...JSON.parse(fs.readFileSync(path.join(root, 'seen.json'), 'utf8')),
    log: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : null,
  };
}

describe('openTestRun', () => {
  test('a refused argument, any lane among them, prints the refusal, answers null and leaves the environment and the log alone', () => {
    for (const [arg, named] of [['--fliter=x', '--fliter'], ['--lane=stripe-live', 'stripe-live']]) {
      const { answer, said, environment, log } = openRun(arg);

      assert.strictEqual(answer, null, arg);
      assert.strictEqual(said.length, 1, JSON.stringify(said));
      assert.ok(said[0][1].includes(named), `the refusal names ${named}: ${said[0][1]}`);
      assert.strictEqual(environment, 'development', arg);
      assert.strictEqual(log, null, `${arg} wrote logs/test.log`);
    }
  });

  test('accepted arguments come back as read, the environment is testing, and a later line lands in logs/test.log', () => {
    const { answer, said, environment, extended, log } = openRun('test/build', '--filter=auth');

    assert.deepStrictEqual(answer, { targets: null, scope: 'all', paths: ['test/build'], filter: 'auth', pool: null, refused: null });
    assert.strictEqual(environment, 'testing');
    assert.match(log, /^printed after the opening$/m);
    assert.strictEqual(extended, null, 'a plain run is not extended');
    assert.deepStrictEqual(said, []);
  });

  test('--extended sets TEST_EXTENDED_MODE and prints each of the verb\'s lines as a warning', () => {
    const { said, extended } = openRun('--extended');

    assert.strictEqual(extended, 'true');
    const warned = said.filter(([level]) => level === 'warn').map(([, line]) => line);
    for (const line of ['Real pages are fetched.', 'Real keys are read.']) assert.ok(warned.includes(line), JSON.stringify(said));
  });

  test('an env handed to the opening takes the testing environment and the extended flag, and process.env is left as it was', () => {
    const { environment, extended, processKept } = openRunOn(verb(true), ['--extended']);

    assert.deepStrictEqual({ environment, extended, processKept }, { environment: 'testing', extended: 'true', processKept: true });
  });
});
