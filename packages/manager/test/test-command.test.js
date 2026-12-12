/**
 * Brand-root `omega test` fan-out (C5 brand layer): real execution over a
 * staged fixture brand: fake framework packages whose `omega` bins record
 * every invocation (cwd + argv) to a log, so routing, forwarding, and exit
 * aggregation are asserted from what actually got spawned.
 */
const { describe, test, mkTmp, writeLinkedTree, marked, SPAWN_DEADLINE } = require('@omega.js/devkit/test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const jetpack = require('fs-jetpack');
const { withoutCI } = require('@omega.js/devkit/test/without-ci');
const { FANOUT_ENV, UNMATCHED_ENV } = require('@omega.js/devkit/test/scope');

// The end-to-end case's brand loads its config and runs a real web build: keep its brand off the real ~/.omega.
require('@omega.js/devkit/test/temp-home');

// The real web framework in this monorepo, linked into that brand as an install puts it.
const WEB_PACKAGE = path.resolve(__dirname, '..', '..', 'web');

const testCommand = require('../src/commands/test.js');

// ─── Fixture staging ─────────────────────────────────────────────────────────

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
  unmatched: process.env[${JSON.stringify(UNMATCHED_ENV)}] || null,
}) + '\\n');
// A target that ran some forwarded paths names the ones it does not carry in the file the walk handed it.
const unmatched = path.join(brandRoot, 'UNMATCHED-' + ${JSON.stringify(name)});
if (fs.existsSync(unmatched)) fs.appendFileSync(process.env[${JSON.stringify(UNMATCHED_ENV)}], fs.readFileSync(unmatched));
if (fs.existsSync(path.join(brandRoot, 'FAIL-' + ${JSON.stringify(name)}))) process.exit(1);
// A target CLI whose scope named a path it does not carry answers with the
// distinct no-match code under the fan-out signal (#814).
if (fs.existsSync(path.join(brandRoot, 'NOMATCH-' + ${JSON.stringify(name)}))) process.exit(3);
`;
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
 * packages hoisted to the brand root; `extension` adds an extension target the same way,
 * and `custom` a custom target `api` whose `test` script records its run as `api-script`.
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
  }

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
    return await withoutCI(() => testCommand({ _: ['test', ...targets], ...flags }));
  } finally {
    // The verb tees to <brandRoot>/logs/<verb>.log: release the writers
    // so the next case starts from an unpatched stdout.
    restoreTee();
    process.chdir(cwd0);
  }
}

// ─── A backend in custom-server mode (#584) ──────────────────────────────────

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

  test('a gone runner flag or an unknown --scope is REFUSED at the root by name; nothing ran', async () => {
    const refused = [
      [{ layer: 'background' }, ['--layer', '--target', '--scope', '--filter']],
      [{ reporter: 'json' }, ['--reporter', '--target', '--scope', '--filter']],
      [{ scope: 'other' }, ['--scope', 'brand', 'framework', 'all']],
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

  test('#814: the fan-out signal rides every forwarded run', async () => {
    // The signal is what lets a target tell "this brand root asked every target"
    // from "a human asked me": a miss is a no-op there and a failure here.
    const { brand } = stageBrand();
    await runTestCommand(brand, ['checkout']);

    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 2);
    for (const call of calls) {
      assert.strictEqual(call.fanout, '1', call.name);
    }
    assert.ok(calls.every((call) => typeof call.unmatched === 'string'), 'each target run is handed a file for the paths it does not carry');
    assert.notStrictEqual(calls[0].unmatched, calls[1].unmatched, 'a file of its own');
    assert.strictEqual(process.env[FANOUT_ENV], undefined, 'the signal does not outlive the run');
    assert.strictEqual(process.env[UNMATCHED_ENV], undefined, 'nor does the file');
  });

  test('a forwarded path that matched in no target fails the run by name, though another path ran', async () => {
    // The web target ran `checkout` and names `tpyo`; the backend carried neither.
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'UNMATCHED-web'), '"tpyo"\n');
    fs.writeFileSync(path.join(brand, 'UNMATCHED-backend'), '"checkout"\n"tpyo"\n');
    fs.writeFileSync(path.join(brand, 'NOMATCH-backend'), '');
    const code = await runTestCommand(brand, ['checkout', 'tpyo']);

    assert.strictEqual(code, 1, 'a typo beside a real path is still a typo');
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.match(log, /\[@omega\.js\/manager:test\] No test file matches "tpyo"\./);
    assert.doesNotMatch(log, /No test file matches "checkout/, 'the path the web target ran is not named');
  });

  test('a path one target names as not carried is no miss when another target ran it', async () => {
    // The backend answered 0, so it carried every path it was handed.
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'UNMATCHED-web'), '"routes/x"\n');
    const code = await runTestCommand(brand, ['checkout', 'routes/x']);

    assert.strictEqual(code, undefined);
  });

  test('end to end: a real web target runs the real path, and the brand run names the typo beside it', { timeout: SPAWN_DEADLINE * 6 }, async () => {
    const brand = writeLinkedTree({
      'config/omega.json5': "{ brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com', description: 'A fixture brand.' }, targets: { web: { type: 'web' } } }",
      'package.json': JSON.stringify({ name: 'fixture-brand', private: true, workspaces: ['targets/*'] }),
      'targets/web/package.json': JSON.stringify({ name: 'web', private: true, dependencies: { '@omega.js/web': '*' }, scripts: { test: 'omega test' } }),
      'targets/web/test/build/real.test.js': "const { test } = require('@omega.js/web/test');\ntest('the real suite ran', () => {});\n",
    }, 'mgr-test-cmd-real-', { '@omega.js/web': WEB_PACKAGE });
    fs.mkdirSync(path.join(brand, 'targets', 'web', 'node_modules', '.bin'), { recursive: true });
    fs.symlinkSync(path.join(WEB_PACKAGE, 'bin', 'omega'), path.join(brand, 'targets', 'web', 'node_modules', '.bin', 'omega'));

    const code = await runTestCommand(brand, ['build/real.test.js', 'build/tpyo.test.js']);

    assert.strictEqual(code, 1, 'a typo beside a real path fails the brand run');
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.match(log, /\[@omega\.js\/manager:test\] No test file matches "build\/tpyo\.test\.js"\./);
    assert.doesNotMatch(log, /manager:test\] No test file matches "build\/real/, 'the real path is not named');
    const targetLog = fs.readFileSync(path.join(brand, 'targets', 'web', 'logs', 'test.log'), 'utf8');
    assert.ok(marked(targetLog, '✓', 'the real suite ran'), targetLog);
  });

  test('#814: a target that answers no-match is a no-op when another target matched', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'NOMATCH-web'), '');
    const code = await runTestCommand(brand, ['checkout']);

    assert.strictEqual(readCalls(brand).length, 2, 'both targets were still asked');
    assert.strictEqual(code, undefined, 'the backend carried the path, so the run is green');
  });

  test('#814: when EVERY target misses, the brand run fails and names the target', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'NOMATCH-web'), '');
    fs.writeFileSync(path.join(brand, 'NOMATCH-backend'), '');
    const code = await runTestCommand(brand, ['checkout']);

    assert.strictEqual(code, 1, 'a path no target carries is a typo, not a quiet green');

    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.match(log, /\[@omega\.js\/manager:test\] No test file matches "checkout"\./);
  });

  test('a filter no target matched is named as a filter miss, never as a path that exists', async () => {
    // Both targets carried `checkout` (no unmatched file) and answered the no-match code for the filter.
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'NOMATCH-web'), '');
    fs.writeFileSync(path.join(brand, 'NOMATCH-backend'), '');
    const code = await runTestCommand(brand, ['checkout'], { filter: 'no such case' });

    assert.strictEqual(code, 1, 'a filter that ran nothing is never a green');
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.match(log, /\[@omega\.js\/manager:test\] No case matches "no such case" in any target\./);
    assert.doesNotMatch(log, /No test file matches "checkout/, 'the path both targets carry is not named');
    assert.doesNotMatch(log, /no test file matches/, 'no target line blames a file');
    assert.match(log, /no case matches "no such case"/, 'each target line names the filter');
  });

  test('#814: a miss beside a real failure still fails the run', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'NOMATCH-web'), '');
    fs.writeFileSync(path.join(brand, 'FAIL-backend'), '');
    const code = await runTestCommand(brand, ['checkout']);

    assert.strictEqual(code, 1);
  });

  test('outside any brand: errors with exit 1', async () => {
    const scratch = mkTmp('mgr-test-cmd-nobrand-');
    const code = await runTestCommand(scratch, []);
    assert.strictEqual(code, 1);
  });

  test('cli routes `test` through ALIASES to the command file', () => {
    const Main = require('../src/cli.js');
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
    const code = await runTestCommand(brand, ['routes'], { scope: 'framework', filter: 'auth' });

    const calls = readCalls(brand);
    const backend = calls.find((c) => c.name === 'backend');
    assert.ok(backend, `the backend framework's verb ran: ${JSON.stringify(calls)}`);
    assert.strictEqual(backend.cwd, path.join(brand, 'targets', 'backend'));
    assert.deepStrictEqual(backend.argv, ['test', '--scope=framework', '--filter=auth', 'routes']);
    assert.strictEqual(calls.some((c) => c.name === 'backend-script'), false, 'its brand-owned script never ran');
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.ok(!log.split('\n').some((line) => line.includes('backend') && line.includes('no framework suites')), log);
    assert.strictEqual(code, undefined);
  });

  test('custom-server backend: --scope=all runs its own script with the paths and the filter, then the framework\'s verb', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: { test: RECORDING_SCRIPT } });
    await runTestCommand(brand, ['routes'], { target: 'backend', scope: 'all', filter: 'auth' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['backend-script', 'backend'], 'its own script, then the framework verb');
    assert.ok(calls[0].argv.includes('routes'), calls[0].argv.join(' '));
    assert.match(calls[0].argv.join(' '), /--filter[= ]auth/);
    assert.deepStrictEqual(calls[1].argv, ['test', '--scope=framework', '--filter=auth', 'routes']);
  });

  test('custom-server backend with no `test` script: skipped loudly on a bare run, never failed', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: {} });

    const code = await runTestCommand(brand, []);

    assert.deepStrictEqual(readCalls(brand).map((c) => c.name), ['web'], 'only the web target ran');
    assert.strictEqual(code, undefined, 'an absent script is a brand that has not wired it, not a failure');
  });

  // ─── The --target picker (#775) ──────────────────────────────────────────────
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
    await runTestCommand(brand, ['auth'], { target: 'web,web', scope: 'all' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['web'], 'a target named twice still runs once');
    assert.ok(calls[0].argv.includes('--scope=all'), calls[0].argv.join(' '));
    assert.ok(calls[0].argv.includes('auth'), calls[0].argv.join(' '));
  });

  // ─── A custom target: its own npm test is its brand scope ───────────────────
  test('a custom target\'s brand scope runs its own npm test with the paths and the filter passed on', async () => {
    const { brand } = stageBrand({ custom: true });
    await runTestCommand(brand, ['test/orders'], { target: 'api', filter: 'refund' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['api-script'], 'only the custom target ran');
    assert.strictEqual(calls[0].cwd, path.join(brand, 'targets', 'api'));
    assert.ok(calls[0].argv.includes('test/orders'), `the path reached the script: ${calls[0].argv.join(' ')}`);
    assert.match(calls[0].argv.join(' '), /--filter[= ]refund/, 'the filter reached the script');
  });

  test('a custom target\'s framework scope says it has no framework suites and runs nothing', async () => {
    const { brand } = stageBrand({ custom: true });
    await runTestCommand(brand, [], { target: 'api', scope: 'framework' });

    assert.deepStrictEqual(readCalls(brand), [], 'the custom target\'s script never ran');
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.ok(log.split('\n').some((line) => line.includes('api') && line.includes('no framework suites')), log);
  });

  // The retired pickers take the same refusal every other brand-root verb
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

  // ─── Mode flags fan out (#775) ───────────────────────────────────────────────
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
    await runTestCommand(brand, ['payments'], { extended: true });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name).sort(), ['backend', 'web']);
    for (const call of calls) assert.deepStrictEqual(call.argv, ['test', '--extended', 'payments'], call.name);
  });

  test('--lane reaches only the frameworks that DECLARE it; the rest are a clean skip', async () => {
    const { brand } = stageBrand({ lanes: { '@omega.js/backend': ['stripe-live'] } });
    const code = await runTestCommand(brand, [], { lane: 'stripe-live' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['backend']);
    assert.deepStrictEqual(calls[0].argv, ['test', '--lane=stripe-live']);
    assert.strictEqual(code, undefined, 'a target with no such lane is not a failure');
  });

  test('every test flag the root does not own reaches the target after --: --filter, an unknown one', async () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    const { brand } = stageBrand({ extension: true });
    const { _: positionals, ...flags } = require('@omega.js/devkit/argv').parseArgv(['test', '--filter=x', '--key=X'], { booleans: BOOLEAN_FLAGS });
    const code = await runTestCommand(brand, positionals.slice(1), flags);

    const extension = readCalls(brand).find((call) => call.name === 'extension');
    assert.ok(extension, 'the extension target ran');
    assert.strictEqual(extension.argv[0], 'test');
    assert.deepStrictEqual([...extension.argv.slice(1)].sort(), ['--filter=x', '--key=X']);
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

  // ─── The real CLI parse, not just the options object (#775) ──────────────────
  test('`omega test --extended checkout` parses as a value-less flag and still carries the path', async () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    assert.ok(BOOLEAN_FLAGS.includes('extended'), '--extended takes no value: it must be declared boolean');

    // The parse the bin really performs. Undeclared, the next token is read as
    // the flag's VALUE: `extended: 'checkout'` with the path gone, which ran every
    // target BARE while looking like it had been asked for one path.
    const argv = require('@omega.js/devkit/argv').parseArgv(['test', '--extended', 'checkout'], {
      booleans: BOOLEAN_FLAGS,
    });

    assert.strictEqual(argv.extended, true);
    assert.deepStrictEqual(argv._, ['test', 'checkout'], 'the path stayed a positional');

    // …and that argv drives the fan-out for real
    const { brand } = stageBrand();
    const cwd0 = process.cwd();
    const restoreTee = require('@omega.js/devkit/attach-log-file').mark();
    process.chdir(brand);
    try {
      assert.strictEqual(await testCommand(argv), undefined, 'both targets ran green');
    } finally {
      restoreTee();
      process.chdir(cwd0);
    }

    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 2);
    for (const call of calls) {
      assert.deepStrictEqual(call.argv, ['test', '--extended', 'checkout']);
    }
  });

  test('`omega test --offline checkout`: a gone value-less flag keeps the path and is refused by name; nothing ran', async () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');

    for (const flag of ['offline', 'seed-campaigns']) {
      const argv = parseArgv(['test', `--${flag}`, 'checkout'], { booleans: BOOLEAN_FLAGS });
      assert.deepStrictEqual(argv._, ['test', 'checkout'], `--${flag} took no value, so the path stayed a positional`);

      const { brand } = stageBrand();
      await assert.rejects(runTestCommand(brand, argv._.slice(1), { [flag]: argv[flag] }), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone (no stack)');
        for (const name of [`--${flag}`, '--target', '--scope', '--filter']) assert.ok(error.message.includes(name), `the refusal names ${name}: ${error.message}`);
        return true;
      });
      assert.deepStrictEqual(readCalls(brand), [], `--${flag} reached no target`);
    }
  });

  test('the value-taking flags stay value-taking through the same parse', () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');
    const parse = (args) => parseArgv(args, { booleans: BOOLEAN_FLAGS });

    const argv = parse(['test', '--target=web,backend', '--lane=stripe-live', '--scope', 'framework', 'checkout']);
    assert.strictEqual(argv.target, 'web,backend');
    assert.strictEqual(argv.lane, 'stripe-live');
    assert.strictEqual(argv.scope, 'framework');
    assert.deepStrictEqual(argv._, ['test', 'checkout'], 'the scope took its value, and the path stayed a positional');
    assert.strictEqual(BOOLEAN_FLAGS.includes('target'), false, 'a picker with a value must never be boolean');
    assert.strictEqual(BOOLEAN_FLAGS.includes('lane'), false);

    // And in the SPACE-separated spelling the docs teach for the manage walk
    // (`omega manage --service publishing`), which nothing declares.
    const spaced = parse(['manage', '--service', 'publishing']);
    assert.strictEqual(spaced.service, 'publishing');
    assert.deepStrictEqual(spaced._, ['manage'], 'the value is the flag\'s, never a positional');

    // A flag the manager never heard of rides through to the target with its
    // value intact, which is what the fan-out forwards (#920).
    const forwarded = parse(['test', '--filter', 'auth', '--dry-run']);
    assert.strictEqual(forwarded.filter, 'auth');
    assert.strictEqual(forwarded.dryRun, true);
    assert.deepStrictEqual(forwarded._, ['test']);
  });

  test('every value-LESS manage flag is declared, and the value-taking one is not', () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');
    const parse = (args) => parseArgv(args, { booleans: BOOLEAN_FLAGS });

    for (const flag of ['verbose', 'strict', 'dry-run', 'major', 'force-fresh']) {
      assert.ok(BOOLEAN_FLAGS.includes(flag), `--${flag} takes no value, so it must be declared boolean`);
    }

    // The pin: a declared boolean never eats the token after it.
    const argv = parse(['manage', '--strict', 'payment']);
    assert.strictEqual(argv.strict, true);
    assert.deepStrictEqual(argv._, ['manage', 'payment']);

    // --reset-assets is value-TAKING (bare = both kinds, `logos`/`templates`
    // names one), so declaring it boolean would drop the kind.
    assert.strictEqual(BOOLEAN_FLAGS.includes('reset-assets'), false);
    assert.strictEqual(parse(['manage', '--reset-assets', 'logos']).resetAssets, 'logos');
    assert.strictEqual(parse(['manage', '--reset-assets']).resetAssets, true, 'and the bare form still means both');
  });
});
