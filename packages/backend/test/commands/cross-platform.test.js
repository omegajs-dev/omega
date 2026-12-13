/**
 * Test: the CLI's host assumptions, pinned for a host that is not this one: the
 * shell a command runs under, a `--exec` path's backslashes, the install hints,
 * the `lsof` port diagnostic. The platform is an ARGUMENT throughout, so the
 * Windows branch is proven from a Mac: what a spawn WOULD be is decided by pure
 * functions, and those are what a test can hold.
 *
 * Run (from packages/backend): npm test -- test/commands/cross-platform.test.js
 */
const { shellInvocation, pathInvocation } = require('../../dist/cli/utils/spawn-shell.js');
const { MACHINE_TOOLS } = require('../../dist/vendor/devkit/machine-tools.js');
const WatchCommand = require('../../dist/cli/commands/watch.js');
const BaseCommand = require('../../dist/cli/commands/base-command.js');
const net = require('node:net');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');

const { reloadTriggerExec } = WatchCommand;

// The `node -e "<script>"` half of an --exec line, unwrapped.
function scriptOf(execLine) {
  return execLine.slice('node -e "'.length, execLine.lastIndexOf('" && echo'));
}

describe('Cross-platform CLI internals — the shell, the trigger script, the hints, the port probe', () => {
  test('a-command-line-runs-through-the-hosts-own-shell', async () => {
    assert.deepStrictEqual(shellInvocation('firebase emulators:start --only functions', 'darwin'), ['sh', ['-c', 'firebase emulators:start --only functions']], 'unix composes sh -c');
    assert.deepStrictEqual(shellInvocation('firebase emulators:start --only functions', 'linux'), ['sh', ['-c', 'firebase emulators:start --only functions']], 'linux is the same unix branch');
    assert.deepStrictEqual(shellInvocation('firebase emulators:start --only functions', 'win32'), ['cmd.exe', ['/c', 'firebase emulators:start --only functions']], 'windows has no sh: cmd.exe /c, and never shell:true (DEP0190)');
  });

  test('a-bare-name-is-resolved-by-the-host-never-by-us', async () => {
    // The whole point of the pair: `commandOnPath` says nodemon EXISTS, and
    // this says how to run it. On Windows that must go through cmd.exe, the
    // only thing that applies PATHEXT to a bare name and can execute the
    // `.cmd` shim npm installed.
    assert.deepStrictEqual(pathInvocation('nodemon', ['--watch', '/src'], 'darwin'), ['nodemon', ['--watch', '/src']], 'unix spawns the name directly: execvp searches PATH, and the child stays the real process');
    assert.deepStrictEqual(pathInvocation('nodemon', ['--watch', 'C:\\src'], 'win32'), ['cmd.exe', ['/c', 'nodemon', '--watch', 'C:\\src']], 'windows goes through cmd.exe with the args still separate (Node quotes each one)');
    assert.deepStrictEqual(pathInvocation('stripe', [], 'win32'), ['cmd.exe', ['/c', 'stripe']], 'no args is still the shell branch');
  });

  test('the-reload-trigger-script-survives-a-windows-path', async () => {
    const triggerFile = 'C:\\Users\\ian\\targets\\backend\\dist\\omega-reload-trigger.js';
    const resetPaths = ['C:\\Users\\ian\\.temp\\dev.log.reset'];
    const script = scriptOf(reloadTriggerExec({ triggerFile, resetPaths, message: '  x' }));

    // Hand-written quotes made `\U` and `\d` into escape sequences, so node
    // parsed the path into a different one and the trigger silently missed.
    // eslint-disable-next-line no-new-func
    const readBack = new Function(`${script.slice(0, script.indexOf(',fs='))};return f;`)();
    assert.strictEqual(readBack, triggerFile, 'the path node parses must be the path we meant');
    assert.strictEqual(script.includes('C:\\\\Users\\\\ian'), true, 'backslashes are escaped in the literal, not lost');
    assert.strictEqual(script.includes(`'${resetPaths[0]}'`), false, 'the sentinel path is escaped too, not raw');
  });

  test('the-reload-trigger-script-still-round-trips-a-unix-path', async () => {
    const triggerFile = '/Users/ian/targets/backend/dist/omega-reload-trigger.js';
    const line = reloadTriggerExec({
      triggerFile,
      resetPaths: ['/Users/ian/.temp/dev.log.reset'],
      message: '  [@omega.js/backend] Triggered hot reload',
    });
    const script = scriptOf(line);

    // eslint-disable-next-line no-new-func
    const readBack = new Function(`${script.slice(0, script.indexOf(',fs='))};return f;`)();
    assert.strictEqual(readBack, triggerFile, 'the unix path is unchanged by the escaping');
    assert.strictEqual(line.endsWith('&& echo "  [@omega.js/backend] Triggered hot reload"'), true, 'the lane keeps its own line');
    assert.strictEqual(line.includes('touch '), false, 'no touch: it bumps mtime, and Firebase reloads on content');
    assert.strictEqual(line.includes('sleep'), false, 'sleep is a Unix binary; the settle wait is in-process');
  });

  test('every-machine-tool-install-names-a-manager-the-host-actually-has', async () => {
    const java = MACHINE_TOOLS.backend.find((tool) => tool.name === 'java').install;
    assert.strictEqual(java.darwin, 'brew install openjdk');
    assert.strictEqual(java.win32.split('.')[0], 'winget install Microsoft', 'windows opens with winget');
    assert.strictEqual(java.linux, 'sudo apt install default-jdk');
    assert.strictEqual(/choco install openjdk/.test(java.win32), true, 'chocolatey is still named');

    for (const tool of Object.values(MACHINE_TOOLS).flat()) {
      for (const platform of ['win32', 'linux']) {
        assert.strictEqual(tool.install[platform].includes('brew install'), false, `${tool.name} on ${platform}: no Homebrew there`);
      }

      // Same rule as the mkcert hint: the head of the line is pasteable, an
      // alternative follows in a sentence. `(or: choco …)` inside the command
      // is a command that does not run.
      for (const platform of ['darwin', 'win32', 'linux']) {
        const head = tool.install[platform].split('.')[0];
        assert.strictEqual(/\(or\b|\bor:/.test(head), false, `${tool.name} on ${platform} splices an alternative into the command`);
      }
    }
  });

  test('the-port-diagnostic-is-unix-only-and-says-so', async (t) => {
    const command = new BaseCommand({ firebaseProjectPath: process.cwd(), argv: {}, options: {} });

    // The case holds its own listener, so the port's holder is this process
    // by construction: a released port can be taken by anyone before lsof looks.
    const server = net.createServer();
    t.after(() => server.close());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();

    // lsof/ps do not exist on Windows. The enrichment answers "nobody to
    // name" rather than throwing; isPortInUse() is the real check and is
    // OS-agnostic, so nothing downstream depends on this.
    assert.strictEqual(command.getProcessesOnPort(port, { platform: 'win32' }), null, 'win32 short-circuits');
    if (process.platform === 'win32') return t.skip('lsof names a holder only off Windows');

    const holders = command.getProcessesOnPort(port, { platform: 'darwin' });
    assert.deepStrictEqual((holders || []).map(({ pid }) => pid), [process.pid], 'on unix the diagnostic names this process as the holder');
  });
});
