/**
 * Email service tests — both operations against a method-level recording
 * fake of the Firestore REST client. Proves skip semantics (incl. the
 * backend-target gate and the shared-agent updateAgentInfo gate), the
 * converged zero-mutation no-op, baseline generation (the de-ITW'd
 * discount section gated on config, the company sponsorship block gone),
 * the filter-query composition (auto-generated and file-provided), the
 * config/replyify.md parser across all four formats, agent diff-sync with
 * leaf masks, the owner-plan reconciliation through the shared lib, and
 * the dry-run guarantee.
 */
const assert = require('node:assert/strict');
const { describe, test, after, mkTmp, withEnv, applyEnv } = require('@omega.js/devkit/test');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const { SERVICE_ORDER, OPERATIONS, DEFAULTS } = require('../../../src/config.js');
const { getBaselineKnowledge, getBaselineFilter } = require('../../../src/services/email/lib/baseline.js');
const { parseKnowledgeFile } = require('../../../src/services/email/lib/knowledge-file.js');
const service = require('../../../src/services/email/index.js');

// Tests must never see real credentials from the shell environment
after(applyEnv({ REPLYIFY_SERVICE_ACCOUNT: undefined }));

const BRAND_NAME = 'Fixture Brand';
const DOMAIN = 'fixture-brand.test';
const URL = `https://${DOMAIN}`;
const DESCRIPTION = 'A fixture brand';
const AGENT_ID = 'agent_fixture1';
const OWNER_UID = 'uid_owner1';

// ─── Fixtures ────────────────────────────────────────────────────────────────

function brandConfig({ replyify = {}, targets = { web: { type: 'web' }, backend: { type: 'backend' } } } = {}) {
  return {
    brand: { id: 'fixture-brand', name: BRAND_NAME, url: URL, description: DESCRIPTION },
    inbound: {
      email: {
        providers: {
          replyify: replyify === false
            ? false
            : { ...structuredClone(DEFAULTS.inbound.email.providers.replyify), agentId: AGENT_ID, ...replyify },
        },
      },
    },
    targets,
  };
}

/** The exact agent document the agent operation converges to. */
function desiredAgentDoc(config, { filterQuery, brandKnowledge = '' } = {}) {
  const baseline = getBaselineKnowledge(config, DOMAIN);
  const knowledge = brandKnowledge ? `${baseline}\n\n${brandKnowledge}` : baseline;
  const brandFilter = filterQuery || `(\n  to:(\n    @${DOMAIN}\n  )\n)`;

  return {
    name: `${BRAND_NAME} - Customer Service`,
    owner: OWNER_UID,
    settings: {
      filter: { query: `${brandFilter}\nAND\n${getBaselineFilter(config, DOMAIN)}` },
      brand: { name: BRAND_NAME, about: DESCRIPTION, website: URL, knowledge },
    },
  };
}

function subscription(planId = 'max', planName = 'Max') {
  return {
    product: { id: planId, name: planName },
    status: 'active',
    payment: { provider: 'internal', frequency: 'annually', price: 0, resourceId: null, orderId: null },
  };
}

/** Method-level recording fake — a call with no configured response throws LOUDLY. */
function fakeDb(responses = {}) {
  const db = { calls: [] };

  for (const method of ['getDoc', 'patchDoc']) {
    db[method] = async (...args) => {
      db.calls.push({ method, args });
      if (!(method in responses)) {
        throw new Error(`fakeDb: unexpected call ${method}(${JSON.stringify(args)})`);
      }
      const responder = responses[method];
      return typeof responder === 'function' ? responder(...args) : structuredClone(responder);
    };
  }

  db.mutations = () => db.calls.filter((c) => c.method === 'patchDoc');
  db.reads = () => db.calls.filter((c) => c.method === 'getDoc').map((c) => c.args[0]);
  return db;
}

/** Everything already matches — the whole service should be reads only. */
function convergedResponses(config, { agent, user } = {}) {
  const docs = {
    [`agents/${AGENT_ID}`]: agent !== undefined ? agent : desiredAgentDoc(config),
    [`users/${OWNER_UID}`]: user !== undefined ? user : { subscription: subscription() },
  };

  return {
    getDoc: (path) => structuredClone(docs[path] ?? null),
  };
}

function runService(config, { db, options = {}, serviceData = {}, brandRoot } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot: brandRoot || '/tmp/omega-manager-replyify-nonexistent', // no config/replyify.md → baseline only
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.email,
    options,
    serviceData,
    replyifyDb: db,
  });
}

// ─── Interactive setup flow (config-landing) ─────────────────────────────────

const { setBrowserOpener: setOpener } = require('@omega.js/devkit/flows');
const { makeBrandRoot: makeRoot, readConfigSource: readSource } = require('../../lib/config-fixture.js');
const { openTtyPrompt: openTty } = require('../../lib/interactive.js');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');

describe('email', () => {
  // ─── Registry / defaults pins ────────────────────────────────────────────────
  test('email: registered after chat with the agent + user operations', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('chat') + 1], 'email');
    assert.deepStrictEqual(OPERATIONS.email.map((o) => o.name), ['agent', 'user']);
  });

  test('email: defaults carry no agentId, Replyify\'s top tier, and no discount', () => {
    assert.strictEqual(DEFAULTS.inbound.email.providers.replyify.enabled, true);
    assert.strictEqual(DEFAULTS.inbound.email.providers.replyify.updateAgentInfo, true);
    assert.strictEqual(DEFAULTS.inbound.email.providers.replyify.agentId, null);
    assert.deepStrictEqual(DEFAULTS.inbound.email.providers.replyify.plan, { id: 'max', name: 'Max' });
    assert.strictEqual(DEFAULTS.inbound.email.providers.replyify.discount, null);
  });

  // ─── Baseline generation ─────────────────────────────────────────────────────
  test('email: the baseline carries no company values and no discount section by default', () => {
    const knowledge = getBaselineKnowledge(brandConfig(), DOMAIN);

    // omega-manager's baseline shipped the company sponsorship business block
    // (guest-post rules, itwcreativeworks.com/sponsorship, WELCOME10) and a
    // hardcoded GIFT15 discount for every brand — all gone from the package
    assert.ok(!knowledge.includes('itwcreativeworks'));
    assert.ok(!knowledge.includes('GIFT15'));
    assert.ok(!knowledge.includes('WELCOME10'));
    assert.ok(!knowledge.includes('<sponsorships'));
    assert.ok(!knowledge.includes('<discount'));
    assert.deepStrictEqual(knowledge.match(/\{[^}]+\}/g), null); // every placeholder filled
    assert.ok(knowledge.includes(`${URL}/account#billing`));
  });

  test('email: replyify.discount renders the discount section with the configured code', () => {
    const knowledge = getBaselineKnowledge(
      brandConfig({ replyify: { discount: { code: 'SAVE20', label: '20% off' } } }),
      DOMAIN,
    );

    assert.ok(knowledge.includes('<discount followup="0">'));
    assert.ok(knowledge.includes('Discount code: SAVE20 (20% off).'));
    assert.ok(knowledge.includes(`${URL}/pricing?utm_source=replyify`));
    // The section sits inside billing_payments, between subscription and refund
    assert.ok(knowledge.indexOf('</subscription>') < knowledge.indexOf('<discount'));
    assert.ok(knowledge.indexOf('</discount>') < knowledge.indexOf('<refund'));
  });

  test('email: the baseline filter excludes the brand\'s transactional addresses', () => {
    assert.strictEqual(getBaselineFilter(brandConfig(), DOMAIN), `-to:(\n  alerts@${DOMAIN}\n  OR account@${DOMAIN}\n)`);
  });

  // ─── config/replyify.md parser ───────────────────────────────────────────────
  test('email: parseKnowledgeFile handles all four file formats', () => {
    assert.deepStrictEqual(parseKnowledgeFile('---filter---\n(to:(@x.test))\n---knowledge---\nExtra facts'), { filterQuery: '(to:(@x.test))', knowledge: 'Extra facts' });
    assert.deepStrictEqual(parseKnowledgeFile('---filter---\n(to:(@x.test))'), { filterQuery: '(to:(@x.test))', knowledge: '' });
    assert.deepStrictEqual(parseKnowledgeFile('---knowledge---\nExtra facts'), { filterQuery: null, knowledge: 'Extra facts' });
    assert.deepStrictEqual(parseKnowledgeFile('Just knowledge, no delimiters'), { filterQuery: null, knowledge: 'Just knowledge, no delimiters' });
  });

  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('email: replyify.enabled = false skips the service', async () => {
    const result = await runService(brandConfig({ replyify: { enabled: false } }), { db: fakeDb() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /inbound\.email\.providers\.replyify\.enabled/);
  });

  test('email: scalar replyify: false skips the service', async () => {
    const result = await runService(brandConfig({ replyify: false }), { db: fakeDb() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /inbound\.email\.providers\.replyify\.enabled/);
  });

  test('email: a shared agent managed by another brand skips the service', async () => {
    const result = await runService(brandConfig({ replyify: { updateAgentInfo: false } }), { db: fakeDb() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /updateAgentInfo/);
  });

  test('email: skips without a backend target (the agent answers the backend\'s support email)', async () => {
    const result = await runService(brandConfig({ targets: { web: { type: 'web' } } }), { db: fakeDb() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no backend target/);
  });

  // The gate is by TYPE: a brand may name its backend target anything
  test('email: a backend target named `api` runs the service, key spelling is not the gate', async () => {
    const config = brandConfig({ targets: { site: { type: 'web' }, api: { type: 'backend' } } });
    const result = await runService(config, { db: fakeDb(convergedResponses(config)) });

    assert.notStrictEqual(result.status, 'skipped');
  });

  test('email: skips without replyify.agentId', async () => {
    const result = await runService(brandConfig({ replyify: { agentId: null } }), { db: fakeDb() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /inbound\.email\.providers\.replyify\.agentId/);
  });

  test('email: skips without REPLYIFY_SERVICE_ACCOUNT in .env', async () => {
    const result = await runService(brandConfig()); // no injected db → the creds check applies
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /REPLYIFY_SERVICE_ACCOUNT/);
  });

  // ─── Converged no-op ─────────────────────────────────────────────────────────
  test('email: fully converged brand is a zero-mutation no-op across both operations', async () => {
    const config = brandConfig();
    const db = fakeDb(convergedResponses(config));

    const result = await runService(config, { db });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(db.mutations(), []);
    assert.deepStrictEqual(db.reads(), [`agents/${AGENT_ID}`, `agents/${AGENT_ID}`, `users/${OWNER_UID}`]);
    assert.strictEqual(result.state.agentId, AGENT_ID);
    assert.strictEqual(result.state.ownerUid, OWNER_UID);
    assert.strictEqual(result.output.agent.synced, true);
    assert.strictEqual(result.output.user.synced, true);
  });

  test('email: Replyify-owned agent fields (owner, id, other settings) do not count as drift', async () => {
    const config = brandConfig();
    const agent = { ...desiredAgentDoc(config), id: AGENT_ID, metadata: { created: '2024-01-01' } };
    agent.settings.signature = 'Keep me';
    const db = fakeDb(convergedResponses(config, { agent }));

    const result = await runService(config, { db });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(db.mutations(), []);
  });

  // ─── agent ───────────────────────────────────────────────────────────────────
  test('email: a drifted agent is patched with exactly the managed leaf fields', async () => {
    const config = brandConfig();
    const agent = { ...desiredAgentDoc(config), name: 'Old Name' };
    const db = fakeDb({ ...convergedResponses(config, { agent }), patchDoc: {} });

    const result = await runService(config, { db });

    assert.strictEqual(result.status, 'success');
    const [path, data, fieldPaths] = db.mutations()[0].args;
    assert.strictEqual(path, `agents/${AGENT_ID}`);
    assert.strictEqual(data.name, `${BRAND_NAME} - Customer Service`);
    // The auto-generated brand filter ANDed with the baseline exclusions
    assert.strictEqual(data.settings.filter.query, `(\n  to:(\n    @${DOMAIN}\n  )\n)\nAND\n-to:(\n  alerts@${DOMAIN}\n  OR account@${DOMAIN}\n)`);
    assert.deepStrictEqual(fieldPaths, [
      'name',
      'settings.filter.query',
      'settings.brand.name',
      'settings.brand.about',
      'settings.brand.website',
      'settings.brand.knowledge',
    ]);
    assert.strictEqual(result.output.agent.updated, true);
  });

  test('email: config/replyify.md provides the filter and appends knowledge', async () => {
    const brandRoot = mkTmp('omega-replyify-');
    mkdirSync(join(brandRoot, 'config'), { recursive: true });
    writeFileSync(
      join(brandRoot, 'config', 'replyify.md'),
      '---filter---\n(to:(support@fixture-brand.test))\n---knowledge---\nWe ship worldwide.\n',
    );

    const config = brandConfig();
    const expected = desiredAgentDoc(config, {
      filterQuery: '(to:(support@fixture-brand.test))',
      brandKnowledge: 'We ship worldwide.',
    });
    const agent = desiredAgentDoc(config); // baseline-only doc → drift
    const db = fakeDb({ ...convergedResponses(config, { agent }), patchDoc: {} });

    const result = await runService(config, { db, brandRoot });

    assert.strictEqual(result.status, 'success');
    const [, data] = db.mutations()[0].args;
    assert.strictEqual(data.settings.filter.query, expected.settings.filter.query);
    assert.strictEqual(data.settings.brand.knowledge, expected.settings.brand.knowledge);
    assert.ok(data.settings.brand.knowledge.endsWith('We ship worldwide.'));
  });

  test('email: an agentId pointing at no document errors instead of creating an orphan', async () => {
    const db = fakeDb({ getDoc: null });

    const result = await runService(brandConfig(), { db });

    assert.strictEqual(result.status, 'error');
    assert.deepStrictEqual(db.mutations(), []);
    // stopOnError: the user operation never runs after the agent error
    assert.deepStrictEqual(db.reads(), [`agents/${AGENT_ID}`]);
  });

  // ─── user ────────────────────────────────────────────────────────────────────
  test('email: a user on a lower plan is moved to the configured plan', async () => {
    const config = brandConfig();
    const db = fakeDb({
      ...convergedResponses(config, { user: { subscription: subscription('plus', 'Plus') } }),
      patchDoc: {},
    });

    const result = await runService(config, { db });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(db.mutations().map((c) => c.args), [[
      `users/${OWNER_UID}`,
      { subscription: subscription() },
      [
        'subscription.product.id',
        'subscription.product.name',
        'subscription.status',
        'subscription.payment.provider',
        'subscription.payment.frequency',
        'subscription.payment.price',
        'subscription.payment.resourceId',
        'subscription.payment.orderId',
      ],
    ]]);
    assert.strictEqual(result.output.user.updated, true);
    assert.strictEqual(result.state.ownerUid, OWNER_UID);
  });

  test('email: replyify.plan overrides the default tier', async () => {
    const config = brandConfig({ replyify: { plan: { id: 'pro', name: 'Pro' } } });
    const db = fakeDb({
      ...convergedResponses(config, { user: { subscription: subscription() } }),
      patchDoc: {},
    });

    const result = await runService(config, { db });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(db.mutations()[0].args[1].subscription.product, { id: 'pro', name: 'Pro' });
    assert.strictEqual(result.output.user.plan, 'pro');
  });

  test('email: an agent without an owner field errors the user operation', async () => {
    const config = brandConfig();
    const agent = desiredAgentDoc(config);
    delete agent.owner;
    const db = fakeDb(convergedResponses(config, { agent }));

    const result = await runService(config, { db });

    assert.strictEqual(result.status, 'error');
    assert.deepStrictEqual(db.mutations(), []);
    assert.strictEqual(result.output.agent.synced, true); // the agent op itself passed
  });

  // ─── Dry run ─────────────────────────────────────────────────────────────────
  test('email: dry run on a fully drifted brand performs zero mutations', async () => {
    const config = brandConfig();
    const db = fakeDb({
      getDoc: (path) => (path === `agents/${AGENT_ID}`
        ? { name: 'Old Name', owner: OWNER_UID, settings: {} }
        : null),
    });

    const result = await runService(config, { db, options: { dryRun: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(db.mutations(), []);
    assert.strictEqual(result.output.agent.planned, 'update');
    assert.strictEqual(result.output.user.planned, 'max');
    // no durable state lands in a dry run
    assert.strictEqual(result.state, null);
  });

  test('setup: interactive run lands the pasted agent id in omega.json5 and proceeds', async () => {
    const config = brandConfig({ replyify: { agentId: null } });
    const db = fakeDb(convergedResponses(config));
    const brandRoot = makeRoot(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  inbound: { email: { providers: { replyify: { enabled: true } } } }, // agentId lands here
}
`);
    const opened = [];
    setOpener(async (url) => { opened.push(url); return true; });
    const tty = openTty();

    try {
      const run = runService(config, { db, brandRoot });
      await tty.answer('Set up now?', '\r'); // Yes
      await tty.answer('Replyify agent ID:', `${AGENT_ID}\r`);
      const result = await run;

      assert.strictEqual(result.state.agentId, AGENT_ID);
      assert.deepStrictEqual(opened, ['https://replyify.app']);
      const written = readSource(brandRoot);
      assert.ok(written.includes(`agentId: "${AGENT_ID}"`));
      assert.ok(written.includes('// agentId lands here'));
    } finally {
      tty.close();
      setOpener(null);
    }
  });

  test('setup: interactive Disable writes replyify.enabled: false, keeps the section\'s other keys, and skips the service', async () => {
    const config = brandConfig({ replyify: { agentId: null } });
    const brandRoot = makeRoot(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  inbound: { email: { providers: { replyify: { enabled: true, plan: 'max' } } } }, // agentId lands here
}
`);
    const tty = openTty();

    try {
      const run = runService(config, { db: fakeDb({}), brandRoot });
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      const result = await run;

      assert.strictEqual(result.status, 'skipped');
      assert.ok(readSource(brandRoot).includes("inbound: { email: { providers: { replyify: { enabled: false, plan: 'max' } } } }, // agentId lands here"));
    } finally {
      tty.close();
    }
  });

  // ─── 2b create-on-missing (operator SA mints the brand's own agent) ──────────
  test('email 2b: missing agentId + SA + template donor mints the brand-owned agent', async () => {
    const docs = { 'agents/tmplAgent1': { name: 'Donor Agent', owner: 'uid_donor', filter: { query: 'to:(donor)' } } };
    const store = {
      getDoc: async (p) => structuredClone(docs[p] ?? null),
      setDoc: async (p, d) => { docs[p] = structuredClone(d); return {}; },
      patchDoc: async () => ({}),
    };
    const authAdmin = {
      getUserByEmail: async () => null,
      createUser: async ({ email }) => ({ uid: 'uid_minted3', email }),
    };
    const config = brandConfig({ replyify: { agentId: null, templateAgentId: 'tmplAgent1' } });
    config.brand.contact = { email: 'support@fixture-brand.test' };
    const brandRoot = makeRoot(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  inbound: { email: { providers: { replyify: { enabled: true, templateAgentId: "tmplAgent1" } } } },
}
`);

    const result = await withEnv({ OMEGA_ACCOUNT_PASSWORD__SUPPORT_FIXTURE_BRAND_TEST: 'fixture-password-123' }, () => service.run({
      brandId: 'fixture-brand',
      brandRoot,
      brandConfig: config,
      brand: { id: 'fixture-brand', config: {}, enabledTargets: ['web', 'backend'], targets: [] },
      targets: [],
      operations: OPERATIONS.email,
      options: {},
      serviceData: {},
      replyifyDb: store,
      replyifyAuthAdmin: authAdmin,
    }));

    assert.strictEqual(result.status, 'success');
    const agentId = result.state.agentId;
    assert.match(agentId, /^[A-Za-z0-9]{14}$/, 'minted id matches the product convention');
    assert.strictEqual(docs[`agents/${agentId}`].owner, 'uid_minted3', 'minted agent owned by the new user');
    assert.ok(docs['users/uid_minted3'], 'product user doc written');
    assert.ok(readSource(brandRoot).includes(`agentId: "${agentId}"`), 'minted id written back');
  });
});
