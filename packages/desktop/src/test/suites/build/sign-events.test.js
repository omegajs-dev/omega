// Build-layer tests for the signing event log. Two things matter and neither
// needs a Windows box: WHERE the file lands, and that a first write into a
// directory nobody created yet actually lands instead of being dropped.

require('../../utils/runner-scratch.js');
const fs = require('fs');
const os = require('os');
const path = require('path');
const defineCases = require('@omega.js/devkit/test/define-cases');
const { withEnv } = require('@omega.js/devkit/test/with-env');

const eventsPath = path.join(__dirname, '..', '..', '..', 'lib', 'sign-helpers', 'sign-events.js');
const runner     = require(path.join(__dirname, '..', '..', '..', 'commands', 'runner.js'));
const signEvents = require(eventsPath);

module.exports = defineCases({
  type: 'group',
  layer: 'build',
  description: 'sign-events — log path resolution + first write',
  tests: [
    {
      name: 'OMEGA_SIGN_LOG wins over everything',
      run: (ctx) => {
        ctx.expect(signEvents.resolveLogPath({
          OMEGA_SIGN_LOG:    '/tmp/explicit.log',
          OMEGA_RUNNER_HOME: '/tmp/home',
        }, 'win32')).toEqual({ file: '/tmp/explicit.log', home: null });
      },
    },
    {
      name: 'OMEGA_RUNNER_HOME is next — the log sits beside the runner it belongs to',
      run: (ctx) => {
        ctx.expect(signEvents.resolveLogPath({ OMEGA_RUNNER_HOME: '/tmp/home' }, 'win32'))
          .toEqual({ file: path.join('/tmp/home', 'omega-signing.log'), home: '/tmp/home' });
      },
    },
    {
      name: 'the Windows default follows defaultRunnerHome(), not a hardcoded C:\\actions-runners',
      run: (ctx) => {
        // The regression: this used to return C:\actions-runners\omega-signing.log,
        // a path the per-user install stopped creating in any version, so every
        // event was dropped on a box that had not set OMEGA_RUNNER_HOME.
        const env = { LOCALAPPDATA: path.join('C:', 'Users', 'ian', 'AppData', 'Local') };
        ctx.expect(signEvents.resolveLogPath(env, 'win32').file)
          .toBe(path.join(runner.defaultRunnerHome('win32', env), 'omega-signing.log'));
        ctx.expect(signEvents.resolveLogPath(env, 'win32').file).not.toMatch(/actions-runners/);
      },
    },
    {
      name: 'off Windows: the CI root, then logs/signing.log',
      run: (ctx) => {
        ctx.expect(signEvents.resolveLogPath({ RUNNER_WORKSPACE: '/ci/work' }, 'darwin'))
          .toEqual({ file: path.join('/ci/work', 'omega-signing.log'), home: null });
        ctx.expect(signEvents.resolveLogPath({}, 'darwin'))
          .toEqual({ file: path.join(process.cwd(), 'logs', 'signing.log'), home: null });
      },
    },
    {
      name: 'the first emit creates the parent directory instead of dropping the event',
      run: (ctx) => {
        const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-sign-events-'));
        const target  = path.join(scratch, 'never-created', 'omega-signing.log');

        // Re-require the module so it resolves against our scratch path: this
        // exercises the real emit(), not a test-only seam.
        const resolved = require.resolve(eventsPath);
        delete require.cache[resolved];

        try {
          withEnv({ OMEGA_SIGN_LOG: target }, () => {
            const fresh = require(resolved);
            ctx.expect(fresh.getLogPath()).toBe(target);
            fresh.emit('sign-start', { file: 'App.exe', mode: 'thumbprint' });
          });

          ctx.expect(fs.existsSync(target)).toBe(true);
          const written = JSON.parse(fs.readFileSync(target, 'utf8').trim());
          ctx.expect(written.event).toBe('sign-start');
          ctx.expect(written.file).toBe('App.exe');
          ctx.expect(written.mode).toBe('thumbprint');
          ctx.expect(typeof written.ts).toBe('string');
        } finally {
          delete require.cache[resolved];
          require(resolved);   // restore the process-wide instance, under the env put back
          fs.rmSync(scratch, { recursive: true, force: true });
        }
      },
    },
    {
      name: 'a test run whose runner home is not a scratch writes no omega-signing.log there, and names no log',
      run: (ctx) => {
        // A folder outside .temp and the OS temp dir stands in for the box's real
        // home. Like the runner.log tee, emit writes nowhere there and says nothing:
        // a throw fails the case as surely as a file left behind.
        const home = fs.mkdtempSync(path.join(os.homedir(), 'omega-runner-real-'));
        const resolved = require.resolve(eventsPath);
        // The module resolves its path from process.env at require time, so the
        // env is set around a fresh require.
        delete require.cache[resolved];

        try {
          ctx.expect(runner.isScratchRunnerHome(home)).toBe(false);
          withEnv({ OMEGA_RUNNER_HOME: home, OMEGA_SIGN_LOG: undefined }, () => {
            const events = require(resolved);
            events.emit('sign-start', { file: 'App.exe', mode: 'thumbprint' });
            ctx.expect(fs.readdirSync(home)).toEqual([]);
            // sign-windows prints the path it reads here, so a log never written has none.
            ctx.expect(events.writtenLogPath()).toBeNull();
          });
        } finally {
          delete require.cache[resolved];
          require(resolved);   // restore the process-wide instance, under the env put back
          fs.rmSync(home, { recursive: true, force: true });
        }
      },
    },
  ],
});
