/**
 * Config keys pinned END-TO-END by their exact dotted paths, so a renamed key
 * breaks here loudly instead of silently emptying a runtime read.
 *
 * - slapform: config → toSiteGlobal → the OMEGA_BUILD_JSON snapshot. The page's
 *   own read of it is proven by pages/marketing/contact-form.test.js.
 * - chatsy: the widget's agent id + settings ride ONE home, the same path the
 *   manager writes back (packages/manager/test/services/chat.test.js pins that side).
 */
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { toSiteGlobal } = require('../../dist/vendor/config/index.js');

const { buildWith: sharedBuildWith, readBuildJson, readPageConfig, miniData } = require('../lib/build.js');
const { WEB, CLIENT_ENTRY } = require('../lib/web-target.js');

const buildWith = (siteData, overrides) => sharedBuildWith(siteData, overrides, 'config-rekey-test');

// The exact string the runtime reads, pinned on purpose: a key renamed without
// its reader fails here.
const CHATSY_READ_PATH = 'this.config.inbound?.chat?.providers?.chatsy';

const FORM_ID = 'FIXTUREformId1';
const AGENT_ID = 'agent_fixture23';
// The provisioning-only sentinel: a donor id that must never ship to a page.
const TEMPLATE_ID = 'TEMPLATEdonorId23';

describe('config-rekey', () => {
  // ─── forms.providers.slapform.formId → the contact page ─────────────────
  test('a configured slapform formId survives toSiteGlobal under its exact path', () => {
    const site = toSiteGlobal({
      brand: { id: 'acme', name: 'Acme' },
      forms: { providers: { slapform: { formId: FORM_ID } } },
    });

    assert.strictEqual(site.forms.providers.slapform.formId, FORM_ID);
  });

  test('the configured formId reaches the page as omega.config.forms.providers.slapform.formId', async () => {
    const pages = await buildWith({
      ...miniData,
      forms: {
        providers: {
          slapform: {
            formId: FORM_ID,
            templateFormId: TEMPLATE_ID,
            updateFormInfo: true,
            plan: { id: 'pro', name: 'Pro' },
          },
        },
      },
    });
    const html = pages.get('/blog');

    const configuration = readPageConfig(pages, html);
    assert.ok(configuration, 'the OMEGA_BUILD_JSON snapshot is written');
    assert.strictEqual(configuration.forms.providers.slapform.formId, FORM_ID, 'the blob carries the form id at the path the contact page reads');

    // Curated: only the leaf the runtime reads goes public.
    assert.deepStrictEqual(Object.keys(configuration.forms.providers.slapform), ['formId'], 'the provisioning-only slapform fields stay out of the public blob');
    assert.ok(!html.includes(TEMPLATE_ID), 'the donor template form id never reaches the page');
  });

  // ─── One chatsy home, manager writeback ≡ client read ───────────────────
  test('the client reads the chat widget from inbound.chat.providers.chatsy', () => {
    const client = fs.readFileSync(
      CLIENT_ENTRY,
      'utf8',
    );

    assert.ok(client.includes(CHATSY_READ_PATH), `client reads ${CHATSY_READ_PATH}`);
    assert.ok(client.includes('this.config.inbound.chat.providers.chatsy'), 'the initializer reads agentId + settings from the same home');
    assert.ok(!/chatsy:\s*\{\s*\n\s*enabled: false,\s*\n\s*config:/.test(client), 'the separate client-side chatsy blob is gone: one home');
  });

  test('the chat widget\'s agentId + settings reach the page under the one chatsy home', async () => {
    const settings = { button: { position: 'bottom-left' } };
    const pages = await buildWith({
      ...miniData,
      inbound: {
        chat: {
          providers: {
            chatsy: {
              enabled: true,
              agentId: AGENT_ID,
              settings,
              templateAgentId: TEMPLATE_ID,
              updateAgentInfo: true,
              plan: { id: 'pro', name: 'Pro' },
              sponsorshipsUrl: 'https://example.com/SPONSORSHIPSdonor23',
            },
          },
        },
      },
    });
    const html = pages.get('/blog');

    const configuration = readPageConfig(pages, html);
    assert.ok(configuration, 'the OMEGA_BUILD_JSON snapshot is written');
    const chatsy = configuration.inbound.chat.providers.chatsy;
    assert.strictEqual(chatsy.enabled, true);
    assert.strictEqual(chatsy.agentId, AGENT_ID);
    assert.deepStrictEqual(chatsy.settings, settings);

    // Curated: only what the widget reads goes public.
    assert.deepStrictEqual(Object.keys(chatsy).sort(), ['agentId', 'enabled', 'settings'], 'the provisioning-only chatsy fields stay out of the public blob');
    assert.ok(!html.includes(TEMPLATE_ID), 'the donor template agent id never reaches the page');
    assert.ok(!html.includes('SPONSORSHIPSdonor23'), 'the sponsorships url never reaches the page');
  });

  // ─── The browser subset is the gate, on the page like everywhere else ──────
  test('the page bakes the ONE wrapper, and no credential section reaches it', async () => {
    const pages = await buildWith({
      ...miniData,
      // The public halves the browser really reads…
      cloud: { provider: 'firebase', config: { apiKey: 'AIza-rekey', projectId: 'demo-rekey' }, billingAccount: '01ABCD-234567-89EFGH', organizationId: '123456789' },
      captcha: { providers: { recaptcha: { siteKey: 'site-key-rekey' } } },
      // …and the sections that provision the brand, which never do
      repo: { provider: 'github', owner: 'Rekey-Org' },
      certificates: { providers: { apple: { teamId: 'TEAMREKEY' } } },
      account: { enabled: true, admins: [{ email: 'root@rekey.example.com' }] },
      edge: { providers: { cloudflare: { zone: 'rekey.example.com' } } },
    });
    const html = pages.get('/blog');
    const buildJson = readBuildJson(pages);

    // One wrapper, desktop's names, on every OMEGA browser surface
    assert.deepStrictEqual(Object.keys(buildJson).sort(), ['builtAt', 'config', 'license', 'mode', 'package']);

    const config = buildJson.config;
    assert.strictEqual(config.runtime, 'web');
    assert.strictEqual(config.cloud.config.apiKey, 'AIza-rekey', 'the Firebase WEB config is public by design');
    assert.strictEqual(config.captcha.providers.recaptcha.siteKey, 'site-key-rekey');

    // Absent from the bake, and absent from the PAGE: a value that never enters
    // the blob cannot leak through some other line of the chrome either.
    for (const section of ['repo', 'certificates', 'account', 'edge']) {
      assert.strictEqual(config[section], undefined, `${section} must never reach a browser`);
    }
    assert.strictEqual(config.cloud.billingAccount, undefined, 'nor the GCP account facts beside the web config');
    assert.ok(!html.includes('01ABCD-234567-89EFGH'), 'the billing account is nowhere on the page');
    assert.ok(!html.includes('TEAMREKEY'), 'nor the signing team id');
    assert.ok(!html.includes('root@rekey.example.com'), 'nor the account admins');
  });
});
