// The order of `omega deploy` ahead of its lanes. A config the check refuses stops it first.
// Then the local scaffold, and the consumer's `hooks/deploy/pre.js` BEFORE the `--direct`
// branch and the network precheck, through the package task's own hook loader. A dry run
// skips the hook (it may act on the world), and a target whose VERSION drifted from the
// brand root's is refused before it.
// The desktop sibling is `packages/desktop/test/build/commands/deploy/hook.test.js`.

const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, ownEnv, stubModule, captureConsole, writeTree } = require('@omega.js/extension/test');
const attachLogFile = require('../../../../dist/vendor/devkit/attach-log-file.js');
const { peerDependencies } = require('../../../../package.json');

const COMMANDS = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands');
const DEPLOY = path.join(COMMANDS, 'deploy.js');

// A consumer's pre-deploy hook that records its call, and whether it was handed what it is promised.
const HOOK = `export default async (ctx) => { global.__omegaDeployHookRan.push('deploy/pre:' + (ctx.projectRoot === process.cwd() && typeof ctx.build === 'object' && ctx.mode === 'production' ? 'ctx ok' : 'ctx wrong')); };`;

// What the config check says of a target entry whose one fault is a key nobody declares.
const BAD = { notAKey: true };
const REFUSED = /^config\/omega\.json5 is invalid:\n {2}1\. config\.notAKey is not a key the schema declares/;

/**
 * A brand at 0.0.3 with one extension target, its peers declared so a real scaffold installs nothing.
 *
 * @param {object} [world]
 * @param {object} [world.entry] - More keys of the target's config entry.
 * @param {object} [world.production] - Keys of that entry in the production overlay.
 * @param {string} [world.version] - The target's own version.
 * @returns {{ brand: string, target: string }} The brand root and the target's folder.
 */
function stageBrand({ entry = {}, production, version = '0.0.3' } = {}) {
  const brand = writeTree({
    'config/omega.json5': JSON.stringify({
      brand: { id: 'fixture', name: 'Fixture', url: 'https://fixture.example.com' },
      targets: { extension: { type: 'extension', ...entry } },
    }),
    ...(production ? { 'config/omega.production.json5': JSON.stringify({ targets: { extension: production } }) } : {}),
    'package.json': '{"name":"fixture-brand","version":"0.0.3"}',
    'targets/extension/package.json': JSON.stringify({ name: 'fixture-extension', version, dependencies: { '@omega.js/extension': '*', ...peerDependencies } }),
    'targets/extension/hooks/deploy/pre.js': HOOK,
  }, 'extension-deploy-hook-');

  return { brand, target: path.join(brand, 'targets', 'extension') };
}

/**
 * Run the deploy verb in a target, the precheck stubbed to stop the run right there.
 *
 * @param {string} target - The target's folder.
 * @param {object} [options] - The verb's options.
 * @param {{ scaffold?: boolean }} [run] - `scaffold: true` leaves the real scaffold in its place.
 * @returns {Promise<string[]>} The steps that ran, in order, the message the verb failed with last.
 */
async function runDeploy(target, options = {}, { scaffold = false } = {}) {
  const ran = [];
  const restores = [
    stubModule(path.join(COMMANDS, 'lib', 'deploy-precheck.js'), { deployPrecheck: async () => { ran.push('precheck'); throw new Error('STOP AT PRECHECK'); } }),
  ];
  if (!scaffold) restores.push(stubModule(path.join(COMMANDS, 'lib', 'ensure-target.js'), { ensureTarget: async () => ran.push('ensure-target') }));

  const resolved = require.resolve(DEPLOY);
  const cached = require.cache[resolved];
  // The verb reads the process' one cwd and takes no root in its place: borrow it, hand it back.
  const origCwd = process.cwd();

  delete require.cache[resolved];
  const restoreTee = attachLogFile.mark();
  global.__omegaDeployHookRan = ran;

  try {
    // Required BEFORE the chdir: the verb loads its build module at load time from
    // the real target, and reads the cwd at call time.
    const deploy = require(resolved);
    process.chdir(target);
    // `exec` is what the `--direct` lane hands its build to
    await deploy({ exec: (command) => ran.push(command), ...options }).catch((e) => ran.push(e.message));
    return ran;
  } finally {
    // The verb tees this process' writers: hand them back.
    restoreTee();
    process.chdir(origCwd);
    delete global.__omegaDeployHookRan;
    for (const restore of restores) restore();
    if (cached) require.cache[resolved] = cached;
    else delete require.cache[resolved];
  }
}

/** The text of every file under `root` but the verb's own log, by its path. */
function filesOf(root) {
  return Object.fromEntries(fs.readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && path.basename(entry.parentPath) !== 'logs')
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => [path.relative(root, file), fs.readFileSync(file, 'utf8')]));
}

describe('deploy: the consumer\'s hooks/deploy/pre.js runs before the precheck', () => {
  const step = steps();

  test('the hook runs after the scaffold and before the network precheck, with { build, projectRoot, mode: production }', step(async () => {
    const ran = await runDeploy(stageBrand().target);
    assert.deepStrictEqual(ran, ['ensure-target', 'deploy/pre:ctx ok', 'precheck', 'STOP AT PRECHECK']);
  }));

  test('a dry run says it would run the hook and skips it: a hook may act on the world, and a dry run sends nothing', step(async (t) => {
    const lines = captureConsole(t, ['log', 'info', 'warn']);

    const ran = await runDeploy(stageBrand().target, { dryRun: true });

    assert.deepStrictEqual(ran, ['ensure-target', 'precheck', 'STOP AT PRECHECK']);
    assert.strictEqual(lines.some((line) => line.includes('⊘ Dry run: would run the hook deploy/pre, if the brand has one')), true, lines.join('\n'));
  }));

  test('a target whose version drifted from the brand root is refused before the hook and the precheck', step(async () => {
    const ran = await runDeploy(stageBrand({ version: '0.0.2' }).target);

    assert.strictEqual(ran.length, 2);
    assert.strictEqual(ran[0], 'ensure-target');
    assert.ok(ran[1].includes('targets/extension is 0.0.2 but the brand is 0.0.3'), `expected ${JSON.stringify(ran[1])} to include ${JSON.stringify('targets/extension is 0.0.2 but the brand is 0.0.3')}`);
    assert.ok(ran[1].includes('omega bump'), `expected ${JSON.stringify(ran[1])} to include ${JSON.stringify('omega bump')}`);
  }));
});

// The real scaffold rewrites package.json and pins the Firefox id into the brand's config
describe('deploy: a config the check refuses stops it before the scaffold', () => {
  const lanes = { bare: {}, '--dry-run': { dryRun: true }, '--direct': { direct: true }, '--no-secrets': { secrets: false } };

  for (const [lane, options] of Object.entries(lanes)) {
    test(`${lane}: the refusal is all that happens, and every file of the brand is as it was`, async () => {
      const { brand, target } = stageBrand({ entry: BAD });
      const before = filesOf(brand);

      const [refusal, ...others] = await runDeploy(target, options, { scaffold: true });

      assert.match(refusal, REFUSED);
      assert.deepStrictEqual(others, []);
      assert.deepStrictEqual(filesOf(brand), before);
    });
  }

  test('a bad line in the production overlay alone stops it the same way', async () => {
    const { brand, target } = stageBrand({ production: BAD });
    const before = filesOf(brand);

    // The word the CLI names a deploy's run with
    const [refusal, ...others] = await runDeploy(target, { env: ownEnv({ OMEGA_ENVIRONMENT: 'production' }) }, { scaffold: true });

    assert.match(refusal, REFUSED);
    assert.deepStrictEqual(others, []);
    assert.deepStrictEqual(filesOf(brand), before);
  });
});
