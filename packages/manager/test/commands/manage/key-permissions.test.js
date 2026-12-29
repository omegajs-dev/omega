/**
 * What a key may not do, as `omega manage` says it: each client's refusal is the one line that
 * names the key, the permission and the way to add it, a refusal the list does not know says
 * so, and any other answer keeps the service's own words. One run names all that is missing,
 * since a refused read holds back neither the next step nor the next service.
 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { describe, test, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');
const { replaceEnv } = require('@omega.js/devkit/test/replace-env');
const jetpack = require('fs-jetpack');

// The machine registry is per-machine state: this file's runs write into a temp home
require('../../lib/machine-floor.js');

const { SERVICE_ORDER, OPERATIONS } = require('../../../src/config.js');
const { runManage } = require('../../../src/manage.js');
const { CloudflareAPI } = require('../../../src/services/edge/lib/cloudflare-api.js');
const { SendGridAPI } = require('../../../src/services/campaigns/lib/sendgrid-api.js');
const { BeehiivAPI } = require('../../../src/services/newsletter/lib/beehiiv-api.js');
const { SentryAPI } = require('../../../src/services/monitoring/lib/sentry-api.js');
const { MetaMarketingAPI } = require('../../../src/services/analytics/lib/meta-api.js');
const { operationsOf, ended } = require('../../lib/changes.js');
const { CREDENTIAL_NAMES } = require('../../lib/credential-names.js');
const {
  DOMAIN, ZONE, ACCOUNT_ID, ROUTING, tmpRoot, brandConfig, fakeApi, mailRouting, cloudflareFetch, stageZoneRun,
  convergedResponses, rumResponses, forbidden, missingRuleset, unconfirmedInbox, missingPermissionsSaid, missingPermissionsOf,
} = require('../../lib/edge-fixture.js');
const { installedMachine } = require('../../lib/fake-claude.js');

// A fixture brand must never reach a real account through a shell-exported key
applyEnv(CREDENTIAL_NAMES);

// The workspace service reaches for `claude`: a fake one here that already has the plugin
replaceEnv(installedMachine().claudeOnPath());

/** The clients call the global fetch, which has no seam: it gives <body> under <status> to every call of the case. */
function answerAll(t, status, body) {
  t.mock.method(globalThis, 'fetch', async () => Response.json(body, { status }));
}

/** What a call that must fail throws. */
const failure = (asked) => asked.then(() => assert.fail('the service refused, and the call went through'), (error) => error);

/** The permission a refusal's line names, null where it says the list has none for the call; any other message as it is. */
function namedBy({ message }) {
  const [, name] = /is missing the permission "([^"]+)"/.exec(message) || [];
  return name ?? (message.includes('omega\'s permission list has nothing for that call yet') ? null : message);
}

// ─── The clients ─────────────────────────────────────────────────────────────

const CLIENTS = {
  CLOUDFLARE_TOKEN: { service: 'Cloudflare', Client: CloudflareAPI, ask: (api) => api.makeRequest('/zones/zone-1/dns_records') },
  SENDGRID_API_KEY: { service: 'SendGrid', Client: SendGridAPI, ask: (api) => api.getLists() },
  BEEHIIV_API_KEY: { service: 'Beehiiv', Client: BeehiivAPI, ask: (api) => api.listPublications() },
  SENTRY_AUTH_TOKEN: { service: 'Sentry', Client: SentryAPI, ask: (api) => api.getOrganizations() },
  META_ACCESS_TOKEN: { service: 'Meta', Client: MetaMarketingAPI, ask: (api) => api.listAdAccounts() },
};

/** An env that holds a made-up <key>, and the client that reads it there. */
const envWith = (key) => ({ [key]: 'made-up' });
const clientOf = (key, env = envWith(key)) => new CLIENTS[key].Client({ env });

/** Cloudflare's body for a refusal of <errors>. */
const cloudflareSays = (...errors) => ({ success: false, errors, messages: [], result: null });

// How each service refuses a key a permission is missing on, its words in <said>
const REFUSED = {
  SENDGRID_API_KEY: { status: 403, said: 'access forbidden', body: { errors: [{ field: null, message: 'access forbidden' }] } },
  BEEHIIV_API_KEY: { status: 403, said: 'Not allowed', body: { status: 403, statusText: 'Forbidden', errors: [{ message: 'Not allowed', code: 'TOKEN_FORBIDDEN' }] } },
  SENTRY_AUTH_TOKEN: { status: 403, said: 'You do not have permission to perform this action.', body: { detail: 'You do not have permission to perform this action.' } },
  META_ACCESS_TOKEN: { status: 403, said: '(#10) Not enough permission', body: { error: { message: '(#10) Not enough permission', type: 'OAuthException', code: 10 } } },
};

const SENDER = { nickname: 'Fixture', fromEmail: `hello@${DOMAIN}`, fromName: 'Fixture', replyToEmail: `hello@${DOMAIN}`, replyToName: 'Fixture', address: { street: '1 Fixture St' } };

// Every call a client makes, by the permission it takes: null for one the list does not know
const CALLS = {
  SENDGRID_API_KEY: [
    ['Marketing', {
      getLists: [], getListByName: ['Fixture'], getList: ['lst_1'], createList: ['Fixture'],
      getCustomFields: [], createCustomField: ['plan', 'Text'], deleteCustomField: ['f1'],
      getSegments: [], getSegment: ['seg1'], createSegment: ['Paid', 'SELECT 1'], updateSegment: ['seg1', 'Paid', 'SELECT 1'], deleteSegment: ['seg1'],
    }],
    ['Unsubscribe Groups', { getUnsubscribeGroups: [], createUnsubscribeGroup: ['News', 'The news'] }],
    ['Sender Authentication', {
      getAuthenticatedDomains: [], authenticateDomain: [DOMAIN], validateDomain: [1], getBrandedLinks: [], createBrandedLink: [DOMAIN], validateBrandedLink: [1],
    }],
    ['Event Notification', { getEventWebhookSettings: [], updateEventWebhookSettings: [{ enabled: true }] }],
    [null, { getVerifiedSenders: [], createVerifiedSender: [SENDER], deleteVerifiedSender: [1] }],
  ],
  BEEHIIV_API_KEY: [
    ['publications:read', { getPublication: ['pub_1'], listPublications: [] }],
    ['custom_fields:read', { getCustomFields: ['pub_1'] }],
    ['custom_fields:write', { createCustomField: ['pub_1', 'plan', 'Plan', 'string'], deleteCustomField: ['pub_1', 'f1'] }],
    ['segments:read', { getSegments: ['pub_1'] }],
    ['webhooks:read', { listWebhooks: ['pub_1'] }],
    ['webhooks:write', { createWebhook: ['pub_1', { url: `https://${DOMAIN}` }], updateWebhook: ['pub_1', 'wh_1', { url: `https://${DOMAIN}` }] }],
    ['identify:read', { getScopes: [] }],
  ],
  SENTRY_AUTH_TOKEN: [
    ['org:read', { getOrganizations: [], getTeams: ['fixture-org', ['fixture-brand']], getProjects: ['fixture-org', ['fixture-web']] }],
    ['team:write', { createTeam: ['fixture-org', { slug: 'fixture-brand', name: 'Fixture' }], updateTeam: ['fixture-org', 'fixture-brand', { name: 'Fixture' }] }],
    ['project:write', {
      createProject: ['fixture-org', 'fixture-brand', { name: 'Web', slug: 'fixture-web', platform: 'javascript' }],
      updateProject: ['fixture-org', 'fixture-web', { name: 'Web' }],
    }],
    ['project:read', { getProjectKeys: ['fixture-org', 'fixture-web'] }],
  ],
  META_ACCESS_TOKEN: [
    ['ads_management', { listAdAccounts: [], listPixels: ['1234'], createPixel: ['1234', 'Fixture'] }],
  ],
};

// What each service answers a key it does not take, a call its own rules stop, and a fault of its own
const OTHER_ANSWERS = [
  ['CLOUDFLARE_TOKEN', 'a 403 with a code of its own', 403, cloudflareSays({ code: 1015, message: 'Not allowed to edit setting for brotli' }), 'Cloudflare API Error: [{"code":1015,"message":"Not allowed to edit setting for brotli"}]'],
  ['CLOUDFLARE_TOKEN', 'a token it does not take', 403, cloudflareSays({ code: 9109, message: 'Invalid access token' }), 'Cloudflare API Error: [{"code":9109,"message":"Invalid access token"}]'],
  ['CLOUDFLARE_TOKEN', 'a 500', 500, cloudflareSays({ code: 10001, message: 'Internal server error' }), 'Cloudflare API Error: [{"code":10001,"message":"Internal server error"}]'],
  ['CLOUDFLARE_TOKEN', 'a 401', 401, cloudflareSays({ code: 10001, message: 'Unable to authenticate request' }), 'Cloudflare API Error: [{"code":10001,"message":"Unable to authenticate request"}]'],
  ['SENDGRID_API_KEY', 'a 401', 401, { errors: [{ field: null, message: 'authorization required' }] }, 'SendGrid API error (401): authorization required'],
  ['BEEHIIV_API_KEY', 'a 401', 401, { status: 401, statusText: 'Unauthorized', errors: [{ message: 'Invalid API key', code: 'UNAUTHORIZED' }] }, 'Beehiiv API error (401): Invalid API key'],
  ['BEEHIIV_API_KEY', 'a 403 about the plan', 403, { status: 403, statusText: 'Forbidden', errors: [{ message: 'Upgrade your plan', code: 'PLAN_LIMIT' }] }, 'Beehiiv API error (403): Upgrade your plan'],
  ['SENTRY_AUTH_TOKEN', 'a 401', 401, { detail: 'Invalid token' }, 'Sentry API error (401): Invalid token'],
  ['META_ACCESS_TOKEN', 'a 401', 401, { error: { message: 'Error validating access token', type: 'OAuthException', code: 190 } }, 'Meta API error (401): Error validating access token'],
];

// ─── A zone with everything still to make ────────────────────────────────────

/** The brand's config with work for every step: mail to forward, a configuration rule and a worker. */
function fullConfig() {
  const config = brandConfig();
  config.domain.email.providers = { cloudflare: {} };
  config.domain.email.forwarding = [{ from: 'support', to: 'help@corp.test' }];
  const { cloudflare } = config.edge.providers;
  cloudflare.rules.configuration = [{ name: 'Fixture: Strict TLS', expression: 'true', settings: { ssl: 'strict' }, enabled: true }];
  cloudflare.workers = [{ name: 'api-proxy', script: 'omega-api-proxy.js', route: 'api.{ domain }/x*', env: {} }];
  return config;
}

/** An account with no zone for the brand: each write is taken, but for mail to an inbox that has to confirm first. */
function emptyAccount(config) {
  const settings = Object.keys(config.edge.providers.cloudflare.settings);
  const phases = Object.keys(convergedResponses(config)).filter((read) => read.endsWith('/entrypoint'));

  return {
    'GET /accounts': [{ id: ACCOUNT_ID }],
    'GET /zones': [],
    [`GET /zones?name=${DOMAIN}`]: [],
    'POST /zones': ZONE,
    'GET /zones/zone-1': { ...ZONE, account: { id: ACCOUNT_ID } },
    'GET /zones/zone-1/dns_records': [],
    'POST /zones/zone-1/dns_records': {},
    ...mailRouting(),
    [`GET ${ROUTING}/rules`]: [],
    [`GET ${ROUTING}/rules/catch_all`]: { enabled: false },
    [`POST ${ROUTING}/rules`]: unconfirmedInbox,
    [`POST /accounts/${ACCOUNT_ID}/email/routing/addresses`]: {},
    'GET /zones/zone-1/settings': settings.map((id) => ({ id, value: 'not set', editable: true })),
    ...Object.fromEntries(settings.map((id) => [`PATCH /zones/zone-1/settings/${id}`, {}])),
    ...Object.fromEntries(phases.map((read) => [read, missingRuleset])),
    'POST /zones/zone-1/rulesets': {},
    'GET /zones/zone-1/managed_headers': { managed_request_headers: [], managed_response_headers: [] },
    'PATCH /zones/zone-1/managed_headers': {},
    'GET /zones/zone-1/speed_api/pages': [],
    [`POST /zones/zone-1/speed_api/schedule/${encodeURIComponent(`https://${DOMAIN}`)}`]: {},
    ...rumResponses({ sites: [] }),
    [`GET /accounts/${ACCOUNT_ID}/workers/scripts`]: [],
    [`PUT /accounts/${ACCOUNT_ID}/workers/scripts/api-proxy`]: {},
    'GET /zones/zone-1/workers/routes': [],
    'POST /zones/zone-1/workers/routes': {},
  };
}

/** A call as the table below spells it: what it is under its zone or account, one name for every setting, and a ruleset's phase. */
function spelled({ method, endpoint, body }) {
  const address = endpoint
    .replace(/^\/(?:zones\/zone-1|accounts\/acct-1)(?=\/)/, '')
    .replace(/^(\/settings|\/speed_api\/schedule)\/.*/, '$1/*');
  return [method, address, body?.phase].filter(Boolean).join(' ');
}

const WRITES = {
  'POST /zones': 'Zone > Zone > Edit',
  'POST /dns_records': 'Zone > DNS > Edit',
  'POST /email/routing/enable': 'Zone > Zone Settings > Edit',
  'POST /email/routing/rules': 'Zone > Email Routing Rules > Edit',
  'POST /email/routing/addresses': 'Account > Email Routing Addresses > Edit',
  'PATCH /settings/*': 'Zone > Zone Settings > Edit',
  'POST /rulesets http_request_cache_settings': 'Zone > Cache Rules > Edit',
  'PATCH /managed_headers': 'Zone > Managed Headers > Edit',
  'POST /rulesets http_request_dynamic_redirect': 'Zone > Single Redirect > Edit',
  'POST /rulesets http_config_settings': 'Zone > Config Rules > Edit',
  'POST /rulesets http_response_headers_transform': 'Zone > Transform Rules > Edit',
  'POST /rulesets http_request_firewall_custom': 'Zone > Zone WAF > Edit',
  'POST /speed_api/schedule/*': 'Zone > Zone Settings > Edit',
  'POST /rum/site_info': 'Account > Account Settings > Edit',
  'PUT /workers/scripts/api-proxy': 'Account > Workers Scripts > Edit',
  'POST /workers/routes': 'Zone > Workers Routes > Edit',
};

describe('key-permissions', () => {
  // ─── Each call finds its permission ──────────────────────────────────────────
  test('cloudflare: every call of a walk with everything still to make has its permission in the list, and each write the right one', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const config = fullConfig();
    const account = fakeApi({ responses: emptyAccount(config) });
    const { mock } = t.mock.method(globalThis, 'fetch', cloudflareFetch(account));
    const env = ownEnv({ CLOUDFLARE_TOKEN: 'cfut_made-up', OMEGA_NON_INTERACTIVE: '1' });

    // No client is handed in, so each service asks with its real one. One `brand` is what makes them one run
    const run = {
      brandId: 'fixture-brand', brandRoot: tmpRoot(), brandConfig: config, brand: { id: 'fixture-brand', config, targets: [] },
      targets: [], options: { env }, serviceData: {},
    };
    for (const name of ['edge', 'domain']) {
      const result = await require(`../../../src/services/${name}/index.js`).run({ ...run, operations: OPERATIONS[name] });
      assert.deepStrictEqual([result.failed, ended(result).includes('failed')], [undefined, false], `the account took every write of ${name}`);
    }

    // The same calls again, each refused
    mock.mockImplementation(cloudflareFetch(fakeApi({ responses: Object.fromEntries(account.calls.map(({ method, endpoint }) => [`${method} ${endpoint}`, forbidden])) })));
    const named = [];
    for (const call of account.calls) {
      const body = call.form ?? (call.body && JSON.stringify(call.body));
      const error = await failure(clientOf('CLOUDFLARE_TOKEN').makeRequest(call.endpoint, { method: call.method, body }));
      named.push([spelled(call), namedBy(error)]);
    }

    assert.deepStrictEqual(named.filter(([, name]) => name === null), []);
    assert.deepStrictEqual(Object.fromEntries(named.filter(([call]) => !call.startsWith('GET '))), WRITES);
  });

  for (const [key, { status, said, body }] of Object.entries(REFUSED)) {
    const { service } = CLIENTS[key];

    test(`${service}: a refusal of each call its client makes is the line for that call's permission, ${service}'s words at its end, and the summary lists each permission once`, async (t) => {
      answerAll(t, status, body);
      const env = envWith(key);

      const refusals = [];
      for (const [name, methods] of CALLS[key]) {
        for (const [method, args] of Object.entries(methods)) {
          const error = await failure(Promise.resolve().then(() => clientOf(key, env)[method](...args)));
          refusals.push({ method, name, named: namedBy(error), message: error.message });
        }
      }

      assert.deepStrictEqual(refusals.map(({ method, named }) => [method, named]), refusals.map(({ method, name }) => [method, name]));
      for (const { method, message } of refusals) {
        assert.ok(message.startsWith(`${key} `) && message.endsWith(`(${service} said: ${said})`), `${method}: ${message}`);
      }
      const listed = [...missingPermissionsOf(t, env).matchAll(/is missing the permission "([^"]+)"/g)].map(([, name]) => name);
      assert.deepStrictEqual(listed.toSorted(), CALLS[key].map(([name]) => name).filter(Boolean).toSorted());
    });
  }

  test('a call the list does not know is named by its method and its address, with the service\'s words', async (t) => {
    answerAll(t, 403, REFUSED.SENDGRID_API_KEY.body);

    const { message } = await failure(clientOf('SENDGRID_API_KEY').deleteVerifiedSender(1));

    assert.match(message, /^SENDGRID_API_KEY was refused on DELETE \S*\/verified_senders\/1, and omega's permission list has nothing for that call yet \(SendGrid said: access forbidden\)$/);
  });

  test('beehiiv: the line ends with Beehiiv\'s own sentence', async (t) => {
    const sentence = 'This API key is missing the custom_fields:write scope.';
    answerAll(t, 403, { status: 403, statusText: 'Forbidden', errors: [{ message: sentence, code: 'TOKEN_FORBIDDEN' }] });

    const { message } = await failure(clientOf('BEEHIIV_API_KEY').createCustomField('pub_1', 'plan', 'Plan', 'string'));

    assert.ok(message.startsWith('BEEHIIV_API_KEY is missing the permission "custom_fields:write": without it omega cannot keep the newsletter\'s fields. '), message);
    assert.ok(message.endsWith(`(Beehiiv said: ${sentence})`), message);
  });

  // ─── What a refusal is ───────────────────────────────────────────────────────
  for (const [what, key, status, body, name] of [
    ['Cloudflare\'s code 10000 under another status', 'CLOUDFLARE_TOKEN', 400, cloudflareSays({ code: 10000, message: 'Authentication error' }), 'Zone > DNS > Edit'],
    ['a Cloudflare 403 with no code', 'CLOUDFLARE_TOKEN', 403, cloudflareSays({ message: 'Forbidden' }), 'Zone > DNS > Edit'],
    ['a Cloudflare 403 with the code 0', 'CLOUDFLARE_TOKEN', 403, cloudflareSays({ code: 0, message: 'Forbidden' }), 'Zone > DNS > Edit'],
    ['a Cloudflare 403 with the code 9109', 'CLOUDFLARE_TOKEN', 403, cloudflareSays({ code: 9109, message: 'Unauthorized to access requested resource' }), 'Zone > DNS > Edit'],
    ['Meta\'s code 200', 'META_ACCESS_TOKEN', 400, { error: { message: '(#200) Requires a permission', type: 'OAuthException', code: 200 } }, 'ads_management'],
    ['Meta\'s code 299', 'META_ACCESS_TOKEN', 403, { error: { message: '(#299) Not approved', type: 'OAuthException', code: 299 } }, 'ads_management'],
  ]) {
    test(`${what} is a missing permission`, async (t) => {
      answerAll(t, status, body);

      assert.strictEqual(namedBy(await failure(CLIENTS[key].ask(clientOf(key)))), name);
    });
  }

  for (const [key, what, status, body, message] of OTHER_ANSWERS) {
    test(`${CLIENTS[key].service}: ${what} is no missing permission, so its own error stands and the summary lists nothing`, async (t) => {
      answerAll(t, status, body);
      const env = envWith(key);

      const error = await failure(CLIENTS[key].ask(clientOf(key, env)));

      assert.strictEqual(error.message, message);
      assert.strictEqual(missingPermissionsOf(t, env), '');
    });
  }

  // ─── One run names them all ──────────────────────────────────────────────────
  test('omega manage: a token without two permissions two steps read with has both named by one run, and the steps between them ran', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const { root, api, env } = stageZoneRun(t, {
      responses: { 'GET /zones/zone-1/managed_headers': forbidden, [`GET /accounts/${ACCOUNT_ID}/workers/scripts`]: forbidden },
    });

    const { results: { edge } } = await runManage(root, { service: 'edge', env });

    assert.deepStrictEqual(operationsOf(edge.failed), ['rules-managed-transforms', 'workers']);
    assert.ok(api.call('GET', '/zones/zone-1/speed_api/pages'), 'a step between the two ran');
    const missing = missingPermissionsSaid(lines);
    assert.ok(missing.includes('"Zone > Managed Headers > Edit"') && missing.includes('"Account > Workers Scripts > Edit"'), missing);
  });

  test('omega manage: a token that may not even look the zone up fails that service with the line, and the later services still run', async (t) => {
    captureConsole(t, ['log', 'warn', 'error']);
    const { root, env } = stageZoneRun(t, { responses: { [`GET /zones?name=${DOMAIN}`]: forbidden } });
    // What the first service of a whole run asks of a brand
    jetpack.write(path.join(root, 'package.json'), { name: 'fixture-brand', private: true, workspaces: ['targets/*'] });

    const { results } = await runManage(root, { env });

    assert.strictEqual(results.edge.status, 'error');
    assert.match(results.edge.error, /^CLOUDFLARE_TOKEN is missing the permission "Zone > Zone > Edit"/);
    assert.ok(results[SERVICE_ORDER.at(-1)], `the run ended after ${Object.keys(results).at(-1)}`);
  });
});
