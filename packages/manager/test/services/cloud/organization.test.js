/**
 * The cloud service's `organization` step: the Google Cloud organization the config names,
 * against the one the project sits in. Each case is a brand of a company read from its own
 * files, on a stand-in for Google, since a real move cannot be undone. The cases about what
 * runs after the step walk the whole service over a converged project.
 */
const assert = require('node:assert/strict');
const { describe, test, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const { stripVTControlCharacters } = require('node:util');
const JSON5 = require('json5');

const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');
const ensureOrganization = require('../../../src/services/cloud/ensure/organization.js');
const { brandRun } = require('../../lib/brand-run.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { readConfigSource } = require('../../lib/config-fixture.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const {
  DOMAIN, PROJECT, EXPECTED_SDK, stagedRoot, fakeFirebase, convergedCf, runService, convergedResponses, denied,
} = require('../../lib/cloud-fixture.js');

// Tests must never see real credentials from the shell environment
applyEnv({ GOOGLE_CLIENT_ID: undefined, GOOGLE_CLIENT_SECRET: undefined, CLOUDFLARE_TOKEN: undefined, VAPID_PRIVATE_KEY: 'p'.repeat(43) });

const ACME = '123456789';
const OTHER = '987654321';
const ORGANIZATIONS = [
  { name: `organizations/${ACME}`, displayName: 'Acme' },
  { name: `organizations/${OTHER}`, displayName: 'Other' },
];

// The three choices, in the order the question lists them
const NOT_NOW = '\r';
const MOVE_IT = `${DOWN_ARROW}\r`;
const LEAVE_IT = `${DOWN_ARROW}${DOWN_ARROW}\r`;

/**
 * A converged brand on a machine of its own, its company naming Acme unless told otherwise.
 * @param {object} [answers]
 * @param {string|false|null} [answers.company] - `cloud.organizationId` in the company's file, null for no line
 * @param {string|false} [answers.brand] - The same in the brand's own file, left out for no line
 * @param {boolean} [answers.shared] - `cloud.shared` in the brand's file
 * @returns {{ root: string, companyRoot: string, sources: function(): string[], next: function(object=, object=): object }}
 *   `sources` answers both files as they stand, `next(options, vars)` what the brand's next run is handed
 */
function stageBrand({ company = ACME, brand, shared = false } = {}) {
  const { env, companyRoot } = companyMachine(JSON.stringify(company === null ? {} : { cloud: { organizationId: company } }));
  const root = stagedRoot(`${JSON.stringify({
    brand: { id: 'fixture-brand', name: 'Fixture Brand', url: `https://${DOMAIN}` },
    company: { id: 'fixture-co' },
    cloud: {
      provider: 'firebase', shared, organizationId: brand, oauthRedirectsConfigured: true,
      messaging: { vapidKey: 'B'.repeat(87) }, config: EXPECTED_SDK,
    },
    targets: { web: { type: 'web' }, backend: { type: 'backend' } },
  }, null, 2)}\n`);

  return {
    root,
    companyRoot,
    sources: () => [root, companyRoot].map((level) => readConfigSource(level)),
    next: (options, vars = {}) => brandRun(root, { ...env, ...vars }, options),
  };
}

/** Google, for a project of the organization `answer` gives: an id, null for none, or a function that throws. */
const google = (answer, more = {}) => fakeFirebase({ getProjectOrganization: answer, listOrganizations: ORGANIZATIONS, ...more });

const step = (run, firebaseApi) => ensureOrganization({ ...run, firebaseApi, projectId: PROJECT, changes: [] });

/** The whole cloud service over a project converged in every other way. */
const walk = ({ brandConfig, ...run }, firebase) => runService(brandConfig, { ...run, firebase, cloudflare: convergedCf() });

/** Everything the case prints from here on, as plain text. */
function printedBy(t) {
  const lines = captureConsole(t, ['log', 'warn', 'error']);
  return () => stripVTControlCharacters(lines.join('\n'));
}

/** A terminal that stays open for the case: a question nobody answers there leaves its text on it. */
function openTerminal(t) {
  const tty = openTtyPrompt();
  t.after(() => tty.close());
  return tty;
}

describe('cloud-organization', () => {
  // ─── Where the project sits ──────────────────────────────────────────────────
  test('a project in the organization the config names is said to be, by its id alone when the account cannot see its name', async (t) => {
    const printed = printedBy(t);
    const brand = stageBrand();
    const before = brand.sources();

    for (const [seen, line] of [[ORGANIZATIONS, `✓ Organization: Acme (${ACME})`], [[], `✓ Organization: ${ACME}`]]) {
      const firebase = google(ACME, { listOrganizations: seen });
      await step(brand.next(), firebase);
      assert.ok(printed().includes(line), printed());
      assert.deepStrictEqual(firebase.mutations(), []);
    }
    assert.deepStrictEqual(brand.sources(), before);
  });

  test('a project in another organization is a warning that names both, with no question and no move', async (t) => {
    const printed = printedBy(t);
    const tty = openTerminal(t);
    const firebase = google(OTHER);

    const result = await step(stageBrand().next(), firebase);

    assert.strictEqual(result.status, 'warned');
    assert.ok(printed().includes(`${PROJECT} sits in Other (${OTHER}), and cloud.organizationId names Acme (${ACME})`), printed());
    assert.strictEqual(tty.streams.getRendered(), '');
    assert.deepStrictEqual(firebase.mutations(), []);
  });

  // ─── A project in none: the question ─────────────────────────────────────────
  test('"Move it" moves the project into the company\'s organization, once, and the consent screen is read after that', async (t) => {
    printedBy(t);
    const tty = openTerminal(t);
    const brand = stageBrand();
    const before = brand.sources();
    const firebase = google(null, { ...convergedResponses(), moveProject: {} });

    const running = walk(brand.next(), firebase);
    await tty.answer('Not now', MOVE_IT);
    const result = await running;

    assert.deepStrictEqual(firebase.mutations(), [{ method: 'moveProject', args: [PROJECT, ACME] }]);
    const order = firebase.calls.map(({ method }) => method);
    assert.ok(order.indexOf('listBrands') > order.indexOf('moveProject'), order.join(', '));
    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(brand.sources(), before);
  });

  test('Enter moves and writes nothing, and the next run asks again', async (t) => {
    printedBy(t);
    const brand = stageBrand();
    const before = brand.sources();
    const firebase = google(null);

    for (const round of ['this run', 'the next run']) {
      const tty = openTerminal(t);
      const running = step(brand.next(), firebase);
      await tty.answer(`Move ${PROJECT} into Acme (${ACME})?`, NOT_NOW);
      await running;
      assert.deepStrictEqual(firebase.mutations(), [], round);
      assert.deepStrictEqual(brand.sources(), before, round);
    }
  });

  test('"Leave it outside, don\'t ask again" is the brand\'s own answer, and the next run asks nothing and names its line', async (t) => {
    const printed = printedBy(t);
    const brand = stageBrand();
    const [, company] = brand.sources();
    const firebase = google(null);

    const asked = openTerminal(t);
    const running = step(brand.next(), firebase);
    await asked.answer('Not now', LEAVE_IT);
    await running;

    assert.strictEqual(JSON5.parse(readConfigSource(brand.root)).cloud.organizationId, false);
    assert.strictEqual(readConfigSource(brand.companyRoot), company);
    assert.deepStrictEqual(firebase.mutations(), []);

    const tty = openTerminal(t);
    const next = google(null);
    await step(brand.next(), next);

    assert.strictEqual(tty.streams.getRendered(), '');
    assert.deepStrictEqual(next.calls, [], 'Google is not asked');
    assert.ok(printed().includes(`cloud.organizationId is false in config/omega.json5, and the company names ${ACME}`), printed());
  });

  test('--yes never answers the question: it is asked on a terminal, and Enter still moves nothing', async (t) => {
    printedBy(t);
    const tty = openTerminal(t);
    const firebase = google(null);

    const running = step(stageBrand().next({}, { OMEGA_YES: '1' }), firebase);
    await tty.answer('Not now', NOT_NOW);
    await running;

    assert.deepStrictEqual(firebase.mutations(), []);
  });

  test('with no terminal, --yes or not, nothing moves and the move is on the list of steps that need a person', async (t) => {
    const printed = printedBy(t);

    for (const vars of [{}, { OMEGA_YES: '1' }]) {
      const brand = stageBrand();
      const before = brand.sources();
      const firebase = google(null);

      const result = await step(brand.next({}, vars), firebase);

      assert.match(result.output.organization.needsInteractive, /mov/i);
      assert.deepStrictEqual(firebase.mutations(), []);
      assert.deepStrictEqual(brand.sources(), before);
    }
    assert.ok(printed().includes(`${PROJECT} sits in no organization, and cloud.organizationId names Acme (${ACME})`), printed());
  });

  test('a dry run says what it would ask, and asks, moves and writes nothing', async (t) => {
    const printed = printedBy(t);
    const tty = openTerminal(t);
    const brand = stageBrand();
    const before = brand.sources();
    const firebase = google(null);

    await step(brand.next({ dryRun: true }), firebase);

    assert.match(printed(), /dry run[^\n]*mov/i);
    assert.strictEqual(tty.streams.getRendered(), '');
    assert.deepStrictEqual(firebase.mutations(), []);
    assert.deepStrictEqual(brand.sources(), before);
  });

  // ─── Nothing to compare ──────────────────────────────────────────────────────
  test('a brand that says false over a company that names one gets the line that names its file, and Google is not asked', async (t) => {
    const printed = printedBy(t);
    const tty = openTerminal(t);
    const firebase = google(null);

    await step(stageBrand({ brand: false }).next(), firebase);

    assert.ok(printed().includes(`cloud.organizationId is false in config/omega.json5, and the company names ${ACME}: the brand's word wins. Delete the line to follow the company.`), printed());
    assert.strictEqual(tty.streams.getRendered(), '');
    assert.deepStrictEqual(firebase.calls, []);
  });

  test('false or nothing at both levels reads nothing and says nothing', async (t) => {
    const printed = printedBy(t);

    for (const answers of [{ company: null }, { company: null, brand: false }, { company: false }, { company: false, brand: false }]) {
      const firebase = google(null);
      await step(stageBrand(answers).next(), firebase);
      assert.deepStrictEqual(firebase.calls, [], JSON.stringify(answers));
      assert.strictEqual(printed(), '', JSON.stringify(answers));
    }
  });

  test('a shared project is never compared with the organization', async (t) => {
    const printed = printedBy(t);
    const firebase = google(null, convergedResponses());

    const result = await walk(stageBrand({ shared: true }).next(), firebase);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firebase.callsTo('getProjectOrganization'), []);
    assert.doesNotMatch(printed(), /organization/i);
  });

  // ─── Google refuses ──────────────────────────────────────────────────────────
  test('a place Google does not give is one line and no question, and the later steps run', async (t) => {
    const printed = printedBy(t);
    const tty = openTerminal(t);
    const firebase = google(() => { throw new Error('The caller does not have permission'); }, convergedResponses());

    const result = await walk(stageBrand().next(), firebase);

    assert.ok(printed().includes(`Could not read which organization ${PROJECT} sits in: The caller does not have permission`), printed());
    assert.strictEqual(tty.streams.getRendered(), '');
    assert.deepStrictEqual(firebase.mutations(), []);
    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.warned.map(({ operation }) => operation), ['organization']);
    assert.strictEqual(firebase.callsTo('listBrands').length, 1, 'the consent screen step ran');
  });

  /** The whole walk of a run whose person says "Move it", Google answering the move with `ending`. */
  async function moved(t, ending) {
    const tty = openTerminal(t);
    const firebase = google(null, { ...convergedResponses(), moveProject: ending });

    const running = walk(stageBrand().next(), firebase);
    await tty.answer('Not now', MOVE_IT);

    return { firebase, result: await running };
  }

  test('a move Google refuses fails the step with its reason and what the account needs, and the later steps run', async (t) => {
    const printed = printedBy(t);

    const { firebase, result } = await moved(t, denied);

    assert.strictEqual(result.status, 'error');
    assert.deepStrictEqual(result.failed.map(({ operation }) => operation), ['organization']);
    assert.match(result.failed[0].reason, /The caller does not have permission/);
    assert.strictEqual(result.goOn, true, 'a refused move never costs the run');
    assert.match(printed(), /Project IAM Admin on the project and Project Creator on the organization/);
    assert.strictEqual(firebase.callsTo('listBrands').length, 1, 'the consent screen step ran');
  });

  test('a move Google has not finished is a warning that says so, and the later steps run', async (t) => {
    const printed = printedBy(t);

    const { firebase, result } = await moved(t, { pending: true, operationName: 'operations/pm.1' });

    assert.match(printed(), /still|not finished/i);
    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.warned.map(({ operation }) => operation), ['organization']);
    assert.match(result.warned[0].reason, /finish it with npx omega manage --service=cloud$/);
    assert.strictEqual(firebase.callsTo('listBrands').length, 1, 'the consent screen step ran');
  });
});
