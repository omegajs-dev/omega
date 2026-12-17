/**
 * `omega test` on a web target: one production build, then the kit's runner in
 * the target, the scaffolded smoke suite among its files. Each run is the real
 * verb (`dist/cli-run.js test`) in a staged temp target, as its own process.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const {
  describe, test, before, marked, totals, mkTmp, start, runOk, verbEnv, runTestVerb, timedOutOutput, SPAWN_TIMEOUT, VERB_TIMEOUT, VERB_CASE_TIMEOUT, suiteTimeout,
} = require('@omega.js/web/test');
const { webTarget, CLI_RUN } = require('../../lib/web-target.js');
const { ensureTarget } = require('../../../dist/commands/lib/ensure-target.js');
const { FANOUT_ENV } = require('../../../dist/vendor/devkit/test/scope.js');

// The npm case can wait out three runs of the verb, past the kit's 10 minutes for a file.
suiteTimeout(900_000);

const SMOKE = [
  'the build wrote pages',
  '404.html renders through the theme root layout',
  "the manifest's js.main bundle exists",
  'every internal link resolves',
  'the built output audits clean',
];
const HOME_CASE = 'the home page was built';
const OTHER_CASE = 'the other suite runs';

// One small suite of the framework's own, as typed in a target that has it installed, and its one case.
const FRAMEWORK_SUITE = 'node_modules/@omega.js/web/test/package/suite-portability.test.js';
const FRAMEWORK_CASE = 'every require and path the shipped suite reaches ships with the package';

// A project suite as a brand writes one: it records the environment it saw and
// whether the hook's setup had run, and passes only once the build wrote the home page.
const HOME_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { test } = require('@omega.js/web/test');

const ROOT = path.join(__dirname, '..', '..');

test(${JSON.stringify(HOME_CASE)}, () => {
  const init = fs.existsSync(path.join(ROOT, 'init-seen.txt'));
  fs.appendFileSync(path.join(ROOT, 'env-seen.txt'), \`\${process.env.OMEGA_ENVIRONMENT} init:\${init}\\n\`);
  assert.ok(fs.existsSync(path.join(ROOT, 'dist', 'index.html')));
});
`;

const OTHER_SUITE = `const { test } = require('@omega.js/web/test');

test(${JSON.stringify(OTHER_CASE)}, () => {});
`;

// A suite that records the TEST_EXTENDED_MODE it saw beside the target.
const EXTENDED_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test } = require('@omega.js/web/test');

test('the run is extended', () => {
  fs.writeFileSync(path.join(__dirname, '..', '..', 'extended-seen.txt'), String(process.env.TEST_EXTENDED_MODE));
});
`;

// A suite that records the command line of the kit's runner, its worker's parent, beside the target.
const RUNNER_SUITE = `const fs = require('node:fs');
const path = require('node:path');
const { test, parentPid, run } = require('@omega.js/web/test');

test('names its runner', () => {
  const { stdout } = run('ps', ['-ww', '-o', 'command=', '-p', String(parentPid(process.ppid))]);
  fs.writeFileSync(path.join(__dirname, '..', '..', 'runner-seen.txt'), stdout.trim());
});
`;

/**
 * Why a case reading a package's proof record cannot run here, or false: only workkit's script shell writes one.
 * @returns {string|false}
 */
function noKitShell() {
  // Asked from a folder of its own: npm refuses the question inside a workspace.
  const shell = runOk('npm', ['config', 'get', 'script-shell'], { cwd: mkTmp('omega-web-npm-config-'), env: verbEnv() }).trim();
  return !/workkit/.test(shell) && 'npm runs its scripts through no workkit shell here, so no run is ever recorded';
}

// The signal a brand-root run sets on every target run it forwards.
const FANOUT = { [FANOUT_ENV]: '1' };

// A project _init.js as the scaffold writes one, an ES module: its setup records each run beside the target.
const INIT_HOOK = `import fs from 'node:fs';
import path from 'node:path';

export default () => ({
  async setup() {
    fs.appendFileSync(path.join(import.meta.dirname, '..', 'init-seen.txt'), 'setup\\n');
  },
});
`;

// The verb leading its own process group, with no runner context, CI flag or environment name of this one's, plus `env`.
const runVerb = (dir, args, timeout = VERB_TIMEOUT, env = {}) => runTestVerb(CLI_RUN, dir, args, { env: verbEnv(env), timeout });

const readText = (file) => (fs.existsSync(file) ? stripVTControlCharacters(fs.readFileSync(file, 'utf8')) : null);

// A target translated into es by the chatgpt provider, whose call fails on a missing key, so a call shows in the log.
const TRANSLATED_CONFIG = `{
  brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com', description: 'A fixture brand.' },
  translation: { languages: ['es'], providers: { chatgpt: {} } },
  targets: { web: { type: 'web' } },
}`;
const CACHE_ONLY_LINE = '--cached-only: cold pages will ship untranslated, not be translated';
const PROVIDER_FAILED = 'requires OPENAI_API_KEY';

/**
 * Run `omega test <args>` on a fresh translated target with an empty translations/ and no OpenAI key.
 * @param {string[]} args - The verb's arguments after `test`
 * @returns {Promise<{status: number|null, output: string}>}
 */
async function runTranslated(args) {
  const dir = webTarget({ 'config/omega.json5': TRANSLATED_CONFIG });
  fs.mkdirSync(path.join(dir, 'translations'));
  return runVerb(dir, args, VERB_TIMEOUT, { OPENAI_API_KEY: undefined });
}

/**
 * Assert a translated target's run built cache-only, its cold home warned as untranslated, no page reached the provider, and it passed.
 * @param {{status: number|null, output: string}} result - The run
 */
function assertNoProviderCall(result) {
  assert.ok(result.output.includes(CACHE_ONLY_LINE), `the build is cache-only\n${result.output}`);
  assert.ok(result.output.split('\n').some((line) => line.includes('[es] /:') && line.includes('cold')), `the cold home is warned for es\n${result.output}`);
  assert.ok(!result.output.includes(PROVIDER_FAILED), `no page reached the provider\n${result.output}`);
  assert.strictEqual(result.status, 0, result.output);
}

describe('omega test on a web target', () => {
  let green;

  // One green target with a project suite and a hook, run once; its cases read the one run.
  before(async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE, 'test/_init.js': INIT_HOOK });
    green = {
      dir,
      run: await runVerb(dir, []),
      log: () => readText(path.join(dir, 'logs', 'test.log')),
      envSeen: () => readText(path.join(dir, 'env-seen.txt')),
      initSeen: () => readText(path.join(dir, 'init-seen.txt')),
    };
  }, { timeout: VERB_CASE_TIMEOUT });

  test('a target builds first, then the kit runs the scaffolded smoke suite and the project suites', () => {
    const { run: result } = green;
    assert.strictEqual(result.status, 0, result.output);
    for (const name of [...SMOKE, HOME_CASE]) assert.ok(marked(result.output, '✓', name), `${name} passed\n${result.output}`);
    assert.deepStrictEqual(totals(result.output), { passed: 6, failed: 0 }, result.output);
  });

  test('the runner\'s results land in logs/test.log', () => {
    const log = green.log();
    assert.notStrictEqual(log, null, 'logs/test.log exists');
    assert.ok(marked(log, '✓', HOME_CASE), log);
    assert.deepStrictEqual(totals(log), { passed: 6, failed: 0 }, log);
  });

  test('a project suite reads OMEGA_ENVIRONMENT as testing, after the hook\'s setup ran once', () => {
    assert.strictEqual(green.envSeen(), 'testing init:true\n', green.run.output);
    assert.strictEqual(green.initSeen(), 'setup\n', green.run.output);
  });

  test('a path still builds, then runs only that path\'s suites', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE, 'test/pages/other.test.js': OTHER_SUITE });
    const result = await runVerb(dir, ['test/build/home.test.js']);

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(marked(result.output, '✓', HOME_CASE), result.output);
    assert.ok(!result.output.includes(OTHER_CASE), result.output);
    for (const name of SMOKE) assert.ok(!result.output.includes(name), `${name} did not run\n${result.output}`);
    assert.deepStrictEqual(totals(result.output), { passed: 1, failed: 0 }, result.output);
  });

  test('a prefix word, a retired or mistyped flag, an unknown --scope, a --target or a misused --filter is refused by name with what to type, and nothing runs', async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });
    // The verb reads devkit's one reader, whose suite holds every word and flag; one of each proves the wiring.
    const refused = [
      ['--layer=build', ['--layer', '--target', '--scope', '--filter']],
      ['web:', ['web:', '--scope']],
      ['--scope=other', ['--scope', 'brand', 'framework', 'all']],
      ['--target=web', ['--target', 'brand root']],
      ['--fliter=home', ['refuses --fliter', '--filter=<text>']],
      ['--filter home', ['--filter needs a text', '--filter=<text>']],
      ['--filter=home --filter=other', ['--filter is given once']],
      ['--env=x', ['--env is not a flag']],
      ['--cached-only', ['refuses --cached-only', '--filter=<text>']],
    ];

    for (const [arg, names] of refused) {
      // A refusal comes before any work, so the run's own spawn timeout is its bound.
      const result = await runVerb(dir, arg.split(' '), SPAWN_TIMEOUT);
      assert.strictEqual(result.status, 1, `${arg} is refused\n${result.output}`);
      for (const name of names) assert.ok(result.output.includes(name), `the ${arg} refusal names ${name}\n${result.output}`);
      assert.ok(!fs.existsSync(path.join(dir, 'dist')), `${arg} built nothing`);
      assert.ok(!fs.existsSync(path.join(dir, 'env-seen.txt')), `${arg} ran no suite`);
    }
  });

  test('--pool=2 reaches the kit\'s runner', { skip: process.platform === 'win32' && 'no ps on Windows', timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = webTarget({ 'test/build/runner.test.js': RUNNER_SUITE });
    const result = await runVerb(dir, ['--pool=2', 'test/build/runner.test.js']);

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(readText(path.join(dir, 'runner-seen.txt')).split(' ').includes('--pool=2'), result.output);
  });

  test('through npm, a filtered run writes no package record, its text after = or after a space, where the same target\'s whole run writes one', { skip: noKitShell(), timeout: VERB_TIMEOUT * 2 + VERB_CASE_TIMEOUT }, async () => {
    const dir = webTarget({ 'test/build/other.test.js': OTHER_SUITE });
    // Scaffolded and in git first, so no run changes the tree it proves.
    ensureTarget({ projectDir: dir, log: () => {}, warn: () => {} });
    const manifest = path.join(dir, 'package.json');
    const written = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    fs.writeFileSync(manifest, JSON.stringify({ ...written, scripts: { test: `node ${JSON.stringify(CLI_RUN)} test` } }));
    runOk('git', ['init', '-q'], { cwd: dir });

    // How `npm test -- <args>` ended, and whether the kit's shell recorded a proof in a machine folder of its own.
    const npmTest = async (args) => {
      const machine = mkTmp('omega-web-kit-machine-');
      const npm = start('npm', ['test', '--', ...args], { cwd: dir, env: verbEnv({ WORKKIT_USER_DIR: machine }), timeout: VERB_TIMEOUT });
      const { status, timedOut } = await npm.done;
      assert.strictEqual(timedOut, false, timedOutOutput('npm test', VERB_TIMEOUT, npm.output()));
      const recorded = fs.readdirSync(machine, { recursive: true }).some((each) => path.basename(path.dirname(each)) === 'claude-package-marker' || path.basename(each).startsWith('claude-package-marker'));
      return { status, recorded, output: npm.output() };
    };

    const spaced = await npmTest(['--filter', 'other']);
    assert.strictEqual(spaced.status, 1, spaced.output);
    assert.strictEqual(spaced.recorded, false, spaced.output);

    const filtered = await npmTest(['--filter=other']);
    assert.strictEqual(filtered.status, 0, filtered.output);
    assert.strictEqual(filtered.recorded, false, filtered.output);

    const whole = await npmTest(['test/build/other.test.js']);
    assert.strictEqual(whole.status, 0, whole.output);
    assert.strictEqual(whole.recorded, true, whole.output);
  });

  test('a framework suite typed through node_modules builds, then runs alone with no --scope, never the target\'s own suites', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });
    const result = await runVerb(dir, [FRAMEWORK_SUITE]);

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(marked(result.output, '✓', FRAMEWORK_CASE), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'env-seen.txt')), `the target's own suite never ran\n${result.output}`);
    for (const name of SMOKE) assert.ok(!result.output.includes(name), `${name} did not run\n${result.output}`);
    assert.deepStrictEqual(totals(result.output), { passed: 1, failed: 0 }, result.output);
  });

  test('every --lane is refused, since web owns no lane runner, and nothing runs', async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });
    const result = await runVerb(dir, ['--lane=stripe-live'], SPAWN_TIMEOUT);

    assert.strictEqual(result.status, 1, result.output);
    assert.ok(result.output.includes('Unknown lane "stripe-live" (lanes: none declared)'), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'dist')), 'nothing built');
    assert.ok(!fs.existsSync(path.join(dir, 'env-seen.txt')), 'no suite ran');
  });

  test('a path that picks no test file answers 1 before the build, its line naming the right path when the text holds inside test/', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });
    const misses = [
      [['test/nope.test.js'], 'No test file matches "test/nope.test.js".'],
      [['build/home.test.js'], 'No test file matches "build/home.test.js". Did you mean "test/build/home.test.js"?'],
    ];

    for (const [args, line] of misses) {
      const result = await runVerb(dir, args, SPAWN_TIMEOUT);
      assert.strictEqual(result.status, 1, result.output);
      assert.ok(result.output.split('\n').some((each) => each.trimEnd().endsWith(line)), result.output);
      assert.ok(!fs.existsSync(path.join(dir, 'dist')), `${args.join(' ')} built nothing`);
      assert.ok(!fs.existsSync(path.join(dir, 'env-seen.txt')), `${args.join(' ')} ran no suite`);
    }
  });

  test('under a brand fan-out, a scope word is refused like anywhere else: exit 1, and nothing builds', async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });

    for (const word of ['framework:', 'full:', 'web:']) {
      const result = await runVerb(dir, [word], SPAWN_TIMEOUT, FANOUT);
      assert.strictEqual(result.status, 1, `${word}\n${result.output}`);
      assert.ok(!fs.existsSync(path.join(dir, 'dist')), `${word} built nothing`);
    }
  });

  test('under a brand fan-out, a --filter that matches no case builds, then answers the no-match code 3', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = webTarget({ 'test/build/home.test.js': HOME_SUITE });
    const result = await runVerb(dir, ['--filter=no such case'], VERB_TIMEOUT, FANOUT);

    assert.ok(result.output.includes('No case matches no such case'), result.output);
    assert.ok(fs.existsSync(path.join(dir, 'dist', 'index.html')), 'the build ran first');
    assert.strictEqual(result.status, 3, result.output);
  });

  test('--extended warns under the shared headline, and every suite reads TEST_EXTENDED_MODE as true', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = webTarget({ 'test/build/extended.test.js': EXTENDED_SUITE });
    const result = await runVerb(dir, ['--extended', 'test/build/extended.test.js']);

    assert.strictEqual(result.status, 0, result.output);
    assert.ok(result.output.includes('WARNING: TEST_EXTENDED_MODE IS TRUE'), result.output);
    assert.ok(result.output.includes('Suites call REAL external services instead of skipping them.'), result.output);
    assert.strictEqual(readText(path.join(dir, 'extended-seen.txt')), 'true', result.output);
  });

  test('a translated target with no saved translation builds cache-only, ships its pages untranslated, calls no provider, and passes', { timeout: VERB_CASE_TIMEOUT }, async () => {
    assertNoProviderCall(await runTranslated([]));
  });

  test('--extended leaves the build cache-only: no provider is called, and the run passes', { timeout: VERB_CASE_TIMEOUT }, async () => {
    assertNoProviderCall(await runTranslated(['--extended']));
  });

  test('a project _init.js that throws names the file, runs no case, and exits 1', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = webTarget({
      'test/_init.js': "throw new Error('the init hook exploded');\nexport default () => ({});\n",
      'test/build/home.test.js': HOME_SUITE,
    });
    const result = await runVerb(dir, []);

    assert.ok(result.output.includes(path.join('test', '_init.js')), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'env-seen.txt')), 'the project case never ran');
    for (const name of SMOKE) assert.ok(!marked(result.output, '✓', name), `${name} never ran\n${result.output}`);
    assert.strictEqual(result.status, 1, result.output);
  });

  test('a target whose build fails exits 1 and runs no suite', { timeout: VERB_CASE_TIMEOUT }, async () => {
    const dir = webTarget({
      'config/omega.json5': `{
  brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com', description: 'A fixture brand.' },
  notAConfigKey: true,
  targets: { web: { type: 'web' } },
}`,
      'test/build/home.test.js': HOME_SUITE,
    });
    const result = await runVerb(dir, []);

    assert.ok(result.output.includes('notAConfigKey'), result.output);
    assert.ok(!fs.existsSync(path.join(dir, 'env-seen.txt')), 'the project case never ran');
    assert.strictEqual(result.status, 1, result.output);
  });
});
