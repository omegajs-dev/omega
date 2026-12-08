/**
 * The first run from a brand-template copy: the marked folder becomes the
 * brand, the id comes from the repo name, no contact person is asked for, and the
 * run installs and starts the dev stack itself unless told `--no-dev`. Outside
 * a first run, onboard prints the next steps and offers manage as it always has.
 * The install and the dev stack go through the process seam and never really run.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/devkit/test');
const fs = require('node:fs');

const {
  calls, folder, git, emptyGitConfig, withOrigin, readConfig, pluginInstalled, captureConsole, quietly, driveWizard, ENTER_THE_REST,
} = require('./lib/onboard-seams.js');
require('@omega.js/devkit/test/temp-home');

const { runOnboard } = require('../src/onboard.js');
const Main = require('../src/cli.js');
const { openTtyPrompt } = require('./lib/interactive.js');
const { stageTemplate } = require('./lib/brand-template.js');

pluginInstalled();

// Node runs a test's after functions oldest first, so a test empties the global config
// once: a second restore would run last and leave the first empty config behind.
const emptied = new WeakSet();

/** Point git at an empty global config for this test; `name` sets the work tree's own user. */
function gitIdentity(t, dir, name) {
  if (!emptied.has(t)) emptyGitConfig(t);
  emptied.add(t);
  git(dir, 'init', '-q');
  if (name) git(dir, 'config', 'user.name', name);
  return dir;
}

const since = (mark, kind) => calls.slice(mark).filter((call) => call.kind === kind);

describe('onboard-first-run', () => {
  // ─── The brand id ────────────────────────────────────────────────────────────
  test('#1023 case 5: a first run in a folder named acme-omega, with no flags and no terminal, makes the brand acme', async () => {
    const root = stageTemplate(folder('acme-omega'));

    const { report } = await quietly(() => runOnboard(root, { dev: false }));

    assert.strictEqual(report.firstRun, true);
    assert.strictEqual(readConfig(root).brand.id, 'acme');
  });

  test('#1023 case 6: an origin of someone/acme-omega makes the brand acme', async () => {
    const root = stageTemplate(withOrigin(folder('my-clone'), 'someone/acme-omega'));

    const { report } = await quietly(() => runOnboard(root, { dev: false }));

    assert.strictEqual(report.firstRun, true);
    assert.strictEqual(readConfig(root).brand.id, 'acme');
  });

  test('#1023 case 7: an origin repo named my-site with the id acme prints the mismatch line and carries on', async () => {
    const root = stageTemplate(withOrigin(folder('my-site'), 'someone/my-site'));

    const { report, output } = await quietly(() => runOnboard(root, { id: 'acme', dev: false }));

    assert.ok(output.includes('Your repo is named my-site. OMEGA expects acme-omega. Rename it: gh repo rename acme-omega'), `the mismatch line: ${output}`);
    assert.strictEqual(report.valid, true, 'the run carried on');
    assert.strictEqual(readConfig(root).brand.id, 'acme');
  });

  // ─── The handover ────────────────────────────────────────────────────────────
  test('#1023 case 8: a first run writes the project, then installs, then starts the dev stack', async () => {
    const root = stageTemplate(folder('acme-omega'));
    const mark = calls.length;

    const { report } = await quietly(() => runOnboard(root, { id: 'acme' }));

    assert.strictEqual(report.firstRun, true);
    const kinds = calls.slice(mark).map((call) => call.kind);
    assert.ok(kinds.includes('install'), `dependencies were installed: ${JSON.stringify(kinds)}`);
    assert.strictEqual(since(mark, 'dev').length, 1, 'the dev stack was asked to start once');
    assert.ok(kinds.indexOf('install') < kinds.indexOf('dev'), 'the install comes before the dev stack');

    const install = since(mark, 'install')[0];
    assert.strictEqual(fs.realpathSync(install.cwd), root, 'the install runs at the brand root');
    const atInstall = JSON.parse(install.packageJson);
    assert.strictEqual(atInstall.name, 'acme', 'the project was written before the install');
    assert.ok(!('omega' in atInstall), 'the template package.json was already replaced');
    assert.strictEqual(fs.realpathSync(since(mark, 'dev')[0].cwd), root, 'the dev stack starts at the brand root');
    assert.strictEqual(report.devExitCode, 0);
  });

  test('#1023 case 8: --no-dev stops before the dev stack', async () => {
    const root = stageTemplate(folder('acme-omega'));
    const mark = calls.length;

    const { report } = await quietly(() => runOnboard(root, { id: 'acme', dev: false }));

    assert.strictEqual(report.firstRun, true);
    assert.strictEqual(readConfig(root).brand.id, 'acme', 'the project is written');
    assert.deepStrictEqual(since(mark, 'dev'), [], 'no dev stack');
    assert.notStrictEqual(typeof report.devExitCode, 'number');
  });

  test('#1023 case 8: a first run with zero targets starts no dev stack and prints the command that adds one', async () => {
    const root = stageTemplate(folder('acme-omega'));
    const mark = calls.length;

    const { report, output } = await quietly(() => runOnboard(root, { id: 'acme', targets: 'none' }));

    assert.strictEqual(report.firstRun, true);
    assert.deepStrictEqual(since(mark, 'dev'), [], 'no dev stack');
    assert.ok(output.includes('npx omega onboard --targets=web'), `the command that adds a target: ${output}`);
  });

  test('#1023 case 9: a folder with no marker prints the next steps and offers manage, as today', async (t) => {
    const root = folder('plain-brand');
    const mark = calls.length;
    const tty = openTtyPrompt();
    const capture = captureConsole();
    t.after(() => {
      tty.close();
      capture.restore();
    });

    const run = runOnboard(root, { id: 'plain', name: 'Plain', url: 'https://plain.test', targets: 'web' });
    const { report, asked } = await driveWizard(tty, run, { ...ENTER_THE_REST, 'Run manage now?': 'n\r' });

    assert.strictEqual(report.firstRun, false);
    assert.ok(asked.includes('Run manage now?'), 'manage was offered');
    assert.strictEqual(report.manageExitCode, null);
    assert.match(capture.text(), /next steps/i);
    assert.deepStrictEqual(calls.slice(mark), [], 'no install and no dev stack outside a first run');
  });

  // ─── No contact person ───────────────────────────────────────────────────────
  test('a git user name writes no contact person, in a terminal and without one, and nothing asks for one', async (t) => {
    const flags = { name: 'Graceful', url: 'https://graceful.test', targets: 'web', manage: false };

    const typed = gitIdentity(t, folder('typed'), 'Grace Hopper');
    const tty = openTtyPrompt();
    t.after(() => tty.close());
    await driveWizard(tty, runOnboard(typed, { id: 'typed', ...flags }), ENTER_THE_REST);
    await assert.rejects(tty.waitFor('Contact person', 0), { message: /Timed out/ }, 'the wizard asks for no contact person');
    tty.close();
    assert.deepStrictEqual(readConfig(typed).brand.contact, { email: 'support@graceful.test' });

    const headless = gitIdentity(t, folder('headless'), 'Grace Hopper');
    await quietly(() => runOnboard(headless, { id: 'headless', ...flags }));
    assert.deepStrictEqual(readConfig(headless).brand.contact, { email: 'support@graceful.test' }, 'no terminal writes none either');
  });

  // ─── Help ────────────────────────────────────────────────────────────────────
  test('#1023 case 12: the "New here?" block in omega help shows the template path', async () => {
    const capture = captureConsole();
    try {
      await new Main({}).process({ _: ['help'] });
    } finally {
      capture.restore();
    }

    const text = capture.text();
    const block = text.slice(text.indexOf('New here?'));
    assert.ok(text.includes('New here?'), `the block is there: ${text}`);
    assert.match(block, /brand-template/, 'it starts from the template');
    assert.match(block, /npm start/, 'and ends on npm start');
    assert.doesNotMatch(block, /npm run manage/, 'the old five-step path is gone');
  });
});
