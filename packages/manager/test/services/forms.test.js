/**
 * Forms service tests: both operations against real Firestore and Auth emulators,
 * each case in a project of its own. Holds the skips, the no-op on a converged
 * brand, the form's managed fields, the form-not-found error, the owner's plan
 * with the product's own fields kept, the minted form, what a refused write does,
 * and a dry run that writes nothing. The emulator cases fail without the firebase
 * CLI or a JVM; the prompts run over test streams, since they wait for a person.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, before, after, mkTmp, writeTree, ownEnv, needs, shownPieces, captureConsole } = require('@omega.js/devkit/test');
const jetpack = require('fs-jetpack');
const JSON5 = require('json5');

const { newAccount } = require('@omega.js/account');
const opener = require('@omega.js/devkit/open');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');
const { SERVICE_ORDER, OPERATIONS, DEFAULTS } = require('../../src/config.js');
const service = require('../../src/services/forms/index.js');
const { operationsOf, ended, assertRefusedAlone, unsaid } = require('../lib/changes.js');
const { makeBrandRoot, readConfigSource } = require('../lib/config-fixture.js');
const { startProjects, DENIED } = require('../lib/emulator-projects.js');
const { openTtyPrompt } = require('../lib/interactive.js');
const { reversedKeys } = require('../lib/reversed-keys.js');

const BRAND_NAME = 'Fixture Brand';
const FORM_ID = 'form_fixture1';
const OWNER_UID = 'uid_owner1';
const FORM_NAME = `Contact Form - ${BRAND_NAME}`;
const FORM_PATH = `forms/${FORM_ID}`;
const USER_PATH = `users/${OWNER_UID}`;
const CONTACT = 'support@fixture-brand.test';
const PASSWORD = 'fixture-password-123';
// A case whose run writes omega.json5 makes a root of its own
const BARE_ROOT = mkTmp('omega-slapform-bare-');

const CONVERGED_FORM = { name: FORM_NAME, owner: OWNER_UID, settings: { enabled: true } };

const TEMPLATE_FORM = {
  id: 'tmplForm1', // the products' docs mirror their doc id: the mint must re-point it
  name: 'Contact Form - Donor Brand',
  owner: 'uid_donor',
  settings: { enabled: false },
  fields: ['email', 'message'],
};

// ─── Fixtures ────────────────────────────────────────────────────────────────

function brandConfig({ slapform = {}, targets = { web: { type: 'web' }, backend: { type: 'backend' } } } = {}) {
  return {
    brand: { id: 'fixture-brand', name: BRAND_NAME, url: 'https://fixture-brand.test' },
    forms: {
      providers: {
        slapform: slapform === false
          ? false
          : { ...structuredClone(DEFAULTS.forms.providers.slapform), formId: FORM_ID, ...slapform },
      },
    },
    targets,
  };
}

function subscription(planId = 'grandmaster', planName = 'Grandmaster') {
  return {
    product: { id: planId, name: planName },
    status: 'active',
    cancellation: { pending: false },
    payment: { provider: 'internal', frequency: 'annually', unitAmount: 0, resourceId: null, orderId: null },
  };
}

/**
 * One run of the service, the operator credential naming the case's `project` (none: no credential)
 * or the `keyFile` given, as the `.env` line writes it.
 */
function runService(config, { project, keyFile = project?.keyFile, options = {}, vars = {}, brandRoot = BARE_ROOT, companyRoot = null } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot,
    companyRoot,
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.forms,
    options: {
      env: ownEnv({ SLAPFORM_SERVICE_ACCOUNT: keyFile, OMEGA_ACCOUNT_PASSWORD__SUPPORT_FIXTURE_BRAND_TEST: PASSWORD, ...vars }),
      ...options,
    },
    serviceData: {},
  });
}

/** A brand with no form yet, and a donor to shape one from. */
function createConfig() {
  const config = brandConfig({ slapform: { formId: null, templateFormId: 'tmplForm1' } });
  config.brand.contact = { email: CONTACT };
  return config;
}

/** A brand root whose config holds the slapform section as given, its comment where the id lands. */
function rootWith(slapform) {
  return makeBrandRoot(`{
  brand: { id: 'fixture-brand', name: 'Fixture Brand', url: 'https://fixture-brand.test' },
  forms: { providers: { slapform: ${slapform} } }, // formId lands here
}
`);
}

/** The form id a brand root's config holds. */
const formIdOf = (brandRoot) => JSON5.parse(readConfigSource(brandRoot)).forms.providers.slapform.formId;

describe('forms', () => {
  // ─── Registry / defaults pins ────────────────────────────────────────────────
  test('forms: registered after payment with the form + user operations', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('payment') + 1], 'forms');
    assert.deepStrictEqual(OPERATIONS.forms.map((o) => o.name), ['form', 'user']);
  });

  test('forms: defaults carry no formId and Slapform\'s top tier as the plan', () => {
    assert.strictEqual(DEFAULTS.forms.providers.slapform.enabled, true);
    assert.strictEqual(DEFAULTS.forms.providers.slapform.formId, null);
    assert.deepStrictEqual(DEFAULTS.forms.providers.slapform.plan, { id: 'grandmaster', name: 'Grandmaster' });
  });

  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('forms: slapform.enabled = false skips the service', async () => {
    const result = await runService(brandConfig({ slapform: { enabled: false } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /forms\.providers\.slapform\.enabled/);
  });

  test('forms: scalar slapform: false skips the service', async () => {
    const result = await runService(brandConfig({ slapform: false }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /forms\.providers\.slapform\.enabled/);
  });

  test('forms: skips without a web target (the form lives on the website)', async () => {
    const result = await runService(brandConfig({ targets: { backend: { type: 'backend' } } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no web target/);
  });

  test('forms: skips without slapform.formId', async () => {
    const result = await runService(brandConfig({ slapform: { formId: null } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /forms\.providers\.slapform\.formId/);
  });

  test('forms: with a Slapform API key and no service account in .env, the skip names SLAPFORM_SERVICE_ACCOUNT as what is missing', async () => {
    const result = await runService(brandConfig(), { vars: { SLAPFORM_API_KEY: 'a-key-nothing-reads' } });
    assert.strictEqual(result.status, 'skipped');
    assert.deepStrictEqual(result.missingEnv, ['SLAPFORM_SERVICE_ACCOUNT']);
  });

  // ─── The key file a relative path names ──────────────────────────────────────
  test('forms: a key file at no level is an error naming each place looked in', async () => {
    const brandRoot = mkTmp('omega-slapform-brand-');
    const companyRoot = mkTmp('omega-slapform-company-');
    const keyFile = path.join('.omega', 'secrets', 'slapform.json');

    await assert.rejects(runService(brandConfig(), { brandRoot, companyRoot, keyFile }), {
      message: `Service-account file not found: looked in ${path.join(brandRoot, keyFile)} and ${path.join(companyRoot, keyFile)}`,
    });
    await assert.rejects(runService(brandConfig(), { brandRoot, keyFile }), {
      message: `Service-account file not found: looked in ${path.join(brandRoot, keyFile)}`,
    });
  });

  test('forms: a key path that climbs out of the brand is refused, and the error names it, though a key file is there', async () => {
    const root = writeTree({
      'slapform.json': JSON.stringify({ project_id: 'demo-omega-outside', client_email: 'suite@demo-omega-outside.test', private_key: 'fixture-key' }),
      'brand/config/omega.json5': '{}',
    }, 'omega-slapform-outside-');

    await assert.rejects(runService(brandConfig(), { brandRoot: path.join(root, 'brand'), keyFile: '../slapform.json' }), (error) => {
      assert.ok(error.message.includes('../slapform.json'), error.message);
      return true;
    });
  });

  test('forms: a key file pasted whole where its path goes is an error that shows no part of it', async () => {
    const pasted = JSON.stringify({ project_id: 'demo-omega-pasted', client_email: 'suite@demo-omega-pasted.test', private_key: 'fixture-key' });

    await assert.rejects(runService(brandConfig(), { brandRoot: mkTmp('omega-slapform-brand-'), keyFile: pasted }), (error) => {
      assert.ok(error.message.includes(`a value of ${pasted.length} characters`), error.message);
      assert.deepStrictEqual(shownPieces(error.message, pasted), []);
      return true;
    });
  });

  test('setup: interactive Disable writes slapform.enabled: false, keeps the section\'s other keys, and skips the service', async () => {
    const config = brandConfig({ slapform: { formId: null } });
    const brandRoot = rootWith("{ enabled: true, plan: 'grandmaster' }");
    const tty = openTtyPrompt();

    try {
      const run = runService(config, { brandRoot });
      await tty.answer('Set up now?', `${DOWN_ARROW}${DOWN_ARROW}\r`); // Disable (stop prompting)
      const result = await run;

      assert.strictEqual(result.status, 'skipped');
      assert.ok(readConfigSource(brandRoot).includes("forms: { providers: { slapform: { enabled: false, plan: 'grandmaster' } } }, // formId lands here"));
    } finally {
      tty.close();
    }
  });

  describe('on the emulators', { skip: needs('firebase', 'java') }, () => {
    let google;
    before(async () => { google = await startProjects('forms'); });
    after(() => google?.stop());

    /** The case's project, converged but for the form or user given (null: no such document). */
    async function projectWith({ form = CONVERGED_FORM, user = { subscription: subscription() } } = {}) {
      const project = google.project();
      if (form) await project.seed(FORM_PATH, form);
      if (user) await project.seed(USER_PATH, user);
      return project;
    }

    /** The case's project, holding the donor form alone. */
    async function projectWithDonor() {
      const project = google.project();
      await project.seed('forms/tmplForm1', TEMPLATE_FORM);
      return project;
    }

    // The gate is by TYPE: a brand may name its web target anything
    test('forms: a web target named `site` runs the service, key spelling is not the gate', async () => {
      const result = await runService(brandConfig({ targets: { site: { type: 'web' }, api: { type: 'backend' } } }), { project: await projectWith() });

      assert.strictEqual(result.status, 'success');
    });

    // ─── Converged no-op ─────────────────────────────────────────────────────────
    test('forms: fully converged brand is a zero-mutation no-op across both operations', async () => {
      const project = await projectWith();

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(project.reads(), [FORM_PATH, FORM_PATH, USER_PATH]);
      assert.strictEqual(result.changes, undefined);
    });

    test('forms: a form and an owner that hold the wanted values in another key order are no drift', async () => {
      const project = await projectWith({ form: reversedKeys(CONVERGED_FORM), user: reversedKeys({ subscription: subscription() }) });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
    });

    // ─── What Slapform's database refuses ────────────────────────────────────────
    for (const [step, refused] of [['form', FORM_PATH], ['user', USER_PATH]]) {
      test(`${step}: its refused write fails the step with the reason and leaves the document, and the other step's is made`, async (t) => {
        captureConsole(t, ['log', 'warn', 'error']);
        const documents = { [FORM_PATH]: { ...CONVERGED_FORM, name: 'Old Name' }, [USER_PATH]: { subscription: subscription('mini', 'Mini') } };
        const project = await projectWith({ form: documents[FORM_PATH], user: documents[USER_PATH] });
        project.refuse = ({ write, path: asked }) => write && asked === refused && DENIED;

        const result = await runService(brandConfig(), { project });

        assertRefusedAlone(result, step, /Missing or insufficient permissions/);
        assert.deepStrictEqual(await project.read(refused), documents[refused]);
        assert.deepStrictEqual(project.writes(), [FORM_PATH, USER_PATH]);
        assert.deepStrictEqual(ended(result).toSorted(), ['failed', 'made']);
      });
    }

    // One line in the company's `.env` names one path for every brand of it
    test('forms: a relative key path is the company\'s file when the brand has none, and the brand\'s own when it has one', async () => {
      const brandRoot = mkTmp('omega-slapform-brand-');
      const companyRoot = mkTmp('omega-slapform-company-');
      const keyFile = path.join('.omega', 'secrets', 'slapform.json');
      const [ofCompany, ofBrand] = [await projectWith(), await projectWith()];
      const run = () => runService(brandConfig(), { brandRoot, companyRoot, keyFile });

      jetpack.write(path.join(companyRoot, keyFile), ofCompany.serviceAccount);
      assert.strictEqual((await run()).status, 'success');
      assert.deepStrictEqual(ofCompany.reads(), [FORM_PATH, FORM_PATH, USER_PATH]);

      jetpack.write(path.join(brandRoot, keyFile), ofBrand.serviceAccount);
      assert.strictEqual((await run()).status, 'success');
      assert.deepStrictEqual(ofBrand.reads(), [FORM_PATH, FORM_PATH, USER_PATH]);
      assert.strictEqual(ofCompany.reads().length, 3, 'the company\'s account is asked nothing more');
    });

    test('forms: extra Slapform-written subscription fields do not count as drift', async () => {
      const project = await projectWith({
        user: {
          subscription: {
            ...subscription(),
            trial: { active: false, days: 14 },
            cancelled: false,
          },
          email: 'owner@fixture-brand.test',
        },
      });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
    });

    // ─── form ────────────────────────────────────────────────────────────────────
    test('forms: a drifted form name is patched with a leaf-masked merge write', async () => {
      const project = await projectWith({ form: { name: 'Old Name', owner: OWNER_UID, settings: { enabled: true, theme: 'dark' }, fields: ['email'] } });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(FORM_PATH), { name: FORM_NAME, owner: OWNER_UID, settings: { enabled: true, theme: 'dark' }, fields: ['email'] });
      assert.deepStrictEqual(project.writes(), [FORM_PATH]);
      assert.deepStrictEqual(ended(result), ['made']);
    });

    test('forms: a disabled form is re-enabled', async () => {
      const project = await projectWith({ form: { ...CONVERGED_FORM, settings: { enabled: false } } });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(FORM_PATH), CONVERGED_FORM);
      assert.deepStrictEqual(project.writes(), [FORM_PATH]);
    });

    test('forms: a formId pointing at no document errors instead of creating an orphan', async () => {
      const project = await projectWith({ form: null });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'error');
      assert.strictEqual(await project.read(FORM_PATH), null);
      assert.deepStrictEqual(project.writes(), []);
      // stopOnError: the user operation never runs after the form error
      assert.deepStrictEqual(project.reads(), [FORM_PATH]);
    });

    // ─── user ────────────────────────────────────────────────────────────────────
    test('forms: a missing user document is created with the full subscription', async () => {
      const project = await projectWith({ user: null });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(USER_PATH), { subscription: subscription() });
      assert.deepStrictEqual(project.writes(), [USER_PATH]);
      assert.deepStrictEqual(ended(result, 'user'), ['made']);
    });

    test('forms: a user on a lower plan is moved to the configured plan, the product\'s own fields kept', async () => {
      const project = await projectWith({ user: { email: 'owner@fixture-brand.test', subscription: { ...subscription('mini', 'Mini'), trial: { days: 14 } } } });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(USER_PATH), { email: 'owner@fixture-brand.test', subscription: { ...subscription(), trial: { days: 14 } } });
      assert.deepStrictEqual(project.writes(), [USER_PATH]);
    });

    // The old plan's last day stays, and with its cancellation pending the given one would read as ending then
    test('forms: an owner whose plan was cancelled with time left has the given one with nothing pending, and a second run writes nothing', async () => {
      const cancellation = { pending: true, date: { timestampUNIX: 1893456000 } };
      const project = await projectWith({ user: { subscription: { ...subscription(), cancellation } } });

      const result = await runService(brandConfig(), { project });
      await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(await project.read(USER_PATH), { subscription: { ...subscription(), cancellation: { ...cancellation, pending: false } } });
      assert.deepStrictEqual(project.writes(), [USER_PATH]);
    });

    test('forms: slapform.plan overrides the default tier', async () => {
      const project = await projectWith();

      const result = await runService(brandConfig({ slapform: { plan: { id: 'sumo', name: 'Sumo' } } }), { project });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual((await project.read(USER_PATH)).subscription.product, { id: 'sumo', name: 'Sumo' });
    });

    test('forms: a form without an owner field errors the user operation', async () => {
      const project = await projectWith({ form: { name: FORM_NAME, settings: { enabled: true } } });

      const result = await runService(brandConfig(), { project });

      assert.strictEqual(result.status, 'error');
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(operationsOf(result.failed), ['user']); // the form op itself passed
    });

    // ─── Dry run ─────────────────────────────────────────────────────────────────
    test('forms: dry run on a fully drifted brand performs zero mutations, and each change is one "would" line and one planned entry', async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const form = { name: 'Old Name', owner: OWNER_UID, settings: { enabled: false } };
      const project = await projectWith({ form, user: null });

      const result = await runService(brandConfig(), { project, options: { dryRun: true } });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(project.writes(), []);
      assert.deepStrictEqual(await project.read(FORM_PATH), form);
      assert.strictEqual(await project.read(USER_PATH), null);
      assert.deepStrictEqual([ended(result, 'form'), ended(result, 'user')], [['planned'], ['planned']]);
      assert.deepStrictEqual(unsaid(result, lines), []);
    });

    // ─── 2b create-on-missing (operator SA mints the brand's own form) ───────────
    test('forms 2b: missing formId + SA + template donor mints the brand-owned form end to end', async () => {
      const project = await projectWithDonor();
      const brandRoot = rootWith('{ enabled: true, templateFormId: "tmplForm1" }');

      const result = await runService(createConfig(), { project, brandRoot });

      assert.strictEqual(result.status, 'success');

      // The product user: created with the pinned password, doc = the
      // canonical account shape with REAL generated credentials
      const uid = await project.signIn(CONTACT, PASSWORD);
      assert.ok(uid, 'the account signs in with the pinned password');
      const user = await project.read(`users/${uid}`);
      assert.strictEqual(user.owner, uid);
      assert.strictEqual(user.auth.uid, uid);
      assert.strictEqual(user.auth.email, CONTACT);
      assert.match(user.api.privateKey, /^[A-Za-z0-9]{43}$/, 'real api key generated');
      assert.strictEqual(user.subscription.product.id, 'grandmaster', 'and on the configured plan');

      // The form: shape-templated from the donor, owned by the new user, its embedded
      // id re-pointed at itself, its name and switch converged in the same run
      const formId = formIdOf(brandRoot);
      assert.match(formId, /^[A-Za-z0-9]{14}$/, 'minted id matches the product convention');
      assert.deepStrictEqual([...new Set(ended(result, 'setup'))], ['made']);
      assert.deepStrictEqual(await project.read(`forms/${formId}`), { id: formId, name: FORM_NAME, owner: uid, settings: { enabled: true }, fields: ['email', 'message'] });
      assert.deepStrictEqual(await project.read('forms/tmplForm1'), TEMPLATE_FORM, 'the donor is left alone');

      // Writeback: the minted id landed in omega.json5, comments intact
      const written = readConfigSource(brandRoot);
      assert.ok(written.includes(`formId: "${formId}"`), 'minted id written back');
      assert.ok(written.includes('// formId lands here'));
    });

    test('forms 2b: dry run plans the mint: zero writes, no user creation, no writeback', async (t) => {
      const lines = captureConsole(t, ['log', 'warn', 'error']);
      const project = await projectWithDonor();
      const brandRoot = rootWith('{ enabled: true, templateFormId: "tmplForm1" }');

      const result = await runService(createConfig(), { project, brandRoot, options: { dryRun: true } });

      assert.strictEqual(result.status, 'skipped');
      assert.deepStrictEqual([...new Set(ended(result, 'setup'))], ['planned']);
      assert.deepStrictEqual(unsaid(result, lines), []);
      assert.deepStrictEqual(project.writes(), []);
      assert.strictEqual(await project.signIn(CONTACT, PASSWORD), null);
      assert.ok(!readConfigSource(brandRoot).includes('formId:'), 'no writeback on dry run');
    });

    // What Slapform may refuse on the way to the form, and the form documents it was asked to write by then
    for (const [what, refuses, asked] of [
      ['the account that would own it', ({ call }) => call === 'accounts', 0],
      ['that account\'s document', ({ write, path: docPath }) => write && docPath.startsWith('users/'), 0],
      ['the form itself', ({ write, path: docPath }) => write && docPath.startsWith('forms/'), 1],
    ]) {
      test(`forms 2b: ${what} refused fails the service under \`setup\`: no form is saved, no step runs, and the run may go on`, async (t) => {
        captureConsole(t, ['log', 'warn', 'error']);
        const project = await projectWithDonor();
        project.refuse = (call) => refuses(call) && DENIED;
        const brandRoot = rootWith('{ enabled: true, templateFormId: "tmplForm1" }');
        const source = readConfigSource(brandRoot);

        const result = await runService(createConfig(), { project, brandRoot });

        assertRefusedAlone(result, 'setup', /Missing or insufficient permissions/);
        assert.strictEqual(project.writes().filter((docPath) => docPath.startsWith('forms/')).length, asked);
        assert.strictEqual(readConfigSource(brandRoot), source);
        assert.deepStrictEqual([...new Set(operationsOf(result.changes))], ['setup'], 'no step ran');
      });
    }

    test('forms 2b: an account whose document was refused gets it on the next run, and then owns the form', async (t) => {
      captureConsole(t, ['log', 'warn', 'error']);
      const project = await projectWithDonor();
      const brandRoot = rootWith('{ enabled: true, templateFormId: "tmplForm1" }');
      project.refuse = ({ write, path: docPath }) => write && docPath.startsWith('users/') && DENIED;
      assertRefusedAlone(await runService(createConfig(), { project, brandRoot }), 'setup', /Missing or insufficient permissions/);
      const uid = await project.signIn(CONTACT, PASSWORD);
      assert.ok(uid, 'the account alone was made');

      project.refuse = () => null;
      const result = await runService(createConfig(), { project, brandRoot });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(await project.signIn(CONTACT, PASSWORD), uid);
      assert.strictEqual(project.writes().filter((call) => call === 'accounts').length, 1, 'no second account is asked for');
      const user = await project.read(`users/${uid}`);
      assert.strictEqual(user.auth.email, CONTACT);
      assert.match(user.api.privateKey, /^[A-Za-z0-9]{43}$/, 'a whole account document, with its own api key');
      assert.strictEqual((await project.read(`forms/${formIdOf(brandRoot)}`)).owner, uid);
    });

    /** What the product's record says of the brand's account: who agreed to the terms, and whether it is finished. */
    const standing = ({ consent, flags }) => [consent.legal.status, consent.legal.grantedAt.source, consent.marketing.status, flags.signupProcessed];
    const SERVICE = ['granted', 'service', 'revoked', true];

    test('forms 2b: the brand\'s account on the product is a service: agreed and finished, on no mailing list', async () => {
      const project = await projectWithDonor();

      const result = await runService(createConfig(), { project, brandRoot: rootWith('{ enabled: true, templateFormId: "tmplForm1" }') });

      assert.strictEqual(result.status, 'success');
      const user = await project.read(`users/${await project.signIn(CONTACT, PASSWORD)}`);
      assert.deepStrictEqual(standing(user), SERVICE);
    });

    test('forms 2b: so it is when the product\'s own function wrote a person\'s record for it first, whose api key stays', async () => {
      const project = await projectWithDonor();
      let landed = false;
      project.refuse = async ({ path: docPath }) => {
        if (landed || !docPath.startsWith('users/')) return null;
        landed = true;
        const person = newAccount({ uid: docPath.split('/')[1], email: CONTACT, kind: 'person' }, { generators: { uuid: () => 'c1', randomId: () => 'r1', apiKey: () => 'the-first-key' } });
        await project.seed(docPath, JSON.parse(JSON.stringify(person)));
        return null;
      };

      const result = await runService(createConfig(), { project, brandRoot: rootWith('{ enabled: true, templateFormId: "tmplForm1" }') });

      assert.strictEqual(landed, true, 'the function came first');
      assert.strictEqual(result.status, 'success');
      const user = await project.read(`users/${await project.signIn(CONTACT, PASSWORD)}`);
      assert.deepStrictEqual(standing(user), SERVICE);
      assert.strictEqual(user.api.privateKey, 'the-first-key');
      assert.strictEqual(user.subscription.product.id, 'grandmaster', 'and it is on the configured plan');
    });

    test('forms 2b: an existing product user is reused: no account created, its document and password kept', async () => {
      const project = await projectWithDonor();
      await project.addUser({ uid: 'uid_existing9', email: CONTACT, password: 'its-own-password' });
      await project.seed('users/uid_existing9', { email: CONTACT, subscription: subscription() });
      const brandRoot = rootWith('{ enabled: true }');

      const result = await runService(createConfig(), { project, brandRoot });

      assert.strictEqual(result.status, 'success');
      assert.deepStrictEqual(ended(result, 'setup'), ['made'], 'the form alone');
      const formPath = `forms/${formIdOf(brandRoot)}`;
      assert.strictEqual((await project.read(formPath)).owner, 'uid_existing9');
      assert.deepStrictEqual([...new Set(project.writes())], [formPath], 'only the form doc written');
      assert.strictEqual(await project.signIn(CONTACT, 'its-own-password'), 'uid_existing9');
    });

    test('forms 2b: an account that is there and turned off, with no document yet, gets one that says so', async () => {
      const project = await projectWithDonor();
      await project.addUser({ uid: 'uid_off', email: CONTACT, password: 'its-own-password', disabled: true });

      const result = await runService(createConfig(), { project, brandRoot: rootWith('{ enabled: true, templateFormId: "tmplForm1" }') });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual((await project.read('users/uid_off')).auth.disabled, true);
    });

    test('forms 2b: the account of a brand with no address is made with the password its seed has always given it', async () => {
      const project = await projectWithDonor();
      const config = createConfig();
      delete config.brand.url;

      const result = await runService(config, {
        project,
        brandRoot: rootWith('{ enabled: true, templateFormId: "tmplForm1" }'),
        vars: { OMEGA_ACCOUNT_PASSWORD__SUPPORT_FIXTURE_BRAND_TEST: undefined, ACCOUNT_PASSWORD_SEED: 'fixture-seed' },
      });

      assert.strictEqual(result.status, 'success');
      // A literal: worked out from the code under test, it would follow a change that locks a brand out
      assert.ok(await project.signIn(CONTACT, 'A1!1OHZ1y65Ia7G32-nMITC'), 'it signs in with that password');
    });

    test('forms 2b: a missing template doc fails loud instead of minting garbage', async () => {
      const project = google.project(); // no template

      await assert.rejects(runService(createConfig(), { project }), { message: /template doc forms\/tmplForm1 not found/ });
      assert.deepStrictEqual(project.writes(), []);
    });

    test('forms 2b: no brand contact email means no mint attempt, normal missing-id skip', async () => {
      const config = brandConfig({ slapform: { formId: null, templateFormId: 'tmplForm1' } });
      // no config.brand.contact
      const project = await projectWithDonor();

      const result = await runService(config, { project });

      assert.strictEqual(result.status, 'skipped');
      assert.match(result.reason, /forms\.providers\.slapform\.formId/);
      assert.deepStrictEqual(project.writes(), []);
    });

    test('setup: interactive run lands the pasted form id in omega.json5 and proceeds', async (t) => {
      const config = brandConfig({ slapform: { formId: null } });
      const project = await projectWith();
      const brandRoot = rootWith('{ enabled: true }');
      const opened = [];
      t.mock.method(opener, 'openExternal', async (url) => { opened.push(url); return true; });
      const tty = openTtyPrompt();

      try {
        const run = runService(config, { project, brandRoot });
        await tty.answer('Set up now?', '\r'); // Yes
        await tty.answer('Slapform form ID:', `${FORM_ID}\r`);
        assert.strictEqual((await run).status, 'success');

        assert.deepStrictEqual(project.reads(), [FORM_PATH, FORM_PATH, USER_PATH], 'the landed id drove the run');
        assert.deepStrictEqual(opened, ['https://slapform.com']);
        const written = readConfigSource(brandRoot);
        assert.ok(written.includes(`formId: "${FORM_ID}"`));
        assert.ok(written.includes('// formId lands here'));
      } finally {
        tty.close();
      }
    });
  });
});
