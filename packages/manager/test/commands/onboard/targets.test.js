/**
 * The target choice in onboard: the website alone by default, zero targets
 * allowed, and a rerun that adds the targets a brand lacks while changing
 * nothing already written. Removing a target stays by hand.
 */
const assert = require('node:assert/strict');
const { describe, test, captureConsole } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const {
  folder, readConfig, CONSOLE_METHODS, quietly, driveWizard, pressEnterThrough, ENTER_THE_REST,
} = require('../../lib/onboard-seams.js');

const { runOnboard } = require('../../../src/onboard.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { missingMachineTools, machineToolLine } = require('@omega.js/devkit/machine-tools');
const { toolProbe } = require('../../lib/tool-probe.js');

const FLAGS = { name: 'Target Brand', url: 'https://targetbrand.test', manage: false };
const REMOVAL_LINE = 'Removing a target is by hand: delete targets/web and its entry in config/omega.json5.';

const TOOLS_PRESENT = toolProbe();

/** At the target list, press `key` (the item's number toggles it), then Enter. */
const toggleTargets = (tty, key) => async () => {
  await delay(100);
  await tty.answer('Targets (', key);
  await delay(150);
  await tty.answer('Targets (', '\r');
};

/** Every file under `dir`, by relative path, with its contents. */
function snapshot(dir) {
  return Object.fromEntries(fs.readdirSync(dir, { recursive: true })
    .filter((rel) => fs.statSync(path.join(dir, rel)).isFile())
    .map((rel) => [rel, fs.readFileSync(path.join(dir, rel), 'utf8')]));
}

const targetFolders = (root) => (fs.existsSync(path.join(root, 'targets')) ? fs.readdirSync(path.join(root, 'targets')) : []);

describe('onboard-targets', () => {
  test('Enter at every question gives a brand whose targets hold only web', async (t) => {
    const root = folder('enter-brand');
    const tty = openTtyPrompt();
    captureConsole(t, CONSOLE_METHODS);
    t.after(() => tty.close());

    const report = await pressEnterThrough(tty, runOnboard(root, { manage: false }));

    assert.strictEqual(report.valid, true);
    assert.deepStrictEqual(Object.keys(readConfig(root).targets), ['web']);
  });

  test('--targets=none, or an empty pick, gives an empty targets object, a valid config and no target folder', async (t) => {
    const flagged = folder('none-brand');
    const { report } = await quietly(t, () => runOnboard(flagged, { id: 'none-brand', ...FLAGS, targets: 'none' }));

    assert.strictEqual(report.valid, true);
    assert.deepStrictEqual(readConfig(flagged).targets, {});
    assert.deepStrictEqual(targetFolders(flagged), []);

    const picked = folder('empty-pick');
    const tty = openTtyPrompt();
    t.after(() => tty.close());
    const run = runOnboard(picked, { id: 'empty-pick', ...FLAGS });
    const { report: pickReport } = await driveWizard(tty, run, { ...ENTER_THE_REST, 'Targets (': toggleTargets(tty, '1') });

    assert.strictEqual(pickReport.valid, true);
    assert.deepStrictEqual(readConfig(picked).targets, {});
    assert.deepStrictEqual(targetFolders(picked), []);
  });

  test('a rerun on a brand with zero targets creates no target file', async (t) => {
    const root = folder('zero-brand');
    await quietly(t, () => runOnboard(root, { id: 'zero-brand', ...FLAGS, targets: 'none' }));

    const { report } = await quietly(t, () => runOnboard(root, { manage: false }));

    assert.deepStrictEqual(report.created.filter((file) => file.startsWith('targets/')), []);
    assert.deepStrictEqual(targetFolders(root), []);
    assert.deepStrictEqual(readConfig(root).targets, {});
  });

  test('a rerun with --targets=web,backend adds backend (and the cloud block a backend needs) and changes nothing else', async (t) => {
    const root = folder('site-brand');
    await quietly(t, () => runOnboard(root, { id: 'site-brand', ...FLAGS, targets: 'web' }));
    const configPath = path.join(root, 'config', 'omega.json5');
    const rawBefore = fs.readFileSync(configPath, 'utf8');
    const before = readConfig(root);
    const web = snapshot(path.join(root, 'targets', 'web'));

    const { report } = await quietly(t, () => runOnboard(root, { targets: 'web,backend', manage: false, execFn: TOOLS_PRESENT }));

    const after = readConfig(root);
    assert.deepStrictEqual(after.targets, { web: { type: 'web' }, backend: { type: 'backend' } });
    const { targets: _beforeTargets, ...restBefore } = before;
    const { targets: _afterTargets, ...restAfter } = after;
    // The one other key: the brand-level block a fresh scaffold writes for a backend, which this brand lacked
    assert.strictEqual(before.cloud, undefined);
    const cloud = { provider: 'firebase', config: { projectId: 'demo-site-brand' } };
    assert.deepStrictEqual(restAfter, { ...restBefore, cloud }, 'every other key is unchanged');
    const rawAfter = fs.readFileSync(configPath, 'utf8');
    for (const line of rawBefore.split('\n').filter((text) => text.trim().startsWith('//'))) {
      assert.ok(rawAfter.includes(line), `the comment line survives: ${line}`);
    }
    assert.ok(report.created.includes('targets/backend/package.json'));
    assert.ok(fs.existsSync(path.join(root, 'targets', 'backend', 'package.json')));
    assert.deepStrictEqual(snapshot(path.join(root, 'targets', 'web')), web, 'the website files are untouched');
  });

  test('a rerun saves what a fresh scaffold saves: desktop added to a brand of a company puts the same Apple prefix in the company\'s file', async (t) => {
    // What each onboard of one brand, on a machine of its own, left under `certificates` at the two levels
    const onboarded = async (...picks) => {
      const { env, companyRoot } = companyMachine();
      const root = folder('acme');
      const left = [];
      for (const [run, targets] of picks.entries()) {
        const identity = run === 0 ? { id: 'acme', name: 'Acme', url: 'https://acme.test', company: 'fixture-co' } : {};
        await quietly(t, () => runOnboard(root, { ...identity, targets, manage: false, env, execFn: TOOLS_PRESENT }));
        left.push({ company: readConfig(companyRoot).certificates, brand: readConfig(root).certificates });
      }
      return left;
    };
    const saved = { company: { providers: { apple: { bundleIdPrefix: 'com.fixtureco' } } }, brand: undefined };

    assert.deepStrictEqual(await onboarded('web,desktop'), [saved]);
    // No signing target yet, no prefix at either level
    assert.deepStrictEqual(await onboarded('web', 'web,desktop'), [{ company: undefined, brand: undefined }, saved]);
  });

  test('a rerun seeds nothing the company answers: desktop and backend added write their targets alone', async (t) => {
    const { env } = companyMachine(`{
  cloud: { provider: 'firebase', config: { projectId: 'fixture-co-app' } },
  certificates: { providers: { apple: { bundleIdPrefix: 'com.holding' } } },
}`);
    const root = folder('company-brand');
    await quietly(t, () => runOnboard(root, { id: 'company-brand', ...FLAGS, company: 'fixture-co', targets: 'web', env }));
    const before = readConfig(root);

    await quietly(t, () => runOnboard(root, { targets: 'web,backend,desktop', manage: false, env, execFn: TOOLS_PRESENT }));

    assert.deepStrictEqual(readConfig(root), { ...before, targets: { web: { type: 'web' }, backend: { type: 'backend' }, desktop: { type: 'desktop' } } });
  });

  test('a rerun in a terminal shows web checked; checking backend adds it, unchecking web removes nothing', async (t) => {
    const root = folder('checked-brand');
    await quietly(t, () => runOnboard(root, { id: 'checked-brand', ...FLAGS, targets: 'web' }));
    const web = snapshot(path.join(root, 'targets', 'web'));
    const lines = captureConsole(t, CONSOLE_METHODS);

    // Only backend toggled: web stays because it was shown checked
    const add = openTtyPrompt();
    await driveWizard(add, runOnboard(root, { manage: false, execFn: TOOLS_PRESENT }), { ...ENTER_THE_REST, 'Targets (': toggleTargets(add, '2') });
    add.close();
    assert.deepStrictEqual(Object.keys(readConfig(root).targets).sort(), ['backend', 'web']);
    assert.ok(fs.existsSync(path.join(root, 'targets', 'backend', 'package.json')));
    assert.ok(!lines.join('\n').includes(REMOVAL_LINE), 'nothing was unchecked');

    const remove = openTtyPrompt();
    await driveWizard(remove, runOnboard(root, { manage: false, execFn: TOOLS_PRESENT }), { ...ENTER_THE_REST, 'Targets (': toggleTargets(remove, '1') });
    remove.close();
    const text = lines.join('\n');
    assert.ok(text.includes(REMOVAL_LINE), `the removal line: ${text}`);
    assert.deepStrictEqual(Object.keys(readConfig(root).targets).sort(), ['backend', 'web'], 'web is still declared');
    assert.deepStrictEqual(snapshot(path.join(root, 'targets', 'web')), web, 'and its files are untouched');
  });

  test('picking a backend with Java missing prints the line once and still writes the backend target', async (t) => {
    const root = folder('java-brand');
    const execFn = toolProbe('java');
    const line = machineToolLine(missingMachineTools([{ name: 'backend', type: 'backend' }], { platform: process.platform, execFn })[0]);

    const { report, output } = await quietly(t, () => runOnboard(root, { id: 'java-brand', ...FLAGS, targets: 'web,backend', execFn }));

    assert.strictEqual(report.valid, true);
    assert.strictEqual(output.split(line).length - 1, 1, `the line prints once: ${output}`);
    assert.deepStrictEqual(readConfig(root).targets, { web: { type: 'web' }, backend: { type: 'backend' } }, 'the backend is still added');
  });

  test('a rerun over a Firebase backend and a server by its own config file asks for Java and the Firebase CLI for the first alone', async (t) => {
    const root = folder('two-kinds-brand');
    await quietly(t, () => runOnboard(root, { id: 'two-kinds-brand', ...FLAGS, targets: 'backend', execFn: TOOLS_PRESENT }));
    const config = readConfig(root);
    config.targets.server = { type: 'backend' };
    fs.writeFileSync(path.join(root, 'config', 'omega.json5'), JSON.stringify(config, null, 2));
    const own = path.join(root, 'targets', 'server', 'config', 'omega.json5');
    fs.mkdirSync(path.dirname(own), { recursive: true });
    fs.writeFileSync(own, "{ projectType: 'custom' }\n");

    const { report, output } = await quietly(t, () => runOnboard(root, { manage: false, execFn: toolProbe('java', 'firebase') }));

    assert.strictEqual(report.valid, true, output);
    const asked = [...output.matchAll(/(\S+) is not installed \(the (\S+) target needs it/g)].map(([, tool, target]) => `${target}: ${tool}`);
    assert.deepStrictEqual(asked, ['backend: java', 'backend: firebase'], output);
  });
});
