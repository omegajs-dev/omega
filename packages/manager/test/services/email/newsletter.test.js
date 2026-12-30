/**
 * Beehiiv service tests: every operation against a method-level recording
 * fake. Proves skip semantics, what the key's scopes lack, the converged
 * zero-mutation no-op, publication resolution (config/state verify, auto-match by name, the
 * manual-creation warn — publications have no create API), SSOT-driven
 * custom-field reconciliation diffed by display, the segments operation
 * (Beehiiv has no segment-create API — the API side never mutates; the
 * interactive extension-automation path is driven end-to-end over a fake
 * TTY + a REAL ws client standing in for the extension, with the
 * post-automation re-verify pinned to what the API reports), the min-diff
 * webhook patch, what a refused write does, and the dry-run guarantee.
 */
const assert = require('node:assert/strict');
const { setImmediate } = require('node:timers/promises');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, ownEnv, applyEnv, captureConsole, freePort } = require('@omega.js/devkit/test');
const WebSocket = require('ws');

const { OPERATIONS } = require('../../../src/config.js');
const { fieldsFor, segmentsFor } = require('../../../src/lib/backend-marketing.js');
const { loadBrand } = require('../../../src/lib/brand.js');
const { operationsOf, ended, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { companyMachine } = require('../../lib/company-machine.js');
const { missingPermissionsOf } = require('../../lib/edge-fixture.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { liveSite } = require('../../lib/live-site.js');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');
const service = require('../../../src/services/newsletter/index.js');
const { BeehiivAPI } = require('../../../src/services/newsletter/lib/beehiiv-api.js');
const { emailProviderForRole } = require('@omega.js/config');

// Tests must never see real credentials from the shell environment
applyEnv({ BEEHIIV_API_KEY: undefined, OMEGA_WEBHOOK_KEY: undefined });

const DOMAIN = 'fixture-brand.test';
const BRAND_NAME = 'Fixture Brand';
const PUB_ID = 'pub_fixture123';
// Why the service skips on a config that names another provider, and on one whose switch is off
const NOT_PICKED = 'marketing.newsletter.providers does not pick beehiiv';
const TURNED_OFF = 'marketing.newsletter.enabled: false';
const WEBHOOK_KEY = 'fixture-webhook-key';
const WEBHOOK_URL = `https://api.${DOMAIN}/omega/marketing/webhook/forward?provider=beehiiv&key=${WEBHOOK_KEY}`;
const WEBHOOK_DESCRIPTION = '@omega.js/backend consent pipeline (managed by OMEGA: do not edit manually)';
const EVENT_TYPES = ['subscription.unsubscribed', 'subscription.deleted', 'subscription.paused'];

const BEEHIIV_FIELDS = fieldsFor('beehiiv');
const KIND_MAP = { text: 'string', number: 'integer', date: 'datetime' };

// ─── Fixtures ────────────────────────────────────────────────────────────────

// `company` is the RESOLVED section: a brand with no company of its own
// resolves to its OWN url. A null `address` is a brand with no contact address.
function brandConfig({ url = `https://${DOMAIN}`, address = `support@${DOMAIN}`, company = { id: null, url, images: {} }, webhooks = true, publicationId = null, newsletter = {} } = {}) {
  return {
    brand: { id: 'fixture-brand', name: BRAND_NAME, url, description: 'A fixture brand', ...(address ? { contact: { email: address } } : {}) },
    company: { cloud: { config: {} }, ...company, webhooks },
    marketing: {
      newsletter: {
        enabled: true,
        providers: { beehiiv: { publicationId } },
        ...newsletter,
      },
    },
    targets: { web: { type: 'web' } },
  };
}

const BEEHIIV_SEGMENTS = segmentsFor('beehiiv', brandConfig());

// What omega needs of a key, by what Beehiiv's list calls it. A plan with no post API lists no `posts`
const WHOLE_KEY = {
  identify: ['read'], publications: ['read'], custom_fields: ['read', 'write'], segments: ['read'], webhooks: ['read', 'write'], subscriptions: ['read', 'write'],
};
const namesOf = (listed) => Object.entries(listed).flatMap(([resource, actions]) => actions.map((action) => `${resource}:${action}`));

const READ_METHODS = ['getScopes', 'getPublication', 'listPublications', 'getCustomFields', 'getSegments', 'listWebhooks'];
const MUTATING_METHODS = ['createCustomField', 'deleteCustomField', 'createWebhook', 'updateWebhook'];

/** Method-level recording fake — a call with no configured response throws LOUDLY. */
function fakeBeehiiv(responses = {}) {
  const api = { calls: [] };

  for (const method of [...READ_METHODS, ...MUTATING_METHODS]) {
    api[method] = async (...args) => {
      api.calls.push({ method, args });
      if (!(method in responses)) {
        throw new Error(`fakeBeehiiv: unexpected call ${method}(${JSON.stringify(args)})`);
      }
      const responder = responses[method];
      return typeof responder === 'function' ? responder(...args) : structuredClone(responder);
    };
  }

  api.mutations = () => api.calls.filter((c) => MUTATING_METHODS.includes(c.method));
  api.callsTo = (method) => api.calls.filter((c) => c.method === method);
  return api;
}

/** Everything already matches — the whole service should be reads only. */
function convergedResponses() {
  return {
    getScopes: namesOf(WHOLE_KEY),
    getPublication: { id: PUB_ID, name: BRAND_NAME },
    getCustomFields: BEEHIIV_FIELDS.map((f, i) => ({ id: `bf${i}`, name: f.name, display: f.display, kind: KIND_MAP[f.type] })),
    getSegments: BEEHIIV_SEGMENTS.map((s, i) => ({ id: `bs${i}`, name: s.name })),
    listWebhooks: [{ id: 'wh_1', url: WEBHOOK_URL, event_types: [...EVENT_TYPES], description: WEBHOOK_DESCRIPTION, enabled: true }],
  };
}

const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');

// Writeback target — the publication op edits config/omega.json5 in the
// brand root; these comments must survive every service write.
const WRITEBACK_CONFIG = `// Fixture Brand — hand-edited writeback target
{
  brand: { id: 'fixture-brand', name: "Fixture Brand" },
  marketing: {
    newsletter: {
      enabled: true, // the resolved id lands next to this
    },
  },
}
`;

/**
 * A brand on a machine of its own, as `omega manage` loads it.
 * @param {object} [written]
 * @param {string} [written.brand] - The text of the brand's `marketing.newsletter`, no such line when absent
 * @param {string} [written.company] - The text of its company's
 * @param {string} [written.targets] - The text of its targets, a backend alone unless given
 * @returns {{ config: object, brandRoot: string, env: object }} `env` holds the webhook key, never Beehiiv's
 */
function loadedBrand({ brand, company, targets = "backend: { type: 'backend' }" } = {}) {
  const line = (section) => (section ? `marketing: { newsletter: ${section} },` : '');
  const { env } = companyMachine(`{ ${line(company)} }`, { base: ownEnv({ OMEGA_WEBHOOK_KEY: WEBHOOK_KEY }) });
  const brandRoot = makeBrandRoot(`{
    brand: { id: 'fixture-brand', name: '${BRAND_NAME}', url: 'https://${DOMAIN}', contact: { email: 'support@${DOMAIN}' } },
    company: { id: 'fixture-co' },
    cloud: { provider: 'firebase', config: { projectId: 'fixture-live' } },
    ${line(brand)}
    targets: { ${targets} },
  }`);

  return { config: loadBrand(brandRoot, { env }).config, brandRoot, env };
}

// Each run has an env of its own that holds the webhook key, unless `options` names one.
function runService(config, { beehiiv, options = {}, serviceData = {}, brandRoot } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot: brandRoot || makeBrandRoot(WRITEBACK_CONFIG), // the publication op writes into config/omega.json5 here
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.newsletter,
    options: { env: ownEnv({ OMEGA_WEBHOOK_KEY: WEBHOOK_KEY }), ...options },
    serviceData,
    beehiivApi: beehiiv,
  });
}

/** One run over a converged publication, Beehiiv's list of what the key may do read by the real client as <answer>. */
async function runWithKey(t, answer) {
  // The client calls the global fetch, which has no seam
  t.mock.method(globalThis, 'fetch', await liveSite(t, { 'https://api.beehiiv.com/v2/workspaces/permissions': answer }));
  const env = ownEnv({ OMEGA_WEBHOOK_KEY: WEBHOOK_KEY, BEEHIIV_API_KEY: 'bh-made-up' });
  const api = fakeBeehiiv({ ...convergedResponses(), getScopes: () => new BeehiivAPI({ env }).getScopes() });

  const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api, options: { env } });

  return { api, env, result };
}

// ─── What Beehiiv refuses ────────────────────────────────────────────────────

/** Beehiiv's 400, as the client throws it. */
const refused = () => { throw new Error('Beehiiv API error (400): Bad Request'); };

/** What Beehiiv may refuse: the step it fails, and how the publication differs. The segments have no write there. */
const REFUSALS = {
  'a field': { step: 'custom-fields', drift: { getCustomFields: convergedResponses().getCustomFields.slice(1), createCustomField: refused } },
  'the webhook': { step: 'webhook', drift: { listWebhooks: [], createWebhook: refused } },
};

/**
 * A fake extension: retries until the AutomationClient's server is up,
 * then answers every OMEGA_AUTOMATE with a success whose value satisfies
 * all the automation's clicked/typed gates. Records the command stream.
 * A command that types the text `lost` finds no element, and fails.
 */
function startFakeExtension(port, { lost } = {}) {
  const commands = [];
  let ws = null;
  let stopped = false;

  const tryConnect = () => {
    if (stopped) return;
    ws = new WebSocket(`ws://127.0.0.1:${port}`);
    ws.on('error', () => setTimeout(tryConnect, 25));
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      commands.push(msg);
      const answer = lost && msg.params.text === lost
        ? { success: false, error: { message: `no element matches ${msg.params.selector}`, code: 'ELEMENT_NOT_FOUND' } }
        : { success: true, result: { value: { clicked: true, typed: true, focused: true } } };
      ws.send(JSON.stringify({ type: 'OMEGA_AUTOMATE_RESULT', id: msg.id, ...answer }));
    });
  };
  tryConnect();

  return { commands, stop: () => { stopped = true; ws?.terminate(); } };
}

// ─── Interactive create-publication flow (browser open + poll) ────────────────

const opener = require('@omega.js/devkit/open');

/**
 * The service at a terminal, its missing segments handed to the extension on `port`.
 * @param {import('node:test').TestContext} t - The case's context, whose end closes the terminal
 * @param {object} api - The fake Beehiiv
 * @param {number} port - The port the extension is looked for on
 * @param {{ yes?: boolean }} [options] - `yes` runs it with --yes, which asks no question first
 * @returns {Promise<{ running: Promise<object> }>} The run, going on as the automation starts
 */
async function handToExtension(t, api, port, { yes = false } = {}) {
  t.mock.method(opener, 'openExternal', async () => true); // the Enter gate always opens, never a real browser in tests
  const tty = openTtyPrompt();
  t.after(() => tty.close());

  const env = ownEnv({ OMEGA_WEBHOOK_KEY: WEBHOOK_KEY, OMEGA_EXTENSION_PORT: String(port), OMEGA_YES: yes ? '1' : undefined });
  const running = runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api, options: { env } });
  if (!yes) await tty.answer('Create missing segments?', '\r'); // default: Automate via extension
  await tty.answer('Press Enter to open the Beehiiv segments page', '\r');
  await tty.answer('(enter)=done', '\r'); // publication selected: start the automation

  return { running };
}

describe('newsletter', () => {
  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  // What the brand and its company write about the newsletter, and why the run then skips it
  for (const [what, { brand, company, reason }] of Object.entries({
    'the brand\'s enabled: false': { brand: '{ enabled: false }', reason: TURNED_OFF },
    'the brand\'s false over its company\'s true': { brand: '{ enabled: false }', company: '{ enabled: true }', reason: TURNED_OFF },
    'its company\'s false alone': { company: '{ enabled: false }', reason: TURNED_OFF },
    'a null for the whole section': { brand: 'null', reason: 'marketing.newsletter: null' },
    'a false for the whole section': { brand: 'false', reason: 'marketing.newsletter: false' },
  })) {
    test(`newsletter: ${what} skips the service for that reason, and asks for no key`, async () => {
      const { config, brandRoot, env } = loadedBrand({ brand, company });

      const result = await runService(config, { brandRoot, options: { env } });

      assert.strictEqual(result.status, 'skipped');
      assert.strictEqual(result.reason, reason);
      assert.strictEqual(result.missingEnv, undefined);
    });
  }

  test('newsletter: a different newsletter provider skips the service', async () => {
    const result = await runService(brandConfig({ newsletter: { providers: { other: {} } } }), { beehiiv: fakeBeehiiv() });
    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, NOT_PICKED);
  });

  test('newsletter: beehiiv turned off skips the service, which asks for no key and names the line', async () => {
    const tty = openTtyPrompt();
    try {
      // An ask would wait on keys never typed, so the run settling proves there was none
      const result = await runService(brandConfig({ newsletter: { providers: { beehiiv: false } } }));

      assert.strictEqual(result.status, 'skipped');
      assert.strictEqual(result.reason, 'marketing.newsletter.providers.beehiiv: false');
    } finally {
      tty.close();
    }
  });

  test('newsletter: a brand with a backend that writes nothing and has no Beehiiv key is told which key is missing', async (t) => {
    captureConsole(t);
    const { config, brandRoot, env } = loadedBrand();

    const result = await runService(config, { brandRoot, options: { env } });

    assert.strictEqual(result.status, 'skipped');
    assert.deepStrictEqual(result.missingEnv, ['BEEHIIV_API_KEY']);
  });

  test('newsletter: in a terminal that brand is asked for the key, and "Disable" is remembered: the next run asks nothing', async (t) => {
    captureConsole(t);
    const { config, brandRoot, env } = loadedBrand();
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    const running = runService(config, { brandRoot, options: { env } });
    await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
    assert.strictEqual((await running).status, 'skipped');

    const { config: written } = loadBrand(brandRoot, { env });
    assert.strictEqual(written.marketing.newsletter.enabled, false, readConfigSource(brandRoot));

    // An ask would wait on keys never typed, so the run settling proves there was none
    const next = await runService(written, { brandRoot, options: { env } });
    assert.strictEqual(next.reason, TURNED_OFF);
  });

  test('newsletter: a brand with no backend is asked for no key', async (t) => {
    const { config, brandRoot, env } = loadedBrand({ targets: "web: { type: 'web' }" });
    const tty = openTtyPrompt();
    t.after(() => tty.close());

    // An ask would wait on keys never typed, so the run settling proves there was none
    const result = await runService(config, { brandRoot, options: { env } });

    assert.strictEqual(result.status, 'skipped');
    assert.deepStrictEqual(result.missingEnv || [], []);
  });

  // Beehiiv is the provider of a brand that names none
  for (const [what, written] of Object.entries({
    'no line anywhere': {},
    'a null at the switch': { brand: '{ enabled: null }' },
    'the brand\'s enabled: true': { brand: '{ enabled: true }' },
    'enabled: true with an empty providers': { brand: '{ enabled: true, providers: {} }' },
    'its company\'s enabled: true alone': { company: '{ enabled: true }' },
  })) {
    test(`newsletter: ${what} sets it up at Beehiiv`, async () => {
      const { config, brandRoot, env } = loadedBrand(written);
      const api = fakeBeehiiv({ ...convergedResponses(), listPublications: [{ id: PUB_ID, name: BRAND_NAME }], updateWebhook: {} });

      const result = await runService(config, { beehiiv: api, brandRoot, options: { env } });

      assert.strictEqual(result.status, 'success', result.error || result.reason);
      assert.strictEqual(result.state.publicationId, PUB_ID);
    });
  }

  test('newsletter: the service answers to the provider row of the newsletter role', async () => {
    const row = emailProviderForRole('newsletter');
    const otherRole = emailProviderForRole('campaigns');

    const unkeyed = await runService(brandConfig()); // no injected api, so the credential check applies
    assert.strictEqual(unkeyed.status, 'skipped');
    assert.ok(unkeyed.reason.includes(row.envKey), 'the missing credential is the row\'s env key');

    // The campaigns role's provider chosen under newsletter is not this service's
    const misrouted = await runService(brandConfig({ newsletter: { providers: { [otherRole.id]: {} } } }), { beehiiv: fakeBeehiiv() });
    assert.strictEqual(misrouted.status, 'skipped');
    assert.strictEqual(misrouted.reason, NOT_PICKED);
  });

  test('newsletter: skips without brand.url', async () => {
    const result = await runService(brandConfig({ url: '' }), { beehiiv: fakeBeehiiv() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /brand\.url/);
  });

  // ─── Converged no-op ─────────────────────────────────────────────────────────
  test('newsletter: fully converged brand is a zero-mutation no-op across every operation', async () => {
    const api = fakeBeehiiv(convergedResponses());

    const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(result.changes, undefined);
    assert.strictEqual(result.state.publicationId, PUB_ID);
  });

  // ─── What the key may do, looked at before it is needed ──────────────────────
  for (const [what, answer, name, without] of [
    ['a key that cannot write subscribers', { status: 200, body: { data: { ...WHOLE_KEY, subscriptions: ['read'] } } }, 'subscriptions:write', 'add, find or remove a subscriber'],
    // Beehiiv refuses the list itself to a key that may not read it
    [
      'a key that may not list what it may do',
      { status: 403, body: { status: 403, statusText: 'Forbidden', errors: [{ message: 'Not allowed', code: 'TOKEN_FORBIDDEN' }] } },
      'identify:read',
      'list what the key may do',
    ],
  ]) {
    test(`permissions: ${what} is a warning with the line for ${name}, and every other step runs`, async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);

      const { api, env, result } = await runWithKey(t, answer);

      assert.strictEqual(result.status, 'warned');
      assert.deepStrictEqual(operationsOf(result.warned), ['permissions']);
      assert.match(result.warned[0].reason, /^BEEHIIV_API_KEY is missing 1 permission/);
      assert.ok(api.callsTo('listWebhooks').length > 0, 'the last step ran');
      const line = `BEEHIIV_API_KEY is missing the permission "${name}": without it omega cannot ${without}. Add it at https://app.beehiiv.com/settings/workspace/api`;
      assert.ok(lines.join('\n').includes(line), lines.join('\n'));
      assert.strictEqual(missingPermissionsOf(t, env).split(line).length - 1, 1);
    });
  }

  test('permissions: a key Beehiiv lists no posts for passes, since a plan with no post API has none to list', async (t) => {
    const { api, env, result } = await runWithKey(t, { status: 200, body: { data: WHOLE_KEY } });

    assert.strictEqual(result.status, 'success', result.reason);
    assert.strictEqual(api.callsTo('getScopes').length, 1, 'the check is one read');
    assert.strictEqual(missingPermissionsOf(t, env), '');
  });

  // ─── What Beehiiv refuses ────────────────────────────────────────────────────
  for (const [what, { step, drift }] of Object.entries(REFUSALS)) {
    test(`${step}: ${what} refused fails the step with Beehiiv's reason, and the later steps run`, async () => {
      const api = fakeBeehiiv({ ...convergedResponses(), ...drift });

      const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });

      assertRefusedAlone(result, step, /Bad Request/);
      assert.deepStrictEqual(ended(result, step), ['failed']);
      assert.ok(api.callsTo('listWebhooks').length > 0, 'the last step ran');
    });
  }

  test('beehiiv-api: a refused call throws every reason Beehiiv gives, in its own words', async (t) => {
    const errors = [
      { message: 'Kind must be one of the supported kinds', code: 'invalid_kind' },
      { message: 'Display has already been taken', code: 'taken' },
    ];
    // The client calls the global fetch, which has no seam
    t.mock.method(globalThis, 'fetch', await liveSite(t, {
      [`https://api.beehiiv.com/v2/publications/${PUB_ID}/custom_fields`]: { status: 400, body: { status: 400, statusText: 'Bad Request', errors } },
    }));

    await assert.rejects(
      new BeehiivAPI({ apiKey: 'bh-made-up' }).createCustomField(PUB_ID, 'plan', 'Plan', 'colour'),
      { message: /400.*Kind must be one of the supported kinds.*Display has already been taken/ },
    );
  });

  // ─── publication ─────────────────────────────────────────────────────────────
  test('newsletter: an inaccessible configured publication warns and gates the downstream operations', async () => {
    const api = fakeBeehiiv({
      ...convergedResponses(),
      getPublication: () => null,
    });

    const result = await runService(brandConfig({ publicationId: 'pub_gone' }), { beehiiv: api });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.output.publication.accessible, false);
    // No publication resolved → fields/segments/webhook have nothing to work on
    assert.strictEqual(api.callsTo('getCustomFields').length, 0);
    assert.strictEqual(api.callsTo('getSegments').length, 0);
    assert.strictEqual(api.callsTo('listWebhooks').length, 0);
  });

  test('newsletter: no configured id auto-matches a publication by brand name into config', async () => {
    const api = fakeBeehiiv({
      ...convergedResponses(),
      listPublications: [{ id: 'pub_other', name: 'Unrelated' }, { id: PUB_ID, name: 'Fixture Brand News' }],
    });

    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const result = await runService(brandConfig(), { beehiiv: api, brandRoot });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.state.publicationId, PUB_ID);
    assert.strictEqual(api.callsTo('getPublication').length, 0); // nothing known to verify
    assert.deepStrictEqual(api.mutations(), []);

    const written = readConfigSource(brandRoot);
    assert.ok(written.includes(`publicationId: "${PUB_ID}",`));
    assert.ok(written.includes('enabled: true, // the resolved id lands next to this'));
  });

  test('newsletter: no matching publication warns with the values to copy into the dashboard', async () => {
    const api = fakeBeehiiv({
      ...convergedResponses(),
      listPublications: [{ id: 'pub_other', name: 'Unrelated' }],
    });

    const result = await runService(brandConfig(), { beehiiv: api });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.output.publication.missing, true);
    assert.strictEqual(result.output.publication.suggestedName, BRAND_NAME);
  });

  // ─── custom-fields ───────────────────────────────────────────────────────────
  test('newsletter: missing and kind-mismatched fields are created/recreated, diffed by display', async () => {
    const converged = convergedResponses().getCustomFields;
    const initial = converged.slice(1); // first field missing
    initial[0] = { ...initial[0], kind: initial[0].kind === 'string' ? 'integer' : 'string' }; // second mismatched

    let reads = 0;
    const api = fakeBeehiiv({
      ...convergedResponses(),
      getCustomFields: () => (reads += 1) === 1 ? structuredClone(initial) : structuredClone(converged),
      deleteCustomField: null,
      createCustomField: { id: 'bf_new' },
    });

    const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('deleteCustomField')[0].args, [PUB_ID, initial[0].id]);
    assert.strictEqual(api.callsTo('createCustomField').length, 2);
    // Exact creation payload: (publicationId, name, display, kind)
    const missingField = BEEHIIV_FIELDS[0];
    assert.deepStrictEqual(api.callsTo('createCustomField')[0].args, [PUB_ID, missingField.name, missingField.display, KIND_MAP[missingField.type]]);
    assert.deepStrictEqual(ended(result, 'custom-fields'), ['made', 'made'], 'one change for each field');
  });

  test('custom-fields: a field of the wrong kind Beehiiv will not remove fails the step, and is not made a second time', async () => {
    const [field, ...others] = convergedResponses().getCustomFields;
    const api = fakeBeehiiv({
      ...convergedResponses(),
      getCustomFields: [{ ...field, kind: 'datetime' }, ...others],
      deleteCustomField: refused,
      createCustomField: { id: 'bf_new' },
    });

    const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });

    assertRefusedAlone(result, 'custom-fields', /Bad Request/);
    assert.deepStrictEqual(api.callsTo('deleteCustomField').map((call) => call.args), [[PUB_ID, field.id]]);
    assert.deepStrictEqual(api.callsTo('createCustomField'), []);
  });

  // ─── segments (verify-only — no create API) ──────────────────────────────────
  test('newsletter: missing segments warn with instructions and NEVER mutate', async () => {
    const list = convergedResponses().getSegments;
    const api = fakeBeehiiv({
      ...convergedResponses(),
      getSegments: list.slice(2), // first two missing
    });

    const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(result.output.segments.missing, [BEEHIIV_SEGMENTS[0].name, BEEHIIV_SEGMENTS[1].name]);
    // The Beehiiv API has no segment writes — nothing to call even when drifted
    assert.deepStrictEqual(api.mutations(), []);
  });

  // The names of the groups no address is in
  const OTHERS = BEEHIIV_SEGMENTS.map(({ name }) => name).filter((name) => !name.startsWith('test_admin'));

  /** The names a run finds missing on a publication that holds `held`, for a brand with `address`. */
  async function missingFrom(held, address) {
    const api = fakeBeehiiv({ ...convergedResponses(), getSegments: held.map((name, i) => ({ id: `bs${i}`, name })) });
    const { status, reason, failed, output } = await runService(brandConfig({ publicationId: PUB_ID, address }), { beehiiv: api });

    // A warned run names them, and only one that ended as a success has none
    assert.ok(['success', 'warned'].includes(status), `the run ended well, got ${JSON.stringify({ status, reason, failed })}`);

    return status === 'success' ? [] : output.segments.missing;
  }

  test('segments: an old test_admin is not the brand\'s test group, which is named as missing with the condition to build', async (t) => {
    const lines = captureConsole(t);

    assert.deepStrictEqual(await missingFrom([...OTHERS, 'test_admin']), [`test_admin support@${DOMAIN}`]);
    assert.ok(lines.map(stripVTControlCharacters).some((line) => line.includes(`email is support@${DOMAIN}`)), lines.join('\n'));
  });

  test('segments: a test group with the brand\'s address in its name is there, and is missing once the config names another', async () => {
    const held = [...OTHERS, `test_admin support@${DOMAIN}`];

    assert.deepStrictEqual(await missingFrom(held), []);
    assert.deepStrictEqual(await missingFrom(held, `office@${DOMAIN}`), [`test_admin office@${DOMAIN}`]);
  });

  test('segments: a brand with no contact address is asked for every group but the test one', async () => {
    assert.ok(OTHERS.includes('subscription_free'), OTHERS.join(', '));
    assert.deepStrictEqual(await missingFrom([], null), OTHERS);
  });

  test('newsletter: interactive Skip choice leaves the segments warned', async () => {
    const list = convergedResponses().getSegments;
    const api = fakeBeehiiv({ ...convergedResponses(), getSegments: list.slice(1) });

    const tty = openTtyPrompt();
    try {
      const running = runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });
      await tty.answer('Create missing segments?', '[B[B\r'); // ↓↓ to "Skip"
      const result = await running;

      assert.strictEqual(result.status, 'warned');
      assert.deepStrictEqual(result.output.segments.missing, [BEEHIIV_SEGMENTS[0].name]);
      assert.deepStrictEqual(api.mutations(), []);
    } finally {
      tty.close();
    }
  });

  for (const yes of [false, true]) test(`newsletter: extension automation${yes ? ', started by --yes with no question,' : ''} creates the missing segment and the re-verify confirms it`, async (t) => {
    const full = convergedResponses().getSegments;
    let segmentsCalls = 0;
    const api = fakeBeehiiv({
      ...convergedResponses(),
      // First list: one missing. After the automation "created" it in the
      // dashboard, Beehiiv reports the full set.
      getSegments: () => (segmentsCalls++ === 0 ? full.slice(1) : full),
    });

    const port = await freePort();
    const ext = startFakeExtension(port);
    t.after(() => ext.stop());

    const { running } = await handToExtension(t, api, port, { yes });
    const result = await running;

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(ended(result, 'segments'), ['made']);

    // The automation drove the real protocol: navigation to the segment
    // builder, the trusted-typed name, and the save click
    assert.strictEqual(ext.commands[0].command, 'navigate');
    assert.strictEqual(ext.commands[0].params.url, 'https://app.beehiiv.com/segments/new');
    const typed = ext.commands.find((c) => c.command === 'type');
    assert.strictEqual(typed.params.text, BEEHIIV_SEGMENTS[0].name);
    assert.ok(ext.commands.some((c) => c.command === 'evaluate' && c.params.expression.includes('save segment')));

    // Still zero Beehiiv API writes: creation happened in the browser
    assert.deepStrictEqual(api.mutations(), []);
  });

  test('segments: one of two the extension fails to make fails the step with its reason, and the other one is made', async (t) => {
    const full = convergedResponses().getSegments;
    let reads = 0;
    const api = fakeBeehiiv({
      ...convergedResponses(),
      // The first two are missing, and the automation makes the second alone
      getSegments: () => ((reads += 1) === 1 ? full.slice(2) : full.slice(1)),
    });
    const port = await freePort();
    const ext = startFakeExtension(port, { lost: BEEHIIV_SEGMENTS[0].name });
    t.after(() => ext.stop());

    const { running } = await handToExtension(t, api, port);
    const result = await running;

    assertRefusedAlone(result, 'segments', /no element matches #text-input-name/);
    assert.deepStrictEqual(ended(result, 'segments'), ['failed', 'made']);
    assert.ok(api.callsTo('listWebhooks').length > 0, 'the last step ran');
  });

  test('segments: one the browser saved and Beehiiv does not list fails the step', async (t) => {
    const api = fakeBeehiiv({ ...convergedResponses(), getSegments: convergedResponses().getSegments.slice(1) });
    const port = await freePort();
    const ext = startFakeExtension(port);
    t.after(() => ext.stop());

    const { running } = await handToExtension(t, api, port);
    const result = await running;

    assertRefusedAlone(result, 'segments', /does not list it/);
    assert.deepStrictEqual(ended(result, 'segments'), ['failed']);
  });

  test('segments: one only a person can build is a warning that prints the steps to take, and no failure', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const api = fakeBeehiiv({
      ...convergedResponses(),
      // It asks for a signup more than 150 days ago, which the browser cannot fill in
      getSegments: convergedResponses().getSegments.filter(({ name }) => name !== 'engagement_inactive_5m'),
    });
    const port = await freePort();
    const ext = startFakeExtension(port);
    t.after(() => ext.stop());

    const { running } = await handToExtension(t, api, port);
    const result = await running;

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['segments']);
    assert.match(lines.join('\n'), /Signup date[\s\S]*is on or before[\s\S]*150 days ago/);
  });

  test('segments: one that asks for a field Beehiiv refused waits, and the browser makes the other one', async (t) => {
    const without = (list, names) => list.filter(({ name }) => !names.includes(name));
    const { getSegments: segments, getCustomFields: fields } = convergedResponses();
    let reads = 0;
    const api = fakeBeehiiv({
      ...convergedResponses(),
      getCustomFields: without(fields, ['user_subscription_trialing']),
      createCustomField: refused,
      getSegments: () => without(segments, (reads += 1) === 1 ? ['subscription_free', 'subscription_trialing'] : ['subscription_trialing']),
    });
    const port = await freePort();
    const ext = startFakeExtension(port);
    t.after(() => ext.stop());

    const { running } = await handToExtension(t, api, port);
    const result = await running;

    assertRefusedAlone(result, 'custom-fields', /Bad Request/);
    assert.deepStrictEqual(ext.commands.filter(({ command }) => command === 'type').map(({ params }) => params.text), ['subscription_free']);
    assert.deepStrictEqual(ended(result, 'segments'), ['made']);
  });

  test('segments: an extension that is not connected is a warning, and no failure', async (t) => {
    const api = fakeBeehiiv({ ...convergedResponses(), getSegments: convergedResponses().getSegments.slice(1) });

    const { running } = await handToExtension(t, api, await freePort());
    // The client gives the extension 15 seconds: the case moves the clock that wait runs on
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let over = false;
    const settled = running.finally(() => { over = true; });
    while (!over) {
      t.mock.timers.tick(1000);
      await setImmediate();
    }
    const result = await settled;

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.failed, undefined);
    assert.deepStrictEqual(operationsOf(result.warned), ['segments']);
    assert.match(result.warned[0].reason, /did not connect.*finish it with npx omega manage --service=newsletter$/);
    assert.ok(api.callsTo('listWebhooks').length > 0, 'the last step ran');
  });

  test('newsletter: manual choice re-verifies, so still-missing segments stay warned', async (t) => {
    const list = convergedResponses().getSegments;
    const api = fakeBeehiiv({ ...convergedResponses(), getSegments: list.slice(1) }); // never created

    t.mock.method(opener, 'openExternal', async () => true);
    const tty = openTtyPrompt();
    try {
      const running = runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });
      await tty.answer('Create missing segments?', '[B\r'); // ↓ to "Open dashboard (manual)"
      await tty.answer('Press Enter to open the Beehiiv segments page', '\r');
      await tty.answer('(enter)=done', '\r');               // done (nothing actually created)
      const result = await running;

      assert.strictEqual(result.status, 'warned');
      assert.deepStrictEqual(result.output.segments.missing, [BEEHIIV_SEGMENTS[0].name]);
      assert.match(result.warned[0].reason, /still missing.*finish it with npx omega manage --service=newsletter$/);
      assert.ok(!ended(result, 'segments').includes('made'), 'none is said to be made');
      assert.strictEqual(api.callsTo('getSegments').length, 2); // verified again after the manual window
    } finally {
      tty.close();
    }
  });

  // ─── webhook ─────────────────────────────────────────────────────────────────
  test('newsletter: webhook drift is patched with the minimum diff (matched by managed description)', async () => {
    const api = fakeBeehiiv({
      ...convergedResponses(),
      listWebhooks: [{ id: 'wh_1', url: 'https://api.old-parent.test/hook', event_types: ['subscription.unsubscribed'], description: WEBHOOK_DESCRIPTION, enabled: true }],
      updateWebhook: {},
    });

    const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('updateWebhook')[0].args, [PUB_ID, 'wh_1', { url: WEBHOOK_URL, event_types: EVENT_TYPES }]);
  });

  test('newsletter: a webhook at the managed URL under other wording gets the managed description in place, and none is created', async () => {
    const api = fakeBeehiiv({
      ...convergedResponses(),
      listWebhooks: [{ id: 'wh_1', url: WEBHOOK_URL, event_types: [...EVENT_TYPES], description: 'consent pipeline, written by an older run', enabled: true }],
      updateWebhook: {},
    });

    const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('updateWebhook').map((call) => [call.args[0], call.args[1], call.args[2].description]), [[PUB_ID, 'wh_1', WEBHOOK_DESCRIPTION]]);
    assert.deepStrictEqual(api.callsTo('createWebhook'), []);
  });

  test('newsletter: a forwarder webhook on an old host under other wording is patched to the managed url and description in one update, none created, and a dry run plans that patch', async () => {
    const oldForwarder = () => fakeBeehiiv({
      ...convergedResponses(),
      listWebhooks: [{
        id: 'wh_old',
        url: 'https://api.old-parent.test/omega/marketing/webhook/forward?provider=beehiiv&key=old-key',
        event_types: [...EVENT_TYPES],
        description: 'consent pipeline, written by an older release',
        enabled: true,
      }],
      updateWebhook: {},
    });

    const api = oldForwarder();
    const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('updateWebhook').map((call) => call.args), [[PUB_ID, 'wh_old', { url: WEBHOOK_URL, description: WEBHOOK_DESCRIPTION }]]);
    assert.deepStrictEqual(api.callsTo('createWebhook'), []);

    const dry = oldForwarder();
    const planned = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: dry, options: { dryRun: true } });

    assert.deepStrictEqual(dry.mutations(), []);
    assert.deepStrictEqual(ended(planned, 'webhook'), ['planned']);
  });

  test('newsletter: a webhook on another path under other wording is left untouched, and the managed webhook is created', async () => {
    const api = fakeBeehiiv({
      ...convergedResponses(),
      listWebhooks: [{
        id: 'wh_partner',
        url: 'https://hooks.partner.test/beehiiv/events?provider=beehiiv&key=partner-key',
        event_types: [...EVENT_TYPES],
        description: 'partner analytics feed',
        enabled: true,
      }],
      createWebhook: { data: { id: 'wh_new' } },
    });

    const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('updateWebhook'), []);
    assert.deepStrictEqual(api.callsTo('createWebhook').map((call) => call.args), [[PUB_ID, { url: WEBHOOK_URL, event_types: EVENT_TYPES, description: WEBHOOK_DESCRIPTION }]]);
  });

  test('newsletter: no webhook yet → created with the exact consent-pipeline payload', async () => {
    const api = fakeBeehiiv({
      ...convergedResponses(),
      listWebhooks: [],
      createWebhook: { data: { id: 'wh_new' } },
    });

    const result = await runService(brandConfig({ publicationId: PUB_ID, company: { id: 'parent-brand', url: 'https://parent-brand.test', images: {} } }), { beehiiv: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('createWebhook')[0].args, [PUB_ID, {
      url: `https://api.parent-brand.test/omega/marketing/webhook/forward?provider=beehiiv&key=${WEBHOOK_KEY}`,
      event_types: EVENT_TYPES,
      description: WEBHOOK_DESCRIPTION,
    }]);
    assert.deepStrictEqual(ended(result, 'webhook'), ['made']);
  });

  test('webhook: a refusal that repeats the address shows its key in no line, no reason and no change', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const api = fakeBeehiiv({
      ...convergedResponses(),
      listWebhooks: [],
      createWebhook: (publicationId, { url }) => { throw new Error(`Beehiiv API error (400): Url ${url} has already been taken`); },
    });

    const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });

    assert.strictEqual(api.callsTo('createWebhook')[0].args[1].url, WEBHOOK_URL, 'Beehiiv was sent the key');
    assertRefusedAlone(result, 'webhook', /has already been taken/);
    assert.deepStrictEqual([...lines, JSON.stringify(result)].filter((text) => text.includes(WEBHOOK_KEY)), []);
  });

  test('newsletter: a missing OMEGA_WEBHOOK_KEY is MINTED in place — the webhook is managed, never skipped', async () => {
    const api = fakeBeehiiv({ ...convergedResponses(), updateWebhook: {} });

    const env = ownEnv(['OMEGA_WEBHOOK_KEY']);

    await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api, options: { env } });

    // OMEGA mints its own key, so the run never steps aside for it
    const minted = env.OMEGA_WEBHOOK_KEY;
    assert.match(minted, /^[A-Za-z0-9_-]{43}$/);
    // ...and the freshly minted key is what the forwarder URL is built from
    assert.strictEqual(api.callsTo('listWebhooks').length, 1);
    assert.deepStrictEqual(api.callsTo('updateWebhook')[0].args, [
      PUB_ID, 'wh_1', { url: `https://api.${DOMAIN}/omega/marketing/webhook/forward?provider=beehiiv&key=${minted}` },
    ]);
  });

  test('newsletter: the webhook setup called with no OMEGA_WEBHOOK_KEY throws, naming the newsletter setup', async () => {
    const ensureWebhook = require('../../../src/services/newsletter/ensure/webhook.js');
    const config = brandConfig({ publicationId: PUB_ID });

    await assert.rejects(ensureWebhook({
      brandId: 'fixture-brand',
      brandConfig: config,
      options: { env: ownEnv(['OMEGA_WEBHOOK_KEY']) },
      beehiivApi: fakeBeehiiv(convergedResponses()),
      domain: DOMAIN,
      serviceData: { publicationId: PUB_ID },
    }), { message: 'OMEGA_WEBHOOK_KEY absent after the newsletter setup ran: its REQUIRES entry or its requestServiceInput call is missing' });
  });

  test('newsletter: a company that resolved no url → nothing to point the webhook at', async () => {
    const api = fakeBeehiiv(convergedResponses());

    const result = await runService(brandConfig({ publicationId: PUB_ID, company: { id: 'parent-brand', url: null, images: {} } }), { beehiiv: api });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.callsTo('listWebhooks').length, 0);
  });

  test('newsletter: a company on a default Pages host points the webhook at its project\'s Cloud Functions forwarder', async () => {
    const api = fakeBeehiiv({
      ...convergedResponses(),
      listWebhooks: [],
      createWebhook: { data: { id: 'wh_new' } },
    });

    const result = await runService(
      brandConfig({ publicationId: PUB_ID, company: { id: 'parent-brand', url: 'https://parent-org.github.io/parent-brand-web', images: {}, cloud: { config: { projectId: 'parent-app' } } } }),
      { beehiiv: api },
    );

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.callsTo('createWebhook')[0].args[1].url, `https://us-central1-parent-app.cloudfunctions.net/omega_api/omega/marketing/webhook/forward?provider=beehiiv&key=${WEBHOOK_KEY}`);
  });

  test('newsletter: a company on a default Pages host with no project id is no forwarder to point the webhook at', async () => {
    const api = fakeBeehiiv(convergedResponses());

    const result = await runService(brandConfig({ publicationId: PUB_ID, company: { id: 'parent-brand', url: 'https://parent-org.github.io/parent-brand-web', images: {}, cloud: { config: {} } } }), { beehiiv: api });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.callsTo('listWebhooks').length, 0, 'never api.parent-org.github.io, a host nobody serves');
  });

  test('newsletter: company.webhooks = false is the deliberate account opt-out', async () => {
    const api = fakeBeehiiv(convergedResponses());

    const result = await runService(brandConfig({ publicationId: PUB_ID, webhooks: false }), { beehiiv: api });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.callsTo('listWebhooks').length, 0);
  });

  // ─── Dry-run ─────────────────────────────────────────────────────────────────
  test('newsletter: a dry run of a brand with everything still to make writes nothing, and each change is one "would" line and one planned entry', async (t) => {
    const api = fakeBeehiiv({
      ...convergedResponses(),
      getCustomFields: [],
      getSegments: [],
      listWebhooks: [],
    });

    const lines = captureConsole(t);

    const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api, options: { dryRun: true } });

    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(ended(result, 'custom-fields').length, BEEHIIV_FIELDS.length, 'one for each field');
    assert.strictEqual(ended(result, 'webhook').length, 1);
    assert.deepStrictEqual([...new Set(ended(result))], ['planned']);
    assert.deepStrictEqual(unsaid(result, lines), []);
    assert.strictEqual(result.output.segments.missing.length, BEEHIIV_SEGMENTS.length); // verify-only op: dry-run ≡ normal run
  });

  test('publication: interactive run opens the create page and polls until the new publication auto-matches', async (t) => {
    const api = fakeBeehiiv(convergedResponses());
    // First list: nothing matches; after the user "creates" it in the browser,
    // the poll's re-list finds it
    let listCalls = 0;
    api.listPublications = async () => {
      api.calls.push({ method: 'listPublications', args: [] });
      listCalls++;
      return listCalls === 1
        ? [{ id: 'pub_other', name: 'Unrelated' }]
        : [{ id: 'pub_other', name: 'Unrelated' }, { id: PUB_ID, name: 'Fixture Brand News' }];
    };
    const opened = [];
    t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const tty = openTtyPrompt();

    try {
      const run = runService(brandConfig(), { beehiiv: api, brandRoot });
      await tty.answer('Press Enter to open the Beehiiv workspace settings', '\r');
      const result = await run;

      assert.strictEqual(result.state.publicationId, PUB_ID);
      assert.deepStrictEqual(opened, ['https://app.beehiiv.com/settings/workspace/overview?create_publication=true']);
      assert.strictEqual(listCalls, 2); // initial match attempt + one poll check
      const written = readConfigSource(brandRoot);
      assert.ok(written.includes(`publicationId: "${PUB_ID}",`));
    } finally {
      tty.close();
    }
  });
});
