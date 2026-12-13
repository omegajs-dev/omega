// Build-layer test for the deploy verb's consumer hook.
//
// `omega deploy` runs the consumer's `hooks/deploy/pre.js` after the local
// scaffold and BEFORE the network precheck, on both lanes, through the same
// runner the build and release hooks use. A dry run skips it: a hook may act on
// the world (the playground's prunes its GitHub releases), and a dry run
// promises to send nothing.

const path = require('path');
const fs = require('fs');
const assert = require('node:assert/strict');
const { describe, test, steps, mkTmp, stubModule } = require('@omega.js/desktop/test');
const attachLogFile = require('../../../../dist/vendor/devkit/attach-log-file.js');

const COMMANDS = path.join(__dirname, '..', '..', '..', '..', 'dist', 'commands');
const DEPLOY = path.join(COMMANDS, 'deploy.js');

/**
 * Run the deploy verb against a consumer dir whose `hooks/deploy/pre.js`
 * records its call, with the precheck stubbed to stop the run right there.
 *
 * @param {object} options - The verb's options.
 * @returns {Promise<string[]>} The steps that ran, in order.
 */
async function runDeploy(options) {
  const ran = [];
  const tmp = mkTmp('desktop-deploy-hook-');

  fs.mkdirSync(path.join(tmp, 'hooks', 'deploy'), { recursive: true });
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"name":"desktop-deploy-hook-test"}');
  fs.writeFileSync(
    path.join(tmp, 'hooks', 'deploy', 'pre.js'),
    `export default async (ctx) => { global.__omegaDeployHookRan.push('deploy/pre:' + (ctx.projectRoot === process.cwd() && typeof ctx.build === 'object' && ctx.mode === 'production' ? 'ctx ok' : 'ctx wrong')); };`,
  );

  const restores = [
    stubModule(path.join(COMMANDS, 'lib', 'ensure-target.js'), { ensureTarget: async () => ran.push('ensure-target') }),
    stubModule(path.join(COMMANDS, 'lib', 'deploy-precheck.js'), { deployPrecheck: async () => { ran.push('precheck'); throw new Error('STOP AT PRECHECK'); } }),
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
    // the real target; only the hook lookup reads cwd, at call time.
    const deploy = require(resolved);
    process.chdir(tmp);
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
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * The same seam, run inside a DRIFTED brand: the root says 0.0.3 and this
 * target still says 0.0.2.
 *
 * @returns {Promise<string[]>} The steps that ran, in order.
 */
async function runDriftedDeploy() {
  const ran = [];
  const brand = mkTmp('desktop-deploy-drift-');
  const target = path.join(brand, 'targets', 'desktop');

  fs.mkdirSync(path.join(brand, 'config'), { recursive: true });
  fs.writeFileSync(path.join(brand, 'config', 'omega.json5'), '{ brand: { id: \'fixture\' }, targets: { desktop: { type: \'desktop\' } } }');
  fs.writeFileSync(path.join(brand, 'package.json'), '{"name":"fixture-brand","version":"0.0.3"}');
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(target, 'package.json'), '{"name":"fixture-desktop","version":"0.0.2"}');

  const restores = [
    stubModule(path.join(COMMANDS, 'lib', 'ensure-target.js'), { ensureTarget: async () => ran.push('ensure-target') }),
    stubModule(path.join(COMMANDS, 'lib', 'deploy-precheck.js'), { deployPrecheck: async () => { ran.push('precheck'); throw new Error('STOP AT PRECHECK'); } }),
  ];
  const resolved = require.resolve(DEPLOY);
  const cached = require.cache[resolved];
  // The verb reads the process' one cwd and takes no root in its place: borrow it, hand it back.
  const origCwd = process.cwd();

  delete require.cache[resolved];
  const restoreTee = attachLogFile.mark();

  try {
    const deploy = require(resolved);
    process.chdir(target);
    await deploy({}).catch((e) => ran.push(e.message));
    return ran;
  } finally {
    // The verb tees this process' writers: hand them back.
    restoreTee();
    process.chdir(origCwd);
    for (const restore of restores) restore();
    if (cached) require.cache[resolved] = cached;
    else delete require.cache[resolved];
    fs.rmSync(brand, { recursive: true, force: true });
  }
}

describe('deploy: the consumer\'s hooks/deploy/pre.js runs before the precheck', () => {
  const step = steps();

  test('the hook runs after the scaffold and before the network precheck, with { build, projectRoot, mode: production }', step(async () => {
    const ran = await runDeploy({});
    assert.deepStrictEqual(ran, ['ensure-target', 'deploy/pre:ctx ok', 'precheck', 'STOP AT PRECHECK']);
  }));

  test('a dry run skips the hook: a hook may act on the world, and a dry run sends nothing', step(async () => {
    const ran = await runDeploy({ dryRun: true });
    assert.deepStrictEqual(ran, ['ensure-target', 'precheck', 'STOP AT PRECHECK']);
  }));

  test('a target whose version drifted from the brand root is refused before the hook and the precheck', step(async () => {
    const ran = await runDriftedDeploy();

    assert.strictEqual(ran.length, 2);
    assert.strictEqual(ran[0], 'ensure-target');
    assert.ok(ran[1].includes('targets/desktop is 0.0.2 but the brand is 0.0.3'), `expected ${JSON.stringify(ran[1])} to include ${JSON.stringify('targets/desktop is 0.0.2 but the brand is 0.0.3')}`);
    assert.ok(ran[1].includes('omega bump'), `expected ${JSON.stringify(ran[1])} to include ${JSON.stringify('omega bump')}`);
    // The precheck never ran: a drifted target must not push its secrets.
    assert.ok(!ran.includes('precheck'), `expected ${JSON.stringify(ran)} not to include ${JSON.stringify('precheck')}`);
  }));
});
