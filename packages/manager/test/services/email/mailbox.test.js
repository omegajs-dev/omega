/**
 * Email service tests: both operations against real Firestore and Auth emulators,
 * each case in a project of its own. Holds the skips, the no-op on a converged
 * brand, the baseline (no company values, the discount section gated on config),
 * the filter query, the config/replyify.md parser, the managed agent fields and
 * the ones Replyify owns, the owner's plan, the minted agent, what a refused write
 * does, and a dry run that writes nothing. The emulator cases fail without the
 * firebase CLI or a JVM; the prompts run over test streams, since they wait for a person.
 */
const assert = require('node:assert/strict');
const { describe, test, before, after, mkTmp, writeTree, ownEnv, needs, captureConsole } = require('@omega.js/devkit/test');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const JSON5 = require('json5');

const opener = require('@omega.js/devkit/open');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');
const { SERVICE_ORDER, OPERATIONS, DEFAULTS } = require('../../../src/config.js');
const { getBaselineKnowledge, getBaselineFilter } = require('../../../src/services/email/lib/baseline.js');
const { parseKnowledgeFile } = require('../../../src/services/email/lib/knowledge-file.js');
const ensureAgent = require('../../../src/services/email/ensure/agent.js');
const service = require('../../../src/services/email/index.js');
const { operationsOf, ended, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');
const { startProjects, DENIED } = require('../../lib/emulator-projects.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { reversedKeys } = require('../../lib/reversed-keys.js');

const BRAND_NAME = 'Fixture Brand';
const DOMAIN = 'fixture-brand.test';
const URL = `https://${DOMAIN}`;
const DESCRIPTION = 'A fixture brand';
const AGENT_ID = 'agent_fixture1';
const OWNER_UID = 'uid_owner1';
const AGENT_PATH = `agents/${AGENT_ID}`;
const USER_PATH = `users/${OWNER_UID}`;
// No config/replyify.md in it: a case that shares this root has the baseline knowledge only
const BARE_ROOT = mkTmp('omega-replyify-bare-');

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
    cancellation: { pending: false },
    payment: { provider: 'internal', frequency: 'annually', unitAmount: 0, resourceId: null, orderId: null },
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
    operations: OPERATIONS.email,
    options: { env: ownEnv({ REPLYIFY_SERVICE_ACCOUNT: project?.keyFile, ...vars }), ...options },
    serviceData: {},
  });
}

/** A brand root whose config holds the replyify section as given, its comment where the id lands. */
function rootWith(replyify) {
  return makeBrandRoot(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  inbound: { email: { providers: { replyify: ${replyify} } } }, // agentId lands here
}
`);
}

// ─── A brand with no agent yet, and a donor to shape one from ─────────────────

const CONTACT = 'support@fixture-brand.test';
const PASSWORD = 'fixture-password-123';
const DONOR = { name: 'Donor Agent', owner: 'uid_donor', filter: { query: 'to:(donor)' } };

function mintConfig() {
  const config = brandConfig({ replyify: { agentId: null, templateAgentId: 'tmplAgent1' } });
  config.brand.contact = { email: CONTACT };
  return config;
}

/** The run that makes the brand's own agent in `project`, which holds the donor alone. */
const runMint = (project, brandRoot, options = {}) => runService(mintConfig(), {
  project, brandRoot, options, vars: { OMEGA_ACCOUNT_PASSWORD__SUPPORT_FIXTURE_BRAND_TEST: PASSWORD },
});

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

    // No company's sponsorship block or discount code ships in the package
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
  test('email: a brand with no address stops the agent step, whose filter would take in all mail', async () => {
    await assert.rejects(ensureAgent({ brandConfig: { brand: { name: 'Acme' } } }), { message: "no brand.url configured: the agent's mail filter is made from its domain" });
  });

  test('email: replyify.enabled = false skips the service', async () => {
    const result = await runService(brandConfig({ replyify: { enabled: false } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /inbound\.email\.providers\.replyify\.enabled/);
  });

  test('email: scalar replyify: false skips the service', async () => {
    const result = await runService(brandConfig({ replyify: false }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /inbound\.email\.providers\.replyify\.enabled/);
  });

  test('email: a shared agent managed by another brand skips the service', async () => {
    const result = await runService(brandConfig({ replyify: { updateAgentInfo: false } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /updateAgentInfo/);
  });

  test('email: skips without a backend target (the agent answers the backend\'s support email)', async () => {
    const result = await runService(brandConfig({ targets: { web: { type: 'web' } } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no backend target/);
  });

  test('email: skips without replyify.agentId', async () => {
    const result = await runService(brandConfig({ replyify: { agentId: null } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /inbound\.email\.providers\.replyify\.agentId/);
  });

  test('email: with a Replyify API key and no service account in .env, the skip names REPLYIFY_SERVICE_ACCOUNT as what is missing', async () => {
    const result = await runService(brandConfig(), { vars: { REPLYIFY_API_KEY: 'a-key-nothing-reads' } });
    assert.strictEqual(result.status, 'skipped');
    assert.deepStrictEqual(result.missingEnv, ['REPLYIFY_SERVICE_ACCOUNT']);
  });

  test('setup: interactive Disable writes replyify.enabled: false, keeps the section\'s other keys, and skips the service', async () => {
    const config = brandConfig({ replyify: { agentId: null } });
    const brandRoot = rootWith("{ enabled: true, plan: 'max' }");
    const tty = openTtyPrompt();

    try {
      const run = runService(config, { brandRoot });
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      const result = await run;

      assert.strictEqual(result.status, 'skipped');
      assert.ok(readConfigSource(brandRoot).includes("inbound: { email: { providers: { replyify: { enabled: false, plan: 'max' } } } }, // agentId lands here"));
    } finally {
      tty.close();
    }
  });

  describe('on the emulators', { skip: needs('firebase', 'java') }, () => {
    let google;
    before(async () => { google = await startProjects('mailbox'); });
    after(() => google?.stop());

    /** The case's project, converged for `config` but for the agent or user given (null: no such document). */
    async function projectFor(config, { agent = desiredAgentDoc(config), user = { subscription: subscription() } } = {}) {
      const project = google.project();
      if (agent) await project.seed(AGENT_PATH, agent);
      if (user) await project.seed(USER_PATH, user);
      return project;
    }

    /** The case's project, holding the donor agent alone. */
    async function projectWithDonor() {
      const project = google.project();
      await project.seed('agents/tmplAgent1', DONOR);
      return project;
    }

    // The gate is by TYPE: a brand may name its backend target anything
    test('email: a backend target named `api` runs the service, key spelling is not the gate', async () => {
      const config = brandConfig({ targets: { site: { type: 'web' }, api: { type: 'backend' } } });
      const result = await runService(config, { project: await projectFor(config) });

      assert.strictEqual(result.status, 'success');
    });

    // ─── Converged no-op ─────────────────────────────────────────────────────────
    test('email: fully converged brand is a zero-mutation no-op across both operations', async () => {
      const config = brandConfig();
      const project = await projectFor(config);

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(project.reads(), [AGENT_PATH, AGENT_PATH, USER_PATH]);
      assert.strictEqual(result.changes, undefined);
    });

    test('email: an agent and an owner that hold the wanted values in another key order are no drift', async () => {
      const config = brandConfig();
      const project = await projectFor(config, { agent: reversedKeys(desiredAgentDoc(config)), user: reversedKeys({ subscription: subscription() }) });

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
    });

    // ─── What Replyify's database refuses ────────────────────────────────────────
    for (const [step, refused] of [['agent', AGENT_PATH], ['user', USER_PATH]]) {
      test(`${step}: its refused write fails the step with the reason and leaves the document, and the other step's is made`, async (t) => {
        captureConsole(t, ['log', 'warn', 'error']);
        const config = brandConfig();
        const documents = { [AGENT_PATH]: { ...desiredAgentDoc(config), name: 'Old Name' }, [USER_PATH]: { subscription: subscription('plus', 'Plus') } };
        const project = await projectFor(config, { agent: documents[AGENT_PATH], user: documents[USER_PATH] });
        project.refuse = ({ write, path }) => write && path === refused && DENIED;

        const result = await runService(config, { project });

        assertRefusedAlone(result, step, /Missing or insufficient permissions/);
        assert.deepStrictEqual(await project.read(refused), documents[refused]);
        assert.deepStrictEqual(project.writes(), [AGENT_PATH, USER_PATH]);
        assert.deepStrictEqual(ended(result).toSorted(), ['failed', 'made']);
      });
    }

    test('email: Replyify-owned agent fields (owner, id, other settings) do not count as drift', async () => {
      const config = brandConfig();
      const agent = { ...desiredAgentDoc(config), id: AGENT_ID, metadata: { created: '2024-01-01' } };
      agent.settings.signature = 'Keep me';
      const project = await projectFor(config, { agent });

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
    });

    // ─── agent ───────────────────────────────────────────────────────────────────
    test('email: a drifted agent gets every managed leaf field, and keeps each of Replyify\'s own beside them', async () => {
      const config = brandConfig();
      const own = { id: AGENT_ID, metadata: { created: '2024-01-01' } };
      const project = await projectFor(config, {
        agent: { ...own, name: 'Old Name', owner: OWNER_UID, settings: { signature: 'Keep me', filter: { label: 'inbox' }, brand: { tone: 'warm' } } },
      });

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      const desired = desiredAgentDoc(config);
      const doc = await project.read(AGENT_PATH);
      assert.deepStrictEqual(doc, {
        ...own,
        ...desired,
        settings: {
          signature: 'Keep me',
          filter: { ...desired.settings.filter, label: 'inbox' },
          brand: { ...desired.settings.brand, tone: 'warm' },
        },
      });
      // The auto-generated brand filter ANDed with the baseline exclusions
      assert.strictEqual(doc.settings.filter.query, `(\n  to:(\n    @${DOMAIN}\n  )\n)\nAND\n-to:(\n  alerts@${DOMAIN}\n  OR account@${DOMAIN}\n)`);
      assert.deepStrictEqual(project.writes(), [AGENT_PATH]);
      assert.deepStrictEqual(ended(result), ['made']);
    });

    test('email: config/replyify.md provides the filter and appends knowledge', async () => {
      const brandRoot = mkTmp('omega-replyify-');
      mkdirSync(join(brandRoot, 'config'), { recursive: true });
      writeFileSync(
        join(brandRoot, 'config', 'replyify.md'),
        '---filter---\n(to:(support@fixture-brand.test))\n---knowledge---\nWe ship worldwide.\n',
      );

      const config = brandConfig();
      const project = await projectFor(config); // baseline-only doc: drift

      const result = await runService(config, { project, brandRoot });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(AGENT_PATH), desiredAgentDoc(config, {
        filterQuery: '(to:(support@fixture-brand.test))',
        brandKnowledge: 'We ship worldwide.',
      }));
    });

    test('email: a brand with no config/replyify.md takes its filter and its facts from its company\'s', async () => {
      const companyRoot = writeTree({
        'config/replyify.md': '---filter---\n(to:(support@fixture-brand.test))\n---knowledge---\nCompany facts.\n',
      }, 'omega-replyify-company-');
      const config = brandConfig();
      const project = await projectFor(config); // baseline-only doc: drift

      const result = await runService(config, { project, companyRoot });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(AGENT_PATH), desiredAgentDoc(config, {
        filterQuery: '(to:(support@fixture-brand.test))',
        brandKnowledge: 'Company facts.',
      }));
    });

    // The brand's file names no filter, so a company's that slipped in would show there too
    test('email: a brand\'s own config/replyify.md is used, and nothing of the company\'s is added', async () => {
      const brandRoot = writeTree({ 'config/replyify.md': '---knowledge---\nBrand facts.\n' }, 'omega-replyify-brand-');
      const companyRoot = writeTree({
        'config/replyify.md': '---filter---\n(to:(company@parent.test))\n---knowledge---\nCompany facts.\n',
      }, 'omega-replyify-company-');
      const config = brandConfig();
      const project = await projectFor(config);

      const result = await runService(config, { project, brandRoot, companyRoot });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(AGENT_PATH), desiredAgentDoc(config, { brandKnowledge: 'Brand facts.' }));
    });

    test('email: an agentId pointing at no document errors instead of creating an orphan', async () => {
      const config = brandConfig();
      const project = await projectFor(config, { agent: null });

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'error');
      assert.strictEqual(await project.read(AGENT_PATH), null);
      assert.deepStrictEqual(project.writes(), []);
      // stopOnError: the user operation never runs after the agent error
      assert.deepStrictEqual(project.reads(), [AGENT_PATH]);
    });

    // ─── user ────────────────────────────────────────────────────────────────────
    test('email: a user on a lower plan is moved to the configured plan, the product\'s own fields kept', async () => {
      const config = brandConfig();
      const project = await projectFor(config, { user: { email: 'owner@fixture-brand.test', subscription: { ...subscription('plus', 'Plus'), trial: { days: 14 } } } });

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(USER_PATH), { email: 'owner@fixture-brand.test', subscription: { ...subscription(), trial: { days: 14 } } });
      assert.deepStrictEqual(project.writes(), [USER_PATH]);
      assert.deepStrictEqual(ended(result, 'user'), ['made']);
    });

    // The old plan's last day stays, and with its cancellation pending the given one would read as ending then
    test('email: an owner whose plan was cancelled with time left has the given one with nothing pending, and a second run writes nothing', async () => {
      const config = brandConfig();
      const cancellation = { pending: true, date: { timestampUNIX: 1893456000 } };
      const project = await projectFor(config, { user: { subscription: { ...subscription(), cancellation } } });

      const result = await runService(config, { project });
      await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(USER_PATH), { subscription: { ...subscription(), cancellation: { ...cancellation, pending: false } } });
      assert.deepStrictEqual(project.writes(), [USER_PATH]);
    });

    test('email: replyify.plan overrides the default tier', async () => {
      const config = brandConfig({ replyify: { plan: { id: 'pro', name: 'Pro' } } });
      const project = await projectFor(config);

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual((await project.read(USER_PATH)).subscription.product, { id: 'pro', name: 'Pro' });
    });

    test('email: an agent without an owner field errors the user operation', async () => {
      const config = brandConfig();
      const agent = desiredAgentDoc(config);
      delete agent.owner;
      const project = await projectFor(config, { agent });

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'error');
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(operationsOf(result.failed), ['user']); // the agent op itself passed
    });

    // ─── Dry run ─────────────────────────────────────────────────────────────────
    test('email: dry run on a fully drifted brand performs zero mutations, and each change is one "would" line and one planned entry', async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const config = brandConfig();
      const agent = { name: 'Old Name', owner: OWNER_UID, settings: {} };
      const project = await projectFor(config, { agent, user: null });

      const result = await runService(config, { project, options: { dryRun: true } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(await project.read(AGENT_PATH), agent);
      assert.strictEqual(await project.read(USER_PATH), null);
      assert.deepStrictEqual([ended(result, 'agent'), ended(result, 'user')], [['planned'], ['planned']]);
      assert.deepStrictEqual(unsaid(result, lines), []);
    });

    test('setup: interactive run lands the pasted agent id in omega.json5 and proceeds', async (t) => {
      const config = brandConfig({ replyify: { agentId: null } });
      const project = await projectFor(config);
      const brandRoot = rootWith('{ enabled: true }');
      const opened = [];
      t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
      const tty = openTtyPrompt();

      try {
        const run = runService(config, { project, brandRoot });
        await tty.answer('Set up now?', '\r'); // Yes
        await tty.answer('Replyify agent ID:', `${AGENT_ID}\r`);
        assert.strictEqual((await run).status, 'success');

        assert.deepStrictEqual(project.reads(), [AGENT_PATH, AGENT_PATH, USER_PATH], 'the landed id drove the run');
        assert.deepStrictEqual(opened, ['https://replyify.app']);
        const written = readConfigSource(brandRoot);
        assert.ok(written.includes(`agentId: "${AGENT_ID}"`));
        assert.ok(written.includes('// agentId lands here'));
      } finally {
        tty.close();
      }
    });

    // ─── 2b create-on-missing (operator SA mints the brand's own agent) ──────────
    test('email 2b: missing agentId + SA + template donor mints the brand-owned agent', async () => {
      const project = await projectWithDonor();
      const brandRoot = rootWith('{ enabled: true, templateAgentId: "tmplAgent1" }');

      const result = await runMint(project, brandRoot);

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual([...new Set(ended(result, 'setup'))], ['made']);
      const uid = await project.signIn(CONTACT, PASSWORD);
      assert.ok(uid, 'created with the pinned password');
      const { agentId } = JSON5.parse(readConfigSource(brandRoot)).inbound.email.providers.replyify;
      assert.match(agentId, /^[A-Za-z0-9]{14}$/, 'minted id matches the product convention, and written back');
      assert.deepStrictEqual(await project.read(`agents/${agentId}`), { ...desiredAgentDoc(mintConfig()), owner: uid, filter: DONOR.filter }, 'minted agent owned by the new user, the donor\'s shape kept, converged in the same run');
      assert.strictEqual((await project.read(`users/${uid}`)).subscription.product.id, 'max', 'product user doc written, on the configured plan');
    });

    test('email 2b: a dry run plans the agent and its account under `setup`, writes nothing, and the service steps aside', async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const project = await projectWithDonor();
      const brandRoot = rootWith('{ enabled: true, templateAgentId: "tmplAgent1" }');
      const source = readConfigSource(brandRoot);

      const result = await runMint(project, brandRoot, { dryRun: true });

      assert.strictEqual(result.status, 'skipped');
      assert.deepStrictEqual([...new Set(ended(result, 'setup'))], ['planned']);
      assert.deepStrictEqual(unsaid(result, lines), []);
      assert.deepStrictEqual(project.writes(), []);
      assert.strictEqual(readConfigSource(brandRoot), source);
    });

    test('email 2b: a refused agent fails the service under `setup`: none is saved, no step runs, and the run may go on', async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const project = await projectWithDonor();
      project.refuse = ({ write, path }) => write && path.startsWith('agents/') && DENIED;
      const brandRoot = rootWith('{ enabled: true, templateAgentId: "tmplAgent1" }');
      const source = readConfigSource(brandRoot);

      const result = await runMint(project, brandRoot);

      assertRefusedAlone(result, 'setup', /Missing or insufficient permissions/);
      assert.strictEqual(readConfigSource(brandRoot), source);
      assert.deepStrictEqual([...new Set(operationsOf(result.changes))], ['setup'], 'no step ran');
    });
  });
});
