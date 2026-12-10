// runner-env-write tests: the box .env writer rewrites a key in place, one line
// per key, and every case runs against its own temp home, never the box's.

// The scratch redirect loads first: it marks this process a test run, which is
// what arms the real-home refusals the refusal cases pin.
const { FILLED } = require('../../utils/runner-scratch.js');
const path = require('path');
const fs = require('fs');
const os = require('os');
const jetpack = require('fs-jetpack');
const runnerEnv = require('../../../utils/runner-env.js');
const defineCases = require('@omega.js/devkit/test/define-cases');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');
const { withEnv } = require('@omega.js/devkit/test/with-env');
const { ENV_FILE } = require('@omega.js/devkit/env-file');

module.exports = defineCases({
  type: 'group',
  layer: 'build',
  description: 'runner-env writeRunnerEnvValues',
  tests: [
    {
      name: 'a write replaces every line assigning the key, a placeholder above a set line included',
      run: (ctx) => {
        // dotenv reads a key's LAST line, so a later line left behind would
        // win over the new value and the read-back would refuse the write.
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
        try {
          jetpack.write(path.join(home, ENV_FILE), '# GH_TOKEN=""\nGH_TOKEN="old"\nSIGNTOOL_PATH="s"\n');
          runnerEnv.writeRunnerEnvValues(home, { GH_TOKEN: 'new' }, 'runner config');

          const written = jetpack.read(path.join(home, ENV_FILE));
          ctx.expect((written.match(/^\s*#?\s*GH_TOKEN\s*=/gm) || []).length).toBe(1);
          ctx.expect(written).toContain('SIGNTOOL_PATH="s"');
          const back = {};
          runnerEnv.loadRunnerEnv({ home, env: back });
          ctx.expect(back.GH_TOKEN).toBe('new');
        } finally {
          jetpack.remove(home);
        }
      },
    },
    {
      name: 'a write replaces a later export or indented assignment of the key',
      run: (ctx) => {
        for (const later of ['export GH_TOKEN="b"', '  GH_TOKEN="b"']) {
          const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
          try {
            jetpack.write(path.join(home, ENV_FILE), `GH_TOKEN="a"\n${later}\n`);
            runnerEnv.writeRunnerEnvValues(home, { GH_TOKEN: 'new' }, 'runner config');

            const written = jetpack.read(path.join(home, ENV_FILE));
            ctx.expect((written.match(/^\s*(?:export\s+)?GH_TOKEN\s*=/gm) || []).length).toBe(1);
            const back = {};
            runnerEnv.loadRunnerEnv({ home, env: back });
            ctx.expect(back.GH_TOKEN).toBe('new');
          } finally {
            jetpack.remove(home);
          }
        }
      },
    },
    {
      name: 'a write replaces a multi-line quoted value whole',
      run: (ctx) => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
        try {
          jetpack.write(path.join(home, ENV_FILE), 'GH_TOKEN="first\nsecond"\nSIGNTOOL_PATH="s"\n');
          runnerEnv.writeRunnerEnvValues(home, { GH_TOKEN: 'new' }, 'runner config');

          const written = jetpack.read(path.join(home, ENV_FILE));
          ctx.expect(written).toBe('GH_TOKEN="new"\nSIGNTOOL_PATH="s"\n');
        } finally {
          jetpack.remove(home);
        }
      },
    },
    {
      name: 'a test run refuses to lay down a .env in a runner home that is not a scratch',
      run: async (ctx) => {
        // A folder outside .temp and the OS temp dir stands in for the box's real
        // home. The env is filled so nothing is missing: the home is the only
        // reason left to refuse, and the folder must come out as it went in.
        const home = fs.mkdtempSync(path.join(os.homedir(), 'omega-runner-real-'));
        try {
          ctx.expect(runnerEnv.isScratchRunnerHome(home)).toBe(false);

          let threw;
          try {
            await runnerEnv.ensureRunnerConfig({ home, env: { ...FILLED }, interactive: false, prompt: {}, command: 'runner start' });
          } catch (e) { threw = e; }
          ctx.expect(threw).toBeDefined();
          ctx.expect(threw.message).toContain('Refusing `runner start`');
          ctx.expect(threw.message).toContain('OMEGA_ENVIRONMENT=testing');
          ctx.expect(threw.message).toContain(home);
          ctx.expect(jetpack.list(home)).toEqual([]);
        } finally {
          jetpack.remove(home);
        }
      },
    },
    {
      name: 'a test run refuses to change a .env already in a runner home that is not a scratch',
      run: (ctx) => {
        const home = fs.mkdtempSync(path.join(os.homedir(), 'omega-runner-real-'));
        const before = 'GH_TOKEN="from-the-box"\nSIGNTOOL_PATH="s"\n';
        try {
          jetpack.write(path.join(home, ENV_FILE), before);

          let threw;
          try {
            runnerEnv.writeRunnerEnvValues(home, { GH_TOKEN: 'from-a-test' }, 'runner config');
          } catch (e) { threw = e; }
          ctx.expect(threw).toBeDefined();
          ctx.expect(threw.message).toContain('Refusing `runner config`');
          ctx.expect(threw.message).toContain('OMEGA_ENVIRONMENT=testing');
          ctx.expect(threw.message).toContain(home);
          ctx.expect(jetpack.read(path.join(home, ENV_FILE))).toBe(before);
        } finally {
          jetpack.remove(home);
        }
      },
    },
    {
      name: 'a write that names no command throws before the file is touched, on a scratch home too',
      run: (ctx) => {
        const home = makeTempDir('omega-runner-home-');
        const before = 'GH_TOKEN="old"\n';
        try {
          home.write(ENV_FILE, before);
          for (const command of [undefined, '']) {
            let threw;
            try {
              runnerEnv.writeRunnerEnvValues(home.cwd(), { GH_TOKEN: 'new' }, command);
            } catch (e) { threw = e; }
            ctx.expect(threw).toBeDefined();
            ctx.expect(threw.message).toContain('needs the command that was run');
          }
          ctx.expect(home.read(ENV_FILE)).toBe(before);
        } finally {
          home.remove();
        }
      },
    },
    {
      name: 'a refusal reached through sign-windows names sign-windows, not a runner subcommand',
      run: async (ctx) => {
        // --verify-only keeps the run from signing even past the config step.
        const signWindows = require('../../../commands/sign-windows.js');
        const home = fs.mkdtempSync(path.join(os.homedir(), 'omega-runner-real-'));
        const inDir = makeTempDir('omega-sign-in-');
        const target = inDir.path('App.exe');
        inDir.write('App.exe', 'MZ');
        try {
          // sign-windows reads its runner home from process.env and takes no seam for it.
          let threw;
          await withEnv({ OMEGA_RUNNER_HOME: home }, async () => {
            try {
              await signWindows({ target, 'verify-only': true });
            } catch (e) { threw = e; }
          });
          ctx.expect(threw).toBeDefined();
          ctx.expect(threw.message).toContain('Refusing `sign-windows`');
          ctx.expect(threw.message).toContain(home);
          ctx.expect(threw.message).not.toContain('runner config');
          ctx.expect(jetpack.list(home)).toEqual([]);
        } finally {
          jetpack.remove(home);
          inDir.remove();
        }
      },
    },
  ],
});
