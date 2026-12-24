/**
 * The GitHub owner question in onboard, written as `repo.owner`: the origin
 * remote's owner is the default, `--owner` is the flag form, a company that
 * names an owner answers it, and a missing or signed-out GitHub CLI skips the
 * question with one line. The CLI is the fake `gh` the seams put first on PATH;
 * nothing here reaches GitHub.
 */
const assert = require('node:assert/strict');
const { describe, test, captureConsole, withOrigin } = require('@omega.js/devkit/test');
const { setTimeout: delay } = require('node:timers/promises');

const {
  useGh, withoutGh, ghCalls, folder, readConfig, CONSOLE_METHODS, quietly, driveWizard, pressEnterThrough,
  ENTER_THE_REST,
} = require('../../lib/onboard-seams.js');

const { loadConfig } = require('@omega.js/config');
const { runOnboard } = require('../../../src/onboard.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { createGh } = require('../../lib/fake-gh.js');
const { createMachine } = require('../../lib/fake-claude.js');

const FLAGS = { name: 'Acme', url: 'https://acme.test', targets: 'web', manage: false };
const CREATE_ORG_URL = 'https://github.com/account/organizations/new';
const SKIP_LINE = 'GitHub CLI is not signed in, so the repo owner was not set. Set repo.owner in config/omega.json5 later.';

/** Open a fake terminal with the console captured, both undone after the test. */
function terminal(t) {
  const tty = openTtyPrompt();
  const lines = captureConsole(t, CONSOLE_METHODS);
  t.after(() => tty.close());
  return { tty, lines };
}

describe('onboard-owner', () => {
  test('in the wizard: the org holding <brand id>-omega ranks first, and a probe that fails counts as not the holder', async (t) => {
    const env = useGh({ user: 'jane', orgs: ['beta', 'zz-holder', 'alpha'], repos: { 'zz-holder/acme-omega': {} }, failing: ['beta/acme-omega'] });
    const root = folder('holder');
    const { tty } = terminal(t);

    // The list reads: create a new org, then the holder; a number key picks
    const pickSecond = async () => {
      await delay(100);
      await tty.answer('zz-holder', '2');
      await delay(150);
      await tty.answer('zz-holder', '\r');
    };
    const { report } = await driveWizard(tty, runOnboard(root, { id: 'acme', ...FLAGS, env }), { ...ENTER_THE_REST, 'zz-holder': pickSecond });

    assert.strictEqual(report.valid, true, 'the failed probe threw nothing');
    assert.deepStrictEqual(readConfig(root).repo, { owner: 'zz-holder' });
  });

  test('an origin of someone/acme-omega makes someone the default, and a run with no terminal writes repo.owner: someone', async (t) => {
    const headless = withOrigin(folder('acme-omega'), 'https://github.com/someone/acme-omega.git');
    await quietly(t, () => runOnboard(headless, { id: 'acme', ...FLAGS }));
    assert.deepStrictEqual(readConfig(headless).repo, { owner: 'someone' });

    // In a terminal, Enter takes the default, ahead of the org named like the brand
    const env = useGh({ user: 'jane', orgs: ['acme', 'someone', 'zeta'] });
    const typed = withOrigin(folder('acme-omega'), 'https://github.com/someone/acme-omega.git');
    const { tty } = terminal(t);
    await pressEnterThrough(tty, runOnboard(typed, { id: 'acme', ...FLAGS, env }));
    assert.deepStrictEqual(readConfig(typed).repo, { owner: 'someone' });
  });

  test('--owner=acme-co writes repo: { owner: \'acme-co\' }', async (t) => {
    const root = folder('flagged');

    await quietly(t, () => runOnboard(root, { id: 'acme', owner: 'acme-co', ...FLAGS }));

    assert.deepStrictEqual(readConfig(root).repo, { owner: 'acme-co' });
  });

  test('a company that names the owner answers it: nothing is asked in a terminal, and no repo block is written', async (t) => {
    const { env } = companyMachine("{ repo: { owner: 'acme-co' } }", { base: useGh({ user: 'jane', orgs: ['acme', 'zeta'] }) });
    const flags = { id: 'acme', ...FLAGS, company: 'fixture-co', env };

    const root = folder('company-brand');
    const { tty } = terminal(t);
    const { asked } = await driveWizard(tty, runOnboard(root, flags), { ...ENTER_THE_REST, zeta: '\r' });
    assert.ok(!asked.includes('zeta'), 'the list of owners never showed');
    assert.ok(!('repo' in readConfig(root)));
    assert.strictEqual(loadConfig(root, undefined, { env }).config.repo.owner, 'acme-co');
    tty.close();

    // A clone of the company's own repo gives the same answer, so it is no answer of the brand's
    const cloned = withOrigin(folder('acme-omega'), 'https://github.com/acme-co/acme-omega.git');
    await quietly(t, () => runOnboard(cloned, flags));
    assert.ok(!('repo' in readConfig(cloned)));
  });

  test('over the owner a company names, --owner and the owner of the repo the folder came from are the brand\'s own', async (t) => {
    const { env } = companyMachine("{ repo: { owner: 'acme-co' } }", { base: useGh({ user: 'jane', orgs: ['acme', 'someone', 'zeta'] }) });
    const flags = { id: 'acme', ...FLAGS, company: 'fixture-co', env };

    const flagged = folder('flagged');
    await quietly(t, () => runOnboard(flagged, { ...flags, owner: 'other' }));
    assert.deepStrictEqual(readConfig(flagged).repo, { owner: 'other' });

    const headless = withOrigin(folder('acme-omega'), 'https://github.com/someone/acme-omega.git');
    await quietly(t, () => runOnboard(headless, flags));
    assert.deepStrictEqual(readConfig(headless).repo, { owner: 'someone' });

    // In a terminal the question is asked, that owner first: Enter takes it
    const typed = withOrigin(folder('acme-omega'), 'https://github.com/someone/acme-omega.git');
    const { tty } = terminal(t);
    const { asked } = await driveWizard(tty, runOnboard(typed, flags), { ...ENTER_THE_REST, zeta: '\r' });
    assert.ok(asked.includes('zeta'), 'the list of owners was asked');
    assert.deepStrictEqual(readConfig(typed).repo, { owner: 'someone' });
  });

  test('--org is no alias: --org=acme-co writes no repo block', async (t) => {
    const root = folder('old-flag');

    await quietly(t, () => runOnboard(root, { id: 'acme', org: 'acme-co', ...FLAGS }));

    assert.ok(!('repo' in readConfig(root)), 'the retired flag is unknown, so nothing names an owner');
  });

  test('a bare --owner is refused, naming the flag form', async (t) => {
    const root = folder('bare-owner');

    await assert.rejects((() => quietly(t, () => runOnboard(root, { id: 'acme', owner: true, ...FLAGS })))(), { message: /Invalid --owner: pass the GitHub owner \(--owner=acme\)/ });
  });

  test('no terminal, no flag and no origin writes no repo block', async (t) => {
    const root = folder('ownerless');

    await quietly(t, () => runOnboard(root, { id: 'acme', ...FLAGS }));

    assert.ok(!('repo' in readConfig(root)), 'no repo block');
  });

  test('with no origin, a missing or signed-out GitHub CLI skips the question with the skip line, and writes no repo block', async (t) => {
    const signedOut = folder('signed-out');
    const first = terminal(t);
    await pressEnterThrough(first.tty, runOnboard(signedOut, { id: 'acme', ...FLAGS }));
    first.tty.close();
    const firstText = first.lines.join('\n');
    assert.ok(firstText.includes(SKIP_LINE), `signed out, the skip line: ${firstText}`);
    assert.ok(!('repo' in readConfig(signedOut)));

    const missing = folder('no-gh');
    const second = terminal(t);
    await pressEnterThrough(second.tty, runOnboard(missing, { id: 'acme', ...FLAGS, env: withoutGh() }));
    const secondText = second.lines.join('\n');
    assert.ok(secondText.includes(SKIP_LINE), `no gh at all, the skip line: ${secondText}`);
    assert.ok(!('repo' in readConfig(missing)));
  });

  test('with an origin: in a terminal, a GitHub CLI that cannot answer leaves the origin owner as the answer, and no skip line', async (t) => {
    const signedOut = withOrigin(folder('acme-omega'), 'https://github.com/someone/acme-omega.git');
    const first = terminal(t);
    await pressEnterThrough(first.tty, runOnboard(signedOut, { id: 'acme', ...FLAGS }));
    first.tty.close();
    const firstText = first.lines.join('\n');
    assert.deepStrictEqual(readConfig(signedOut).repo, { owner: 'someone' }, 'signed out');
    assert.ok(!firstText.includes(SKIP_LINE), `no skip line when the origin answers: ${firstText}`);

    const missing = withOrigin(folder('acme-omega'), 'https://github.com/someone/acme-omega.git');
    const second = terminal(t);
    await pressEnterThrough(second.tty, runOnboard(missing, { id: 'acme', ...FLAGS, env: withoutGh() }));
    assert.deepStrictEqual(readConfig(missing).repo, { owner: 'someone' }, 'no gh at all');
    assert.ok(!second.lines.join('\n').includes(SKIP_LINE));
  });

  test('an old GitHub CLI: when `gh api user/orgs` fails (no --slurp), the wizard skips the question and never throws', async (t) => {
    const env = useGh({ user: 'jane', orgs: ['acme', 'beta'], noSlurp: true });
    const root = folder('old-gh');
    const { tty } = terminal(t);

    const report = await pressEnterThrough(tty, runOnboard(root, { id: 'acme', ...FLAGS, env }));

    assert.strictEqual(report.valid, true);
    assert.ok(!('repo' in readConfig(root)), 'no repo block');
  });

  test('one `execFn` passed to runOnboard runs both the owner question and the plugin offer', async (t) => {
    // A machine with claude and no plugin, so the offer is made through the same runner
    const gh = createGh({ user: 'jane', orgs: ['acme', 'beta'] });
    const machine = createMachine({ published: require('../../../package.json').version });
    const calls = [];
    const execFn = (file, args, options) => {
      calls.push([file, ...args]);
      return file === 'gh' ? gh(file, args, options) : machine.exec(file, args, options);
    };
    const root = folder('injected');
    const { tty } = terminal(t);
    const pathCalls = ghCalls().length;

    // The list reads: create a new org, then acme, the best match; a number key picks
    const pickSecond = async () => {
      await delay(100);
      await tty.answer('beta', '2');
      await delay(150);
      await tty.answer('beta', '\r');
    };
    const { asked } = await driveWizard(tty, runOnboard(root, { id: 'acme', ...FLAGS, execFn }), { ...ENTER_THE_REST, beta: pickSecond, Claude: 'n\r' });

    assert.ok(calls.some((call) => call[0] === 'gh' && call.includes('user/orgs')), `the owner question listed the orgs: ${JSON.stringify(calls)}`);
    assert.ok(calls.some((call) => call[0] === 'claude'), `the plugin offer read the machine: ${JSON.stringify(calls)}`);
    assert.ok(asked.includes('Claude'), 'the injected machine has no plugin, so the install was offered');
    assert.deepStrictEqual(ghCalls().slice(pathCalls), [], 'the gh on PATH was never called');
    assert.deepStrictEqual(readConfig(root).repo, { owner: 'acme' });
  });

  test('picking "create a new org" prints the GitHub page for it and asks again', async (t) => {
    const env = useGh({ user: 'jane', orgs: ['zeta', 'acme', 'beta'] });
    const root = folder('creator');
    const { tty, lines } = terminal(t);
    // Printed to the console or onto the prompt itself
    const pageShown = () => lines.join('\n').includes(CREATE_ORG_URL) || tty.streams.getRendered().includes(CREATE_ORG_URL);

    // The list reads: create a new org, acme, beta, jane, zeta; a number key picks
    const pickOwner = async () => {
      await delay(100);
      await tty.answer('zeta', '1');
      await delay(150);
      await tty.answer('zeta', '\r');
      await t.waitFor(() => assert.ok(pageShown(), 'the create-org page'), { timeout: 10000 });
      await delay(300);
      await tty.answer('zeta', '2');
      await delay(150);
      await tty.answer('zeta', '\r');
    };

    await driveWizard(tty, runOnboard(root, { id: 'acme', ...FLAGS, env }), { ...ENTER_THE_REST, zeta: pickOwner });

    assert.ok(pageShown(), 'the GitHub page for a new org was printed');
    assert.deepStrictEqual(readConfig(root).repo, { owner: 'acme' }, 'the question came back, and the second answer was written');
  });
});
