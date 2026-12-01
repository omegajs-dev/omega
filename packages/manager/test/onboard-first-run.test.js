/**
 * The first run from a brand-template copy: the marked folder becomes the
 * brand, the id comes from the repo name, no contact person is asked for, and the
 * run installs and starts the dev stack itself unless told `--no-dev`. Outside
 * a first run, onboard prints the next steps and offers manage as it always has.
 * The install and the dev stack go through the process seam and never really run.
 */
const { describe, test, expect } = require('@omega.js/devkit/test');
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

    expect(report.firstRun).toBe(true);
    expect(readConfig(root).brand.id).toBe('acme');
  });

  test('#1023 case 6: an origin of someone/acme-omega makes the brand acme', async () => {
    const root = stageTemplate(withOrigin(folder('my-clone'), 'someone/acme-omega'));

    const { report } = await quietly(() => runOnboard(root, { dev: false }));

    expect(report.firstRun).toBe(true);
    expect(readConfig(root).brand.id).toBe('acme');
  });

  test('#1023 case 7: an origin repo named my-site with the id acme prints the mismatch line and carries on', async () => {
    const root = stageTemplate(withOrigin(folder('my-site'), 'someone/my-site'));

    const { report, output } = await quietly(() => runOnboard(root, { id: 'acme', dev: false }));

    expect(output.includes('Your repo is named my-site. OMEGA expects acme-omega. Rename it: gh repo rename acme-omega'), `the mismatch line: ${output}`).toBeTruthy();
    expect(report.valid, 'the run carried on').toBe(true);
    expect(readConfig(root).brand.id).toBe('acme');
  });

  // ─── The handover ────────────────────────────────────────────────────────────
  test('#1023 case 8: a first run writes the project, then installs, then starts the dev stack', async () => {
    const root = stageTemplate(folder('acme-omega'));
    const mark = calls.length;

    const { report } = await quietly(() => runOnboard(root, { id: 'acme' }));

    expect(report.firstRun).toBe(true);
    const kinds = calls.slice(mark).map((call) => call.kind);
    expect(kinds.includes('install'), `dependencies were installed: ${JSON.stringify(kinds)}`).toBeTruthy();
    expect(since(mark, 'dev').length, 'the dev stack was asked to start once').toBe(1);
    expect(kinds.indexOf('install') < kinds.indexOf('dev'), 'the install comes before the dev stack').toBeTruthy();

    const install = since(mark, 'install')[0];
    expect(fs.realpathSync(install.cwd), 'the install runs at the brand root').toBe(root);
    const atInstall = JSON.parse(install.packageJson);
    expect(atInstall.name, 'the project was written before the install').toBe('acme');
    expect(!('omega' in atInstall), 'the template package.json was already replaced').toBeTruthy();
    expect(fs.realpathSync(since(mark, 'dev')[0].cwd), 'the dev stack starts at the brand root').toBe(root);
    expect(report.devExitCode).toBe(0);
  });

  test('#1023 case 8: --no-dev stops before the dev stack', async () => {
    const root = stageTemplate(folder('acme-omega'));
    const mark = calls.length;

    const { report } = await quietly(() => runOnboard(root, { id: 'acme', dev: false }));

    expect(report.firstRun).toBe(true);
    expect(readConfig(root).brand.id, 'the project is written').toBe('acme');
    expect(since(mark, 'dev'), 'no dev stack').toStrictEqual([]);
    expect(typeof report.devExitCode).not.toBe('number');
  });

  test('#1023 case 8: a first run with zero targets starts no dev stack and prints the command that adds one', async () => {
    const root = stageTemplate(folder('acme-omega'));
    const mark = calls.length;

    const { report, output } = await quietly(() => runOnboard(root, { id: 'acme', targets: 'none' }));

    expect(report.firstRun).toBe(true);
    expect(since(mark, 'dev'), 'no dev stack').toStrictEqual([]);
    expect(output.includes('npx omega onboard --targets=web'), `the command that adds a target: ${output}`).toBeTruthy();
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

    expect(report.firstRun).toBe(false);
    expect(asked.includes('Run manage now?'), 'manage was offered').toBeTruthy();
    expect(report.manageExitCode).toBe(null);
    expect(capture.text()).toMatch(/next steps/i);
    expect(calls.slice(mark), 'no install and no dev stack outside a first run').toStrictEqual([]);
  });

  // ─── No contact person ───────────────────────────────────────────────────────
  test('a git user name writes no contact person, in a terminal and without one, and nothing asks for one', async (t) => {
    const flags = { name: 'Graceful', url: 'https://graceful.test', targets: 'web', manage: false };

    const typed = gitIdentity(t, folder('typed'), 'Grace Hopper');
    const tty = openTtyPrompt();
    t.after(() => tty.close());
    await driveWizard(tty, runOnboard(typed, { id: 'typed', ...flags }), ENTER_THE_REST);
    await expect(tty.waitFor('Contact person', 0), 'the wizard asks for no contact person').rejects.toThrow(/Timed out/);
    tty.close();
    expect(readConfig(typed).brand.contact).toStrictEqual({ email: 'support@graceful.test' });

    const headless = gitIdentity(t, folder('headless'), 'Grace Hopper');
    await quietly(() => runOnboard(headless, { id: 'headless', ...flags }));
    expect(readConfig(headless).brand.contact, 'no terminal writes none either').toStrictEqual({ email: 'support@graceful.test' });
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
    expect(text.includes('New here?'), `the block is there: ${text}`).toBeTruthy();
    expect(block, 'it starts from the template').toMatch(/brand-template/);
    expect(block, 'and ends on npm start').toMatch(/npm start/);
    expect(block, 'the old five-step path is gone').not.toMatch(/npm run manage/);
  });
});
