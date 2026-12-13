// Build-layer tests for the runner's box config: the <runner home>/.env every
// subcommand reads, the one walk install and config ask it through, and the
// private HOME each org's listener is handed.

// The suite may never act on a real box: runner.js freezes its home at require time,
// so the shared scratch redirect loads first. The guard case below pins it.
const { SCRATCH_HOME, SCRATCH_STARTUP_DIR } = require('../../../../dist/test/utils/runner-scratch.js');
const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, withEnv } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../../../dist/vendor/devkit/env-file.js');

describe('runner command: the box config walk and private HOME', () => {
  const step = steps();

  test('the suite can never touch a real box: RUNNER_HOME is a scratch under .temp', step(() => {
    // If this fails, STOP: every mutating case below would act on the home
    // it names. Nothing here asserts a value the module computed for itself:
    // the point is that the redirect above won the race with the require.
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    assert.strictEqual(runner.RUNNER_HOME, SCRATCH_HOME);
    assert.ok(runner.RUNNER_HOME.split(path.sep).includes('.temp'), `expected ${JSON.stringify(runner.RUNNER_HOME)} to sit under .temp`);

    // The Startup folder froze at require time the same way, and it is the
    // surface no home scopes: an unpinned one is the box's own.
    assert.strictEqual(runner.STARTUP_DIR, SCRATCH_STARTUP_DIR);
    assert.ok(runner.STARTUP_DIR.split(path.sep).includes('.temp'), `expected ${JSON.stringify(runner.STARTUP_DIR)} to sit under .temp`);

    // …and it is not the box's own home, by any of the names that home has.
    assert.notStrictEqual(runner.RUNNER_HOME, runner.defaultRunnerHome('win32', { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }));
    assert.notStrictEqual(runner.RUNNER_HOME, runner.defaultRunnerHome('darwin', {}));
    for (const real of [process.env.LOCALAPPDATA, process.env.APPDATA].filter(Boolean)) {
      assert.strictEqual(runner.RUNNER_HOME.startsWith(real), false);
    }
  }));

  test('the box owns its signing config: <runner home>/.env fills what the shell and CI did not set', step(() => {
    // The PIN, the cert, signtool, the token and the orgs belong to the MACHINE,
    // never to a brand's .env, and a value the shell or a CI job carries wins over
    // the file. An empty delivered value counts as absent (sanitize-signing-env's
    // rule), and an empty line in the file sets nothing.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    try {
      // No file yet: nothing happens, and the caller is told.
      const missing = runnerEnv.loadRunnerEnv({ home, env: {} });
      assert.strictEqual(missing.present, false);
      assert.strictEqual(missing.file, path.join(home, ENV_FILE));

      // install lays the template down ONCE.
      assert.strictEqual(runnerEnv.ensureRunnerEnvFile(home, 'runner install'), true);
      assert.strictEqual(runnerEnv.ensureRunnerEnvFile(home, 'runner install'), false);
      const template = jetpack.read(path.join(home, ENV_FILE));
      for (const key of runnerEnv.RUNNER_ENV_KEYS) assert.ok(template.includes(`${key}=""`), `expected ${JSON.stringify(template)} to include ${JSON.stringify(`${key}=""`)}`);

      // The template's empty values set nothing.
      const blank = {};
      assert.deepStrictEqual(runnerEnv.loadRunnerEnv({ home, env: blank }).applied, []);
      assert.deepStrictEqual(Object.keys(blank), []);

      jetpack.write(path.join(home, ENV_FILE), [
        'GH_TOKEN=ghp_from_the_box',
        `WIN_EV_TOKEN_PATH=${'a'.repeat(40)}`,
        'WIN_CSC_KEY_PASSWORD="pin with spaces"',
        'SIGNTOOL_PATH=',
        '# WIN_TIMESTAMP_URL=http://elsewhere',
      ].join('\n'));

      const env = { WIN_EV_TOKEN_PATH: 'b'.repeat(40), GH_TOKEN: '   ' };
      const result = runnerEnv.loadRunnerEnv({ home, env });
      assert.strictEqual(result.present, true);
      assert.deepStrictEqual(result.applied, ['GH_TOKEN', 'WIN_CSC_KEY_PASSWORD']);   // blank shell value = absent
      assert.deepStrictEqual(result.skipped, ['WIN_EV_TOKEN_PATH']);                  // shell wins
      assert.strictEqual(env.GH_TOKEN, 'ghp_from_the_box');
      assert.strictEqual(env.WIN_EV_TOKEN_PATH, 'b'.repeat(40));
      assert.strictEqual(env.WIN_CSC_KEY_PASSWORD, 'pin with spaces');
      assert.strictEqual('SIGNTOOL_PATH' in env, false);
      assert.strictEqual('WIN_TIMESTAMP_URL' in env, false);

      // The report names keys, never values.
      const report = runnerEnv.runnerEnvReport(env);
      assert.strictEqual(report.find((r) => r.key === 'GH_TOKEN').set, true);
      assert.strictEqual(report.find((r) => r.key === 'SIGNTOOL_PATH').set, false);
      assert.ok(!JSON.stringify(report).includes('ghp_from_the_box'), `expected ${JSON.stringify(JSON.stringify(report))} not to include ${JSON.stringify('ghp_from_the_box')}`);
    } finally {
      jetpack.remove(home);
    }
  }));

  test('a missing required key is asked for in a terminal, saved to the box .env, and refused without one', step(async () => {
    // The runner never boots half configured: interactive, the missing
    // required keys are prompted (secrets masked) and written back; off a
    // TTY, or when an answer is empty, the command refuses naming the file
    // and the keys. Optional keys are never asked for.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    try {
      // Off a TTY: refuse, and say which keys and which file.
      let threw;
      try {
        await runnerEnv.ensureRunnerConfig({ home, env: {}, interactive: false, prompt: {}, command: 'runner start' });
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes('GH_TOKEN, WIN_EV_TOKEN_PATH, WIN_CSC_KEY_PASSWORD, SIGNTOOL_PATH'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('GH_TOKEN, WIN_EV_TOKEN_PATH, WIN_CSC_KEY_PASSWORD, SIGNTOOL_PATH')}`);
      assert.ok(threw.message.includes(path.join(home, ENV_FILE)), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify(path.join(home, ENV_FILE))}`);
      assert.ok(threw.message.includes('no terminal'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('no terminal')}`);
      assert.strictEqual(jetpack.exists(path.join(home, ENV_FILE)), 'file');   // the template was laid down anyway

      // Only the signing scope: GH_TOKEN is not that caller's business.
      threw = undefined;
      try {
        await runnerEnv.ensureRunnerConfig({ home, env: { WIN_EV_TOKEN_PATH: 'f'.repeat(40) }, scopes: ['signing'], interactive: false, prompt: {}, command: 'sign-windows' });
      } catch (e) { threw = e; }
      assert.ok(threw.message.includes('WIN_CSC_KEY_PASSWORD, SIGNTOOL_PATH are not set'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('WIN_CSC_KEY_PASSWORD, SIGNTOOL_PATH are not set')}`);
      assert.ok(!threw.message.includes('GH_TOKEN'), `expected ${JSON.stringify(threw.message)} not to include ${JSON.stringify('GH_TOKEN')}`);

      // Interactive: each missing required key is asked once, secrets through
      // the masked prompt, and the answers land in the file AND the env.
      const asked = [];
      const fakePrompt = {
        input:    async ({ message, default: suggestion }) => { asked.push(['input', message, suggestion]); return message.startsWith('SIGNTOOL_PATH') ? (suggestion || 'C:/sdk/signtool.exe') : 'a'.repeat(40); },
        password: async ({ message }) => { asked.push(['password', message]); return message.startsWith('GH_TOKEN') ? 'ghp_answered' : '1234'; },
      };
      const env = { OMEGA_RUNNER_ORGS: 'acme' };
      const result = await runnerEnv.ensureRunnerConfig({ home, env, interactive: true, prompt: fakePrompt, command: 'runner start' });
      assert.deepStrictEqual(result.asked, ['GH_TOKEN', 'WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD', 'SIGNTOOL_PATH']);
      assert.deepStrictEqual(asked.map((a) => a[0]), ['password', 'input', 'password', 'input']);
      assert.strictEqual(asked.some((a) => a[1].startsWith('OMEGA_RUNNER_ORGS') || a[1].startsWith('WIN_TIMESTAMP_URL')), false);
      assert.strictEqual(env.GH_TOKEN, 'ghp_answered');
      assert.strictEqual(env.WIN_CSC_KEY_PASSWORD, '1234');

      const written = jetpack.read(path.join(home, ENV_FILE));
      assert.ok(written.includes('GH_TOKEN="ghp_answered"'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('GH_TOKEN="ghp_answered"')}`);               // every value double-quoted
      assert.ok(written.includes('WIN_CSC_KEY_PASSWORD="1234"'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('WIN_CSC_KEY_PASSWORD="1234"')}`);
      assert.ok(written.includes(`WIN_EV_TOKEN_PATH="${'a'.repeat(40)}"`), `expected ${JSON.stringify(written)} to include ${JSON.stringify(`WIN_EV_TOKEN_PATH="${'a'.repeat(40)}"`)}`);
      assert.ok(written.includes('# The token PIN'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('# The token PIN')}`);                       // comments survive
      assert.ok(written.includes('# WIN_TIMESTAMP_URL='), `expected ${JSON.stringify(written)} to include ${JSON.stringify('# WIN_TIMESTAMP_URL=')}`);                  // optional stays commented
      assert.strictEqual((written.match(/^GH_TOKEN=/gm) || []).length, 1);       // replaced in place, not appended

      // Satisfied now: nothing is asked again, from a fresh env read off the file.
      const again = await runnerEnv.ensureRunnerConfig({ home, env: {}, interactive: false, prompt: {}, command: 'runner start' });
      assert.deepStrictEqual(again.asked, []);

      // An empty answer to a required key is still a refusal.
      jetpack.write(path.join(home, ENV_FILE), 'GH_TOKEN=x\nWIN_EV_TOKEN_PATH=\nWIN_CSC_KEY_PASSWORD=\nSIGNTOOL_PATH=s\n');
      threw = undefined;
      try {
        await runnerEnv.ensureRunnerConfig({ home, env: {}, interactive: true, prompt: { input: async () => '  ', password: async () => '' }, command: 'runner start' });
      } catch (e) { threw = e; }
      assert.ok(threw.message.includes('WIN_EV_TOKEN_PATH, WIN_CSC_KEY_PASSWORD are not set'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('WIN_EV_TOKEN_PATH, WIN_CSC_KEY_PASSWORD are not set')}`);
      assert.ok(!threw.message.includes('no terminal'), `expected ${JSON.stringify(threw.message)} not to include ${JSON.stringify('no terminal')}`);

      // Every value is written double-quoted, so a PIN with spaces or a `#`
      // reads back whole and the file obeys the one .env quoting rule.
      runnerEnv.writeRunnerEnvValues(home, { WIN_CSC_KEY_PASSWORD: 'p in spaces #1', NEW_KEY: 'appended' }, 'runner config');
      const quoted = jetpack.read(path.join(home, ENV_FILE));
      assert.ok(quoted.includes('WIN_CSC_KEY_PASSWORD="p in spaces #1"'), `expected ${JSON.stringify(quoted)} to include ${JSON.stringify('WIN_CSC_KEY_PASSWORD="p in spaces #1"')}`);
      assert.ok(quoted.includes('NEW_KEY="appended"'), `expected ${JSON.stringify(quoted)} to include ${JSON.stringify('NEW_KEY="appended"')}`);
      const back = {};
      runnerEnv.loadRunnerEnv({ home, env: back });
      assert.strictEqual(back.WIN_CSC_KEY_PASSWORD, 'p in spaces #1');
      assert.strictEqual(back.NEW_KEY, 'appended');

      // A `"` is written raw and reads back whole. A quote followed by # would
      // not, so it is refused naming the key, never the value, file untouched.
      runnerEnv.writeRunnerEnvValues(home, { WIN_CSC_KEY_PASSWORD: 'p in "quotes"' }, 'runner config');
      delete back.WIN_CSC_KEY_PASSWORD;
      runnerEnv.loadRunnerEnv({ home, env: back });
      assert.strictEqual(back.WIN_CSC_KEY_PASSWORD, 'p in "quotes"');
      let refused;
      try { runnerEnv.writeRunnerEnvValues(home, { WIN_CSC_KEY_PASSWORD: 'p "x" #tail' }, 'runner config'); } catch (e) { refused = e; }
      assert.ok(refused.message.includes('WIN_CSC_KEY_PASSWORD'), `expected ${JSON.stringify(refused.message)} to include ${JSON.stringify('WIN_CSC_KEY_PASSWORD')}`);
      assert.ok(!refused.message.includes('#tail'), `expected ${JSON.stringify(refused.message)} not to include ${JSON.stringify('#tail')}`);
      assert.ok(jetpack.read(path.join(home, ENV_FILE)).includes('WIN_CSC_KEY_PASSWORD="p in "quotes""'), `expected ${JSON.stringify(jetpack.read(path.join(home, ENV_FILE)))} to include ${JSON.stringify('WIN_CSC_KEY_PASSWORD="p in "quotes""')}`);
    } finally {
      jetpack.remove(home);
    }
  }));

  test('install and config are ONE walk: every key is asked with the current value as its default', step(async () => {
    // A shell carrying an exported OMEGA_RUNNER_ORGS must not skip the orgs
    // question, nor a brand's GH_TOKEN configure the box. So EVERY key is asked,
    // every time, and the default is the file's value: not the shell's.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    try {
      jetpack.write(path.join(home, ENV_FILE), [
        'GH_TOKEN="ghp_saved"',
        'OMEGA_RUNNER_ORGS="acme"',
        `WIN_EV_TOKEN_PATH="${'a'.repeat(40)}"`,
        'WIN_CSC_KEY_PASSWORD="old-pin"',
        'SIGNTOOL_PATH="C:/sdk/signtool.exe"',
        'WIN_TIMESTAMP_URL=""',
      ].join('\n'));

      const asked = [];
      const prompt = {
        input:    async ({ message, default: current }) => { asked.push([message.split(' ')[0], current, message]); return ''; },
        password: async ({ message }) => { asked.push([message.split(' ')[0], undefined, message]); return ''; },
        checkbox: async (opts) => { asked.push(['OMEGA_RUNNER_ORGS', null, opts.message]); return ['acme']; },
      };
      // A developer's shell: an exported org list and a brand's token.
      const env = { OMEGA_RUNNER_ORGS: 'org1,org2,org3', GH_TOKEN: 'ghp_from_the_brand' };
      const result = await runnerEnv.reconfigureRunnerEnv({
        home, env, interactive: true, prompt,
        discoverOrgs: async () => ['acme', 'zed'], command: 'runner config',
      });

      // Every schema key of both scopes, in schema order, required or not.
      assert.deepStrictEqual(asked.map((a) => a[0]), [
        'GH_TOKEN', 'WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD', 'SIGNTOOL_PATH', 'WIN_TIMESTAMP_URL', 'OMEGA_RUNNER_ORGS',
      ]);
      // The file's value is the default; a secret never echoes, it says so instead.
      assert.strictEqual(asked.find((a) => a[0] === 'WIN_EV_TOKEN_PATH')[1], 'a'.repeat(40));
      assert.strictEqual(asked.find((a) => a[0] === 'SIGNTOOL_PATH')[1], 'C:/sdk/signtool.exe');
      assert.ok(asked.find((a) => a[0] === 'GH_TOKEN')[2].includes('Enter keeps the current value'), `expected ${JSON.stringify(asked.find((a) => a[0] === 'GH_TOKEN')[2])} to include ${JSON.stringify('Enter keeps the current value')}`);
      assert.ok(!asked.find((a) => a[0] === 'GH_TOKEN')[2].includes('ghp_saved'), `expected ${JSON.stringify(asked.find((a) => a[0] === 'GH_TOKEN')[2])} not to include ${JSON.stringify('ghp_saved')}`);

      // Enter everywhere: every key is still ANSWERED (and so rewritten
      // quoted), and the walk's answers: the box's own values: are what
      // the rest of the command sees.
      assert.deepStrictEqual(result.answers.sort(), ['GH_TOKEN', 'SIGNTOOL_PATH', 'WIN_CSC_KEY_PASSWORD', 'WIN_EV_TOKEN_PATH']);
      assert.strictEqual(env.GH_TOKEN, 'ghp_saved');
      assert.strictEqual(env.OMEGA_RUNNER_ORGS, 'acme');
      assert.ok(jetpack.read(path.join(home, ENV_FILE)).includes('GH_TOKEN="ghp_saved"'), `expected ${JSON.stringify(jetpack.read(path.join(home, ENV_FILE)))} to include ${JSON.stringify('GH_TOKEN="ghp_saved"')}`);

      // install runs that same walk, so it is asked the same way (its
      // source-text guard is the install-wiring case in verb.test.js).
      assert.strictEqual(typeof runnerEnv.reconfigureRunnerEnv, 'function');
    } finally {
      jetpack.remove(home);
    }
  }));

  test('a value only the shell carries is the current value, and Enter saves it: secret or not', step(async () => {
    // "Current" means current: a key only the shell delivered is offered as the
    // default, and accepting it writes it to the box's file, a secret as much as
    // a non-secret. The message says "current", not "saved": it may be neither.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    try {
      jetpack.write(path.join(home, ENV_FILE), [
        'GH_TOKEN=""',
        `WIN_EV_TOKEN_PATH=""`,
        'WIN_CSC_KEY_PASSWORD="1234"',
        'SIGNTOOL_PATH="C:/sdk/signtool.exe"',
      ].join('\n'));

      const asked = [];
      const env = { GH_TOKEN: 'ghp_from_the_shell', WIN_EV_TOKEN_PATH: 'e'.repeat(40) };
      const result = await runnerEnv.reconfigureRunnerEnv({
        home, env, interactive: true,
        prompt: {
          input:    async ({ message, default: current }) => { asked.push([message, current]); return ''; },   // Enter
          password: async ({ message }) => { asked.push([message, undefined]); return ''; },                   // Enter
          checkbox: async () => ['acme'],
        },
        discoverOrgs: async () => ['acme'], command: 'runner config',
      });

      // Offered as the default (secret: said, never echoed), and saved.
      assert.strictEqual(asked.find((a) => a[0].startsWith('WIN_EV_TOKEN_PATH'))[1], 'e'.repeat(40));
      assert.ok(asked.find((a) => a[0].startsWith('GH_TOKEN'))[0].includes('Enter keeps the current value'), `expected ${JSON.stringify(asked.find((a) => a[0].startsWith('GH_TOKEN'))[0])} to include ${JSON.stringify('Enter keeps the current value')}`);
      assert.ok(!asked.find((a) => a[0].startsWith('GH_TOKEN'))[0].includes('ghp_from_the_shell'), `expected ${JSON.stringify(asked.find((a) => a[0].startsWith('GH_TOKEN'))[0])} not to include ${JSON.stringify('ghp_from_the_shell')}`);

      assert.deepStrictEqual(result.answers.sort(), ['GH_TOKEN', 'OMEGA_RUNNER_ORGS', 'SIGNTOOL_PATH', 'WIN_CSC_KEY_PASSWORD', 'WIN_EV_TOKEN_PATH']);
      const written = jetpack.read(path.join(home, ENV_FILE));
      assert.ok(written.includes('GH_TOKEN="ghp_from_the_shell"'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('GH_TOKEN="ghp_from_the_shell"')}`);
      assert.ok(written.includes(`WIN_EV_TOKEN_PATH="${'e'.repeat(40)}"`), `expected ${JSON.stringify(written)} to include ${JSON.stringify(`WIN_EV_TOKEN_PATH="${'e'.repeat(40)}"`)}`);
      assert.ok(written.includes('WIN_CSC_KEY_PASSWORD="1234"'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('WIN_CSC_KEY_PASSWORD="1234"')}`);       // kept: rewritten with the same value, quoted
      assert.strictEqual((written.match(/^GH_TOKEN=/gm) || []).length, 1);
    } finally {
      jetpack.remove(home);
    }
  }));

  test('the walk rewrites every answered key, so a pre-quoting file comes back fully quoted', step(async () => {
    // Every value the walk ends with is written, the kept ones too, and the
    // writer serializes `KEY="value"`: one walk brings a file of bare
    // `KEY=value` lines up to the quoting rule without changing a value.
    const fs = require('fs');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = fs.mkdtempSync(path.join(SCRATCH_HOME, 'quoted-'));
    try {
      jetpack.write(path.join(home, ENV_FILE), [
        'GH_TOKEN=abc',                                  // written by the pre-quoting code
        'OMEGA_RUNNER_ORGS="acme"',
        `WIN_EV_TOKEN_PATH=${'a'.repeat(40)}`,
        'WIN_CSC_KEY_PASSWORD="old pin"',                // already quoted, spaces and all
        'SIGNTOOL_PATH=C:/sdk/signtool.exe',
        'WIN_TIMESTAMP_URL=http://timestamp.sectigo.com',
      ].join('\n'));

      // Enter on everything, the same fake prompts the walk cases above use.
      await runnerEnv.reconfigureRunnerEnv({
        home, env: {}, interactive: true,
        prompt: {
          input:    async ({ default: current }) => current || '',
          password: async () => '',
          checkbox: async () => ['acme'],
        },
        discoverOrgs: async () => ['acme'], command: 'runner config',
      });

      // Every KEY= line in the file is now KEY="…", commented ones included.
      const written = jetpack.read(path.join(home, ENV_FILE));
      const bare = written.split('\n').filter((line) => /^\s*[A-Z][A-Z0-9_]*\s*=/.test(line) && !/^[A-Z][A-Z0-9_]*="[^"]*"$/.test(line));
      assert.deepStrictEqual(bare, []);

      // …and not one value moved.
      const back = {};
      runnerEnv.loadRunnerEnv({ home, env: back });
      assert.strictEqual(back.GH_TOKEN, 'abc');
      assert.strictEqual(back.OMEGA_RUNNER_ORGS, 'acme');
      assert.strictEqual(back.WIN_EV_TOKEN_PATH, 'a'.repeat(40));
      assert.strictEqual(back.WIN_CSC_KEY_PASSWORD, 'old pin');
      assert.strictEqual(back.SIGNTOOL_PATH, 'C:/sdk/signtool.exe');
      assert.strictEqual(back.WIN_TIMESTAMP_URL, 'http://timestamp.sectigo.com');
      assert.strictEqual((written.match(/^GH_TOKEN=/gm) || []).length, 1);
    } finally {
      jetpack.remove(home);
    }
  }));

  test('the orgs checkbox lists orgs alphabetically and ticks the saved list, else this install\u2019s registered orgs, else nothing', step(async () => {
    // A token that administers 35 orgs must never register 35 runners on one
    // Enter, so nothing is ticked by default. What IS ticked: what the box
    // already answered, else what it already registered. The list is
    // alphabetical, case-insensitively, never GitHub's membership order.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const filled = (orgs) => [
      'GH_TOKEN="ghp_from_the_box"',
      `WIN_EV_TOKEN_PATH="${'a'.repeat(40)}"`,
      'WIN_CSC_KEY_PASSWORD="1234"',
      'SIGNTOOL_PATH="C:/sdk/signtool.exe"',
      `OMEGA_RUNNER_ORGS="${orgs}"`,
    ].join('\n');

    const walk = async (home, registeredOrgs) => {
      let choices;
      await runnerEnv.reconfigureRunnerEnv({
        home, env: {}, interactive: true, registeredOrgs,
        prompt: {
          input:    async ({ default: current }) => current || '',
          password: async () => '',
          checkbox: async (opts) => { choices = opts.choices; return ['Acme']; },
        },
        discoverOrgs: async () => ['Acme', 'zed', 'solo'], command: 'runner config',
      });
      return choices.map((c) => `${c.value}:${c.checked ? 'on' : 'off'}`);
    };

    const saved = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const installed = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    try {
      // 1. The saved list wins, case-insensitively.
      jetpack.write(path.join(saved, ENV_FILE), filled('acme, zed'));
      assert.deepStrictEqual(await walk(saved, ['solo']), ['Acme:on', 'solo:off', 'zed:on']);

      // 2. No saved list: what this install registered.
      jetpack.write(path.join(installed, ENV_FILE), filled(''));
      assert.deepStrictEqual(await walk(installed, ['zed']), ['Acme:off', 'solo:off', 'zed:on']);

      // 3. Neither: nothing ticked. One Enter registers nothing, by design.
      jetpack.write(path.join(fresh, ENV_FILE), filled(''));
      assert.deepStrictEqual(await walk(fresh, []), ['Acme:off', 'solo:off', 'zed:off']);
      assert.ok(jetpack.read(path.join(fresh, ENV_FILE)).includes('OMEGA_RUNNER_ORGS="Acme"'), `expected ${JSON.stringify(jetpack.read(path.join(fresh, ENV_FILE)))} to include ${JSON.stringify('OMEGA_RUNNER_ORGS="Acme"')}`);
    } finally {
      for (const home of [saved, installed, fresh]) jetpack.remove(home);
    }
  }));

  test('a runner with no org is not a runner: zero ticked refuses, and a token with no admin org skips the question', step(async () => {
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    try {
      jetpack.write(path.join(home, ENV_FILE), [
        'GH_TOKEN="ghp_from_the_box"',
        `WIN_EV_TOKEN_PATH="${'a'.repeat(40)}"`,
        'WIN_CSC_KEY_PASSWORD="1234"',
        'SIGNTOOL_PATH="C:/sdk/signtool.exe"',
      ].join('\n'));

      const keep = { input: async ({ default: current }) => current || '', password: async () => '' };

      // Everything unticked: refuse, naming the key. Nothing is written.
      let threw;
      try {
        await runnerEnv.reconfigureRunnerEnv({
          home, env: {}, interactive: true,
          prompt: { ...keep, checkbox: async () => [] },
          discoverOrgs: async () => ['Acme', 'zed'], command: 'runner config',
        });
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes('OMEGA_RUNNER_ORGS'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('OMEGA_RUNNER_ORGS')}`);
      const back = {};
      runnerEnv.loadRunnerEnv({ home, env: back });
      assert.strictEqual(back.OMEGA_RUNNER_ORGS, undefined);

      // A token that administers nothing: one warn line, no question, no refusal.
      const logged = [];
      const logger = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]) };
      const env = {};
      const result = await runnerEnv.reconfigureRunnerEnv({
        home, env, interactive: true, logger,
        prompt: { ...keep, checkbox: async () => { throw new Error('nothing to tick'); } },
        discoverOrgs: async () => [], command: 'runner config',
      });
      assert.strictEqual(result.orgs, null);
      assert.deepStrictEqual(result.adminOrgs, []);                       // asked GitHub, got nothing: install need not ask again
      assert.strictEqual(env.OMEGA_RUNNER_ORGS, undefined);
      assert.ok(logged.filter((l) => l[0] === 'warn').map((l) => l[1]).join('\n').includes('admin'), `expected ${JSON.stringify(logged.filter((l) => l[0] === 'warn').map((l) => l[1]).join('\n'))} to include ${JSON.stringify('admin')}`);
    } finally {
      jetpack.remove(home);
    }
  }));

  test('off a TTY the walk asks nothing: install refuses only for a missing required key, config refuses outright', step(async () => {
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    try {
      jetpack.write(path.join(home, ENV_FILE), [
        'GH_TOKEN="ghp_from_the_box"',
        `WIN_EV_TOKEN_PATH="${'a'.repeat(40)}"`,
        'WIN_CSC_KEY_PASSWORD="1234"',
        'SIGNTOOL_PATH="C:/sdk/signtool.exe"',
      ].join('\n'));

      // CI has no keyboard: nothing is asked, nothing is discovered, and a
      // blank OMEGA_RUNNER_ORGS still means every org the token administers.
      let discovered = false;
      const env = {};
      const result = await runnerEnv.reconfigureRunnerEnv({
        home, env, interactive: false, prompt: {},
        discoverOrgs: async () => { discovered = true; return ['Acme']; }, command: 'runner install',
      });
      assert.deepStrictEqual(result.answers, []);
      assert.strictEqual(discovered, false);                    // no terminal, no question, no API call
      assert.strictEqual(result.adminOrgs, null);               // nothing discovered, so install discovers for itself
      assert.strictEqual(env.OMEGA_RUNNER_ORGS, undefined);

      const all = runner.selectRunnerOrgs(['Acme', 'zed'], env.OMEGA_RUNNER_ORGS);
      assert.deepStrictEqual(all.orgs, ['Acme', 'zed']);
      assert.strictEqual(all.filtered, false);

      // An org in the list the token does not administer is named, not registered.
      const partial = runner.selectRunnerOrgs(['Acme'], 'acme, ghost');
      assert.deepStrictEqual(partial.orgs, ['Acme']);
      assert.deepStrictEqual(partial.unmatched, ['ghost']);

      // A required key missing off a TTY still refuses, naming the file and the keys.
      jetpack.write(path.join(home, ENV_FILE), 'GH_TOKEN="ghp_from_the_box"\n');
      let threw;
      try {
        await runnerEnv.reconfigureRunnerEnv({ home, env: {}, interactive: false, prompt: {}, command: 'runner install' });
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes('WIN_EV_TOKEN_PATH, WIN_CSC_KEY_PASSWORD, SIGNTOOL_PATH'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('WIN_EV_TOKEN_PATH, WIN_CSC_KEY_PASSWORD, SIGNTOOL_PATH')}`);
      assert.ok(threw.message.includes(path.join(home, ENV_FILE)), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify(path.join(home, ENV_FILE))}`);
      assert.ok(threw.message.includes('no terminal'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('no terminal')}`);

      // `config` has nothing to ask WITH, so it refuses even fully configured.
      threw = undefined;
      try {
        await runnerEnv.reconfigureRunnerEnv({ home, env: {}, interactive: false, prompt: {}, requireTerminal: true, command: 'runner config' });
      } catch (e) { threw = e; }
      assert.ok(threw.message.includes(path.join(home, ENV_FILE)), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify(path.join(home, ENV_FILE))}`);
      assert.ok(threw.message.includes('interactive terminal'), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify('interactive terminal')}`);
    } finally {
      jetpack.remove(home);
    }
  }));

  test('`runner config` re-asks every key with the saved value as its default, and Enter keeps a saved secret', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // install and start ask only for what is MISSING; `config` is how a
    // value that is already there gets CHANGED. Both scopes, every key,
    // then the orgs checkbox with the current list ticked.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    try {
      jetpack.write(path.join(home, ENV_FILE), [
        'GH_TOKEN=ghp_old',
        'OMEGA_RUNNER_ORGS=acme',
        `WIN_EV_TOKEN_PATH=${'a'.repeat(40)}`,
        'WIN_CSC_KEY_PASSWORD=old-pin',
        'SIGNTOOL_PATH=C:/sdk/signtool.exe',
        'WIN_TIMESTAMP_URL=',
      ].join('\n'));
      jetpack.write(path.join(home, 'config.json'), { registeredOrgs: ['acme'] });

      const asked  = [];
      const logged = [];
      const logger = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
      let choices;
      const prompt = {
        input:    async ({ message, default: current }) => { asked.push(['input', message, current]); return message.startsWith('WIN_TIMESTAMP_URL') ? 'http://ts.example' : (current || ''); },
        password: async ({ message }) => { asked.push(['password', message]); return message.startsWith('GH_TOKEN') ? 'ghp_new' : ''; },
        checkbox: async (opts) => { asked.push(['checkbox', opts.message]); choices = opts.choices; return ['acme', 'zed']; },
      };

      await runner({
        _: ['runner', 'config'],
        _home: home, _env: {}, _logger: logger, _prompt: prompt, _interactive: true,
        _discoverOrgs: async () => ['acme', 'zed'],
      });

      // Every key of both scopes, in file order: the orgs checkbox IS the orgs question.
      assert.deepStrictEqual(asked.map((a) => a[1].split(' ')[0]), [
        'GH_TOKEN', 'WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD', 'SIGNTOOL_PATH', 'WIN_TIMESTAMP_URL', 'OMEGA_RUNNER_ORGS',
      ]);
      assert.strictEqual(asked.find((a) => a[1].startsWith('WIN_EV_TOKEN_PATH'))[2], 'a'.repeat(40));   // current value is the default
      assert.ok(asked.find((a) => a[1].startsWith('WIN_CSC_KEY_PASSWORD'))[1].includes('Enter keeps the current value'), `expected ${JSON.stringify(asked.find((a) => a[1].startsWith('WIN_CSC_KEY_PASSWORD'))[1])} to include ${JSON.stringify('Enter keeps the current value')}`);

      const written = jetpack.read(path.join(home, ENV_FILE));
      assert.ok(written.includes('GH_TOKEN="ghp_new"'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('GH_TOKEN="ghp_new"')}`);                 // changed
      assert.ok(written.includes('WIN_CSC_KEY_PASSWORD="old-pin"'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('WIN_CSC_KEY_PASSWORD="old-pin"')}`);     // empty answer keeps the secret, rewritten in place quoted
      assert.ok(written.includes('WIN_TIMESTAMP_URL="http://ts.example"'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('WIN_TIMESTAMP_URL="http://ts.example"')}`);
      assert.ok(written.includes('OMEGA_RUNNER_ORGS="acme,zed"'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('OMEGA_RUNNER_ORGS="acme,zed"')}`);
      assert.strictEqual((written.match(/^GH_TOKEN=/gm) || []).length, 1);

      // The current list is ticked; the rest are not.
      assert.deepStrictEqual(choices.map((c) => `${c.value}:${c.checked ? 'on' : 'off'}`), ['acme:on', 'zed:off']);

      // The new list is not the registered one, so say what applies it.
      assert.ok(logged.map((l) => l[1]).join('\n').includes('npx omega runner install'), `expected ${JSON.stringify(logged.map((l) => l[1]).join('\n'))} to include ${JSON.stringify('npx omega runner install')}`);

      // Off a TTY there is nothing to ask with: refuse, naming the file.
      let threw;
      try {
        await runner({ _: ['runner', 'config'], _home: home, _env: {}, _logger: logger, _prompt: {}, _interactive: false });
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);
      assert.ok(threw.message.includes(path.join(home, ENV_FILE)), `expected ${JSON.stringify(threw.message)} to include ${JSON.stringify(path.join(home, ENV_FILE))}`);
    } finally {
      jetpack.remove(home);
    }
  })));

  test('`runner config` saves the retyped keys BEFORE the orgs question, and names an org the token no longer administers', step(() => withEnv({ OMEGA_RUNNER_FORCE: '1' }, async () => {
    // The orgs step can refuse (nothing ticked, a token that cannot list,
    // a Ctrl-C). None of that may cost the operator the keys they just
    // retyped: those are written the moment they are answered.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runner = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands', 'runner.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    try {
      jetpack.write(path.join(home, ENV_FILE), [
        'GH_TOKEN=ghp_old',
        'OMEGA_RUNNER_ORGS=acme,ghost',
        `WIN_EV_TOKEN_PATH=${'a'.repeat(40)}`,
        'WIN_CSC_KEY_PASSWORD=old-pin',
        'SIGNTOOL_PATH=C:/sdk/signtool.exe',
        'WIN_TIMESTAMP_URL=',
      ].join('\n'));

      const logged = [];
      const logger = { log: (m) => logged.push(['log', String(m)]), warn: (m) => logged.push(['warn', String(m)]), error: (m) => logged.push(['error', String(m)]) };
      const prompt = {
        input:    async ({ message, default: current }) => (message.startsWith('WIN_EV_TOKEN_PATH') ? 'b'.repeat(40) : (current || '')),
        password: async ({ message }) => (message.startsWith('GH_TOKEN') ? 'ghp_new' : ''),
        checkbox: async () => { throw new Error('the operator hit Ctrl-C'); },
      };

      let threw;
      try {
        await runner({
          _: ['runner', 'config'],
          _home: home, _env: {}, _logger: logger, _prompt: prompt, _interactive: true,
          _discoverOrgs: async () => ['acme', 'zed'],
        });
      } catch (e) { threw = e; }
      assert.notStrictEqual(threw, undefined);

      // Everything answered before the refusal survived it.
      const written = jetpack.read(path.join(home, ENV_FILE));
      assert.ok(written.includes('GH_TOKEN="ghp_new"'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('GH_TOKEN="ghp_new"')}`);
      assert.ok(written.includes(`WIN_EV_TOKEN_PATH="${'b'.repeat(40)}"`), `expected ${JSON.stringify(written)} to include ${JSON.stringify(`WIN_EV_TOKEN_PATH="${'b'.repeat(40)}"`)}`);
      assert.ok(written.includes('WIN_CSC_KEY_PASSWORD="old-pin"'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('WIN_CSC_KEY_PASSWORD="old-pin"')}`);   // Enter kept it, rewritten in place quoted
      assert.ok(written.includes('OMEGA_RUNNER_ORGS=acme,ghost'), `expected ${JSON.stringify(written)} to include ${JSON.stringify('OMEGA_RUNNER_ORGS=acme,ghost')}`);     // the question never finished

      // The saved list named an org the token cannot admin any more: said once, before the checkbox.
      const warns = logged.filter((l) => l[0] === 'warn').map((l) => l[1]).join('\n');
      assert.ok(warns.includes('ghost'), `expected ${JSON.stringify(warns)} to include ${JSON.stringify('ghost')}`);
      assert.ok(warns.includes('no longer administers'), `expected ${JSON.stringify(warns)} to include ${JSON.stringify('no longer administers')}`);
    } finally {
      jetpack.remove(home);
    }
  })));

  test('the runner gets a private HOME: `<runner home>/home` with a real .gitconfig, delivered by the runner dir\'s .env', step(() => {
    // actions/checkout copies `$HOME/.gitconfig` with @actions/io, which makes a
    // SYMLINK source a Windows junction, invalid for a FILE. The box's
    // `~/.gitconfig` is a dotfiles symlink and must stay one, so the runner
    // gets a HOME of its own, holding a real file.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const runnerDir = path.join(home, 'actions-runner-acme');
    try {
      jetpack.dir(runnerDir);
      assert.strictEqual(runnerEnv.runnerPrivateHome(home), path.join(home, 'home'));

      const result = runnerEnv.ensureRunnerPrivateHome(home);
      assert.strictEqual(result.home, path.join(home, 'home'));
      assert.strictEqual(result.written, true);
      // The exact bytes, hard-coded: the ONE setting the workflows rely on.
      assert.strictEqual(fs.readFileSync(path.join(home, 'home', '.gitconfig'), 'utf8'), '[core]\n\tautocrlf = false\n');

      // The listener reads `<runner dir>/.env` at startup and hands it to
      // every job, so one line delivers it to the detached spawn and the
      // Startup shortcut alike. Bare, never quoted: the runner takes the
      // rest of the line as the value, quotes included.
      const file = runnerEnv.ensureRunnerDirEnv(runnerDir, { HOME: result.home });
      assert.strictEqual(file, path.join(runnerDir, ENV_FILE));
      assert.strictEqual(fs.readFileSync(file, 'utf8'), `HOME=${path.join(home, 'home')}\n`);
    } finally {
      jetpack.remove(home);
    }
  }));

  test('a second ensure changes nothing: the home, the .gitconfig and the .env come back byte-equal', step(() => {
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const runnerDir = path.join(home, 'actions-runner-acme');
    try {
      jetpack.dir(runnerDir);
      const first = runnerEnv.ensureRunnerPrivateHome(home);
      runnerEnv.ensureRunnerDirEnv(runnerDir, { HOME: first.home });
      const gitconfig = fs.readFileSync(path.join(first.home, '.gitconfig'), 'utf8');
      const env = fs.readFileSync(path.join(runnerDir, ENV_FILE), 'utf8');

      const second = runnerEnv.ensureRunnerPrivateHome(home);
      runnerEnv.ensureRunnerDirEnv(runnerDir, { HOME: second.home });

      assert.strictEqual(second.written, false);
      assert.strictEqual(fs.readFileSync(path.join(first.home, '.gitconfig'), 'utf8'), gitconfig);
      assert.strictEqual(fs.readFileSync(path.join(runnerDir, ENV_FILE), 'utf8'), env);
    } finally {
      jetpack.remove(home);
    }
  }));

  test('an existing runner .env keeps its other lines and gains exactly ONE HOME line, in the endings it already uses', step(() => {
    // The file GitHub documents for proxy settings. A box that carries one
    // must keep it: this write adds a line, it does not own the file.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const runnerDir = path.join(home, 'actions-runner-acme');
    try {
      jetpack.dir(runnerDir);
      fs.writeFileSync(path.join(runnerDir, ENV_FILE), 'https_proxy=http://proxy:8080\r\nHOME=C:\\stale\r\nno_proxy=localhost\r\n');

      const privateHome = runnerEnv.runnerPrivateHome(home);
      runnerEnv.ensureRunnerDirEnv(runnerDir, { HOME: privateHome });
      const contents = fs.readFileSync(path.join(runnerDir, ENV_FILE), 'utf8');

      assert.strictEqual(contents, `https_proxy=http://proxy:8080\r\nHOME=${privateHome}\r\nno_proxy=localhost\r\n`);
      assert.strictEqual(contents.split(/\r?\n/).filter((line) => line.startsWith('HOME=')).length, 1);
    } finally {
      jetpack.remove(home);
    }
  }));

  test('a runner .env with no HOME line gains one on the line after the last, never after a blank one', step(() => {
    // The file ends with a newline, as a written file does. Splitting that
    // leaves a trailing empty element, and appending after it puts the key
    // below a blank line: legal to read back, but not a file anyone wants
    // to look at, and it grows a second blank line per rewrite.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const runnerDir = path.join(home, 'actions-runner-acme');
    try {
      jetpack.dir(runnerDir);
      fs.writeFileSync(path.join(runnerDir, ENV_FILE), 'https_proxy=http://proxy:8080\r\nno_proxy=localhost\r\n');

      const privateHome = runnerEnv.runnerPrivateHome(home);
      runnerEnv.ensureRunnerDirEnv(runnerDir, { HOME: privateHome });
      const first = fs.readFileSync(path.join(runnerDir, ENV_FILE), 'utf8');
      assert.strictEqual(first, `https_proxy=http://proxy:8080\r\nno_proxy=localhost\r\nHOME=${privateHome}\r\n`);

      // And a second call is the same bytes: nothing appended, no line grown.
      runnerEnv.ensureRunnerDirEnv(runnerDir, { HOME: privateHome });
      assert.strictEqual(fs.readFileSync(path.join(runnerDir, ENV_FILE), 'utf8'), first);
    } finally {
      jetpack.remove(home);
    }
  }));

  test('a .gitconfig that is not the one this command writes is LEFT alone, and said so', step(() => {
    // A human may have edited it on the box. Overwriting someone's file to
    // deliver one setting is never the trade.
    const fs = require('fs');
    const os = require('os');
    const jetpack = require('fs-jetpack');
    const runnerEnv = require(path.join(__dirname, '..', '..', '..', '..', 'dist', 'utils', 'runner-env.js'));

    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'omega-runner-home-'));
    const mine = '[core]\n\tautocrlf = false\n[user]\n\tname = The Box\n';
    const logged = [];
    try {
      jetpack.dir(runnerEnv.runnerPrivateHome(home));
      fs.writeFileSync(path.join(runnerEnv.runnerPrivateHome(home), '.gitconfig'), mine);

      const result = runnerEnv.ensureRunnerPrivateHome(home, { logger: { log: (m) => logged.push(String(m)), warn: (m) => logged.push(String(m)) } });

      assert.strictEqual(result.written, false);
      assert.strictEqual(fs.readFileSync(path.join(result.home, '.gitconfig'), 'utf8'), mine);
      assert.ok(logged.join('\n').includes(path.join(result.home, '.gitconfig')), `expected ${JSON.stringify(logged.join('\n'))} to include ${JSON.stringify(path.join(result.home, '.gitconfig'))}`);
    } finally {
      jetpack.remove(home);
    }
  }));
});
