/**
 * Brand-root `omega test` fan-out (C5 brand layer): real execution over a
 * staged fixture brand: fake framework packages whose `omega` bins record
 * every invocation (cwd + argv) to a log, so routing, forwarding, and exit
 * aggregation are asserted from what actually got spawned.
 */
const { describe, test, mkTmp, writeTree, marked, SPAWN_DEADLINE } = require('@omega.js/devkit/test');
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
 * packages hoisted to the brand root; `extension` adds an extension target the same way.
 */
function stageBrand({ backend = {}, backendScripts, lanes = {}, brandE2e, extension = false } = {}) {
  const scratch = mkTmp('mgr-test-cmd-');
  const brand = path.join(scratch, 'brand');

  jetpack.write(path.join(brand, 'package.json'), JSON.stringify({
    name: 'fixture-brand', private: true, workspaces: ['targets/*'],
  }));
  jetpack.write(path.join(brand, 'config', 'omega.json5'), `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { web: { type: 'web' }, backend: ${JSON.stringify({ type: 'backend', ...backend })}${extension ? ", extension: { type: 'extension' }" : ''} },
}
`);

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

  // The brand's OWN e2e lane: a defineCases suite in test/e2e/, run in-process,
  // so its first case records this process's pid; FAIL-brand-e2e fails its second.
  if (brandE2e === 'suite' || brandE2e === 'failing') {
    jetpack.write(path.join(brand, 'test', 'e2e', 'a.test.js'), BRAND_SUITE_SOURCE);
    if (brandE2e === 'failing') jetpack.write(path.join(brand, 'FAIL-brand-e2e'), '');
  } else if (brandE2e === 'run-js') {
    jetpack.write(path.join(brand, 'test', 'e2e', 'run.js'), fakeBinSource('brand-e2e').replace("'..', '..', '..'", "'..', '..'"));
  } else if (brandE2e === 'dir-only') {
    jetpack.write(path.join(brand, 'test', 'e2e', 'helpers.js'), '');
  }

  return { scratch, brand };
}

const BRAND_SUITE_SOURCE = `const defineCases = require(${JSON.stringify(require.resolve('@omega.js/devkit/test/define-cases'))});
const fs = require('fs');
const path = require('path');
const brandRoot = path.join(__dirname, '..', '..');
module.exports = defineCases({
  type: 'suite',
  description: 'brand e2e fixture',
  tests: [
    {
      name: 'records its run',
      run: () => {
        fs.appendFileSync(path.join(brandRoot, 'calls.log'), JSON.stringify({ name: 'brand-e2e', cwd: process.cwd(), pid: process.pid }) + '\\n');
      },
    },
    {
      name: 'fails when the brand asks it to',
      run: (ctx) => {
        ctx.expect(fs.existsSync(path.join(brandRoot, 'FAIL-brand-e2e')), 'FAIL-brand-e2e').toBe(false);
      },
    },
  ],
});
`;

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
const RECORDING_SCRIPT = "node -e \"require('fs').appendFileSync(require('path').join(process.cwd(),'..','..','calls.log'), JSON.stringify({name:'backend-script',cwd:process.cwd(),argv:process.argv.slice(1)})+'\\n')\"";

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

  test('per-framework id routes ONLY to the owning target, id forwarded verbatim', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['web:pages/']);

    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0].name, 'web');
    assert.deepStrictEqual(calls[0].argv, ['test', 'web:pages/']);
  });

  test('universal framework: forwards to every target', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['framework:']);

    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 2);
    for (const call of calls) {
      assert.deepStrictEqual(call.argv, ['test', 'framework:']);
    }
  });

  test('mixed ids: shared paths to every target, id-scoped only to its owner', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['backend:routes/x', 'checkout']);

    const byName = Object.fromEntries(readCalls(brand).map((c) => [c.name, c]));
    assert.deepStrictEqual(byName.backend.argv, ['test', 'checkout', 'backend:routes/x']);
    assert.deepStrictEqual(byName.web.argv, ['test', 'checkout']);
  });

  test('id with no matching target: warns, runs nothing, exits clean (target-level filter parity)', async () => {
    const { brand } = stageBrand();
    const code = await runTestCommand(brand, ['desktop:']);

    assert.deepStrictEqual(readCalls(brand), []);
    assert.strictEqual(code, undefined);
  });

  test('only-invalid targets fall back to bare-everywhere (scope.js parity)', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['framwork:oops']);

    const calls = readCalls(brand);
    assert.strictEqual(calls.length, 2);
    for (const call of calls) {
      assert.deepStrictEqual(call.argv, ['test']);
    }
  });

  test('a failing target fails the run, but every target still runs (sequential, no bail)', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'FAIL-backend'), '');
    const code = await runTestCommand(brand, []);

    assert.strictEqual(readCalls(brand).length, 2, 'web still ran after the backend failure');
    assert.strictEqual(code, 1);
  });

  test('#814: a PATH whose framework has no target in this brand fails the run', async () => {
    // Zero runs executed and a path was named: nothing was tested, which is the
    // same typo the target-level rule catches. A bare prefix (`desktop:`) names
    // no file and keeps its warning + exit 0, one case above.
    const { brand } = stageBrand();
    const code = await runTestCommand(brand, ['desktop:renderer/typo']);

    assert.deepStrictEqual(readCalls(brand), [], 'no target could be asked');
    assert.strictEqual(code, 1);

    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.match(log, /No target matches the requested scope/, 'the warning still says which scope missed');
    assert.match(log, /\[@omega\.js\/manager:test\] No test file matches "desktop:renderer\/typo"\./);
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

  test('a path whose framework has no target fails the run by name, though another path ran', async () => {
    const { brand } = stageBrand();
    const code = await runTestCommand(brand, ['desktop:renderer/typo', 'checkout']);

    assert.strictEqual(readCalls(brand).length, 2, 'both targets ran checkout');
    assert.strictEqual(code, 1);
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.match(log, /\[@omega\.js\/manager:test\] No test file matches "desktop:renderer\/typo"\./);
  });

  test('end to end: a real web target runs the real path, and the brand run names the typo beside it', { timeout: SPAWN_DEADLINE * 6 }, async () => {
    const brand = writeTree({
      'config/omega.json5': "{ brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com', description: 'A fixture brand.' }, targets: { web: { type: 'web' } } }",
      'package.json': JSON.stringify({ name: 'fixture-brand', private: true, workspaces: ['targets/*'] }),
      'targets/web/package.json': JSON.stringify({ name: 'web', private: true, dependencies: { '@omega.js/web': '*' }, scripts: { test: 'omega test' } }),
      'targets/web/test/build/real.test.js': "const { test } = require('@omega.js/web/test');\ntest('the real suite ran', () => {});\n",
    }, 'mgr-test-cmd-real-');
    fs.mkdirSync(path.join(brand, 'node_modules', '@omega.js'), { recursive: true });
    fs.symlinkSync(WEB_PACKAGE, path.join(brand, 'node_modules', '@omega.js', 'web'), 'dir');
    fs.mkdirSync(path.join(brand, 'targets', 'web', 'node_modules', '.bin'), { recursive: true });
    fs.symlinkSync(path.join(WEB_PACKAGE, 'bin', 'omega'), path.join(brand, 'targets', 'web', 'node_modules', '.bin', 'omega'));

    const code = await runTestCommand(brand, ['test/build/real.test.js', 'test/build/tpyo.test.js']);

    assert.strictEqual(code, 1, 'a typo beside a real path fails the brand run');
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.match(log, /\[@omega\.js\/manager:test\] No test file matches "test\/build\/tpyo\.test\.js"\./);
    assert.doesNotMatch(log, /manager:test\] No test file matches "test\/build\/real/, 'the real path is not named');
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

  test('custom-server backend: a brand-owned test script runs bare', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: { test: RECORDING_SCRIPT } });

    // A scope is the frameworks' vocabulary: a scoped run never addresses the brand's script
    await runTestCommand(brand, ['backend:']);
    assert.deepStrictEqual(readCalls(brand), [], 'nothing ran: the scoped id means nothing to a package script');

    // A bare run reaches it, and a mode flag never does
    await runTestCommand(brand, [], { extended: true });
    const script = readCalls(brand).find((c) => c.name === 'backend-script');
    assert.deepStrictEqual(script.argv, [], 'the brand\'s script hears no scope and no flags');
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

  test('--target narrows a framework: run the same way it narrows a bare one', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['framework:'], { target: 'backend' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['backend']);
    assert.deepStrictEqual(calls[0].argv, ['test', 'framework:'], 'the scope still forwards verbatim');
  });

  test('--target composes with a full: run, keeping both sources on the picked target', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['full:auth'], { target: 'web,web' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['web'], 'a target named twice still runs once');
    assert.deepStrictEqual(calls[0].argv, ['test', 'full:auth']);
  });

  test('a framework scope whose owner --target excludes REFUSES, and nothing ran', async () => {
    const { brand } = stageBrand();

    await assert.rejects((() => runTestCommand(brand, ['web:pages/'], { target: 'backend' }))(), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone (no stack)');
        assert.match(error.message, /refusing --target=backend beside the "web:pages\/" scope/);
        assert.match(error.message, /targets\/web owns that framework/);
        return true;
      });

    assert.deepStrictEqual(readCalls(brand), []);
  });

  test('a framework scope whose owner --target includes runs normally', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['web:pages/'], { target: 'web' });

    assert.deepStrictEqual(readCalls(brand).map((c) => c.name), ['web']);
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

  test('--extended rides ahead of the forwarded scope ids', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['backend:payments'], { extended: true });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['backend']);
    assert.deepStrictEqual(calls[0].argv, ['test', '--extended', 'backend:payments']);
  });

  test('--lane reaches only the frameworks that DECLARE it; the rest are a clean skip', async () => {
    const { brand } = stageBrand({ lanes: { '@omega.js/backend': ['stripe-live'] } });
    const code = await runTestCommand(brand, [], { lane: 'stripe-live' });

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['backend']);
    assert.deepStrictEqual(calls[0].argv, ['test', '--lane=stripe-live']);
    assert.strictEqual(code, undefined, 'a target with no such lane is not a failure');
  });

  test('every test flag the root does not own reaches the target after --: --layer, --filter, an unknown one', async () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    const { brand } = stageBrand({ extension: true });
    const { _: positionals, ...flags } = require('@omega.js/devkit/argv').parseArgv(['test', '--layer=background', '--filter=x', '--key=X'], { booleans: BOOLEAN_FLAGS });
    const code = await runTestCommand(brand, positionals.slice(1), flags);

    const extension = readCalls(brand).find((call) => call.name === 'extension');
    assert.ok(extension, 'the extension target ran');
    assert.strictEqual(extension.argv[0], 'test');
    assert.deepStrictEqual([...extension.argv.slice(1)].sort(), ['--filter=x', '--key=X', '--layer=background'], 'a layer pick from the root is never silently the full run');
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
  test('a bare run runs the test/e2e/ suite in-process after every target, its Results block in the log', async () => {
    const { brand } = stageBrand({ brandE2e: 'suite' });
    const code = await runTestCommand(brand, []);

    const calls = readCalls(brand);
    assert.deepStrictEqual(calls.map((c) => c.name), ['backend', 'web', 'brand-e2e'], 'after every target');
    assert.strictEqual(calls[2].pid, process.pid, 'in this process, not a spawned child');
    assert.strictEqual(code, undefined);

    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.match(log, /Results\s+2 passing/, 'the runner reports through the walk\'s own tee');
    assert.match(log, /Total: 2 tests in \d+ms/);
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

    assert.deepStrictEqual(readCalls(brand).map((c) => c.name), ['backend', 'web', 'brand-e2e'], 'the targets still ran first');
    assert.strictEqual(code, 1);
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    assert.match(log, /1 failing/);
  });

  test('a scoped, picked or laned run never runs the test/e2e/ suite', async () => {
    const scoped = stageBrand({ brandE2e: 'suite' }).brand;
    await runTestCommand(scoped, ['framework:']);
    assert.strictEqual(readCalls(scoped).some((c) => c.name === 'brand-e2e'), false);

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
  test('`omega test --extended full:` parses as a value-less flag and still carries the scope', async () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    assert.ok(BOOLEAN_FLAGS.includes('extended'), '--extended takes no value: it must be declared boolean');

    // The parse the bin really performs. Undeclared, the next token is read as
    // the flag's VALUE: `extended: 'full:'` with the scope gone, which ran every
    // target BARE while looking like it had been asked for both.
    const argv = require('@omega.js/devkit/argv').parseArgv(['test', '--extended', 'full:'], {
      booleans: BOOLEAN_FLAGS,
    });

    assert.strictEqual(argv.extended, true);
    assert.deepStrictEqual(argv._, ['test', 'full:'], 'the scope stayed a positional');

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
      assert.deepStrictEqual(call.argv, ['test', '--extended', 'full:']);
    }
  });

  test('`omega test --offline mgr:`: a gone value-less flag keeps the scope and is refused by name; nothing ran', async () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');

    for (const flag of ['offline', 'seed-campaigns']) {
      const argv = parseArgv(['test', `--${flag}`, 'mgr:'], { booleans: BOOLEAN_FLAGS });
      assert.deepStrictEqual(argv._, ['test', 'mgr:'], `--${flag} took no value, so the scope stayed a positional`);

      const { brand } = stageBrand();
      await assert.rejects(runTestCommand(brand, argv._.slice(1), { [flag]: argv[flag] }), (error) => {
        assert.strictEqual(error.refusal, true, 'a refusal prints its message alone (no stack)');
        assert.strictEqual(error.message, `omega test refuses --${flag}: a brand-root run takes scope words and paths, [scope|paths] [--target=<name>] [--lane=<name>] [--filter=<text>]`);
        return true;
      });
      assert.deepStrictEqual(readCalls(brand), [], `--${flag} reached no target`);
    }
  });

  test('the value-taking flags stay value-taking through the same parse', () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');
    const parse = (args) => parseArgv(args, { booleans: BOOLEAN_FLAGS });

    const argv = parse(['test', '--target=web,backend', '--lane=stripe-live']);
    assert.strictEqual(argv.target, 'web,backend');
    assert.strictEqual(argv.lane, 'stripe-live');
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
