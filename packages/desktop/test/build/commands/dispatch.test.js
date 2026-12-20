// CLI structure tests: every alias has a command file, every command file is a function, bin is executable.

const path = require('path');
const fs = require('fs');

const build = require('../../../dist/build.js');
const assert = require('node:assert/strict');
const { describe, test, mkTmp, run, verbEnv } = require('@omega.js/desktop/test');
const { ENV_FILE } = require('../../../dist/vendor/devkit/env-file.js');
const root = build.getRootPath('main');

describe('CLI', () => {
  test('every alias has a corresponding command file', () => {
    // The devkit router exposes its resolved dispatch table as Main.config:
    // introspect it instead of scraping the cli.js source.
    const Main = require(path.join(root, 'dist', 'cli.js'));
    const { commandsDir, aliases, defaultCommand } = Main.config;

    // The default command is the router's BUILT-IN help, which dispatches without a command file.
    assert.strictEqual(defaultCommand, 'help');

    const commands = Object.keys(aliases);
    assert.ok(commands.length > (0));

    for (const cmd of commands) {
      const file = path.join(commandsDir, `${cmd}.js`);
      if (!fs.existsSync(file)) {
        throw new Error(`Command "${cmd}" registered in the alias table but no ${file} exists.`);
      }
    }
  });

  test('every command file exports a function', () => {
    const cmdDir = path.join(root, 'dist', 'commands');
    const files = fs.readdirSync(cmdDir).filter((f) => f.endsWith('.js'));
    assert.ok(files.length > (0));

    for (const file of files) {
      const fn = require(path.join(cmdDir, file));
      if (typeof fn !== 'function') {
        throw new Error(`commands/${file} does not export a function`);
      }
    }
  });

  test('bin/omega exists', () => {
    const binFile = path.join(root, 'bin', 'omega');
    assert.ok(fs.existsSync(binFile));
  });

  test('bin/omega is executable', (t) => {
    // NTFS has no execute bit, so the mode carries nothing to assert on a
    // Windows checkout; the existence case above still runs everywhere.
    if (process.platform === 'win32') return t.skip('NTFS has no execute bit: `stat.mode & 0o100` is meaningless on Windows');
    const stat = fs.statSync(path.join(root, 'bin', 'omega'));
    assert.notStrictEqual(stat.mode & 0o100, 0);
  });

  test('cli-run declares its value-less flags and claims neither --help nor --version (the router owns both)', () => {
    // The parse the bin really performs: --help and --version reach the alias
    // table and the router's generated help, never a built-in stub.
    const { BOOLEAN_FLAGS } = require(path.join(root, 'dist', 'cli-run.js'));
    const { parseArgv } = require('../../../dist/vendor/devkit/argv.js');
    const parse = (args) => parseArgv(args, { booleans: BOOLEAN_FLAGS });

    // A value-less flag never swallows the next positional.
    const extended = parse(['test', '--extended', 'test/build/commands/dispatch.test.js']);
    assert.strictEqual(extended.extended, true);
    assert.strictEqual(extended._.join(' '), 'test test/build/commands/dispatch.test.js');

    // A value flag keeps its value in the SPACE-separated form CI writes
    // (src/defaults/.github/workflows/build.yml).
    const signing = parse(['sign-windows', '--in', 'release', '--out', 'release/signed']);
    assert.strictEqual(signing.in, 'release');
    assert.strictEqual(signing.out, 'release/signed');
    assert.strictEqual(parse(['finalize-release', '--signed-dir', 'release/signed']).signedDir, 'release/signed');

    // Every value-LESS flag is declared, so none of them can eat the token
    // after it: `omega logs --tail runtime` keeps the log name.
    const tailed = parse(['logs', '--tail', 'runtime']);
    assert.strictEqual(tailed.tail, true);
    assert.strictEqual(tailed._.join(' '), 'logs runtime');

    // And --help reaches the router rather than a built-in.
    assert.strictEqual(parse(['deploy', '--help']).help, true);
  });

  test('the box verbs never read the project .env cascade', () => {
    // A signing box is a MACHINE: `runner` and `sign-windows` read the shell
    // and <runner home>\.env, nothing else. Run from a brand folder, the
    // project's GH_TOKEN would otherwise register the box's runners against
    // that token's orgs. Every other verb keeps the cascade.
    const { spawnSync } = require('child_process');

    const projectDir = mkTmp('omega-cli-env-');
    fs.writeFileSync(path.join(projectDir, ENV_FILE), 'GH_TOKEN="ghp_from_the_project"\n');
    const script = path.join(projectDir, 'boot.js');
    fs.writeFileSync(script, [
      `require(${JSON.stringify(path.join(root, 'dist', 'cli.js'))});`,
      'process.stdout.write(String(process.env.GH_TOKEN || \'(unset)\'));',
    ].join('\n'));

    // The child gets no token to find, and no real box home to read one
    // from: `runner`/`sign-windows` read `<runner home>/.env` at require
    // time, and this case must never touch the signing box's own file.
    const env = { ...process.env, OMEGA_RUNNER_HOME: path.join(projectDir, '.runner-home') };
    delete env.GH_TOKEN;
    const boot = (...argv) => spawnSync(process.execPath, [script, ...argv], { cwd: projectDir, env, encoding: 'utf8' });

    const built = boot('build');
    assert.strictEqual(built.status, 0);
    assert.strictEqual(built.stdout, 'ghp_from_the_project');

    // Both spellings the alias table takes: the bare verb and its `--` flag.
    for (const argv of [
      ['runner', 'status'], ['sign-windows', '--smoke'],
      ['--runner'], ['--runner', 'status'], ['--sign-windows', '--smoke'],
    ]) {
      const boxed = boot(...argv);
      assert.strictEqual(boxed.status, 0);
      if (boxed.stdout !== '(unset)') {
        throw new Error(`\`omega ${argv.join(' ')}\` applied the project .env (GH_TOKEN=${boxed.stdout}): the box reads only the shell and its own file.`);
      }
    }
  });

  test("the .env overlay the CLI loads is its verb's, whichever terminal it is typed in", () => {
    const projectDir = mkTmp('omega-cli-overlay-');
    for (const overlay of ['', '.development', '.testing', '.production']) fs.writeFileSync(path.join(projectDir, `${ENV_FILE}${overlay}`), `BRAND_PROBE="${overlay}"\n`);
    const boot = `require(${JSON.stringify(path.join(root, 'dist', 'cli.js'))}); process.stdout.write(process.env.BRAND_PROBE);`;
    const probe = (verb, env) => run(process.execPath, ['-e', boot, 'omega', verb], { cwd: projectDir, env: verbEnv(env) }).output;

    assert.strictEqual(probe('build', { TERM_PROGRAM: 'vscode' }), '.production');
    assert.strictEqual(probe('dev', { TERM_PROGRAM: 'iTerm.app' }), '.development');
    assert.strictEqual(probe('build', { TERM_PROGRAM: 'vscode', OMEGA_ENVIRONMENT: 'testing' }), '.testing');
  });

  test("the config overlay a verb composes is its verb's too, so a laptop never ships the development one", () => {
    const projectDir = mkTmp('omega-cli-config-');
    const config = (name) => `{ brand: { id: 'acme', name: '${name}' }, targets: { desktop: { type: 'desktop' } } }`;
    fs.mkdirSync(path.join(projectDir, 'config'));
    fs.writeFileSync(path.join(projectDir, 'config', 'omega.json5'), config('base'));
    for (const overlay of ['development', 'testing', 'production']) fs.writeFileSync(path.join(projectDir, 'config', `omega.${overlay}.json5`), `{ brand: { name: '${overlay}' } }`);
    const boot = `require(${JSON.stringify(path.join(root, 'dist', 'cli.js'))}); process.stdout.write(require(${JSON.stringify(path.join(root, 'dist', 'build.js'))}).getConfig().brand.name);`;
    const probe = (verb, env = {}) => run(process.execPath, ['-e', boot, 'omega', verb], { cwd: projectDir, env: verbEnv({ TERM_PROGRAM: 'vscode', OMEGA_HOME: path.join(projectDir, 'home'), ...env }) }).output;

    assert.deepStrictEqual(Object.fromEntries(['deploy', 'release', 'validate-certs', 'sign-windows', 'build', 'dev', 'test', 'clean'].map((verb) => [verb, probe(verb)])), {
      deploy: 'production', release: 'production', 'validate-certs': 'production', 'sign-windows': 'production', build: 'production',
      dev: 'development', test: 'testing', clean: 'development',
    });
    assert.strictEqual(probe('deploy', { OMEGA_ENVIRONMENT: 'testing' }), 'testing');
  });

  test('update: --dry-run reaches devkit runUpdate as dryRun, and a bare run installs', async () => {
    const devkitUpdate = require('../../../dist/vendor/devkit/update.js');
    const { BOOLEAN_FLAGS } = require(path.join(root, 'dist', 'cli-run.js'));
    const { parseArgv } = require('../../../dist/vendor/devkit/argv.js');
    const commandFile = path.join(root, 'dist', 'commands', 'update.js');

    // The command destructures runUpdate at load, so the stub lands before a fresh require
    async function run(args) {
      const original = devkitUpdate.runUpdate;
      const seen = [];
      devkitUpdate.runUpdate = async (options) => { seen.push(options); };
      delete require.cache[commandFile];
      try {
        await require(commandFile)(parseArgv(args, { booleans: BOOLEAN_FLAGS }));
      } finally {
        devkitUpdate.runUpdate = original;
        delete require.cache[commandFile];
      }
      assert.strictEqual(seen.length, 1);
      return seen[0];
    }

    assert.strictEqual((await run(['update', '--dry-run'])).dryRun, true);
    assert.strictEqual(Boolean((await run(['update'])).dryRun), false);
  });

  test('mirrored aliases: -t routes to test, -d routes to deploy', () => {
    const { aliases } = require(path.join(root, 'dist', 'cli.js')).config;
    assert.ok(aliases.test.includes('-t'), `expected ${JSON.stringify(aliases.test)} to include ${JSON.stringify('-t')}`);
    assert.ok(aliases.deploy.includes('-d'), `expected ${JSON.stringify(aliases.deploy)} to include ${JSON.stringify('-d')}`);
  });
});
