// The order of `omega deploy` ahead of its lanes. A config the check refuses stops it first.
// Then the local scaffold, and the consumer's `hooks/deploy/pre.js` BEFORE the network
// precheck, on both lanes, through the same runner the build and release hooks use. A dry
// run skips the hook: it may act on the world (the playground's prunes its GitHub releases),
// and a dry run promises to send nothing.
// The extension sibling is `packages/extension/test/build/commands/deploy/hook.test.js`.

const path = require('path');
const assert = require('node:assert/strict');
const { describe, test, steps, ownEnv, stubModule, captureConsole, writeTree } = require('@omega.js/desktop/test');
const attachLogFile = require('../../../../dist/vendor/devkit/attach-log-file.js');

const COMMANDS = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands');
const DEPLOY = path.join(COMMANDS, 'deploy.js');

// A consumer's pre-deploy hook that records its call, and whether it was handed what it is promised.
const HOOK = `export default async (ctx) => { global.__omegaDeployHookRan.push('deploy/pre:' + (ctx.projectRoot === process.cwd() && typeof ctx.build === 'object' && ctx.mode === 'production' ? 'ctx ok' : 'ctx wrong')); };`;

// What the config check says of a target entry whose one fault is a key nobody declares.
const BAD = { notAKey: true };
const REFUSED = /^config\/omega\.json5 is invalid:\n {2}1\. config\.notAKey is not a key the schema declares/;

/**
 * The desktop target of a brand at 0.0.3.
 *
 * @param {object} [world]
 * @param {object} [world.entry] - More keys of the target's config entry.
 * @param {object} [world.production] - Keys of that entry in the production overlay.
 * @param {string} [world.version] - The target's own version.
 * @returns {string} The target's folder.
 */
function stageTarget({ entry = {}, production, version = '0.0.3' } = {}) {
  const brand = writeTree({
    'config/omega.json5': JSON.stringify({ brand: { id: 'fixture', name: 'Fixture' }, targets: { desktop: { type: 'desktop', ...entry } } }),
    ...(production ? { 'config/omega.production.json5': JSON.stringify({ targets: { desktop: production } }) } : {}),
    'package.json': '{"name":"fixture-brand","version":"0.0.3"}',
    'targets/desktop/package.json': JSON.stringify({ name: 'fixture-desktop', version }),
    'targets/desktop/hooks/deploy/pre.js': HOOK,
  }, 'desktop-deploy-hook-');

  return path.join(brand, 'targets', 'desktop');
}

/**
 * Run the deploy verb in a target. The scaffold and the signed build are stand-ins, and
 * the precheck, which makes the releases repo and sends the secrets, stops the run right there.
 *
 * @param {string} target - The target's folder.
 * @param {object} [options] - The verb's options.
 * @returns {Promise<string[]>} The steps that ran, in order, the message the verb failed with last.
 */
async function runDeploy(target, options = {}) {
  const ran = [];
  const restores = [
    stubModule(path.join(COMMANDS, 'lib', 'ensure-target.js'), { ensureTarget: async () => ran.push('ensure-target') }),
    stubModule(path.join(COMMANDS, 'lib', 'deploy-precheck.js'), { deployPrecheck: async () => { ran.push('precheck'); throw new Error('STOP AT PRECHECK'); } }),
    stubModule(path.join(COMMANDS, 'publish.js'), async () => { ran.push('publish'); }),
  ];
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
    await deploy(options).catch((e) => ran.push(e.message));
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

describe('deploy: the consumer\'s hooks/deploy/pre.js runs before the precheck', () => {
  const step = steps();

  test('the hook runs after the scaffold and before the network precheck, with { build, projectRoot, mode: production }', step(async () => {
    const ran = await runDeploy(stageTarget());
    assert.deepStrictEqual(ran, ['ensure-target', 'deploy/pre:ctx ok', 'precheck', 'STOP AT PRECHECK']);
  }));

  test('a dry run says it would run the hook and skips it: a hook may act on the world, and a dry run sends nothing', step(async (t) => {
    const lines = captureConsole(t, ['log', 'info', 'warn']);

    const ran = await runDeploy(stageTarget(), { dryRun: true });

    assert.deepStrictEqual(ran, ['ensure-target', 'precheck', 'STOP AT PRECHECK']);
    assert.strictEqual(lines.some((line) => line.includes('⊘ Dry run: would run the hook deploy/pre, if the brand has one')), true, lines.join('\n'));
  }));

  test('a target whose version drifted from the brand root is refused before the hook and the precheck', step(async () => {
    const ran = await runDeploy(stageTarget({ version: '0.0.2' }));

    assert.strictEqual(ran.length, 2);
    assert.strictEqual(ran[0], 'ensure-target');
    assert.ok(ran[1].includes('targets/desktop is 0.0.2 but the brand is 0.0.3'), `expected ${JSON.stringify(ran[1])} to include ${JSON.stringify('targets/desktop is 0.0.2 but the brand is 0.0.3')}`);
    assert.ok(ran[1].includes('omega bump'), `expected ${JSON.stringify(ran[1])} to include ${JSON.stringify('omega bump')}`);
  }));
});

describe('deploy: a config the check refuses stops it before the scaffold', () => {
  const lanes = { bare: {}, '--dry-run': { dryRun: true }, '--direct': { direct: true }, '--no-secrets': { secrets: false } };

  for (const [lane, options] of Object.entries(lanes)) {
    test(`${lane}: the refusal is all that happens: no hook, no repo made, no secret sent, nothing built`, async () => {
      const [refusal, ...others] = await runDeploy(stageTarget({ entry: BAD }), options);

      assert.match(refusal, REFUSED);
      assert.deepStrictEqual(others, []);
    });
  }

  test('a bad line in the production overlay alone stops it the same way', async () => {
    // The word the CLI names a deploy's run with
    const [refusal, ...others] = await runDeploy(stageTarget({ production: BAD }), { env: ownEnv({ OMEGA_ENVIRONMENT: 'production' }) });

    assert.match(refusal, REFUSED);
    assert.deepStrictEqual(others, []);
  });
});
