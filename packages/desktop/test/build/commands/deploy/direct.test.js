// Build-layer test for `omega deploy --direct`'s platform guard. The local lane is a
// FLAG, never a detection (a linked brand packs its frameworks into the snapshot the
// runner installs, and keeps the CI lane), and a local publish builds only what THIS
// machine can: Electron cross-building is what the CI matrix is for, so a
// `--platforms` naming anything else is refused by name. The laptop and the runner are
// ONE pipeline in two environments, so one case reads the workflow's command,
// the script it expands to and the call `--direct` makes from the files themselves.

const fs = require('fs');
const path = require('path');
const { stripVTControlCharacters } = require('node:util');
const assert = require('node:assert/strict');
const { describe, test, steps, stubModule, captureConsole, writeTree } = require('@omega.js/desktop/test');
const attachLogFile = require('../../../../dist/vendor/devkit/attach-log-file.js');
const deployRecord = require('../../../../dist/vendor/devkit/deploy-record.js');
const { inProject } = require('../../../lib/_in-project.js');

const COMMANDS = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands');
const DEPLOY = path.join(COMMANDS, 'deploy.js');
const WORKFLOW = path.join(__dirname, '..', '..', '..', '..', 'dist', 'defaults', '.github', 'workflows', 'build.yml');

// The scripts every target gets from the scaffold, derived the one way the
// scaffold derives them: expanding the workflow's command through THESE is what ties
// the runner's step to the verb this laptop runs.
const SCRIPTS = require('../../../../dist/vendor/devkit/verb-scripts.js').projectScripts(require(path.join(__dirname, '..', '..', '..', '..', 'package.json')));

const { directPlatform } = require(DEPLOY);

/**
 * The publishing legs of the CI build, read from the workflow the scaffold
 * writes: the mac and linux steps, which are the ones that publish (windows
 * packages unsigned and `finalize-release` closes its release). A step's own
 * command is ONE line; the `run: |` blocks around them are the leg's setup
 * (decoding the signing assets, installing snapcraft), never the publish.
 *
 * @returns {Array<{ os: string, command: string }>} Every publishing leg's command, in file order.
 */
function ciPublishLegs() {
  const lines = fs.readFileSync(WORKFLOW, 'utf8').split('\n').map((line) => line.trim());
  const legs = [];
  let os = null;

  for (const line of lines) {
    // A `- ` opens the next step, so the leg an `if:` names ends there.
    if (line.startsWith('- ')) os = null;

    const gate = /^(?:- )?if: matrix\.os == '(macos-latest|ubuntu-latest)'$/.exec(line);
    if (gate) os = gate[1];

    const run = /^(?:- )?run: (.+)$/.exec(line);
    if (os && run && run[1] !== '|') legs.push({ os, command: run[1] });
  }

  return legs;
}

/**
 * Run `omega deploy --direct` in the desktop target of a staged brand with this releases switch.
 * The scaffold (an install) and the publish (a signed build) are stand-ins: each takes minutes.
 * @param {object} t - The case's context.
 * @param {object|boolean} releases - The target's `releases`.
 * @param {object} [options] - More of the verb's options.
 * @returns {Promise<{ lines: string[], published: number }>} Every line the verb printed, in order, and how often it published.
 */
async function deployDirect(t, releases, options = {}) {
  const brandRoot = writeTree({
    'package.json': '{ "name": "acme-brand", "version": "1.0.0" }',
    'config/omega.json5': JSON.stringify({
      brand: { id: 'acme', name: 'Acme' },
      repo: { provider: 'github', owner: 'Acme-Org' },
      targets: { desktop: { type: 'desktop', releases } },
    }),
    'targets/desktop/package.json': '{ "name": "acme-desktop", "version": "1.0.0" }',
  }, 'desktop-direct-');
  const lines = captureConsole(t, ['log', 'info', 'warn', 'error']);
  let published = 0;

  await inProject(path.join(brandRoot, 'targets', 'desktop'), async () => {
    const restores = [
      stubModule(path.join(COMMANDS, 'lib', 'ensure-target.js'), { ensureTarget: async () => {} }),
      stubModule(path.join(COMMANDS, 'publish.js'), async () => { published += 1; }),
      // The verb tees this process' writers, through the copy this run loaded
      require('../../../../dist/vendor/devkit/attach-log-file.js').mark(),
    ];

    try {
      await require(DEPLOY)({ direct: true, ...options });
    } finally {
      for (const restore of restores) restore();
    }
  }, 'build.js');

  return { lines: lines.map(stripVTControlCharacters), published };
}

describe('deploy --direct: the host platform, and only the host platform', () => {
  const step = steps();

  test('no --platforms builds the host, in the workflow input vocabulary', step(() => {
    assert.strictEqual(directPlatform(undefined, 'darwin'), 'mac');
    assert.strictEqual(directPlatform(undefined, 'win32'), 'windows');
    assert.strictEqual(directPlatform(undefined, 'linux'), 'linux');
  }));

  test('the host platform in OMEGA\'s own vocabulary is accepted, in any case', step(() => {
    assert.strictEqual(directPlatform('mac', 'darwin'), 'mac');
    assert.strictEqual(directPlatform('MAC', 'darwin'), 'mac');
    assert.strictEqual(directPlatform('windows', 'win32'), 'windows');
    assert.strictEqual(directPlatform('WINDOWS', 'win32'), 'windows');
    assert.strictEqual(directPlatform('linux', 'linux'), 'linux');
  }));

  test('a host NAME from another vocabulary is refused, naming the one OMEGA speaks', step(() => {
    // The flag speaks mac | windows | linux and nothing else: the node and
    // runner spellings of the SAME host are foreign words here, and a
    // refusal names the host in the vocabulary the flag does accept.
    assert.throws(() => directPlatform('darwin', 'darwin'), { message: /can only build mac: darwin/ });
    assert.throws(() => directPlatform('win32', 'win32'), { message: /can only build windows: win32/ });
    assert.throws(() => directPlatform('ubuntu', 'linux'), { message: /can only build linux: ubuntu/ });
  }));

  test('a platform this machine cannot build is REFUSED, never silently swapped for the host', step(() => {
    assert.throws(() => directPlatform('windows', 'darwin'), { message: /CI-only/ });
    assert.throws(() => directPlatform('mac,linux', 'darwin'), { message: /linux/ });
    // 'all' names three platforms, and a laptop is one of them
    assert.throws(() => directPlatform('all', 'darwin'), { message: /CI-only/ });
  }));

  test('an unknown host refuses too, pointing at the CI lane', step(() => {
    assert.throws(() => directPlatform(undefined, 'aix'), { message: /Dispatch the CI build/ });
  }));

  test('--direct never runs the NETWORK precheck: a local deploy publishes no secrets', step(async () => {
    const ran = [];
    const restores = [
      stubModule(path.join(COMMANDS, 'lib', 'ensure-target.js'), { ensureTarget: async () => ran.push('ensure-target') }),
      stubModule(path.join(COMMANDS, 'lib', 'deploy-precheck.js'), { deployPrecheck: async () => ran.push('precheck') }),
    ];
    const resolved = require.resolve(DEPLOY);
    const cached = require.cache[resolved];
    delete require.cache[resolved];
    const restoreTee = attachLogFile.mark();

    try {
      const deploy = require(resolved);

      // A platform no host can build: the direct lane refuses it, which is
      // the proof the run REACHED that lane. What must not have happened on
      // the way is the precheck, which publishes the signing certs to the
      // repo's Actions secrets and needs a `gh` session to do it.
      await assert.rejects(async () => deploy({ direct: true, platforms: 'atari' }), { message: /CI-only/ });
      assert.deepStrictEqual(ran, ['ensure-target']);
    } finally {
      // The verb tees this process' writers: hand them back.
      restoreTee();
      for (const restore of restores) restore();
      if (cached) require.cache[resolved] = cached;
      else delete require.cache[resolved];
    }
  }));

  // One pipeline, two environments: the runner's publishing legs and this
  // laptop's `--direct` run the SAME publish, so the three links between them
  // (the workflow step, the script and the verb) are read from the files here.
  test('--direct runs the ONE publish CI runs: the workflow\'s release:local script, local flag and all', step(async () => {
    // 1. What the runner runs, taken from the workflow the scaffold writes.
    const legs = ciPublishLegs();

    assert.deepStrictEqual(legs, [
      { os: 'macos-latest', command: 'npm run release:local' },
      { os: 'ubuntu-latest', command: 'npm run release:local' },
    ]);

    // 2. Expanded through the target's own scripts, that command IS the
    // publish verb under the local flag.
    const script = SCRIPTS[legs[0].command.replace(/^npm run /, '')];

    assert.strictEqual(script, 'omega publish --local');

    // 3. And `--direct` calls the very same publish, in process.
    const ran = [];
    const published = [];
    const restores = [
      stubModule(path.join(COMMANDS, 'lib', 'ensure-target.js'), { ensureTarget: async () => ran.push('ensure-target') }),
      stubModule(path.join(COMMANDS, 'lib', 'deploy-precheck.js'), { deployPrecheck: async () => ran.push('precheck') }),
      stubModule(path.join(COMMANDS, 'publish.js'), async (options) => {
        ran.push('publish');
        published.push(options);
      }),
    ];
    // A real run stamps the brand's deploy record, and a test must never
    // write one into the tree it happens to be standing in.
    const recordDeploy = deployRecord.recordDeploy;
    deployRecord.recordDeploy = () => {};
    const resolved = require.resolve(DEPLOY);
    const cached = require.cache[resolved];
    delete require.cache[resolved];
    const restoreTee = attachLogFile.mark();

    try {
      const deploy = require(resolved);

      // This machine's platform, in the vocabulary the flag speaks: the
      // direct lane builds the host and only the host, whichever host is
      // running the suite.
      await deploy({ direct: true, platforms: directPlatform(undefined, process.platform) });

      // The publish ran once, under the local flag, and the precheck (the
      // network boundary) never did.
      assert.deepStrictEqual(ran, ['ensure-target', 'publish']);
      assert.strictEqual(published.length, 1);
      assert.strictEqual(published[0].local, true);

      // 4. The two ends meet at that flag: `src/cli-run.js` declares `local`
      // boolean and hands the parsed options to the router, so the script's
      // `--local` arrives as `{ local: true }`. The parse is pinned in
      // build/commands/dispatch.test.js; this pin names the flag on both sides.
      assert.deepStrictEqual(script.split(' ').filter((word) => word.startsWith('--')), ['--local']);
    } finally {
      // The verb tees this process' writers: hand them back.
      restoreTee();
      deployRecord.recordDeploy = recordDeploy;
      for (const restore of restores) restore();
      if (cached) require.cache[resolved] = cached;
      else delete require.cache[resolved];
    }
  }));
});

// Last in the file: `inProject` empties the module cache the cases above patch.
describe('deploy --direct says at its end whether anything was published', () => {
  const host = directPlatform(undefined, process.platform);

  for (const [world, releases, ending] of [
    ['releases off', false, `Built LOCALLY (${host}), published nothing: releases are off.`],
    ['releases on', {}, `Deployed from the LOCAL publish (${host}).`],
  ]) {
    test(`${world}: the last line is "${ending}"`, async (t) => {
      const last = (await deployDirect(t, releases)).lines.at(-1);

      assert.ok(last.endsWith(ending), `the last line is ${JSON.stringify(last)}`);
    });
  }

  test('a dry run plans the publish in one line, and publishes nothing', async (t) => {
    const { lines, published } = await deployDirect(t, {}, { dryRun: true });

    assert.strictEqual(lines.filter((line) => /⊘ Dry run: would run .*omega publish --local.* on this computer/.test(line)).length, 1, lines.join('\n'));
    assert.strictEqual(published, 0);
  });
});
