/**
 * Chat service tests: both operations against real Firestore and Auth emulators,
 * each case in a project of its own. Holds the skips, the no-op on a converged
 * brand, the baseline knowledge, config/chatsy.md, the managed agent fields and
 * the ones Chatsy owns, the owner's plan, the minted agent, and a dry run that
 * writes nothing. The emulator cases fail without the firebase CLI or a JVM; the
 * prompts run over test streams, since they wait for a person at a keyboard.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, mkTmp, writeTree, ownEnv, needs } = require('@omega.js/devkit/test');
const fs = require('node:fs');
const { mkdirSync, writeFileSync } = fs;
const { join } = require('node:path');

const opener = require('@omega.js/devkit/open');
const { SERVICE_ORDER, OPERATIONS, DEFAULTS } = require('../../src/config.js');
const { getBaselineKnowledge } = require('../../src/services/chat/lib/baseline-knowledge.js');
const service = require('../../src/services/chat/index.js');
const { makeBrandRoot, readConfigSource } = require('../lib/config-fixture.js');
const { startProjects } = require('../lib/emulator-projects.js');
const { openTtyPrompt } = require('../lib/interactive.js');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');

const BRAND_NAME = 'Fixture Brand';
const URL = 'https://fixture-brand.test';
const DESCRIPTION = 'A fixture brand';
const BRANDMARK = 'https://fixture-brand.test/brandmark.png';
const AGENT_ID = 'agent_fixture1';
const OWNER_UID = 'uid_owner1';
const AGENT_PATH = `agents/${AGENT_ID}`;
const USER_PATH = `users/${OWNER_UID}`;
// No config/chatsy.md in it: a case that shares this root has the baseline knowledge only
const BARE_ROOT = mkTmp('omega-chatsy-bare-');

// ─── Fixtures ────────────────────────────────────────────────────────────────

function brandConfig({ chatsy = {}, targets = { web: { type: 'web' }, backend: { type: 'backend' } }, images = { brandmark: BRANDMARK }, products, features } = {}) {
  return {
    brand: { id: 'fixture-brand', name: BRAND_NAME, url: URL, description: DESCRIPTION, images },
    features: features,
    inbound: {
      chat: {
        providers: {
          chatsy: chatsy === false
            ? false
            : { ...structuredClone(DEFAULTS.inbound.chat.providers.chatsy), agentId: AGENT_ID, ...chatsy },
        },
      },
    },
    payment: { products: products || [{ id: 'plus', name: 'Plus', type: 'subscription', prices: { monthly: 10, annually: 100 }, trial: { days: 14 } }] },
    targets,
  };
}

/** The exact agent document the chat operation converges to. */
function desiredAgentDoc(config, { brandKnowledge = '' } = {}) {
  const baseline = getBaselineKnowledge(config);
  const knowledge = brandKnowledge ? `${baseline}\n\n${brandKnowledge}` : baseline;
  const image = config.brand.images?.brandmark;

  return {
    name: `${BRAND_NAME} Support`,
    owner: OWNER_UID,
    settings: {
      welcomeMessage: `Welcome to the ${BRAND_NAME} Support chat! How can I help you?`,
      agent: { language: 'EN', ...(image ? { image } : {}) },
      autoTranslate: true,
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

/** One run of the service, the operator credential naming the case's `project` (none: no credential). */
function runService(config, { project, options = {}, vars = {}, brandRoot = BARE_ROOT, companyRoot = null } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot,
    companyRoot,
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.chat,
    options: { env: ownEnv({ CHATSY_SERVICE_ACCOUNT: project?.keyFile, CHATSY_API_KEY: undefined, ...vars }), ...options },
    serviceData: {},
  });
}

// ─── Interactive setup flow (config-landing) ─────────────────────────────────

const WRITEBACK_CONFIG = `{
  // Fixture Brand, the chatsy writeback target
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  inbound: { chat: { providers: { chatsy: { enabled: true, plan: 'max' } } } }, // agentId lands here
}
`;

describe('chat', () => {
  // ─── Registry / defaults pins ────────────────────────────────────────────────
  test('chat: registered after forms with the chat + user operations', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('forms') + 1], 'chat');
    assert.deepStrictEqual(OPERATIONS.chat.map((o) => o.name), ['chat', 'user']);
  });

  // ONE chatsy home. The dotted path pinned here is the SAME string
  // @omega.js/client reads (pinned on that side in packages/web's
  // test/config/key-paths.test.js): rename one without the other and both break.
  test('chat: the agent id lands at inbound.chat.providers.chatsy.agentId, the path the client reads', () => {
    const source = fs.readFileSync(require.resolve('../../src/services/chat/index.js'), 'utf8');

    assert.ok(source.includes("landValue(context, 'inbound.chat.providers.chatsy.agentId'"), 'the mint writeback lands the ONE path');
    assert.ok(source.includes("path: 'inbound.chat.providers.chatsy.agentId'"), 'the interactive flow lands the ONE path');
    assert.ok(source.includes('disablePath: SERVICE_SWITCHES.chat.path'), 'Disable writes the service switch, the path its REQUIRES row reads');
    assert.ok(!/'chatsy\.agentId'/.test(source), 'no bare chatsy.* path survives');
  });

  test('chat: the widget settings share the provisioning home, schema-declared, one place', () => {
    const { SHARED_SCHEMA } = require('@omega.js/config');
    const paths = SHARED_SCHEMA.map((entry) => entry.path);

    assert.ok(paths.includes('inbound.chat.providers.chatsy.agentId'));
    assert.ok(paths.includes('inbound.chat.providers.chatsy.settings'));
  });

  test('chat: defaults carry no agentId, Chatsy\'s top tier, and no company sponsorship URL', () => {
    assert.strictEqual(DEFAULTS.inbound.chat.providers.chatsy.enabled, true);
    assert.strictEqual(DEFAULTS.inbound.chat.providers.chatsy.updateAgentInfo, true);
    assert.strictEqual(DEFAULTS.inbound.chat.providers.chatsy.agentId, null);
    assert.deepStrictEqual(DEFAULTS.inbound.chat.providers.chatsy.plan, { id: 'max', name: 'Max' });
    assert.strictEqual(DEFAULTS.inbound.chat.providers.chatsy.sponsorshipsUrl, null);
  });

  // ─── Baseline knowledge generation ───────────────────────────────────────────
  test('chat: baseline knowledge fills every placeholder, {website} inside the generated pricing included', () => {
    const knowledge = getBaselineKnowledge(brandConfig());

    // {website} is replaced last, so the pricing inserted before it carries none
    assert.deepStrictEqual(knowledge.match(/\{[a-zA-Z]+\}/g), null);
    assert.ok(knowledge.includes(`Company Description: ${DESCRIPTION}`));
    assert.ok(knowledge.includes(`${URL}/pricing`));
    assert.ok(knowledge.includes('- Plus ($10/month or $100/year) (14-day free trial)'));
  });

  test('chat: pricing quotes the CATALOG\'s own words, formats free/unlimited, and skips archived ones', () => {
    // A product names only VALUES; the catalog says what each id is
    // called, so the agent never quotes a raw config key at a customer.
    const knowledge = getBaselineKnowledge(brandConfig({
      features: {
        requests: { name: 'API Requests', usage: {} },
        seats: { name: 'Seats', usage: { pace: false } },
        support: { name: 'Priority support' },
      },
      products: [
        { id: 'free', name: 'Free', type: 'subscription' },
        { id: 'pro', name: 'Pro', type: 'subscription', prices: { monthly: 5 }, features: { requests: -1, seats: 3, support: true, sso: false } },
        { id: 'old', name: 'Old', type: 'subscription', prices: { monthly: 1 }, archived: true },
      ],
    }));

    assert.ok(knowledge.includes('- Free (free)'));
    assert.ok(knowledge.includes('- Pro ($5/month) - unlimited API Requests, 3 Seats, Priority support'), knowledge);
    assert.ok(!knowledge.includes('sso'), 'a value of false is not part of the tier and is never mentioned');
    assert.ok(!knowledge.includes('- Old'));
  });

  test('chat: the sponsorships URL is config: default {website}/contact, not the company page', () => {
    const defaulted = getBaselineKnowledge(brandConfig());
    assert.ok(defaulted.includes(`Direct users to submit requests at ${URL}/contact`));
    assert.ok(!defaulted.includes('itwcreativeworks.com'));

    const overridden = getBaselineKnowledge(brandConfig({ chatsy: { sponsorshipsUrl: 'https://parent.test/sponsorship' } }));
    assert.ok(overridden.includes('Direct users to submit requests at https://parent.test/sponsorship'));
  });

  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('chat: chatsy.enabled = false skips the service', async () => {
    const result = await runService(brandConfig({ chatsy: { enabled: false } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /inbound\.chat\.providers\.chatsy\.enabled/);
  });

  test('chat: scalar chatsy: false skips the service', async () => {
    const result = await runService(brandConfig({ chatsy: false }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /inbound\.chat\.providers\.chatsy\.enabled/);
  });

  test('chat: a shared agent managed by another brand skips the service', async () => {
    const result = await runService(brandConfig({ chatsy: { updateAgentInfo: false } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /updateAgentInfo/);
  });

  test('chat: skips without a web target (the widget lives on the website)', async () => {
    const result = await runService(brandConfig({ targets: { backend: { type: 'backend' } } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no web target/);
  });

  test('chat: skips without chatsy.agentId', async () => {
    const result = await runService(brandConfig({ chatsy: { agentId: null } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /inbound\.chat\.providers\.chatsy\.agentId/);
  });

  test('chat: skips without CHATSY_SERVICE_ACCOUNT in .env', async () => {
    const result = await runService(brandConfig());
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /CHATSY_SERVICE_ACCOUNT/);
  });

  test('setup: interactive Disable writes chatsy.enabled: false, keeps the section\'s other keys, and skips the service', async () => {
    const config = brandConfig({ chatsy: { agentId: null } });
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const tty = openTtyPrompt();

    try {
      const run = runService(config, { brandRoot });
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      const result = await run;

      assert.strictEqual(result.status, 'skipped');
      assert.ok(readConfigSource(brandRoot).includes("inbound: { chat: { providers: { chatsy: { enabled: false, plan: 'max' } } } }, // agentId lands here"));
    } finally {
      tty.close();
    }
  });

  describe('on the emulators', { skip: needs('firebase', 'java') }, () => {
    let google;
    before(async () => { google = await startProjects('chat'); });
    after(() => google?.stop());

    /** The case's project, converged for `config` but for the agent or user given (null: no such document). */
    async function projectFor(config, { agent = desiredAgentDoc(config), user = { subscription: subscription() } } = {}) {
      const project = google.project();
      if (agent) await project.seed(AGENT_PATH, agent);
      if (user) await project.seed(USER_PATH, user);
      return project;
    }

    // The gate is by TYPE: a brand may name its web target anything
    test('chat: a web target named `site` runs the service, key spelling is not the gate', async () => {
      const config = brandConfig({ targets: { site: { type: 'web' }, api: { type: 'backend' } } });
      const result = await runService(config, { project: await projectFor(config) });

      assert.strictEqual(result.status, 'success');
    });

    // ─── Converged no-op ─────────────────────────────────────────────────────────
    test('chat: fully converged brand is a zero-mutation no-op across both operations', async () => {
      const config = brandConfig();
      const project = await projectFor(config);

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(project.reads(), [AGENT_PATH, AGENT_PATH, USER_PATH]);
      assert.strictEqual(result.state.agentId, AGENT_ID);
      assert.strictEqual(result.state.accountId, OWNER_UID);
      assert.strictEqual(result.output.chat.synced, true);
      assert.strictEqual(result.output.user.synced, true);
    });

    test('chat: Chatsy-owned agent fields (owner, id, metadata) do not count as drift', async () => {
      const config = brandConfig();
      const project = await projectFor(config, { agent: { ...desiredAgentDoc(config), id: AGENT_ID, metadata: { created: '2024-01-01' } } });

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
    });

    // ─── chat ────────────────────────────────────────────────────────────────────
    test('chat: a drifted agent gets every managed leaf field, and keeps each of Chatsy\'s own beside them', async () => {
      const config = brandConfig();
      const own = { id: AGENT_ID, metadata: { created: '2024-01-01' } };
      const project = await projectFor(config, {
        agent: { ...own, name: 'Old Name', owner: OWNER_UID, settings: { theme: 'dark', agent: { voice: 'calm' }, brand: { tone: 'warm' } } },
      });

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      const desired = desiredAgentDoc(config);
      assert.deepStrictEqual(await project.read(AGENT_PATH), {
        ...own,
        ...desired,
        settings: {
          ...desired.settings,
          theme: 'dark',
          agent: { ...desired.settings.agent, voice: 'calm' },
          brand: { ...desired.settings.brand, tone: 'warm' },
        },
      });
      assert.deepStrictEqual(project.writes(), [AGENT_PATH]);
      assert.strictEqual(result.output.chat.updated, true);
    });

    test('chat: without a brandmark the agent image is not managed at all', async () => {
      const config = brandConfig({ images: {} });
      // Agent carries an existing image the brand can't express: not drift
      const agent = desiredAgentDoc(config);
      agent.settings.agent.image = 'https://chatsy.ai/some-existing-avatar.png';
      const project = await projectFor(config, { agent });

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
    });

    test('chat: config/chatsy.md is appended to the baseline with {website} replaced', async () => {
      const brandRoot = mkTmp('omega-chatsy-');
      mkdirSync(join(brandRoot, 'config'), { recursive: true });
      writeFileSync(join(brandRoot, 'config', 'chatsy.md'), 'Extra facts live at {website}/docs\n');

      const config = brandConfig();
      const project = await projectFor(config); // baseline-only knowledge: drift

      const result = await runService(config, { project, brandRoot });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(AGENT_PATH), desiredAgentDoc(config, { brandKnowledge: `Extra facts live at ${URL}/docs` }));
    });

    test('chat: a brand with no config/chatsy.md gets its company\'s, {website} replaced with the brand\'s own address', async () => {
      const companyRoot = writeTree({ 'config/chatsy.md': 'Company facts live at {website}/docs\n' }, 'omega-chatsy-company-');
      const config = brandConfig();
      const project = await projectFor(config); // baseline-only knowledge: drift

      const result = await runService(config, { project, companyRoot });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(AGENT_PATH), desiredAgentDoc(config, { brandKnowledge: `Company facts live at ${URL}/docs` }));
    });

    test('chat: a brand\'s own config/chatsy.md is used, and nothing of the company\'s is added', async () => {
      const brandRoot = writeTree({ 'config/chatsy.md': 'Brand facts\n' }, 'omega-chatsy-brand-');
      const companyRoot = writeTree({ 'config/chatsy.md': 'Company facts\n' }, 'omega-chatsy-company-');
      const config = brandConfig();
      const project = await projectFor(config);

      const result = await runService(config, { project, brandRoot, companyRoot });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(AGENT_PATH), desiredAgentDoc(config, { brandKnowledge: 'Brand facts' }));
    });

    test('chat: an agentId pointing at no document errors instead of creating an orphan', async () => {
      const config = brandConfig();
      const project = await projectFor(config, { agent: null });

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'error');
      assert.strictEqual(await project.read(AGENT_PATH), null);
      assert.deepStrictEqual(project.writes(), []);
      // stopOnError: the user operation never runs after the chat error
      assert.deepStrictEqual(project.reads(), [AGENT_PATH]);
    });

    // ─── user ────────────────────────────────────────────────────────────────────
    test('chat: a user on a lower plan is moved to the configured plan, the product\'s own fields kept', async () => {
      const config = brandConfig();
      const project = await projectFor(config, { user: { email: 'owner@fixture-brand.test', subscription: { ...subscription('pro', 'Pro'), trial: { days: 14 } } } });

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(USER_PATH), { email: 'owner@fixture-brand.test', subscription: { ...subscription(), trial: { days: 14 } } });
      assert.deepStrictEqual(project.writes(), [USER_PATH]);
      assert.strictEqual(result.output.user.updated, true);
      assert.strictEqual(result.state.accountId, OWNER_UID);
    });

    test('chat: chatsy.plan overrides the default tier', async () => {
      const config = brandConfig({ chatsy: { plan: { id: 'pro', name: 'Pro' } } });
      const project = await projectFor(config);

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual((await project.read(USER_PATH)).subscription.product, { id: 'pro', name: 'Pro' });
      assert.strictEqual(result.output.user.plan, 'pro');
    });

    test('chat: an agent without an owner field errors the user operation', async () => {
      const config = brandConfig();
      const agent = desiredAgentDoc(config);
      delete agent.owner;
      const project = await projectFor(config, { agent });

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'error');
      assert.deepStrictEqual(project.writes(), []);
      assert.strictEqual(result.output.chat.synced, true); // the chat op itself passed
    });

    // ─── Dry run ─────────────────────────────────────────────────────────────────
    test('chat: dry run on a fully drifted brand performs zero mutations', async () => {
      const config = brandConfig();
      const agent = { name: 'Old Name', owner: OWNER_UID, settings: {} };
      const project = await projectFor(config, { agent, user: null });

      const result = await runService(config, { project, options: { dryRun: true } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(await project.read(AGENT_PATH), agent);
      assert.strictEqual(await project.read(USER_PATH), null);
      assert.strictEqual(result.output.chat.planned, 'update');
      assert.strictEqual(result.output.user.planned, 'max');
      // no durable state lands in a dry run
      assert.strictEqual(result.state, null);
    });

    test('setup: interactive run lands the pasted agent id in omega.json5 and proceeds', async (t) => {
      const config = brandConfig({ chatsy: { agentId: null } });
      const project = await projectFor(config);
      const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
      const opened = [];
      t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
      const tty = openTtyPrompt();

      try {
        const run = runService(config, { project, brandRoot });
        await tty.answer('Set up now?', '\r'); // Yes
        await tty.answer('Chatsy agent ID:', `${AGENT_ID}\r`);
        const result = await run;

        assert.strictEqual(result.state.agentId, AGENT_ID); // the landed id drove the run
        assert.deepStrictEqual(opened, ['https://chatsy.ai']);
        const written = readConfigSource(brandRoot);
        assert.ok(written.includes(`agentId: "${AGENT_ID}"`));
        assert.ok(written.includes('// agentId lands here')); // comment survived
      } finally {
        tty.close();
      }
    });

    // ─── 2b create-on-missing (operator SA mints the brand's own agent) ──────────
    test('chat 2b: missing agentId + SA + template donor mints the brand-owned agent', async () => {
      const project = google.project();
      await project.seed('agents/tmplAgent1', { name: 'Donor Agent', owner: 'uid_donor', settings: { welcomeMessage: 'hi' } });
      const config = brandConfig({ chatsy: { agentId: null, templateAgentId: 'tmplAgent1' } });
      config.brand.contact = { email: 'support@fixture-brand.test' };
      const brandRoot = makeBrandRoot(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  inbound: { chat: { providers: { chatsy: { enabled: true, templateAgentId: "tmplAgent1" } } } },
}
`);

      const result = await runService(config, { project, brandRoot, vars: { OMEGA_ACCOUNT_PASSWORD__SUPPORT_FIXTURE_BRAND_TEST: 'fixture-password-123' } });

      assert.strictEqual(result.status, 'success');
      const uid = await project.signIn('support@fixture-brand.test', 'fixture-password-123');
      assert.ok(uid, 'created with the pinned password');
      const agentId = result.state.agentId;
      assert.match(agentId, /^[A-Za-z0-9]{14}$/, 'minted id matches the product convention');
      assert.deepStrictEqual(await project.read(`agents/${agentId}`), { ...desiredAgentDoc(config), owner: uid }, 'minted agent owned by the new user, and converged in the same run');
      const user = await project.read(`users/${uid}`);
      assert.match(user.api.privateKey, /^[A-Za-z0-9]{43}$/, 'real api key generated');
      assert.strictEqual(user.subscription.product.id, 'max', 'and on the configured plan');
      assert.ok(readConfigSource(brandRoot).includes(`agentId: "${agentId}"`), 'minted id written back');
    });
  });
});
