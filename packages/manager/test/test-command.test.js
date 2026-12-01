/**
 * Brand-root `omega test` fan-out (C5 brand layer) — real execution over a
 * staged fixture brand: fake framework packages whose `omega` bins record
 * every invocation (cwd + argv) to a log, so routing, forwarding, and exit
 * aggregation are asserted from what actually got spawned.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { withoutCI } = require('@omega.js/devkit/test/without-ci');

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
  fanout: process.env.OMEGA_TEST_FANOUT || null,
}) + '\\n');
if (fs.existsSync(path.join(brandRoot, 'FAIL-' + ${JSON.stringify(name)}))) process.exit(1);
// A target CLI whose scope named a path it does not carry answers with the
// distinct no-match code under the fan-out signal (#814).
if (fs.existsSync(path.join(brandRoot, 'NOMATCH-' + ${JSON.stringify(name)}))) process.exit(3);
`;
}

function write(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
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
  // realpath: macOS tmpdir is a symlink (/var → /private/var) and spawned
  // children report the real cwd
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mgr-test-cmd-')));
  const brand = path.join(scratch, 'brand');

  write(path.join(brand, 'package.json'), JSON.stringify({
    name: 'fixture-brand', private: true, workspaces: ['targets/*'],
  }));
  write(path.join(brand, 'config', 'omega.json5'), `{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  targets: { web: { type: 'web' }, backend: ${JSON.stringify({ type: 'backend', ...backend })}${extension ? ", extension: { type: 'extension' }" : ''} },
}
`);

  write(path.join(brand, 'targets', 'web', 'package.json'), JSON.stringify({
    name: 'web', private: true, devDependencies: { '@omega.js/web': '*' }, scripts: { test: 'omega test' },
  }));

  // Target-root manifest (src/dist pillar): the backend's framework dep is a
  // RUNTIME dependency on the ONE target package.json — no functions/ manifest.
  write(path.join(brand, 'targets', 'backend', 'package.json'), JSON.stringify({
    name: 'backend', private: true, dependencies: { '@omega.js/backend': '*' },
    scripts: backendScripts === undefined ? { test: 'omega test' } : backendScripts,
  }));


  const frameworks = [['@omega.js/web', 'web'], ['@omega.js/backend', 'backend']];
  if (extension) {
    write(path.join(brand, 'targets', 'extension', 'package.json'), JSON.stringify({
      name: 'extension', private: true, devDependencies: { '@omega.js/extension': '*' }, scripts: { test: 'omega test' },
    }));
    frameworks.push(['@omega.js/extension', 'extension']);
  }

  for (const [pkg, short] of frameworks) {
    const pkgDir = path.join(brand, 'node_modules', pkg);
    write(path.join(pkgDir, 'package.json'), JSON.stringify({
      name: pkg, bin: { omega: './bin.js' },
      // A framework declares the opt-in lanes it serves (#775) — the brand
      // root reads it to know which targets a --lane run applies to.
      ...(lanes[pkg] ? { omega: { testLanes: lanes[pkg] } } : {}),
    }));
    write(path.join(pkgDir, 'bin.js'), fakeBinSource(short));
    linkTargetBin(brand, short, pkg);
  }

  // The brand's OWN e2e lane: a defineCases suite in test/e2e/, run in-process,
  // so its first case records this process's pid; FAIL-brand-e2e fails its second.
  if (brandE2e === 'suite' || brandE2e === 'failing') {
    write(path.join(brand, 'test', 'e2e', 'a.test.js'), BRAND_SUITE_SOURCE);
    if (brandE2e === 'failing') write(path.join(brand, 'FAIL-brand-e2e'), '');
  } else if (brandE2e === 'run-js') {
    write(path.join(brand, 'test', 'e2e', 'run.js'), fakeBinSource('brand-e2e').replace("'..', '..', '..'", "'..', '..'"));
  } else if (brandE2e === 'dir-only') {
    write(path.join(brand, 'test', 'e2e', 'helpers.js'), '');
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

/** Run the command from `cwd` with positional targets, restoring cwd + exitCode. */
async function runTestCommand(cwd, targets, flags = {}) {
  const cwd0 = process.cwd();
  const restoreTee = require('@omega.js/devkit/attach-log-file').mark();
  process.chdir(cwd);
  try {
    // The tee declines under a runner; the cases read logs/test.log on every machine.
    await withoutCI(() => testCommand({ _: ['test', ...targets], ...flags }));
    return process.exitCode;
  } finally {
    // The verb tees to <brandRoot>/logs/<verb>.log (#623) — release the writers
    // so the next case starts from an unpatched stdout.
    restoreTee();
    process.chdir(cwd0);
    process.exitCode = undefined;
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
    expect(calls.length).toBe(2);
    expect(new Set(calls.map((c) => c.name))).toStrictEqual(new Set(['web', 'backend']));
    for (const call of calls) {
      expect(call.argv, 'bare per-target: only the test command, no ids').toStrictEqual(['test']);
    }
    const byName = Object.fromEntries(calls.map((c) => [c.name, c]));
    expect(byName.web.cwd).toBe(path.join(brand, 'targets', 'web'));
    expect(byName.backend.cwd).toBe(path.join(brand, 'targets', 'backend'));
    expect(code, 'all targets green → no error exit code').toBe(undefined);
  });

  test('per-framework id routes ONLY to the owning target, id forwarded verbatim', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['web:pages/']);

    const calls = readCalls(brand);
    expect(calls.length).toBe(1);
    expect(calls[0].name).toBe('web');
    expect(calls[0].argv).toStrictEqual(['test', 'web:pages/']);
  });

  test('universal framework: forwards to every target', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['framework:']);

    const calls = readCalls(brand);
    expect(calls.length).toBe(2);
    for (const call of calls) {
      expect(call.argv).toStrictEqual(['test', 'framework:']);
    }
  });

  test('mixed ids: shared paths to every target, id-scoped only to its owner', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['backend:routes/x', 'checkout']);

    const byName = Object.fromEntries(readCalls(brand).map((c) => [c.name, c]));
    expect(byName.backend.argv).toStrictEqual(['test', 'checkout', 'backend:routes/x']);
    expect(byName.web.argv).toStrictEqual(['test', 'checkout']);
  });

  test('id with no matching target: warns, runs nothing, exits clean (target-level filter parity)', async () => {
    const { brand } = stageBrand();
    const code = await runTestCommand(brand, ['desktop:']);

    expect(readCalls(brand)).toStrictEqual([]);
    expect(code).toBe(undefined);
  });

  test('only-invalid targets fall back to bare-everywhere (scope.js parity)', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['framwork:oops']);

    const calls = readCalls(brand);
    expect(calls.length).toBe(2);
    for (const call of calls) {
      expect(call.argv).toStrictEqual(['test']);
    }
  });

  test('a failing target fails the run, but every target still runs (sequential, no bail)', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'FAIL-backend'), '');
    const code = await runTestCommand(brand, []);

    expect(readCalls(brand).length, 'web still ran after the backend failure').toBe(2);
    expect(code).toBe(1);
  });

  test('#814: a PATH whose framework has no target in this brand fails the run', async () => {
    // Zero runs executed and a path was named: nothing was tested, which is the
    // same typo the target-level rule catches. A bare prefix (`desktop:`) names
    // no file and keeps its warning + exit 0, one case above.
    const { brand } = stageBrand();
    const code = await runTestCommand(brand, ['desktop:renderer/typo']);

    expect(readCalls(brand), 'no target could be asked').toStrictEqual([]);
    expect(code).toBe(1);

    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    expect(log, 'the warning still says which scope missed').toMatch(/No target matches the requested scope/);
    expect(log).toMatch(/\[@omega\.js\/manager:test\] No test file matches "desktop:renderer\/typo"\./);
  });

  test('#814: the fan-out signal rides every forwarded run', async () => {
    // The signal is what lets a target tell "this brand root asked every target"
    // from "a human asked me": a miss is a no-op there and a failure here.
    const { brand } = stageBrand();
    await runTestCommand(brand, ['checkout']);

    const calls = readCalls(brand);
    expect(calls.length).toBe(2);
    for (const call of calls) {
      expect(call.fanout, call.name).toBe('1');
    }
    expect(process.env.OMEGA_TEST_FANOUT, 'the signal does not outlive the run').toBe(undefined);
  });

  test('#814: a target that answers no-match is a no-op when another target matched', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'NOMATCH-web'), '');
    const code = await runTestCommand(brand, ['checkout']);

    expect(readCalls(brand).length, 'both targets were still asked').toBe(2);
    expect(code, 'the backend carried the path, so the run is green').toBe(undefined);
  });

  test('#814: when EVERY target misses, the brand run fails and names the target', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'NOMATCH-web'), '');
    fs.writeFileSync(path.join(brand, 'NOMATCH-backend'), '');
    const code = await runTestCommand(brand, ['checkout']);

    expect(code, 'a path no target carries is a typo, not a quiet green').toBe(1);

    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    expect(log).toMatch(/\[@omega\.js\/manager:test\] No test file matches "checkout"\./);
  });

  test('#814: a miss beside a real failure still fails the run', async () => {
    const { brand } = stageBrand();
    fs.writeFileSync(path.join(brand, 'NOMATCH-web'), '');
    fs.writeFileSync(path.join(brand, 'FAIL-backend'), '');
    const code = await runTestCommand(brand, ['checkout']);

    expect(code).toBe(1);
  });

  test('outside any brand: errors with exit 1', async () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mgr-test-cmd-nobrand-'));
    const code = await runTestCommand(scratch, []);
    expect(code).toBe(1);
  });

  test('cli routes `test` through ALIASES to the command file', () => {
    const Main = require('../src/cli.js');
    expect(Object.prototype.hasOwnProperty.call(Main.config.aliases, 'test')).toBeTruthy();
    expect(fs.existsSync(path.join(Main.config.commandsDir, 'test.js'))).toBeTruthy();
  });

  test('custom-server backend: a bare run takes its own `test` script, forwarding nothing', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: { test: RECORDING_SCRIPT } });

    await runTestCommand(brand, []);

    const calls = readCalls(brand);
    expect(calls.map((c) => c.name).sort(), 'the backend ran its script, the web target its own').toStrictEqual(['backend-script', 'web']);
    const script = calls.find((c) => c.name === 'backend-script');
    expect(script.cwd).toBe(path.join(brand, 'targets', 'backend'));
    expect(script.argv, 'a bare run forwards no scope ids and no flags').toStrictEqual([]);
  });

  test('custom-server backend: a brand-owned test script runs bare', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: { test: RECORDING_SCRIPT } });

    // A scope is the frameworks' vocabulary: a scoped run never addresses the brand's script
    await runTestCommand(brand, ['backend:']);
    expect(readCalls(brand), 'nothing ran: the scoped id means nothing to a package script').toStrictEqual([]);

    // A bare run reaches it, and a mode flag never does
    await runTestCommand(brand, [], { extended: true });
    const script = readCalls(brand).find((c) => c.name === 'backend-script');
    expect(script.argv, 'the brand\'s script hears no scope and no flags').toStrictEqual([]);
  });

  test('custom-server backend with no `test` script: skipped loudly on a bare run, never failed', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: {} });

    const code = await runTestCommand(brand, []);

    expect(readCalls(brand).map((c) => c.name), 'only the web target ran').toStrictEqual(['web']);
    expect(code, 'an absent script is a brand that has not wired it, not a failure').toBe(undefined);
  });

  // ─── The --target picker (#775) ──────────────────────────────────────────────
  test('--target narrows a bare run to the named targets', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, [], { target: 'web' });
    expect(readCalls(brand).map((c) => c.name)).toStrictEqual(['web']);
  });

  test('--target narrows a framework: run the same way it narrows a bare one', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['framework:'], { target: 'backend' });

    const calls = readCalls(brand);
    expect(calls.map((c) => c.name)).toStrictEqual(['backend']);
    expect(calls[0].argv, 'the scope still forwards verbatim').toStrictEqual(['test', 'framework:']);
  });

  test('--target composes with a full: run, keeping both sources on the picked target', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['full:auth'], { target: 'web,web' });

    const calls = readCalls(brand);
    expect(calls.map((c) => c.name), 'a target named twice still runs once').toStrictEqual(['web']);
    expect(calls[0].argv).toStrictEqual(['test', 'full:auth']);
  });

  test('a framework scope whose owner --target excludes REFUSES, and nothing ran', async () => {
    const { brand } = stageBrand();

    await assert.rejects((() => runTestCommand(brand, ['web:pages/'], { target: 'backend' }))(), (error) => {
        expect(error.refusal, 'a refusal prints its message alone (no stack)').toBe(true);
        expect(error.message).toMatch(/refusing --target=backend beside the "web:pages\/" scope/);
        expect(error.message).toMatch(/targets\/web owns that framework/);
        return true;
      });

    expect(readCalls(brand)).toStrictEqual([]);
  });

  test('a framework scope whose owner --target includes runs normally', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['web:pages/'], { target: 'web' });

    expect(readCalls(brand).map((c) => c.name)).toStrictEqual(['web']);
  });

  // The retired pickers (#780) — the same refusal every other brand-root verb
  // gives: never ignored, never aliased onto --target=
  test('--only and --except are REFUSED, naming --target=; nothing ran', async () => {
    const { brand } = stageBrand();

    await assert.rejects((() => runTestCommand(brand, [], { only: 'web' }))(), (error) => {
        expect(error.refusal, 'a refusal prints its message alone (no stack)').toBe(true);
        expect(error.message).toMatch(/--only is retired: pick targets with --target=/);
        return true;
      });
    await expect((() => runTestCommand(brand, [], { except: 'backend' }))()).rejects.toThrow(/--except is retired/);

    expect(readCalls(brand)).toStrictEqual([]);
  });

  test('an unknown --target token STOPS the run — never a matched subset, never test-everything', async () => {
    const { brand } = stageBrand();

    await assert.rejects((() => runTestCommand(brand, [], { target: 'mobile' }))(), (error) => {
        expect(error.refusal, 'a refusal prints its message alone (no stack)').toBe(true);
        expect(error.message).toMatch(/Unknown --target token "mobile"/);
        expect(error.message, 'the error names what the brand actually has').toMatch(/this brand's targets are backend, web/);
        return true;
      });

    // A typo beside a real target never tests the matched half — a green exit
    // must never stand for a target that was silently dropped
    await expect((() => runTestCommand(brand, [], { target: 'web,mobile' }))()).rejects.toThrow(/Unknown --target token "mobile"/);

    expect(readCalls(brand)).toStrictEqual([]);
  });

  // ─── Mode flags fan out (#775) ───────────────────────────────────────────────
  test('--extended reaches every target', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, [], { extended: true });

    const calls = readCalls(brand);
    expect(calls.length).toBe(2);
    for (const call of calls) {
      expect(call.argv).toStrictEqual(['test', '--extended']);
    }
  });

  test('--extended rides ahead of the forwarded scope ids', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, ['backend:payments'], { extended: true });

    const calls = readCalls(brand);
    expect(calls.map((c) => c.name)).toStrictEqual(['backend']);
    expect(calls[0].argv).toStrictEqual(['test', '--extended', 'backend:payments']);
  });

  test('--lane reaches only the frameworks that DECLARE it; the rest are a clean skip', async () => {
    const { brand } = stageBrand({ lanes: { '@omega.js/backend': ['stripe-live'] } });
    const code = await runTestCommand(brand, [], { lane: 'stripe-live' });

    const calls = readCalls(brand);
    expect(calls.map((c) => c.name)).toStrictEqual(['backend']);
    expect(calls[0].argv).toStrictEqual(['test', '--lane=stripe-live']);
    expect(code, 'a target with no such lane is not a failure').toBe(undefined);
  });

  test('every test flag the root does not own reaches the target after --: --layer, --filter, --offline, an unknown one', async () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    const { brand } = stageBrand({ extension: true });
    const { _: positionals, ...flags } = require('@omega.js/devkit/argv').parseArgv(['test', '--layer=background', '--filter=x', '--key=X', '--offline'], { booleans: BOOLEAN_FLAGS });
    const code = await runTestCommand(brand, positionals.slice(1), flags);

    const extension = readCalls(brand).find((call) => call.name === 'extension');
    expect(extension, 'the extension target ran').toBeTruthy();
    expect(extension.argv[0]).toBe('test');
    expect([...extension.argv.slice(1)].sort(), 'a layer pick from the root is never silently the full run').toStrictEqual(['--filter=x', '--key=X', '--layer=background', '--offline']);
    expect(code).toBe(undefined);
  });

  test('a --lane no framework declares runs nothing and still exits clean', async () => {
    const { brand } = stageBrand({ lanes: { '@omega.js/backend': ['stripe-live'] } });
    const code = await runTestCommand(brand, [], { lane: 'nonexistent' });

    expect(readCalls(brand)).toStrictEqual([]);
    expect(code).toBe(undefined);
  });

  test('a --lane run reaches a custom-server backend only when its framework declares the lane', async () => {
    const { brand } = stageBrand({ backend: { projectType: 'custom' }, backendScripts: { test: RECORDING_SCRIPT } });
    await runTestCommand(brand, [], { lane: 'stripe-live' });

    expect(readCalls(brand), 'the backend framework declares no stripe-live lane here').toStrictEqual([]);
  });

  // ─── The brand's own e2e lane: suite files in test/e2e/ ───────────────────────
  test('a bare run runs the test/e2e/ suite in-process after every target, its Results block in the log', async () => {
    const { brand } = stageBrand({ brandE2e: 'suite' });
    const code = await runTestCommand(brand, []);

    const calls = readCalls(brand);
    expect(calls.map((c) => c.name), 'after every target').toStrictEqual(['backend', 'web', 'brand-e2e']);
    expect(calls[2].pid, 'in this process, not a spawned child').toBe(process.pid);
    expect(code).toBe(undefined);

    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    expect(log, 'the runner reports through the walk\'s own tee').toMatch(/Results\s+2 passing/);
    expect(log).toMatch(/Total: 2 tests in \d+ms/);
  });

  test('the walk\'s summary carries a test/e2e row beside the targets', async () => {
    const green = stageBrand({ brandE2e: 'suite' }).brand;
    await runTestCommand(green, []);
    expect(summaryRow(green, 'test/e2e'), 'a green suite').toMatch(/^✓ /);

    const red = stageBrand({ brandE2e: 'failing' }).brand;
    await runTestCommand(red, []);
    expect(summaryRow(red, 'test/e2e'), 'a failing suite').toMatch(/^✗ /);
  });

  test('a failing case in the test/e2e/ suite fails the whole run', async () => {
    const { brand } = stageBrand({ brandE2e: 'failing' });
    const code = await runTestCommand(brand, []);

    expect(readCalls(brand).map((c) => c.name), 'the targets still ran first').toStrictEqual(['backend', 'web', 'brand-e2e']);
    expect(code).toBe(1);
    const log = fs.readFileSync(path.join(brand, 'logs', 'test.log'), 'utf8');
    expect(log).toMatch(/1 failing/);
  });

  test('a scoped, picked or laned run never runs the test/e2e/ suite', async () => {
    const scoped = stageBrand({ brandE2e: 'suite' }).brand;
    await runTestCommand(scoped, ['framework:']);
    expect(readCalls(scoped).some((c) => c.name === 'brand-e2e')).toBe(false);

    const picked = stageBrand({ brandE2e: 'suite' }).brand;
    await runTestCommand(picked, [], { target: 'web' });
    expect(readCalls(picked).some((c) => c.name === 'brand-e2e')).toBe(false);

    const laned = stageBrand({ brandE2e: 'suite', lanes: { '@omega.js/backend': ['stripe-live'] } }).brand;
    await runTestCommand(laned, [], { lane: 'stripe-live' });
    expect(readCalls(laned).some((c) => c.name === 'brand-e2e')).toBe(false);
  });

  test('a test/e2e/ directory with no suite file runs empty and green', async () => {
    const { brand } = stageBrand({ brandE2e: 'dir-only' });
    const code = await runTestCommand(brand, []);

    expect(readCalls(brand).map((c) => c.name).sort()).toStrictEqual(['backend', 'web']);
    expect(code).toBe(undefined);
  });

  test('a run.js left in test/e2e/ is ignored, never run', async () => {
    const { brand } = stageBrand({ brandE2e: 'run-js' });
    const code = await runTestCommand(brand, []);

    expect(readCalls(brand).map((c) => c.name).sort(), 'no brand-e2e call: run.js never ran').toStrictEqual(['backend', 'web']);
    expect(code).toBe(undefined);
  });

  test('a brand with no test/e2e/ at all runs its targets and nothing else', async () => {
    const { brand } = stageBrand();
    await runTestCommand(brand, []);

    expect(readCalls(brand).length).toBe(2);
  });

  // ─── The real CLI parse, not just the options object (#775) ──────────────────
  test('`omega test --extended full:` parses as a value-less flag and still carries the scope', async () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    expect(BOOLEAN_FLAGS.includes('extended'), '--extended takes no value — it must be declared boolean').toBeTruthy();

    // The parse the bin really performs. Undeclared, the next token is read as
    // the flag's VALUE: `extended: 'full:'` with the scope gone, which ran every
    // target BARE while looking like it had been asked for both.
    const argv = require('@omega.js/devkit/argv').parseArgv(['test', '--extended', 'full:'], {
      booleans: BOOLEAN_FLAGS,
    });

    expect(argv.extended).toBe(true);
    expect(argv._, 'the scope stayed a positional').toStrictEqual(['test', 'full:']);

    // …and that argv drives the fan-out for real
    const { brand } = stageBrand();
    const cwd0 = process.cwd();
    const restoreTee = require('@omega.js/devkit/attach-log-file').mark();
    process.chdir(brand);
    try {
      await testCommand(argv);
    } finally {
      restoreTee();
      process.chdir(cwd0);
      process.exitCode = undefined;
    }

    const calls = readCalls(brand);
    expect(calls.length).toBe(2);
    for (const call of calls) {
      expect(call.argv).toStrictEqual(['test', '--extended', 'full:']);
    }
  });

  test('`omega test --offline mgr:` parses as a value-less flag and still carries the scope', async () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    const argv = require('@omega.js/devkit/argv').parseArgv(['test', '--offline', 'mgr:'], { booleans: BOOLEAN_FLAGS });

    expect(argv.offline, 'undeclared, the scope is read as the flag\'s value').toBe(true);
    expect(argv._, 'the scope stayed a positional').toStrictEqual(['test', 'mgr:']);

    const { brand } = stageBrand();
    const { _: positionals, ...flags } = argv;
    await runTestCommand(brand, positionals.slice(1), flags);

    const calls = readCalls(brand);
    expect(calls.length).toBe(2);
    for (const call of calls) {
      expect([...call.argv].sort(), `${call.name} hears the flag and the scope`).toStrictEqual(['--offline', 'mgr:', 'test']);
    }
  });

  test('the value-taking flags stay value-taking through the same parse', () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');
    const parse = (args) => parseArgv(args, { booleans: BOOLEAN_FLAGS });

    const argv = parse(['test', '--target=web,backend', '--lane=stripe-live']);
    expect(argv.target).toBe('web,backend');
    expect(argv.lane).toBe('stripe-live');
    expect(BOOLEAN_FLAGS.includes('target'), 'a picker with a value must never be boolean').toBe(false);
    expect(BOOLEAN_FLAGS.includes('lane')).toBe(false);

    // And in the SPACE-separated spelling the docs teach for the manage walk
    // (`omega manage --service publishing`), which nothing declares.
    const spaced = parse(['manage', '--service', 'publishing']);
    expect(spaced.service).toBe('publishing');
    expect(spaced._, 'the value is the flag\'s, never a positional').toStrictEqual(['manage']);

    // A flag the manager never heard of rides through to the target with its
    // value intact, which is what the fan-out forwards (#920).
    const forwarded = parse(['test', '--filter', 'auth', '--dry-run']);
    expect(forwarded.filter).toBe('auth');
    expect(forwarded.dryRun).toBe(true);
    expect(forwarded._).toStrictEqual(['test']);
  });

  test('every value-LESS manage flag is declared, and the value-taking one is not', () => {
    const { BOOLEAN_FLAGS } = require('../src/cli-run.js');
    const { parseArgv } = require('@omega.js/devkit/argv');
    const parse = (args) => parseArgv(args, { booleans: BOOLEAN_FLAGS });

    for (const flag of ['verbose', 'strict', 'dry-run', 'major', 'force-fresh']) {
      expect(BOOLEAN_FLAGS.includes(flag), `--${flag} takes no value, so it must be declared boolean`).toBeTruthy();
    }

    // The pin: a declared boolean never eats the token after it.
    const argv = parse(['manage', '--strict', 'payment']);
    expect(argv.strict).toBe(true);
    expect(argv._).toStrictEqual(['manage', 'payment']);

    // --reset-assets is value-TAKING (bare = both kinds, `logos`/`templates`
    // names one), so declaring it boolean would drop the kind.
    expect(BOOLEAN_FLAGS.includes('reset-assets')).toBe(false);
    expect(parse(['manage', '--reset-assets', 'logos']).resetAssets).toBe('logos');
    expect(parse(['manage', '--reset-assets']).resetAssets, 'and the bare form still means both').toBe(true);
  });
});
