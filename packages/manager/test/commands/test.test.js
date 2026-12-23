/**
 * Brand-root `omega test` fan-out: real execution over a
 * staged fixture brand: fake framework packages whose `omega` bins record
 * every invocation (cwd + argv) to a log, so routing, forwarding, and exit
 * aggregation are asserted from what actually got spawned.
 */
const {
  describe, test, mkTmp, writeTree, writeLinkedTree, marked, totals, start, runOk, alive, ownEnv, verbEnv, askUntilEnded, SPAWN_TIMEOUT,
} = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { CI_FLAGS } = require('@omega.js/devkit/ci');
const { FANOUT_ENV } = require('@omega.js/devkit/test/scope');
const { kitBin, NO_MATCH_ENV, SUMMARY_ENV } = require('@omega.js/devkit/test/run-kit');

// The end-to-end case's brand loads its config and runs a real web build: keep its brand off the real ~/.omega.
require('../lib/machine-floor.js');

// The real web framework in this monorepo, linked into that brand as an install puts it.
const WEB_PACKAGE = path.resolve(__dirname, '..', '..', '..', 'web');

const testCommand = require('../../src/commands/test.js');
// The manager's CLI file, for a run in a process of its own.
const CLI_RUN = require.resolve('../../src/cli-run.js');

// ─── Fixture staging ─────────────────────────────────────────────────────────

// The one suite each staged target and each staged framework holds, as typed at the brand root.
const SUITES = {
  web: 'targets/web/test/build/checkout.test.js',
  backend: 'targets/backend/test/rules/orders.test.js',
  api: 'targets/api/test/orders/refund.test.js',
  webFramework: 'node_modules/@omega.js/web/test/pages/home.test.js',
  backendFramework: 'node_modules/@omega.js/backend/test/routes/auth.test.js',
};
const SUITE_SOURCE = "const { test } = require('node:test');\ntest('a case', () => {});\n";

/**
 * Fake framework bin: appends { name, cwd, argv } to <brand>/calls.log and
 * exits 1 when <brand>/FAIL-<name> exists.
 */
function fakeBinSource(name) {
  return `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const brandRoot = path.resolve(__dirname, '..', '..', '..');
fs.appendFileSync(path.join(brandRoot, 'calls.log'), JSON.stringify({
  name: ${JSON.stringify(name)},
  cwd: process.cwd(),
  argv: process.argv.slice(2),
  fanout: process.env[${JSON.stringify(FANOUT_ENV)}] || null,
}) + '\\n');
if (fs.existsSync(path.join(brandRoot, 'FAIL-' + ${JSON.stringify(name)}))) process.exit(1);
// A target CLI whose filter matched no case answers with the distinct
// no-match code under the fan-out signal.
if (fs.existsSync(path.join(brandRoot, 'NOMATCH-' + ${JSON.stringify(name)}))) process.exit(3);
`;
}

/**
 * Give each named target of a stageBrand brand a framework whose `omega test` runs the
 * target's own suites through the real `runScopes`, its prepare recorded as `<name>-prepared`.
 */
function useRealRunner(brand, names) {
  for (const name of names) {
    fs.writeFileSync(path.join(brand, 'node_modules', '@omega.js', name, 'bin.js'), `#!/usr/bin/env node
// This suite's own runner is no part of the target's run
delete process.env.NODE_TEST_CONTEXT;
require(${JSON.stringify(require.resolve('@omega.js/devkit/test/run-kit'))}).runScopes({
  scope: 'brand',
  targetRoot: process.cwd(),
  frameworkRoot: __dirname,
  log: console.log,
  prepare: async () => {
    require('fs').appendFileSync(${JSON.stringify(path.join(brand, 'calls.log'))}, JSON.stringify({ name: '${name}-prepared' }) + '\\n');
    return {};
  },
}).then((code) => { process.exitCode = code; });
`);
  }
}

/**
 * A brand-owned `test` script: appends { name, cwd, argv } to the brand's
 * calls.log, two folders up from the target it runs in, argv as npm passed it on.
 */
function recordingScript(name) {
  return `node -e "require('fs').appendFileSync(require('path').join(process.cwd(),'..','..','calls.log'), JSON.stringify({name:'${name}',cwd:process.cwd(),argv:process.argv.slice(1)})+'\\n')"`;
}

/**
 * The target's own `omega` on its npm-script PATH, pointing at the fake
 * framework bin: `npm run test` in the target reaches it as `omega test`.
 */
function linkTargetBin(brand, target, pkg) {
  const binDir = path.join(brand, 'targets', target, 'node_modules', '.bin');
  const bin = path.join(brand, 'node_modules', pkg, 'bin.js');
  fs.chmodSync(bin, 0o755);
  fs.mkdirSync(binDir, { recursive: true });
  fs.symlinkSync(bin, path.join(binDir, 'omega'));
}

/**
 * Stage a brand monorepo with a web target (dep in its own package.json) and a
 * backend target (functions/ layout), plus fake @omega.js/web + @omega.js/backend
 * packages hoisted to the brand root, each target and framework holding its SUITES file;
 * `extension` adds an extension target the same way with no suite, and `custom` a custom
 * target `api` whose `test` script records its run as `api-script`.
 */
function stageBrand({ backend = {}, backendScripts, lanes = {}, brandE2e, extension = false, custom = false } = {}) {
  const scratch = mkTmp('mgr-test-cmd-');
  const brand = path.join(scratch, 'brand');

  jetpack.write(path.join(brand, 'package.json'), JSON.stringify({
    name: 'fixture-brand', private: true, workspaces: ['targets/*'],
  }));
  jetpack.write(path.join(brand, 'config', 'omega.json5'), `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { web: { type: 'web' }, backend: ${JSON.stringify({ type: 'backend', ...backend })}${extension ? ", extension: { type: 'extension' }" : ''}${custom ? ", api: { type: 'custom' }" : ''} },
}
`);

  if (custom) {
    jetpack.write(path.join(brand, 'targets', 'api', 'package.json'), JSON.stringify({
      name: 'api', private: true, scripts: { test: recordingScript('api-script') },
    }));
    jetpack.write(path.join(brand, SUITES.api), SUITE_SOURCE);
  }
  for (const name of ['web', 'backend', 'webFramework', 'backendFramework']) jetpack.write(path.join(brand, SUITES[name]), SUITE_SOURCE);

  jetpack.write(path.join(brand, 'targets', 'web', 'package.json'), JSON.stringify({
    name: 'web', private: true, devDependencies: { '@omega.js/web': '*' }, scripts: { test: 'omega test' },
  }));

  // Target-root manifest (src/dist pillar): the backend's framework dep is a
  // RUNTIME dependency on the ONE target package.json, no functions/ manifest.
  jetpack.write(path.join(brand, 'targets', 'backend', 'package.json'), JSON.stringify({
    name: 'backend', private: true, dependencies: { '@omega.js/backend': '*' },
    scripts: backendScripts === undefined ? { test: 'omega test' } : backendScripts,
  }));


  const frameworks = [['@omega.js/web', 'web'], ['@omega.js/backend', 'backend']];
  if (extension) {
    jetpack.write(path.join(brand, 'targets', 'extension', 'package.json'), JSON.stringify({
      name: 'extension', private: true, devDependencies: { '@omega.js/extension': '*' }, scripts: { test: 'omega test' },
    }));
    frameworks.push(['@omega.js/extension', 'extension']);
  }

  for (const [pkg, short] of frameworks) {
    const pkgDir = path.join(brand, 'node_modules', pkg);
    jetpack.write(path.join(pkgDir, 'package.json'), JSON.stringify({
      name: pkg, bin: { omega: './bin.js' },
      // A framework declares the opt-in lanes it serves: the brand
      // root reads it to know which targets a --lane run applies to.
      ...(lanes[pkg] ? { omega: { testLanes: lanes[pkg] } } : {}),
    }));
    jetpack.write(path.join(pkgDir, 'bin.js'), fakeBinSource(short));
    linkTargetBin(brand, short, pkg);
  }

  // The brand's OWN e2e suites in test/e2e/, each on the kit's runner: the first
  // case records its suite process's pid; FAIL-brand-e2e fails the second.
  if (brandE2e === 'suite' || brandE2e === 'failing') {
    jetpack.write(path.join(brand, 'test', 'e2e', 'a.test.js'), brandSuiteSource('brand-e2e'));
    if (brandE2e === 'failing') jetpack.write(path.join(brand, 'FAIL-brand-e2e'), '');
  } else if (brandE2e === 'two') {
    jetpack.write(path.join(brand, 'test', 'e2e', 'a.test.js'), brandSuiteSource('brand-e2e-a'));
    jetpack.write(path.join(brand, 'test', 'e2e', 'b.test.js'), brandSuiteSource('brand-e2e-b'));
  } else if (brandE2e === 'run-js') {
    jetpack.write(path.join(brand, 'test', 'e2e', 'run.js'), fakeBinSource('brand-e2e').replace("'..', '..', '..'", "'..', '..'"));
  } else if (brandE2e === 'dir-only') {
    jetpack.write(path.join(brand, 'test', 'e2e', 'helpers.js'), '');
  }

  return { scratch, brand };
}

/**
 * A brand e2e suite on the kit's door: its first case records `{ name, pid, started, ended }`
 * across a short wait, so two suites show whether they overlapped.
 */
function brandSuiteSource(name) {
  return `const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { describe, test } = require(${JSON.stringify(require.resolve('@omega.js/devkit/test'))});
const brandRoot = path.join(__dirname, '..', '..');
describe('brand e2e fixture', () => {
  test('records its run', async () => {
    const started = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 300));
    fs.appendFileSync(path.join(brandRoot, 'calls.log'), JSON.stringify({ name: ${JSON.stringify(name)}, cwd: process.cwd(), pid: process.pid, started, ended: Date.now() }) + '\\n');
  });
  test('fails when the brand asks it to', () => {
    assert.strictEqual(fs.existsSync(path.join(brandRoot, 'FAIL-brand-e2e')), false, 'FAIL-brand-e2e');
  });
});
`;
}

// A custom target's `test` script on the kit's runner, as a brand writes `workkit test`.
const KIT_TEST = `node ${JSON.stringify(kitBin())} test`;

// A case that starts a child leading its own group, names both pids in `<brand>/held.json`, and waits to be ended.
const HOLDING = `
  const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(brand, 'held.json'), JSON.stringify([process.pid, child.pid]));
  await new Promise((resolve) => setTimeout(resolve, 100000));
`;

/**
 * A brand of custom targets alone, each running real suites on the kit's runner. A case
 * adds its name to `<brand>/ran.txt`; one naming FAILS fails, one naming HOLDS runs
 * HOLDING, and one naming SHRUGS too only notes, in `<brand>/shrugged`, the signals that would end it.
 * @param {Object<string, {script?: string, suites: Object<string, string>}>} targets - Per target its `test`
 *   script, KIT_TEST when left off, and its suites: the file's name to its one case's.
 * @returns {string} The brand root
 */
function customBrand(targets) {
  const files = Object.entries(targets).flatMap(([name, { script = KIT_TEST, suites }]) => [
    [`targets/${name}/package.json`, JSON.stringify({ name, private: true, scripts: { test: script } })],
    ...Object.entries(suites).map(([file, title]) => [`targets/${name}/test/${file}.test.js`, `const fs = require('node:fs');
const path = require('node:path');
const { test } = require(${JSON.stringify(require.resolve('@omega.js/devkit/test'))});
const brand = path.resolve(__dirname, '..', '..', '..');
test(${JSON.stringify(title)}, async () => {
  fs.appendFileSync(path.join(brand, 'ran.txt'), ${JSON.stringify(`${title}\n`)});
  ${title.includes('FAILS') ? "throw new Error('asked to fail');" : ''}
  ${title.includes('SHRUGS') ? "for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => fs.writeFileSync(path.join(brand, 'shrugged'), ''));" : ''}
  ${title.includes('HOLDS') ? HOLDING : ''}
});
`]),
  ]);
  return writeTree({
    'package.json': JSON.stringify({ name: 'custom-brand', private: true, workspaces: ['targets/*'] }),
    'config/omega.json5': JSON.stringify({
      brand: { id: 'custom-brand', name: 'Custom Brand', url: 'https://custom-brand.test' },
      targets: Object.fromEntries(Object.keys(targets).map((name) => [name, { type: 'custom' }])),
    }),
    ...Object.fromEntries(files),
  }, 'mgr-test-cmd-custom-');
}

/**
 * The real brand-root run over two custom targets, in a process of its own, once the first
 * holds on <title>. The brand is a git work tree, where the kit's script shell, when npm has
 * it, detaches a target's run from this tree: so the suite names its own pids.
 * @param {object} t - The case, whose end ends what is left
 * @param {string} title - The holding case's name
 * @param {{script?: string, git?: boolean}} [how] - The holding target's `test` script, and whether the brand is a git work tree
 * @returns {Promise<{brand: string, root: object, held: number[]}>} The brand, the started run, and the suite's pid and its detached child's
 */
async function holdingRoot(t, title, { script = KIT_TEST, git = true } = {}) {
  const brand = customBrand({ 'a-holds': { script, suites: { holds: title } }, 'b-next': { suites: { next: 'next case' } } });
  if (git) runOk('git', ['init', '-q'], { cwd: brand });
  const env = verbEnv({ OMEGA_SKIP_FRESHNESS: '1', WORKKIT_USER_DIR: mkTmp('mgr-test-cmd-kit-') });
  const root = start(process.execPath, [CLI_RUN, 'test'], { cwd: brand, env, detached: true, timeout: SPAWN_TIMEOUT * 3 });
  const file = path.join(brand, 'held.json');
  const held = () => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8') || '[]') : []);
  t.after(() => { for (const pid of held()) if (alive(pid)) process.kill(pid, 'SIGKILL'); });

  await t.waitFor(() => assert.strictEqual(held().length, 2, `the first target holds\n${root.output()}`), { timeout: SPAWN_TIMEOUT * 2 });
  return { brand, root, held: held() };
}

/** The cases of a customBrand that ran, in order. */
function ranCases(brand) {
  const file = path.join(brand, 'ran.txt');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : [];
}

function readCalls(brand) {
  const logPath = path.join(brand, 'calls.log');
  if (!fs.existsSync(logPath)) return [];
  return fs.readFileSync(logPath, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

/** The walk summary's `✓`/`✗` row for `name` in the brand's logs/test.log, or null. */
function summaryRow(brand, name) {
  const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
  const lines = log.split('\n').map((line) => line.trim());
  return lines.find((line) => line.startsWith(`✓ ${name}`) || line.startsWith(`✗ ${name}`)) || null;
}

/** Run the command from `cwd` with positional targets, restoring cwd; answers the exit code the command returns. */
async function runTestCommand(cwd, targets, flags = {}) {
  const cwd0 = process.cwd();
  const restoreTee = require('@omega.js/devkit/attach-log-file').mark();
  process.chdir(cwd);
  try {
    // The tee declines under a runner; the cases read logs/test.log on every machine.
    return await testCommand({ _: ['test', ...targets], env: ownEnv(CI_FLAGS), ...flags });
  } finally {
    // The verb tees to <brandRoot>/logs/<verb>.log: release the writers
    // so the next case starts from an unpatched stdout.
    restoreTee();
    process.chdir(cwd0);
  }
}

// ─── A backend in custom-server mode ──────────────────────────────────

// It is a framework target like any other: the fan-out runs its own `test`
// script, which in this mode is the brand's command, the scope after `--`.
const RECORDING_SCRIPT = recordingScript('backend-script');

describe('test-command', () => {
  // ─── Tests ───────────────────────────────────────────────────────────────────
  test('bare run fans out to every target: each spawned bare, in its own cwd', async () => {
    const { brand } = stageBrand();
    const code = await runTestCommand(brand, []);

    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 2);
    assert.deepStrictEqual(new Set(calls.map((c) => c.name)), new Set(['web', 'backend']));
    for (const call of calls) {
      assert.deepStrictEqual(call.argv, ['test'], 'bare per-target: only the test command, no ids');
    }
    const byName = Object.fromEntries(calls.map((c) => [c.name, c]));
    assert.strictEqual(byName.web.cwd, path.join(brand, 'targets', 'web'));
    assert.strictEqual(byName.backend.cwd, path.join(brand, 'targets', 'backend'));
    assert.strictEqual(code, undefined, 'all targets green → no error exit code');
  });

  test('--scope reaches every framework target the run picks', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, [], { scope: 'framework' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name).sort(), ['backend', 'web']);
    for (const call of calls) {
      assert.ok(call.argv.includes('--scope=framework'), `${call.name} heard the scope: ${call.argv.join(' ')}`);
    }
  });

  test('a prefix word, bare or with a path, is REFUSED by name, naming --scope; nothing ran', async () => {
    for (const token of ['framework:', 'web:pages/', 'full:auth']) {
      const { brand } = stageBrand();
      await assert.rejects(runTestCommand(brand, [token]), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone (no stack)');
        assert.ok(error.message.includes(token.slice(0, token.indexOf(':') + 1)), `${token} is named: ${error.message}`);
        assert.ok(error.message.includes('--scope'), `the refusal names --scope: ${error.message}`);
        return true;
      });
      assert.deepStrictEqual(readCalls(brand), [], `${token} reached no target`);
    }
  });

  test('a flag no run takes, a --filter with no text or an unknown --scope is REFUSED at the root by name; nothing ran', async () => {
    const refused = [
      [{ layer: 'background' }, ['--layer', '--target', '--scope', '--filter']],
      [{ reporter: 'json' }, ['--reporter', '--target', '--scope', '--filter']],
      [{ fliter: 'x' }, ['--fliter', '--filter=<text>']],
      [{ filter: true }, ['--filter needs a text', '--filter=<text>']],
      [{ scope: 'other' }, ['--scope', 'brand', 'framework', 'all']],
      [{ lane: true }, ['--lane needs a name']],
      [{ lane: '' }, ['--lane needs a name']],
    ];
    for (const [flags, names] of refused) {
      const { brand } = stageBrand();
      await assert.rejects(runTestCommand(brand, [], flags), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone (no stack)');
        for (const name of names) assert.ok(error.message.includes(name), `${JSON.stringify(flags)}: the refusal names ${name}: ${error.message}`);
        return true;
      });
      assert.deepStrictEqual(readCalls(brand), [], `${JSON.stringify(flags)} reached no target`);
    }
  });

  test('a failing target fails the run, but every target still runs (sequential, no bail)', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'FAIL-backend'), '');
    const code = await runTestCommand(brand, []);

    assert.strictEqual(readCalls(brand).length, 2, 'web still ran after the backend failure');
    assert.strictEqual(code, 1);
  });

  test('the fan-out signal rides every target run', async () => {
    // The signal is what lets a target tell "this brand root asked every target"
    // from "a human asked me": a filter that matches no case is a no-op there and a failure here.
    const { brand } = stageBrand();
    const env = ownEnv(CI_FLAGS);
    await runTestCommand(brand, ['targets/web/test', 'targets/backend/test'], { env });

    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 2);
    for (const call of calls) {
      assert.strictEqual(call.fanout, '1', call.name);
    }
    assert.strictEqual(env[FANOUT_ENV], undefined, 'the signal does not outlive the run');
  });

  // ─── A typed path: read from the brand root, it picks the target ──────────────
  test('a path inside one target runs that target alone, handed the path from its own folder', async () => {
    const { brand } = stageBrand();
    const code = await runTestCommand(brand, ['targets/backend/test/rules']);

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => [c.name, c.cwd, c.argv]), [['backend', path.join(brand, 'targets', 'backend'), ['test', 'test/rules']]]);
    assert.strictEqual(code, undefined);
  });

  test('a target\'s own folder runs that whole target and no other', async () => {
    const { brand } = stageBrand();
    const code = await runTestCommand(brand, ['targets/web']);

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['web']);
    assert.deepStrictEqual(calls[0].argv.filter((arg) => arg !== '.'), ['test'], 'it is narrowed to nothing inside the target');
    assert.strictEqual(code, undefined);
  });

  test('a framework suite typed through the brand\'s node_modules, linked or a real folder, runs on that framework\'s target alone, and never under --scope=brand', async () => {
    for (const install of ['folder', 'link']) {
      const { brand } = stageBrand();
      if (install === 'link') {
        // As deep below the brand as node_modules/@omega.js/web, where the fake bin looks for it.
        const checkout = path.join(brand, 'checkout', 'packages', 'web');
        fs.mkdirSync(path.dirname(checkout), { recursive: true });
        fs.renameSync(path.join(brand, 'node_modules', '@omega.js', 'web'), checkout);
        fs.symlinkSync(checkout, path.join(brand, 'node_modules', '@omega.js', 'web'));
      }

      assert.strictEqual(await runTestCommand(brand, [SUITES.webFramework], { scope: 'brand' }), 1, install);
      assert.deepStrictEqual(readCalls(brand), [], `${install}: nothing ran`);

      assert.strictEqual(await runTestCommand(brand, [SUITES.webFramework]), undefined, install);
      assert.deepStrictEqual(readCalls(brand).map((c) => [c.name, c.argv]), [['web', ['test', '../../node_modules/@omega.js/web/test/pages/home.test.js']]], install);
    }
  });

  test('a path or glob that picks no test file ends the run on 1 before any target starts, named as typed with the right path when a target holds it', async () => {
    const misses = [
      [['nope.test.js'], {}, 'No test file matches "nope.test.js".'],
      [['targets/*/test/**/nope*.test.js'], {}, 'No test file matches "targets/*/test/**/nope*.test.js".'],
      [[SUITES.web, 'targets/web/test/build/tpyo.test.js'], {}, 'No test file matches "targets/web/test/build/tpyo.test.js".'],
      [['test/rules'], {}, 'No test file matches "test/rules". Did you mean "targets/backend/test/rules"?'],
      [['targets/backend/test/rules'], { target: 'web' }, 'No test file matches "targets/backend/test/rules".'],
      [['test/e2e/a.test.js'], { target: 'web' }, 'No test file matches "test/e2e/a.test.js".'],
    ];
    for (const [paths, flags, line] of misses) {
      const { brand } = stageBrand({ brandE2e: 'suite' });
      const code = await runTestCommand(brand, paths, flags);

      assert.strictEqual(code, 1, paths.join(' '));
      assert.deepStrictEqual(readCalls(brand), [], `${paths.join(' ')}: nothing ran`);
      const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8').split('\n').filter((each) => each.includes('No test file matches'));
      assert.deepStrictEqual(log.map((each) => each.slice(each.indexOf('No test file matches'))), [line]);
    }
  });

  test('a path that exists in a target that steps aside ends the run on 1 naming the target and why, never as a file nothing matches', async () => {
    const asides = [
      [{ backendScripts: {} }, SUITES.backend, {}, /backend\b.*no "test" script in targets\/backend\/package\.json/],
      [{}, SUITES.backend, { lane: 'stripe-live' }, /backend\b.*no "stripe-live" lane/],
      [{ custom: true }, SUITES.api, { lane: 'stripe-live' }, /api\b.*its own "test" script takes no lane/],
    ];
    for (const [brandOf, typed, flags, reason] of asides) {
      const { brand } = stageBrand(brandOf);
      const code = await runTestCommand(brand, [typed], flags);

      assert.strictEqual(code, 1, typed);
      assert.deepStrictEqual(readCalls(brand), [], `${typed}: nothing ran`);
      const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
      assert.ok(!log.includes('No test file matches'), log);
      const line = log.split('\n').find((each) => each.includes(`"${typed}"`));
      assert.match(line || log, reason);
    }

    // A custom target with no script, beside the one `stageBrand` gives a script
    const bare = customBrand({ api: { suites: { orders: 'orders case' } } });
    jetpack.write(path.join(bare, 'targets', 'api', 'package.json'), JSON.stringify({ name: 'api', private: true }));
    assert.strictEqual(await runTestCommand(bare, ['targets/api/test/orders.test.js']), 1);
    assert.match(fs.readFileSync(path.join(bare, 'logs', 'test.log'), 'utf8'), /"targets\/api\/test\/orders\.test\.js".*api\b.*no "test" script/);
  });

  test('end to end: a real web target runs the path and the glob typed at the brand root, and no other suite', { timeout: SPAWN_TIMEOUT * 6 }, async () => {
    const brand = writeLinkedTree({
      'config/omega.json5': "{ brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com', description: 'A fixture brand.' }, targets: { web: { type: 'web' } } }",
      'package.json': JSON.stringify({ name: 'fixture-brand', private: true, workspaces: ['targets/*'] }),
      'targets/web/package.json': JSON.stringify({ name: 'web', private: true, dependencies: { '@omega.js/web': '*' }, scripts: { test: 'omega test' } }),
      'targets/web/test/build/real.test.js': "const { test } = require('@omega.js/web/test');\ntest('the named suite ran', () => {});\n",
      'targets/web/test/pages/deep/home.rules.test.js': "const { test } = require('@omega.js/web/test');\ntest('the matched suite ran', () => {});\n",
      'targets/web/test/pages/home.test.js': "const { test } = require('@omega.js/web/test');\ntest('the other suite ran', () => {});\n",
    }, 'mgr-test-cmd-real-', { '@omega.js/web': WEB_PACKAGE });
    fs.mkdirSync(path.join(brand, 'targets', 'web', 'node_modules', '.bin'), { recursive: true });
    fs.symlinkSync(path.join(WEB_PACKAGE, 'bin', 'omega'), path.join(brand, 'targets', 'web', 'node_modules', '.bin', 'omega'));

    const code = await runTestCommand(brand, ['targets/web/test/build/real.test.js', 'targets/*/test/**/*.rules.test.js']);

    const targetLog = fs.readFileSync(path.join(brand, 'targets', 'web', 'logs', 'test.log'), 'utf8');
    for (const name of ['the named suite ran', 'the matched suite ran']) assert.ok(marked(targetLog, '✓', name), `${name}\n${targetLog}`);
    assert.deepStrictEqual(totals(targetLog), { passed: 2, failed: 0 }, targetLog);
    assert.strictEqual(code, undefined, targetLog);
  });

  test('a target that ran nothing a typed path picked says nothing matched, never that it holds no suites', async () => {
    const { brand } = stageBrand();
    for (const name of ['web', 'backend']) fs.writeFileSync(path.join(brand, `NOMATCH-${name}`), '');
    const code = await runTestCommand(brand, ['targets/web/test', 'targets/backend/test']);

    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.strictEqual(code, 1, log);
    assert.match(log, /⊘ web \(no typed path matched\)/);
    assert.match(log, /\[@omega\.js\/manager:test\] No typed path matched in any target\./);
    assert.doesNotMatch(log, /\(holds no suites\)|No target holds a test file/);
  });

  test('a target whose filter matched no case is a no-op when another target matched', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'NOMATCH-web'), '');
    const code = await runTestCommand(brand, [], { filter: 'refund' });

    assert.strictEqual(readCalls(brand).length, 2, 'both targets were still asked');
    assert.strictEqual(code, undefined, 'the backend ran a case, so the run is green');
  });

  test('a filter no target matched is named as a filter miss, never as a path that exists', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'NOMATCH-web'), '');
    fs.writeFileSync(path.join(brand, 'NOMATCH-backend'), '');
    const code = await runTestCommand(brand, ['targets/web/test', 'targets/backend/test'], { filter: 'no such case' });

    assert.strictEqual(code, 1, 'a filter that ran nothing is never a green');
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.match(log, /\[@omega\.js\/manager:test\] No case matches "no such case" in any target\./);
    assert.doesNotMatch(log, /no test file matches/i, 'no line blames a file');
    assert.match(log, /no case matches "no such case"/, 'each target line names the filter');
  });

  test('a filter miss beside a real failure still fails the run', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'NOMATCH-web'), '');
    fs.writeFileSync(path.join(brand, 'FAIL-backend'), '');
    const code = await runTestCommand(brand, [], { filter: 'refund' });

    assert.strictEqual(code, 1);
  });

  test('a target that holds no test file steps aside, named, and builds nothing: the run is green beside a green target', async () => {
    const { brand } = stageBrand();
    useRealRunner(brand, ['web', 'backend']);
    fs.rmSync(path.join(brand, SUITES.web));
    const code = await runTestCommand(brand, []);

    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.strictEqual(code, undefined, log);
    assert.match(log, /⊘ web \(holds no suites\)/);
    assert.deepStrictEqual(readCalls(brand).map((call) => call.name), ['backend-prepared'], 'only the target with a suite did its slow work');
  });

  test('a brand whose targets all hold no test file answers 1 and says so', async () => {
    const { brand } = stageBrand();
    useRealRunner(brand, ['web', 'backend']);
    for (const name of ['web', 'backend']) fs.rmSync(path.join(brand, SUITES[name]));
    const code = await runTestCommand(brand, []);

    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.strictEqual(code, 1, log);
    assert.match(log, /\[@omega\.js\/manager:test\] No target holds a test file\./);
    assert.deepStrictEqual(readCalls(brand), [], 'no target did its slow work');
  });

  test('outside any brand: errors with exit 1', async () => {
    const scratch = mkTmp('mgr-test-cmd-nobrand-');
    const code = await runTestCommand(scratch, []);
    assert.strictEqual(code, 1);
  });

  test('cli routes `test` through ALIASES to the command file', () => {
    const Main = require('../../src/cli.js');
    assert.ok(Object.prototype.hasOwnProperty.call(Main.config.aliases, 'test'));
    assert.ok(fs.existsSync(path.join(Main.config.commandsDir, 'test.js')));
  });

  test('custom-server backend: a bare run takes its own `test` script, forwarding nothing', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: { test: RECORDING_SCRIPT } });

    await runTestCommand(brand, []);

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name).sort(), ['backend-script', 'web'], 'the backend ran its script, the web target its own');
    const script = calls.find((c) => c.name === 'backend-script');
    assert.strictEqual(script.cwd, path.join(brand, 'targets', 'backend'));
    assert.deepStrictEqual(script.argv, [], 'a bare run forwards no scope ids and no flags');
  });

  test('custom-server backend: a mode flag never reaches its brand-owned test script', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: { test: RECORDING_SCRIPT } });

    await runTestCommand(brand, [], { extended: true });
    const script = readCalls(brand).find((c) => c.name === 'backend-script');
    assert.deepStrictEqual(script.argv, [], 'the brand\'s script hears no scope and no flags');
  });

  test('custom-server backend: --scope=framework runs the backend framework\'s own verb on its framework suites, its own script never', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: { test: RECORDING_SCRIPT } });
    const code = await runTestCommand(brand, [SUITES.backendFramework], { scope: 'framework', filter: 'auth' });

    const calls = readCalls(brand);
    const backend = calls.find((c) => c.name === 'backend');
    assert.ok(backend, `the backend framework's verb ran: ${JSON.stringify(calls)}`);
    assert.strictEqual(backend.cwd, path.join(brand, 'targets', 'backend'));
    assert.deepStrictEqual(backend.argv, ['test', '--scope=framework', '--filter=auth', '../../node_modules/@omega.js/backend/test/routes/auth.test.js']);
    assert.strictEqual(calls.some((c) => c.name === 'backend-script'), false, 'its brand-owned script never ran');
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.ok(!log.split('\n').some((line) => line.includes('backend') && line.includes('no framework suites')), log);
    assert.strictEqual(code, undefined);
  });

  test('custom-server backend: --scope=all runs its own script with its own path and the filter, then the framework\'s verb with the framework\'s', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: { test: RECORDING_SCRIPT } });
    await runTestCommand(brand, [SUITES.backend, SUITES.backendFramework], { target: 'backend', scope: 'all', filter: 'auth' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['backend-script', 'backend'], 'its own script, then the framework verb');
    assert.deepStrictEqual(calls[0].argv.filter((arg) => arg.includes('/')), ['test/rules/orders.test.js'], calls[0].argv.join(' '));
    assert.match(calls[0].argv.join(' '), /--filter[= ]auth/);
    assert.deepStrictEqual(calls[1].argv, ['test', '--scope=framework', '--filter=auth', '../../node_modules/@omega.js/backend/test/routes/auth.test.js']);
  });

  test('custom-server backend with no `test` script: skipped loudly on a bare run, never failed', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: {} });

    const code = await runTestCommand(brand, []);

    assert.deepStrictEqual(readCalls(brand).map((c) => c.name), ['web'], 'only the web target ran');
    assert.strictEqual(code, undefined, 'an absent script is a brand that has not wired it, not a failure');
  });

  // ─── The --target picker ──────────────────────────────────────────────
  test('--target narrows a bare run to the named targets', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, [], { target: 'web' });
    assert.deepStrictEqual(readCalls(brand).map((c) => c.name), ['web']);
  });

  test('--target=web,backend runs only those two targets of three', async () => {
    const { brand } = stageBrand({ extension: true });
    const code = await runTestCommand(brand, [], { target: 'web,backend' });

    assert.deepStrictEqual(readCalls(brand).map((c) => c.name).sort(), ['backend', 'web'], 'the extension target never ran');
    assert.strictEqual(code, undefined);
  });

  test('--target composes with --scope and a path, and a target named twice runs once', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['targets/web/test/build'], { target: 'web,web', scope: 'all' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['web'], 'a target named twice still runs once');
    assert.ok(calls[0].argv.includes('--scope=all'), calls[0].argv.join(' '));
    assert.ok(calls[0].argv.includes('test/build'), calls[0].argv.join(' '));
  });

  // ─── A custom target: its own npm test is its brand scope ───────────────────
  test('a custom target\'s brand scope runs its own npm test with the path, spelled from its own folder, and the filter passed on', async () => {
    const { brand } = stageBrand({ custom: true });
    await runTestCommand(brand, ['targets/api/test/orders'], { filter: 'refund' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['api-script'], 'only the custom target ran');
    assert.strictEqual(calls[0].cwd, path.join(brand, 'targets', 'api'));
    assert.ok(calls[0].argv.includes('test/orders'), `the path reached the script: ${calls[0].argv.join(' ')}`);
    assert.match(calls[0].argv.join(' '), /--filter[= ]refund/, 'the filter reached the script');
  });

  test("a custom target's own test script starts with the brand's keys, read for testing", async () => {
    const brand = customBrand({ api: { script: `node -e "require('fs').writeFileSync('probe.txt', String(process.env.TEST_FOLD_PROBE))"`, suites: {} } });
    jetpack.write(path.join(brand, '.env'), 'TEST_FOLD_PROBE="base-made-up"\n');
    jetpack.write(path.join(brand, '.env.testing'), 'TEST_FOLD_PROBE="testing-made-up"\n');

    await runTestCommand(brand, [], { env: ownEnv([...CI_FLAGS, 'TEST_FOLD_PROBE']) });

    assert.strictEqual(jetpack.read(path.join(brand, 'targets', 'api', 'probe.txt')), 'testing-made-up');
  });

  test('a custom target\'s framework scope says it has no framework suites and runs nothing', async () => {
    const { brand } = stageBrand({ custom: true });
    await runTestCommand(brand, [], { target: 'api', scope: 'framework' });

    assert.deepStrictEqual(readCalls(brand), [], 'the custom target\'s script never ran');
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.ok(log.split('\n').some((line) => line.includes('api') && line.includes('no framework suites')), log);
  });

  test('of two custom targets on the kit\'s runner, a filter only one matches runs that one, the other steps aside, and the run is green', async () => {
    const brand = customBrand({ red: { suites: { red: 'red case' } }, blue: { suites: { blue: 'blue case' } } });
    const code = await runTestCommand(brand, [], { filter: 'red case' });

    assert.deepStrictEqual(ranCases(brand), ['red case']);
    assert.strictEqual(code, undefined);
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.ok(log.split('\n').some((line) => line.trim().startsWith('⊘ blue')), log);
  });

  test('a filter no custom target matches runs no case and fails the run', async () => {
    const brand = customBrand({ red: { suites: { red: 'red case' } }, blue: { suites: { blue: 'blue case' } } });
    const code = await runTestCommand(brand, [], { filter: 'no such case' });

    assert.deepStrictEqual(ranCases(brand), []);
    assert.strictEqual(code, 1);
  });

  test('a custom script whose first run fails and whose last matches nothing stays red beside a target that matched', { skip: process.platform === 'win32' && 'cmd has no ;' }, async () => {
    // npm appends the filter to the script's last run alone.
    const brand = customBrand({
      red: { suites: { red: 'red case' } },
      two: { script: `${KIT_TEST} test/first.test.js; ${KIT_TEST} test/last.test.js`, suites: { first: 'first FAILS', last: 'last case' } },
    });
    const code = await runTestCommand(brand, [], { filter: 'red case' });

    assert.deepStrictEqual(ranCases(brand).sort(), ['first FAILS', 'red case']);
    assert.strictEqual(code, 1);
  });

  test('a custom script that ends on 0 after a red first run fails the run, its row counting the failure, bare or under a filter only its last run matches; a green pair is green', { skip: process.platform === 'win32' && 'cmd has no ;' }, async () => {
    const pair = (first) => customBrand({
      beta: { script: `${KIT_TEST} test/a.test.js ; ${KIT_TEST} test/b.test.js`, suites: { a: first, b: 'b case' } },
    });
    for (const flags of [{}, { filter: 'b case' }]) {
      const red = pair('a FAILS');
      assert.strictEqual(await runTestCommand(red, [], flags), 1, JSON.stringify(flags));
      assert.deepStrictEqual(ranCases(red), ['a FAILS', 'b case'], JSON.stringify(flags));
      assert.strictEqual(summaryRow(red, 'beta'), '✗ beta (exit code 0, 1 failed)', JSON.stringify(flags));

      const green = pair('a case');
      assert.strictEqual(await runTestCommand(green, [], flags), undefined, JSON.stringify(flags));
      assert.strictEqual(summaryRow(green, 'beta'), '✓ beta', JSON.stringify(flags));
    }
  });

  test('under an outer run\'s no-match and summary files, a custom target\'s miss and its counts still reach them', async () => {
    const brand = customBrand({ red: { suites: { red: 'red case' } }, blue: { suites: { blue: 'blue case' } } });
    const outer = mkTmp('mgr-test-cmd-outer-');
    const files = { [NO_MATCH_ENV]: path.join(outer, 'no-match'), [SUMMARY_ENV]: path.join(outer, 'summary') };
    await runTestCommand(brand, [], { filter: 'red case', env: { ...ownEnv(CI_FLAGS), ...files } });

    assert.strictEqual(fs.readFileSync(files[NO_MATCH_ENV], 'utf8'), '"red case"\n');
    const counts = fs.readFileSync(files[SUMMARY_ENV], 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepStrictEqual(counts.sort((a, b) => a.passed - b.passed), [{ passed: 0, failed: 0 }, { passed: 1, failed: 0 }]);
  });

  for (const [signal, code] of [['SIGTERM', 143], ['SIGHUP', 129], ['SIGINT', 130]]) {
    test(`a ${signal} to the brand root alone ends the target running and all it started, starts no other, and answers ${code}`, { skip: process.platform === 'win32' && 'no process groups on Windows', timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
      const { brand, root, held } = await holdingRoot(t, 'holds HOLDS');
      process.kill(root.pid, signal);
      const { status } = await root.done;

      assert.strictEqual(status, code, root.output());
      await t.waitFor(() => assert.deepStrictEqual(held.filter(alive), [], 'the suite and the child it detached ended'), { timeout: SPAWN_TIMEOUT });
      assert.deepStrictEqual(ranCases(brand), ['holds HOLDS'], root.output());
    });
  }

  test('the brand root ended by force leaves nothing of the target running', { skip: process.platform === 'win32' && 'no process groups on Windows', timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    const { root, held } = await holdingRoot(t, 'holds HOLDS');
    process.kill(root.pid, 'SIGKILL');
    await root.done;

    await t.waitFor(() => assert.deepStrictEqual(held.filter(alive), [], 'the suite and the child it detached ended'), { timeout: SPAWN_TIMEOUT });
  });

  test('exactly one more stop to the brand root, over a suite that shrugs off signals, ends the run while the first\'s teardown still waits, and the suite with it', { skip: process.platform === 'win32' && 'no process groups on Windows', timeout: SPAWN_TIMEOUT * 4 }, async (t) => {
    // Run by node alone, outside git, the kit's runner is not there to end the suite.
    const { brand, root, held } = await holdingRoot(t, 'HOLDS and SHRUGS', { script: 'node test/holds.test.js', git: false });
    process.kill(root.pid, 'SIGTERM');
    const { status, timedOut } = await askUntilEnded(t, root, () => assert.ok(fs.existsSync(path.join(brand, 'shrugged')), root.output()));

    // 130 is the second ask's: the first one's own ending answers 143
    assert.deepStrictEqual({ status, timedOut }, { status: 130, timedOut: false }, root.output());
    await t.waitFor(() => assert.deepStrictEqual(held.filter(alive), [], 'the suite and the child it detached ended'), { timeout: 10000 });
    assert.deepStrictEqual(ranCases(brand), ['HOLDS and SHRUGS'], root.output());
  });

  test('a custom script that exits 3 with no filter typed fails the run, its line saying so, beside a green target', async () => {
    const brand = customBrand({ red: { suites: { red: 'red case' } }, three: { script: 'node -e "process.exit(3)"', suites: {} } });
    const code = await runTestCommand(brand, []);

    assert.strictEqual(code, 1);
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8').split('\n').map((line) => line.trim());
    assert.ok(log.some((line) => line.startsWith('✗ three') && line.includes('exit code 3')), log.join('\n'));
    assert.ok(log.includes('✓ red'), log.join('\n'));
  });

  // A picker that is not --target= takes the same refusal every other brand-root verb
  // gives: never ignored, never aliased onto --target=
  test('--only and --except are REFUSED, naming --target=; nothing ran', async () => {
    const { brand } = stageBrand();

    await assert.rejects((() => runTestCommand(brand, [], { only: 'web' }))(), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone (no stack)');
        assert.match(error.message, /--only is retired: pick targets with --target=/);
        return true;
      });
    await assert.rejects((() => runTestCommand(brand, [], { except: 'backend' }))(), { message: /--except is retired/ });

    assert.deepStrictEqual(readCalls(brand), []);
  });

  test('a --target with no names is REFUSED like an empty --filter: never test-everything, nothing ran', async () => {
    for (const target of ['', true]) {
      const { brand } = stageBrand({ brandE2e: 'suite' });
      await assert.rejects(runTestCommand(brand, [], { target }), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone (no stack)');
        assert.match(error.message, /--target with no names/);
        return true;
      });
      assert.deepStrictEqual(readCalls(brand), [], `${JSON.stringify(target)} reached no target`);
    }
  });

  test('an unknown --target token STOPS the run: never a matched subset, never test-everything', async () => {
    const { brand } = stageBrand();

    await assert.rejects((() => runTestCommand(brand, [], { target: 'mobile' }))(), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone (no stack)');
        assert.match(error.message, /Unknown --target token "mobile"/);
        assert.match(error.message, /this brand's targets are backend, web/, 'the error names what the brand actually has');
        return true;
      });

    // A typo beside a real target never tests the matched half: a green exit
    // must never stand for a target that was silently dropped
    await assert.rejects((() => runTestCommand(brand, [], { target: 'web,mobile' }))(), { message: /Unknown --target token "mobile"/ });

    assert.deepStrictEqual(readCalls(brand), []);
  });

  // ─── Mode flags fan out ───────────────────────────────────────────────
  test('--extended reaches every target', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, [], { extended: true });

    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 2);
    for (const call of calls) {
      assert.deepStrictEqual(call.argv, ['test', '--extended']);
    }
  });

  test('--extended rides ahead of the forwarded paths', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['targets/backend/test/rules'], { extended: true });

    assert.deepStrictEqual(readCalls(brand).map((c) => [c.name, c.argv]), [['backend', ['test', '--extended', 'test/rules']]]);
  });

  test('--lane reaches only the frameworks that DECLARE it; the rest are a clean skip', async () => {
    const { brand } = stageBrand({ lanes: { '@omega.js/backend': ['stripe-live'] } });
    const code = await runTestCommand(brand, [], { lane: 'stripe-live' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['backend']);
    assert.deepStrictEqual(calls[0].argv, ['test', '--lane=stripe-live']);
    assert.strictEqual(code, undefined, 'a target with no such lane is not a failure');
  });

  test('every test flag the root does not own reaches the target after --: --filter, --pool, the backend\'s --key', async () => {
    const { BOOLEAN_FLAGS } = require('../../src/cli-run.js');
    const { brand } = stageBrand({ extension: true });
    const { _: positionals, ...flags } = require('@omega.js/devkit/argv').parseArgv(['test', '--filter=x', '--pool=2', '--key=X'], { booleans: BOOLEAN_FLAGS });
    const code = await runTestCommand(brand, positionals.slice(1), flags);

    const extension = readCalls(brand).find((call) => call.name === 'extension');
    assert.ok(extension, 'the extension target ran');
    assert.strictEqual(extension.argv[0], 'test');
    assert.deepStrictEqual([...extension.argv.slice(1)].sort(), ['--filter=x', '--key=X', '--pool=2']);
    assert.strictEqual(code, undefined);
  });

  test('a --lane no framework declares runs nothing and still exits clean', async () => {
    const { brand } = stageBrand({ lanes: { '@omega.js/backend': ['stripe-live'] } });
    const code = await runTestCommand(brand, [], { lane: 'nonexistent' });

    assert.deepStrictEqual(readCalls(brand), []);
    assert.strictEqual(code, undefined);
  });

  test('a --lane run reaches a custom-server backend only when its framework declares the lane', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: { test: RECORDING_SCRIPT } });
    await runTestCommand(brand, [], { lane: 'stripe-live' });

    assert.deepStrictEqual(readCalls(brand), [], 'the backend framework declares no stripe-live lane here');
  });

  // ─── The brand's own e2e lane: suite files in test/e2e/ ───────────────────────
  test('a bare run runs the test/e2e/ suites on the kit\'s runner before every target, its totals in the log', async () => {
    const { brand } = stageBrand({ brandE2e: 'suite' });
    const code = await runTestCommand(brand, []);

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['brand-e2e', 'backend', 'web'], 'before every target');
    assert.notStrictEqual(calls[0].pid, process.pid, 'in a suite process of its own, never the walk\'s');
    assert.strictEqual(calls[0].cwd, brand, 'the runner starts at the brand root');
    assert.strictEqual(code, undefined);

    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.match(log, /2 passed, 0 failed \(.*1 suite\)/, 'the kit\'s totals line reaches the walk\'s own tee');
  });

  test('the test/e2e/ suites run one at a time: each boots a whole stack', async () => {
    const { brand } = stageBrand({ brandE2e: 'two' });
    const code = await runTestCommand(brand, []);

    const suites = readCalls(brand).filter((c) => c.name.startsWith('brand-e2e-')).sort((a, b) => a.started - b.started);
    assert.deepStrictEqual(suites.map((c) => c.name), ['brand-e2e-a', 'brand-e2e-b'], 'both suites ran');
    assert.ok(suites[0].ended <= suites[1].started, `the second suite started only after the first ended: ${JSON.stringify(suites)}`);
    assert.strictEqual(code, undefined);
  });

  test('a path into test/e2e/ runs that one suite of the brand\'s own, and no target', async () => {
    const { brand } = stageBrand({ brandE2e: 'two' });
    const code = await runTestCommand(brand, ['test/e2e/b.test.js']);

    assert.deepStrictEqual(readCalls(brand).map((c) => c.name), ['brand-e2e-b']);
    assert.strictEqual(code, undefined);
  });

  test('a suite of the brand\'s own outside test/e2e/ is no path the root runs: the no-match line names no other, and nothing ran', async () => {
    const { brand } = stageBrand({ brandE2e: 'suite' });
    jetpack.write(path.join(brand, 'test', 'unit', 'u.test.js'), SUITE_SOURCE);
    for (const typed of ['test/unit/u.test.js', 'unit/u.test.js']) {
      const code = await runTestCommand(brand, [typed]);

      assert.strictEqual(code, 1, typed);
      assert.deepStrictEqual(readCalls(brand), [], typed);
      const lines = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8').split('\n').filter((each) => each.includes('No test file matches'));
      assert.deepStrictEqual(lines.map((each) => each.slice(each.indexOf('No test file matches'))), [`No test file matches "${typed}".`]);
    }
  });

  test('a bare file name of the brand\'s lane is answered with its path, and that path typed runs it', async () => {
    const { brand } = stageBrand({ brandE2e: 'suite' });
    assert.strictEqual(await runTestCommand(brand, ['a.test.js']), 1);
    assert.deepStrictEqual(readCalls(brand), []);

    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    const [, hint] = log.match(/Did you mean "([^"]+)"\?/) || [];
    assert.strictEqual(hint, 'test/e2e/a.test.js', log);
    assert.strictEqual(await runTestCommand(brand, [hint]), undefined);
    assert.deepStrictEqual(readCalls(brand).map((call) => call.name), ['brand-e2e']);
  });

  test('the walk\'s summary carries a test/e2e row beside the targets', async () => {
    const green = stageBrand({ brandE2e: 'suite' }).brand;
    await runTestCommand(green, []);
    assert.match(summaryRow(green, 'test/e2e'), /^✓ /, 'a green suite');

    const red = stageBrand({ brandE2e: 'failing' }).brand;
    await runTestCommand(red, []);
    assert.match(summaryRow(red, 'test/e2e'), /^✗ /, 'a failing suite');
  });

  test('a failing case in the test/e2e/ suite fails the whole run', async () => {
    const { brand } = stageBrand({ brandE2e: 'failing' });
    const code = await runTestCommand(brand, []);

    assert.deepStrictEqual(readCalls(brand).map((c) => c.name), ['brand-e2e', 'backend', 'web'], 'the targets still ran after it');
    assert.strictEqual(code, 1);
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.match(log, /1 passed, 1 failed/);
  });

  test('a --scope=framework run never runs the test/e2e/ suite, though every target runs its framework suites', async () => {
    const { brand } = stageBrand({ brandE2e: 'suite' });
    await runTestCommand(brand, [], { scope: 'framework' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name).sort(), ['backend', 'web'], 'every target ran');
    assert.strictEqual(calls.some((c) => c.name === 'brand-e2e'), false, 'the brand\'s own e2e suite never ran');
  });

  test('a picked or laned run never runs the test/e2e/ suite', async () => {
    const picked = stageBrand({ brandE2e: 'suite' }).brand;
    await runTestCommand(picked, [], { target: 'web' });
    assert.strictEqual(readCalls(picked).some((c) => c.name === 'brand-e2e'), false);

    const laned = stageBrand({ brandE2e: 'suite', lanes: { '@omega.js/backend': ['stripe-live'] } }).brand;
    await runTestCommand(laned, [], { lane: 'stripe-live' });
    assert.strictEqual(readCalls(laned).some((c) => c.name === 'brand-e2e'), false);
  });

  test('a test/e2e/ directory with no suite file runs empty and green', async () => {
    const { brand } = stageBrand({ brandE2e: 'dir-only' });
    const code = await runTestCommand(brand, []);

    assert.deepStrictEqual(readCalls(brand).map((c) => c.name).sort(), ['backend', 'web']);
    assert.strictEqual(code, undefined);
  });

  test('a run.js left in test/e2e/ is ignored, never run', async () => {
    const { brand } = stageBrand({ brandE2e: 'run-js' });
    const code = await runTestCommand(brand, []);

    assert.deepStrictEqual(readCalls(brand).map((c) => c.name).sort(), ['backend', 'web'], 'no brand-e2e call: run.js never ran');
    assert.strictEqual(code, undefined);
  });

  test('a brand with no test/e2e/ at all runs its targets and nothing else', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, []);

    assert.strictEqual(readCalls(brand).length, 2);
  });

  // ─── The real CLI parse, not just the options object ──────────────────
  test('`omega test --extended <path>` parses as a value-less flag and still carries the path', async () => {
    const { BOOLEAN_FLAGS } = require('../../src/cli-run.js');

    // The parse the bin really performs. Undeclared, the next token is read as
    // the flag's VALUE and the path is gone, which runs every target BARE while
    // looking like it had been asked for one path.
    const argv = require('@omega.js/devkit/argv').parseArgv(['test', '--extended', 'targets/web/test/build'], {
      booleans: BOOLEAN_FLAGS,
    });

    assert.strictEqual(argv.extended, true);
    assert.deepStrictEqual(argv._, ['test', 'targets/web/test/build'], 'the path stayed a positional');

    // …and that argv drives the fan-out for real
    const { brand } = stageBrand();
    const cwd0 = process.cwd();
    const restoreTee = require('@omega.js/devkit/attach-log-file').mark();
    process.chdir(brand);
    try {
      assert.strictEqual(await testCommand(argv), undefined, 'the target ran green');
    } finally {
      restoreTee();
      process.chdir(cwd0);
    }

    assert.deepStrictEqual(readCalls(brand).map((c) => [c.name, c.argv]), [['web', ['test', '--extended', 'test/build']]]);
  });

  test('the value-taking flags stay value-taking through the same parse', () => {
    const { BOOLEAN_FLAGS } = require('../../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');
    const parse = (args) => parseArgv(args, { booleans: BOOLEAN_FLAGS });

    const argv = parse(['test', '--target=web,backend', '--lane=stripe-live', '--scope', 'framework', 'targets/web/test/build']);
    assert.strictEqual(argv.target, 'web,backend');
    assert.strictEqual(argv.lane, 'stripe-live');
    assert.strictEqual(argv.scope, 'framework');
    assert.deepStrictEqual(argv._, ['test', 'targets/web/test/build'], 'the scope took its value, and the path stayed a positional');
    assert.strictEqual(BOOLEAN_FLAGS.includes('target'), false, 'a picker with a value must never be boolean');
    assert.strictEqual(BOOLEAN_FLAGS.includes('lane'), false);

    // And in the SPACE-separated spelling the docs teach for the manage walk
    // (`omega manage --service publishing`), which nothing declares.
    const spaced = parse(['manage', '--service', 'publishing']);
    assert.strictEqual(spaced.service, 'publishing');
    assert.deepStrictEqual(spaced._, ['manage'], 'the value is the flag\'s, never a positional');

    // A flag the manager never heard of rides through to the target with its
    // value intact, which is what a fan-out forwards.
    const forwarded = parse(['deploy', '--only', 'hosting', '--dry-run']);
    assert.strictEqual(forwarded.only, 'hosting');
    assert.strictEqual(forwarded.dryRun, true);
    assert.deepStrictEqual(forwarded._, ['deploy']);
  });

  test('a flag a target reads as value-less reads the same at the brand root: `omega deploy --direct x` keeps x a word', () => {
    const { BOOLEAN_FLAGS } = require('../../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');

    for (const flag of ['direct', 'secrets', 'https']) {
      const argv = parseArgv(['deploy', `--${flag}`, 'x'], { booleans: BOOLEAN_FLAGS });
      assert.strictEqual(argv[flag], true, `--${flag}`);
      assert.deepStrictEqual(argv._, ['deploy', 'x'], `--${flag}`);
    }
  });

  test('a value-LESS manage flag never eats the token after it, and the value-taking one keeps its value', () => {
    const { BOOLEAN_FLAGS } = require('../../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');
    const parse = (args) => parseArgv(args, { booleans: BOOLEAN_FLAGS });

    for (const flag of ['verbose', 'strict', 'dry-run', 'major', 'force-fresh']) {
      const argv = parse(['manage', `--${flag}`, 'payment']);
      assert.strictEqual(argv[flag], true, `--${flag}`);
      assert.deepStrictEqual(argv._, ['manage', 'payment'], `--${flag}`);
    }
    assert.deepStrictEqual(parse(['--force', 'manage'])._, ['manage'], 'nor the command typed after it');

    // --reset-assets is value-TAKING (bare = both kinds, `logos`/`templates`
    // names one), so declaring it boolean would drop the kind.
    assert.strictEqual(BOOLEAN_FLAGS.includes('reset-assets'), false);
    assert.strictEqual(parse(['manage', '--reset-assets', 'logos']).resetAssets, 'logos');
    assert.strictEqual(parse(['manage', '--reset-assets']).resetAssets, true, 'and the bare form still means both');
  });
});
