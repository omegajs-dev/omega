/**
 * Disperse service tests: each target's keys go to the brand's source repo as Actions
 * secrets, after the last service that asks for or makes one.
 *
 * The transport is devkit's, and every deploy precheck calls it too. What these prove is
 * the manager's half: a target that still owes a key warns and holds nobody up, a key
 * GitHub refuses fails its target alone, the keys omega sends for no target are deleted
 * once every key is sent, and a dry run writes nothing. The place of the service in the
 * walk is commands/manage/walk.test.js's.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, mkTmp, ownEnv, applyEnv, captureConsole, withOrigin } = require('@omega.js/devkit/test');
const { CI_FLAGS } = require('@omega.js/devkit/ci');
const { recordTools, NO_RECORDED_TOOLS } = require('@omega.js/devkit/test/recorded-tools');
const jetpack = require('fs-jetpack');

// A call that missed its `env` reaches no real `claude` or `gh`, and no real ~/.omega
require('../../lib/machine-floor.js');

const { OPERATIONS } = require('../../../src/config.js');
const service = require('../../../src/services/disperse/index.js');
const { operationsOf, ended, wordsOf, assertRefusedAlone, wordsAfter, unsaid } = require('../../lib/changes.js');

// A token of the shell's would stand in for the machine's sign-in
applyEnv(['GH_TOKEN', 'GITHUB_TOKEN']);

const SOURCE = 'fixture-org/fixture-brand-omega';

/**
 * A brand root with targets, each named for its type, and what the walk hands every service.
 *
 * @param {string[]} types - The target types
 * @param {object} [input]
 * @param {string} [input.brandEnv] - The brand .env contents
 * @param {object} [input.extra] - Extra brand config keys
 * @returns {{ root: string, config: object, targets: object[] }}
 */
function brandWith(types, { brandEnv = '', extra = {} } = {}) {
  const root = mkTmp('omega-disperse-');
  const config = {
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
    repo: { provider: 'github', owner: 'fixture-org' },
    targets: Object.fromEntries(types.map((type) => [type, { type }])),
    ...extra,
  };

  jetpack.write(path.join(root, 'package.json'), { name: 'fixture-brand', private: true, workspaces: ['targets/*'] });
  jetpack.write(path.join(root, 'config', 'omega.json5'), JSON.stringify(config));
  jetpack.write(path.join(root, '.env'), brandEnv);

  // A real checkout of the brand's own SOURCE repo, which the publisher's origin gate reads
  withOrigin(root, `https://github.com/${SOURCE}.git`);

  const targets = types.map((type) => {
    const dir = path.join(root, 'targets', type);
    jetpack.write(path.join(dir, 'package.json'), { name: `fixture-brand-${type}`, private: true });
    return { name: type, dir: `targets/${type}`, path: dir, target: type };
  });

  return { root, config, targets };
}

/**
 * One run of the service over a brand, through a signed-in `gh` that shows its source repo and takes each
 * secret, but for `answers`.
 *
 * @param {object} brand - From brandWith()
 * @param {object} [run]
 * @param {object} [run.answers] - By a call's first words, `gh`'s answer in place of its usual one
 * @param {object} [run.options] - More of the run's options
 * @returns {Promise<{ result: object, sent: string[], writes: string[] }>} The result, each `gh secret set` as
 *   `<key> --repo <slug>`, and each `gh secret set` and `delete` in order, as the words behind `gh secret`
 */
async function disperse({ root, config, targets }, { answers = {}, options = {} } = {}) {
  const { env: { PATH }, ran } = recordTools({
    gh: {
      'api user': { stdout: '{"login":"fixture-user"}\n' },
      [`api repos/${SOURCE}`]: { stdout: `{"full_name":"${SOURCE}","private":true}\n` },
      ...answers,
      // It reads the value it is sent, or a sender still writing would fail
      'secret set': { stdin: true },
    },
  });

  const result = await service.run({
    brandId: 'fixture-brand',
    brandRoot: root,
    companyRoot: null,
    brandConfig: config,
    brand: { id: 'fixture-brand', root, config, enabledTargets: Object.keys(config.targets), targets },
    targets,
    operations: OPERATIONS.disperse,
    options: { env: { ...ownEnv(CI_FLAGS), PATH }, ...options },
  });

  const writes = ran().filter((command) => /^gh secret (set|delete) /.test(command)).map((command) => command.slice('gh secret '.length));
  return { result, writes, sent: writes.filter((words) => words.startsWith('set ')).map((words) => words.slice('set '.length)) };
}

/** `gh`'s answer for a repo that holds these secrets. */
const holds = (...names) => ({ 'secret list': { stdout: JSON.stringify(names.map((name) => ({ name }))) } });

describe('disperse', { skip: NO_RECORDED_TOOLS }, () => {
  test('a dry run says the plan once and the target\'s key NAMES once, never the sender\'s own line beside them, and sends nothing', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    const { result, sent } = await disperse(brandWith(['extension'], { brandEnv: 'CHROME_CLIENT_ID=client-id\n' }), { options: { dryRun: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(ended(result), ['planned']);
    assert.deepStrictEqual(unsaid(result, lines), []);
    assert.deepStrictEqual(wordsAfter('Dry run: would ', lines).filter((words) => words.includes('secret')), wordsOf(result, 'planned'), lines.join('\n'));
    assert.strictEqual(lines.filter((line) => line.includes('CHROME_CLIENT_ID')).length, 1, lines.join('\n'));
    assert.deepStrictEqual(sent, []);
  });

  test('with no source repo on GitHub to hold them, none is sent', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);

    const { result, sent } = await disperse(brandWith(['extension'], { brandEnv: 'CHROME_CLIENT_ID=client-id\n' }), {
      answers: { [`api repos/${SOURCE}`]: { status: 1, stderr: 'gh: Not Found (HTTP 404)\n' } },
    });

    assert.strictEqual(result.failed, undefined, 'the repo service said so already');
    assert.deepStrictEqual(sent, []);
  });

  test('a target that still owes keys is a warning that names each, none of its keys is sent, and the next target\'s are', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const brand = brandWith(['desktop', 'extension'], { brandEnv: 'CHROME_CLIENT_ID=client-id\nMY_KEY=own-fixture\n' });

    const { result, sent } = await disperse(brand);

    assert.strictEqual(result.status, 'warned', 'so the walk goes on');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['secrets']);
    const [{ reason }] = result.warned;
    for (const word of ['desktop', 'WIN_EV_TOKEN_PATH', 'WIN_CSC_KEY_PASSWORD', 'SNAPCRAFT_STORE_CREDENTIALS']) assert.ok(reason.includes(word), reason);
    assert.deepStrictEqual(sent.map((words) => words.split(' ')[0]).sort(), ['CHROME_CLIENT_ID', 'MY_KEY'], 'each once, for the extension alone');
  });

  test('a signing key whose file is not there is owed too, and the run names the walk that makes it', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    // Apple signing declared, and no signing tree: a brand .env can value none of these
    const brand = brandWith(['desktop'], { brandEnv: 'CSC_KEY_PASSWORD=pw\n', extra: { certificates: { providers: { apple: { teamId: 'TEAMTEST12' } } } } });

    const { result, sent } = await disperse(brand);

    assert.strictEqual(result.status, 'warned');
    assert.match(result.warned[0].reason, /CSC_LINK/);
    assert.match(lines.join('\n'), /omega manage --service certificates/);
    assert.deepStrictEqual(sent, []);
  });

  test('a key gh refuses fails the step, naming the target, the key and the reason, and the next target is still sent', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const brand = brandWith(['extension', 'web'], { brandEnv: 'CHROME_CLIENT_ID=client-fixture\nMY_KEY=own-fixture\n' });

    const { result, sent } = await disperse(brand, { answers: { 'secret set CHROME_CLIENT_ID': { status: 1, stderr: 'HTTP 403: no access', stdin: true } } });

    assertRefusedAlone(result, 'secrets', /HTTP 403: no access/);
    const [{ what, reason }, ...others] = result.changes.filter(({ status }) => status === 'failed');
    assert.deepStrictEqual(others, []);
    for (const named of ['extension', 'CHROME_CLIENT_ID']) assert.ok(`${what}: ${reason}`.includes(named), `${what}: ${reason}`);
    assert.strictEqual(sent.filter((words) => words.startsWith(`MY_KEY --repo ${SOURCE}`)).length, 2, 'the refused target\'s other key, and the next target\'s');
  });

  // ─── What GitHub keeps ───────────────────────────────────────────────────────
  const TWO_TARGETS = { brandEnv: 'CHROME_CLIENT_ID=client-fixture\nMY_KEY=own-fixture\n' };
  const HELD = holds('CHROME_CLIENT_ID', 'MY_KEY', 'OLD_KEY', 'OLDER_KEY');
  /** The changes that ended so and name both old keys: one, where the delete is one change. */
  const deedsOf = (result, status) => wordsOf(result, status).filter((words) => words.includes('OLD_KEY') && words.includes('OLDER_KEY'));

  test('the keys omega sends for no target are deleted once both targets\' keys are sent, as one change that names each', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);

    const { result, writes } = await disperse(brandWith(['extension', 'web'], TWO_TARGETS), { answers: HELD });

    assert.strictEqual(result.status, 'success', result.error);
    assert.deepStrictEqual(writes, [
      `set CHROME_CLIENT_ID --repo ${SOURCE}`,
      `set MY_KEY --repo ${SOURCE}`,
      `set MY_KEY --repo ${SOURCE}`,
      `delete OLD_KEY --repo ${SOURCE}`,
      `delete OLDER_KEY --repo ${SOURCE}`,
    ]);
    assert.strictEqual(deedsOf(result, 'made').length, 1, wordsOf(result, 'made').join('\n'));
  });

  test('a dry run plans that delete as one change that names each, and deletes nothing', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    const { result, writes } = await disperse(brandWith(['extension', 'web'], TWO_TARGETS), { answers: HELD, options: { dryRun: true } });

    assert.strictEqual(deedsOf(result, 'planned').length, 1, wordsOf(result, 'planned').join('\n'));
    assert.deepStrictEqual(unsaid(result, lines), []);
    assert.deepStrictEqual(writes, []);
  });

  test('a key GitHub refuses to take leaves every old one standing', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);

    const { result, writes } = await disperse(brandWith(['extension', 'web'], TWO_TARGETS), {
      answers: { ...HELD, 'secret set CHROME_CLIENT_ID': { status: 1, stderr: 'HTTP 403: no access', stdin: true } },
    });

    assertRefusedAlone(result, 'secrets', /HTTP 403: no access/);
    assert.deepStrictEqual(writes.filter((words) => words.startsWith('delete ')), []);
  });

  test('where GitHub refuses one of two deletes, the run names the refused key with the reason, so the command ends with 1, and the key that went', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);

    const { result, writes } = await disperse(brandWith(['extension', 'web'], TWO_TARGETS), {
      answers: { ...HELD, 'secret delete OLD_KEY': { status: 1, stderr: 'HTTP 403: Must have admin rights to Repository.' } },
    });

    assert.strictEqual(writes.filter((words) => words.startsWith('delete ')).length, 2, 'both were tried');
    assertRefusedAlone(result, 'secrets', /OLD_KEY\b.*HTTP 403: Must have admin rights/);
    // The words of the whole deed name both keys, and say of neither what became of it
    const deeds = result.changes.map(({ what }) => what).filter((words) => words.includes('OLD_KEY') && words.includes('OLDER_KEY'));
    const told = lines.map((line) => deeds.reduce((text, deed) => text.replace(deed, ''), stripVTControlCharacters(line)));
    assert.ok(told.some((line) => line.includes('OLDER_KEY')), lines.join('\n'));
  });
});
