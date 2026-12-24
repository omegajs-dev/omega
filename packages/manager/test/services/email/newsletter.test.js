/**
 * Beehiiv service tests — all 4 operations against a method-level recording
 * fake. Proves skip semantics, the converged zero-mutation no-op,
 * publication resolution (config/state verify, auto-match by name, the
 * manual-creation warn — publications have no create API), SSOT-driven
 * custom-field reconciliation diffed by display, the segments operation
 * (Beehiiv has no segment-create API — the API side never mutates; the
 * interactive extension-automation path is driven end-to-end over a fake
 * TTY + a REAL ws client standing in for the extension, with the
 * post-automation re-verify pinned to what the API reports), the
 * min-diff webhook patch, and the dry-run zero-mutation guarantee.
 */
const assert = require('node:assert/strict');
const { describe, test, ownEnv, applyEnv, freePort } = require('@omega.js/devkit/test');
const WebSocket = require('ws');

const { OPERATIONS, DEFAULTS } = require('../../../src/config.js');
const { fieldsFor, segmentsFor } = require('../../../src/lib/backend-marketing.js');
const { loadBrand } = require('../../../src/lib/brand.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const service = require('../../../src/services/newsletter/index.js');
const { emailProviderForRole } = require('@omega.js/config');

// Tests must never see real credentials from the shell environment
applyEnv({ BEEHIIV_API_KEY: undefined, OMEGA_WEBHOOK_KEY: undefined });

const DOMAIN = 'fixture-brand.test';
const BRAND_NAME = 'Fixture Brand';
const PUB_ID = 'pub_fixture123';
// Why the service skips on a config that names another provider, or none
const NOT_PICKED = 'marketing.newsletter.providers does not pick beehiiv';
const WEBHOOK_KEY = 'fixture-webhook-key';
const WEBHOOK_URL = `https://api.${DOMAIN}/omega/marketing/webhook/forward?provider=beehiiv&key=${WEBHOOK_KEY}`;
const WEBHOOK_DESCRIPTION = '@omega.js/backend consent pipeline (managed by OMEGA: do not edit manually)';
const EVENT_TYPES = ['subscription.unsubscribed', 'subscription.deleted', 'subscription.paused'];

const BEEHIIV_FIELDS = fieldsFor('beehiiv');
const BEEHIIV_SEGMENTS = segmentsFor('beehiiv');
const KIND_MAP = { text: 'string', number: 'integer', date: 'datetime' };

// ─── Fixtures ────────────────────────────────────────────────────────────────

// `company` is the RESOLVED section: a brand with no company of its own
// resolves to its OWN url.
function brandConfig({ url = `https://${DOMAIN}`, company = { id: null, url, images: {} }, webhooks = true, publicationId = null, newsletter = {} } = {}) {
  return {
    brand: { id: 'fixture-brand', name: BRAND_NAME, url, description: 'A fixture brand' },
    company: { cloud: { config: {} }, ...company, webhooks },
    marketing: {
      newsletter: {
        ...structuredClone(DEFAULTS.marketing.newsletter),
        providers: { beehiiv: { publicationId } },
        ...newsletter,
      },
    },
    targets: { web: { type: 'web' } },
  };
}

const READ_METHODS = ['getPublication', 'listPublications', 'getCustomFields', 'getSegments', 'listWebhooks'];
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

/**
 * A fake extension: retries until the AutomationClient's server is up,
 * then answers every OMEGA_AUTOMATE with a success whose value satisfies
 * all the automation's clicked/typed gates. Records the command stream.
 */
function startFakeExtension(port) {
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
      ws.send(JSON.stringify({
        type: 'OMEGA_AUTOMATE_RESULT',
        id: msg.id,
        success: true,
        result: { value: { clicked: true, typed: true, focused: true } },
      }));
    });
  };
  tryConnect();

  return { commands, stop: () => { stopped = true; ws?.terminate(); } };
}

// ─── Interactive create-publication flow (browser open + poll) ────────────────

const opener = require('@omega.js/devkit/open');

describe('newsletter', () => {
  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('newsletter: marketing.newsletter.enabled = false skips the service', async () => {
    const result = await runService(brandConfig({ newsletter: { enabled: false } }), { beehiiv: fakeBeehiiv() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /marketing\.newsletter\.enabled/);
  });

  test('newsletter: marketing.newsletter = false skips the service', async () => {
    const result = await runService({ ...brandConfig(), marketing: { newsletter: false } }, { beehiiv: fakeBeehiiv() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /marketing\.newsletter\.enabled/);
  });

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

  // The provider a brand leaves out is the one the defaults name, which only a load lays under it
  for (const written of ['{ enabled: true }', '{ enabled: true, providers: {} }']) {
    test(`newsletter: a brand that writes ${written} keeps its newsletter`, async () => {
      const brandRoot = makeBrandRoot(`{
        brand: { id: 'fixture-brand', name: '${BRAND_NAME}', url: 'https://${DOMAIN}' },
        marketing: { newsletter: ${written} },
        targets: { web: { type: 'web' } },
      }`);
      const api = fakeBeehiiv({ ...convergedResponses(), listPublications: [{ id: PUB_ID, name: BRAND_NAME }] });

      const result = await runService(loadBrand(brandRoot).config, { beehiiv: api, brandRoot });

      assert.strictEqual(result.status, 'success', result.error || result.reason);
      assert.strictEqual(result.state.publicationId, PUB_ID);
    });
  }

  test('newsletter: an empty providers block means none chosen — the service skips', async () => {
    const result = await runService(brandConfig({ newsletter: { providers: {} } }), { beehiiv: fakeBeehiiv() });
    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, NOT_PICKED);
  });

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

  test('newsletter: the newsletter defaults carry no company values', () => {
    assert.strictEqual(DEFAULTS.marketing.newsletter.providers.beehiiv.publicationId, null);
  });

  // ─── Converged no-op ─────────────────────────────────────────────────────────
  test('newsletter: fully converged brand is a zero-mutation no-op across all 4 operations', async () => {
    const api = fakeBeehiiv(convergedResponses());

    const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(result.state.publicationId, PUB_ID);
    assert.strictEqual(result.output.customFields.created, 0);
    assert.deepStrictEqual(result.output.segments.missing, []);
    assert.strictEqual(result.output.webhook.url, 'converged');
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
    assert.strictEqual(result.output.customFields.created, 1);
    assert.strictEqual(result.output.customFields.recreated, 1);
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

    t.mock.method(opener, 'openExternal', async () => true); // the Enter gate always opens, never a real browser in tests
    const tty = openTtyPrompt();
    try {
      const env = ownEnv({ OMEGA_WEBHOOK_KEY: WEBHOOK_KEY, OMEGA_EXTENSION_PORT: String(port), OMEGA_YES: yes ? '1' : undefined });
      const running = runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api, options: { env } });
      if (!yes) await tty.answer('Create missing segments?', '\r'); // default: Automate via extension
      await tty.answer('Press Enter to open the Beehiiv segments page', '\r');
      await tty.answer('(enter)=done', '\r');               // publication selected: start the automation
      const result = await running;

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(result.output.segments.missing, []);
      assert.deepStrictEqual(result.output.segments.created, [BEEHIIV_SEGMENTS[0].name]);

      // The automation drove the real protocol: navigation to the segment
      // builder, the trusted-typed name, and the save click
      assert.strictEqual(ext.commands[0].command, 'navigate');
      assert.strictEqual(ext.commands[0].params.url, 'https://app.beehiiv.com/segments/new');
      const typed = ext.commands.find((c) => c.command === 'type');
      assert.strictEqual(typed.params.text, BEEHIIV_SEGMENTS[0].name);
      assert.ok(ext.commands.some((c) => c.command === 'evaluate' && c.params.expression.includes('save segment')));

      // Still zero Beehiiv API writes: creation happened in the browser
      assert.deepStrictEqual(api.mutations(), []);
    } finally {
      tty.close();
      ext.stop();
    }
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
      assert.strictEqual(result.output.segments.created, undefined);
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
    assert.deepStrictEqual(planned.output.webhook.planned.toSorted(), ['description', 'url']);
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
    assert.strictEqual(result.output.webhook.created, true);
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
    assert.strictEqual(result.output.webhook, undefined);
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
    assert.strictEqual(result.output.webhook, undefined);
  });

  test('newsletter: company.webhooks = false is the deliberate account opt-out', async () => {
    const api = fakeBeehiiv(convergedResponses());

    const result = await runService(brandConfig({ publicationId: PUB_ID, webhooks: false }), { beehiiv: api });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.callsTo('listWebhooks').length, 0);
    assert.strictEqual(result.output.webhook, undefined);
  });

  // ─── Dry-run ─────────────────────────────────────────────────────────────────
  test('newsletter: dry-run on a fully drifted brand performs zero mutations', async () => {
    const api = fakeBeehiiv({
      ...convergedResponses(),
      getCustomFields: [],
      getSegments: [],
      listWebhooks: [],
    });

    const result = await runService(brandConfig({ publicationId: PUB_ID }), { beehiiv: api, options: { dryRun: true } });

    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(result.output.customFields.planned.create.length, BEEHIIV_FIELDS.length);
    assert.strictEqual(result.output.segments.missing.length, BEEHIIV_SEGMENTS.length); // verify-only op: dry-run ≡ normal run
    assert.deepStrictEqual(result.output.webhook.planned, ['create']);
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
