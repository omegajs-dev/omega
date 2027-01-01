/**
 * SendGrid service tests: every operation against method-level recording
 * fakes (SendGrid + Cloudflare). Proves skip semantics, the steps account email
 * needs with marketing off, what the key's scopes lack, the converged zero-mutation no-op, the one-pass domain-auth flow (create → DNS diff-sync
 * → validate once), the link-branding flow (create → write both link CNAMEs →
 * validate → flip the emailurl CNAME proxied), sender recreation + the de-ITW'd address requirement,
 * list resolution through config, then name, then create, unsubscribe groups
 * matched by name with their ids written to config, SSOT-driven field and
 * segment reconciliation (type recreate, stale PATCH + fallback, the sweep
 * of this brand's own __temp_ segments), the min-diff event webhook, what a write SendGrid or
 * Cloudflare refuses does, and the dry-run zero-mutation guarantee.
 */
const assert = require('node:assert/strict');
const { stripVTControlCharacters } = require('node:util');
const { describe, test, ownEnv, applyEnv, captureConsole } = require('@omega.js/devkit/test');

const { OPERATIONS, DEFAULTS } = require('../../../src/config.js');
const { fieldsFor, segmentsFor, BACKEND_GROUP_KEYS } = require('../../../src/lib/backend-marketing.js');
const { buildQueryDsl } = require('../../../src/services/campaigns/lib/segment-query.js');
const service = require('../../../src/services/campaigns/index.js');
const { SendGridAPI } = require('../../../src/services/campaigns/lib/sendgrid-api.js');
const { GROUP_DEFINITIONS } = require('../../../src/services/campaigns/ensure/unsubscribe-groups.js');
const { openTtyPrompt } = require('../../lib/interactive.js');
const { liveSite } = require('../../lib/live-site.js');
const { DOWN_ARROW } = require('@omega.js/devkit/test/prompt-streams');
const { emailProviderForRole } = require('@omega.js/config');

// Tests must never see real credentials from the shell environment
applyEnv({ SENDGRID_API_KEY: undefined, OMEGA_WEBHOOK_KEY: undefined, CLOUDFLARE_TOKEN: undefined });

const DOMAIN = 'fixture-brand.test';
const BRAND_NAME = 'Fixture Brand';

// What each backend SENDERS row sends as for this brand, at its contact-email domain.
const SENDER_ROWS = {
  orders: { email: `orders@${DOMAIN}`, name: `${BRAND_NAME} Orders` },
  hello: { email: `hello@${DOMAIN}`, name: BRAND_NAME },
  account: { email: `account@${DOMAIN}`, name: `${BRAND_NAME} Account` },
  marketing: { email: `offers@${DOMAIN}`, name: BRAND_NAME },
  security: { email: `security@${DOMAIN}`, name: `${BRAND_NAME} Security` },
  newsletter: { email: `newsletter@${DOMAIN}`, name: BRAND_NAME },
  internal: { email: `alerts@${DOMAIN}`, name: `${BRAND_NAME} Alerts` },
};
const SENDER_KEYS = Object.keys(SENDER_ROWS);
const nicknameOf = (key) => `${BRAND_NAME} (${key})`;

// The account's verified senders as SendGrid lists them, one per row, ids from 220.
const rowSenders = () => SENDER_KEYS.map((key, i) => ({ id: 220 + i, nickname: nicknameOf(key), from_email: SENDER_ROWS[key].email, verified: true }));
const WEBHOOK_KEY = 'fixture-webhook-key';
const WEBHOOK_URL = `https://api.${DOMAIN}/omega/marketing/webhook/forward?provider=sendgrid&key=${WEBHOOK_KEY}`;

const SENDGRID_FIELDS = fieldsFor('sendgrid');
const GROUP_KEYS = Object.keys(GROUP_DEFINITIONS);

// The account's ASM groups as SendGrid answers them — id 100 + index, so an
// assertion names a real id instead of a magic number.
const GROUP_IDS = Object.fromEntries(GROUP_KEYS.map((key, i) => [key, 100 + i]));
const accountGroups = (keys = GROUP_KEYS) => keys.map((key) => ({ id: GROUP_IDS[key], name: GROUP_DEFINITIONS[key].name, description: GROUP_DEFINITIONS[key].description }));
const TYPE_MAP = { text: 'Text', number: 'Number', date: 'Date' };

const ADDRESS = { line1: '123 Fixture St', line2: 'Unit 4', city: 'Testville', region: 'CA', postalCode: '00000', country: 'USA' };

const DNS_FIXTURE = {
  mail_cname: { type: 'cname', host: `emailauth.${DOMAIN}`, data: 'u123.wl001.sendgrid.net' },
  dkim1: { type: 'cname', host: `s1._domainkey.${DOMAIN}`, data: 's1.domainkey.u123.wl001.sendgrid.net' },
  dkim2: { type: 'cname', host: `s2._domainkey.${DOMAIN}`, data: 's2.domainkey.u123.wl001.sendgrid.net' },
};

// Link branding: the `emailurl.<domain>` host, and SendGrid's validate
// answer for it — a top-level `valid`, the same field the list read reports.
const LINK_SUBDOMAIN = 'emailurl';
const LINK_HOST = `${LINK_SUBDOMAIN}.${DOMAIN}`;
const LINK_OWNER_HOST = `123.${DOMAIN}`;
const LINK_DNS_FIXTURE = {
  domain_cname: { host: LINK_HOST, data: 'sendgrid.net', type: 'cname' },
  owner_cname: { host: LINK_OWNER_HOST, data: 'sendgrid.net', type: 'cname' },
};
const LINK_VALIDATION_OK = { id: 333, valid: true };
const LINK_VALIDATION_PENDING = { id: 333, valid: false, validation_results: { domain_cname: { valid: false } } };

// The unproxied emailurl CNAME the edge service already wrote this run — the
// record the flip patches.
const EMAILURL_RECORD = { id: 'rec-url', type: 'CNAME', name: LINK_HOST, content: 'sendgrid.net', proxied: false, comment: 'SendGrid URL tracking' };

const VALIDATION_OK = { validation_results: { mail_cname: { valid: true }, dkim1: { valid: true }, dkim2: { valid: true } } };
const VALIDATION_PENDING = { validation_results: { mail_cname: { valid: false }, dkim1: { valid: true }, dkim2: { valid: true } } };

// ─── Fixtures ────────────────────────────────────────────────────────────────

// `company` is the RESOLVED section: a brand with no company of its own
// resolves to its OWN url.
function brandConfig({ url = `https://${DOMAIN}`, company = null, webhooks = true, address = ADDRESS, listId = null, groups = null, campaigns = {} } = {}) {
  return {
    brand: {
      id: 'fixture-brand',
      name: BRAND_NAME,
      url,
      contact: { email: `support@${DOMAIN}` },
      ...(address ? { address } : {}),
    },
    company: { cloud: { config: {} }, ...(company || { id: null, url, images: {} }), webhooks },
    marketing: {
      campaigns: {
        ...structuredClone(DEFAULTS.marketing.campaigns),
        providers: { sendgrid: { listId, ...(groups ? { groups } : {}) } },
        ...campaigns,
      },
    },
    targets: { web: { type: 'web' } },
  };
}

const SENDGRID_SEGMENTS = segmentsFor('sendgrid', brandConfig());

// What omega needs of a key, in SendGrid's words, and one it does not
const WHOLE_KEY = [
  'mail.send', 'marketing.read', 'whitelabel.read', 'whitelabel.create', 'asm.groups.read', 'asm.groups.create',
  'user.webhooks.event.settings.read', 'user.webhooks.event.settings.update', 'alerts.read',
];

const READ_METHODS = [
  'getScopes', 'getAuthenticatedDomains', 'getBrandedLinks', 'getVerifiedSenders', 'getLists', 'getListByName',
  'getList', 'getUnsubscribeGroups', 'getCustomFields', 'getSegments', 'getSegment',
  'getEventWebhookSettings',
];
const MUTATING_METHODS = [
  'authenticateDomain', 'validateDomain', 'createBrandedLink', 'validateBrandedLink',
  'createVerifiedSender', 'deleteVerifiedSender',
  'createList', 'createUnsubscribeGroup', 'createCustomField', 'deleteCustomField',
  'createSegment', 'updateSegment', 'deleteSegment', 'updateEventWebhookSettings',
];

/** Method-level recording fake — a call with no configured response throws LOUDLY. */
function fakeSendgrid(responses = {}) {
  const api = { calls: [] };

  for (const method of [...READ_METHODS, ...MUTATING_METHODS]) {
    api[method] = async (...args) => {
      api.calls.push({ method, args });
      if (!(method in responses)) {
        throw new Error(`fakeSendgrid: unexpected call ${method}(${JSON.stringify(args)})`);
      }
      const responder = responses[method];
      return typeof responder === 'function' ? responder(...args) : structuredClone(responder);
    };
  }

  api.mutations = () => api.calls.filter((c) => MUTATING_METHODS.includes(c.method));
  api.callsTo = (method) => api.calls.filter((c) => c.method === method);
  return api;
}

/**
 * Recording fake Cloudflare client (zone lookup + raw DNS record requests, the list in pages).
 *
 * The zone is STATEFUL: a created record is visible to the next read, which is
 * what the link-branding flow depends on — it writes the branded-link CNAMEs
 * and then has to find one of them again to flip it proxied. `refuse` is asked
 * about each write before the zone takes it, and refuses it by throwing.
 */
function fakeCf({ zone = { id: 'zone-1', name: DOMAIN }, records = [], refuse = () => {} } = {}) {
  const api = { requests: [] };
  const zoneRecords = structuredClone(records);
  let nextId = 1;

  api.getZoneByName = async (name) => {
    api.requests.push({ method: 'getZoneByName', name });
    return zone ? structuredClone(zone) : null;
  };

  api.makeRequest = async (path, options = {}) => {
    const method = options.method || 'GET';
    const body = options.body ? JSON.parse(options.body) : undefined;
    api.requests.push({ method, path, body });

    if (method === 'GET') {
      const { result, resultInfo } = pageOf(structuredClone(zoneRecords), path);
      return { result, result_info: resultInfo };
    }

    refuse(api.requests.at(-1));
    if (method === 'POST') {
      zoneRecords.push({ id: `new-${nextId++}`, ...body });
    } else if (method === 'PATCH') {
      const id = path.split('/').pop();
      const existing = zoneRecords.find((r) => r.id === id);
      if (existing) Object.assign(existing, body);
    }

    return { result: {} };
  };

  api.writes = () => api.requests.filter((r) => r.method !== 'GET' && r.method !== 'getZoneByName');
  return api;
}

/** Everything already matches — the whole service should be reads only. */
function convergedResponses() {
  return {
    getScopes: WHOLE_KEY,
    getAuthenticatedDomains: [{ id: 111, domain: DOMAIN, valid: true }],
    getBrandedLinks: [{ id: 333, domain: DOMAIN, subdomain: LINK_SUBDOMAIN, valid: true }],
    getVerifiedSenders: rowSenders(),
    getList: { id: 'lst_1', name: BRAND_NAME },
    getListByName: { id: 'lst_1', name: BRAND_NAME },
    getUnsubscribeGroups: accountGroups(),
    getCustomFields: SENDGRID_FIELDS.map((f, i) => ({ id: `f${i}`, name: f.name, field_type: TYPE_MAP[f.type] })),
    getSegments: SENDGRID_SEGMENTS.map((s, i) => ({ id: `seg${i}`, name: s.name })),
    getSegment: (id) => {
      const seg = SENDGRID_SEGMENTS[Number(String(id).replace('seg', ''))];
      return { id, name: seg.name, query_dsl: buildQueryDsl(seg.conditions, seg.logic) };
    },
    getEventWebhookSettings: {
      enabled: true, url: WEBHOOK_URL,
      bounce: true, dropped: true, spam_report: true, unsubscribe: true, group_unsubscribe: true,
    },
  };
}

/**
 * A sender account that remembers: what is created is listed, verified, on the
 * next read, and what is deleted is gone. Spread `responses` into fakeSendgrid.
 */
function senderAccount(initial = []) {
  const senders = structuredClone(initial);
  let nextId = 900;

  const responses = {
    getVerifiedSenders: () => structuredClone(senders),
    createVerifiedSender: (sender) => {
      const made = { id: nextId++, nickname: sender.nickname, from_email: sender.fromEmail, verified: true };
      senders.push(made);
      return structuredClone(made);
    },
    deleteVerifiedSender: (id) => {
      const index = senders.findIndex((sender) => sender.id === id);
      if (index < 0) throw new Error(`senderAccount: no sender ${id} to delete`);
      senders.splice(index, 1);
      return null;
    },
  };

  return { responses, senders };
}

/** A converged account plus `leftovers` segments, whose deletes the next read reflects. */
function leftoverAccount(leftovers) {
  let segments = [...convergedResponses().getSegments, ...leftovers];
  return fakeSendgrid({
    ...convergedResponses(),
    getSegments: () => structuredClone(segments),
    deleteSegment: (id) => { segments = segments.filter((segment) => segment.id !== id); return null; },
  });
}

/** The read of a converged account whose segment `staleId` asks for something else than omega's. */
const staleSegment = (staleId) => ({
  getSegment: (id) => {
    const segment = convergedResponses().getSegment(id);
    return id === staleId ? { ...segment, query_dsl: 'SELECT stale' } : segment;
  },
});

// ─── What SendGrid refuses ───────────────────────────────────────────────────

/** A write SendGrid refuses, with its reason. */
const refused = () => { throw Object.assign(new Error('SendGrid API error (403): access forbidden'), { status: 403 }); };

/**
 * An account that lacks two of the things `list` reads, `key` naming one: SendGrid
 * refuses to `make` the first, and what it makes is on the next read.
 */
function oneOfTwoRefused(list, make, key = 'name') {
  const all = convergedResponses()[list];
  const held = all.slice(2);

  return {
    [list]: () => structuredClone(held),
    [make]: (asked) => {
      const made = all.find((entry) => entry[key] === (asked[key] ?? asked));
      if (made === all[0]) refused();
      held.push(made);
      return structuredClone(made);
    },
  };
}

/**
 * What SendGrid may refuse, a group aside (its own case is below): the step it fails, how the
 * account differs, how many of the step's other changes are made, and the call that builds on
 * the refused one, which is never sent.
 */
const REFUSALS = {
  'the domain': { step: 'domain-auth', drift: () => ({ getAuthenticatedDomains: [], authenticateDomain: refused }), unsent: 'validateDomain' },
  'the link host': { step: 'link-branding', drift: () => ({ getBrandedLinks: [], createBrandedLink: refused }), unsent: 'validateBrandedLink' },
  'one sender of two': { step: 'sender-identity', drift: () => oneOfTwoRefused('getVerifiedSenders', 'createVerifiedSender', 'nickname'), made: 1 },
  'the list': { step: 'list', drift: () => ({ getListByName: () => undefined, createList: refused }) },
  'one field of two': { step: 'custom-fields', drift: () => oneOfTwoRefused('getCustomFields', 'createCustomField'), made: 1 },
  'one segment of two': { step: 'segments', drift: () => oneOfTwoRefused('getSegments', 'createSegment'), made: 1 },
  'the webhook': {
    step: 'event-webhook',
    drift: () => ({ getEventWebhookSettings: { ...convergedResponses().getEventWebhookSettings, enabled: false }, updateEventWebhookSettings: refused }),
  },
};

/**
 * Each step whose entry SendGrid holds and has not confirmed: its DNS records, those the zone
 * holds already, the one Cloudflare refuses, every one sent, and the call that asks SendGrid
 * to confirm.
 */
const UNCONFIRMED = {
  'domain-auth': {
    drift: { getAuthenticatedDomains: [{ id: 111, domain: DOMAIN, valid: false, dns: DNS_FIXTURE }], validateDomain: VALIDATION_OK },
    dns: DNS_FIXTURE,
    records: [],
    record: DNS_FIXTURE.dkim1.host,
    sent: Object.values(DNS_FIXTURE).map(({ host }) => host),
    confirm: 'validateDomain',
  },
  'link-branding': {
    drift: { getBrandedLinks: [{ id: 333, domain: DOMAIN, subdomain: LINK_SUBDOMAIN, valid: false, dns: LINK_DNS_FIXTURE }], validateBrandedLink: LINK_VALIDATION_OK },
    dns: LINK_DNS_FIXTURE,
    records: [EMAILURL_RECORD],
    record: LINK_OWNER_HOST,
    sent: [LINK_OWNER_HOST],
    confirm: 'validateBrandedLink',
  },
};

/** SendGrid's answer to a group it makes: the account's id for that name. */
const groupMade = (name, description) => ({ id: GROUP_IDS[GROUP_KEYS.find((key) => GROUP_DEFINITIONS[key].name === name)], name, description });

/** Each create call's sender, ordered by address so a run's row order never matters. */
const createdSenders = (api) => api.callsTo('createVerifiedSender').map((call) => call.args[0]).sort((a, b) => a.fromEmail.localeCompare(b.fromEmail));

/** The sender a row is made with: its address, from name and nickname, the brand's reply-to and address. */
function expectedSender(key, address = ADDRESS) {
  return {
    nickname: nicknameOf(key),
    fromEmail: SENDER_ROWS[key].email,
    fromName: SENDER_ROWS[key].name,
    replyToEmail: `support@${DOMAIN}`,
    replyToName: BRAND_NAME,
    address: { street: address.line1, street2: address.line2, city: address.city, state: address.region, zip: address.postalCode, country: address.country },
  };
}

const expectedSenders = (keys, address) => keys.map((key) => expectedSender(key, address)).sort((a, b) => a.fromEmail.localeCompare(b.fromEmail));

const { operationsOf, ended, assertRefusedAlone, unsaid } = require('../../lib/changes.js');
const { makeBrandRoot, readConfigSource } = require('../../lib/config-fixture.js');
const { forbidden, pageOf, removedNames, missingPermissionsOf } = require('../../lib/edge-fixture.js');

// Writeback target — the list op edits config/omega.json5 in the brand root;
// these comments must survive every service write byte-for-byte.
const WRITEBACK_CONFIG = `// Fixture Brand — hand-edited writeback target
{
  brand: {
    id: 'fixture-brand', // stays single-quoted
    name: "Fixture Brand",
  },
  marketing: {
    campaigns: {
      enabled: true,
    },
  },
}
`;

// The same file once the ids already landed — a converged rerun must leave it
// byte-identical.
const GROUPS_WRITEBACK_CONFIG = `// Fixture Brand — hand-edited writeback target
{
  brand: {
    id: 'fixture-brand', // stays single-quoted
    name: "Fixture Brand",
  },
  marketing: {
    campaigns: {
      enabled: true,
      providers: {
        sendgrid: {
          groups: {
${GROUP_KEYS.map((key) => `            ${key}: ${GROUP_IDS[key]},`).join('\n')}
          },
        },
      },
    },
  },
}
`;

/** A fixture config with its marketing email turned off. */
const switchedOff = (source) => source.replace('enabled: true,', 'enabled: false,');

// What the steps of account email read of SendGrid when nothing is missing, sorted.
const ACCOUNT_EMAIL_READS = ['getAuthenticatedDomains', 'getBrandedLinks', 'getScopes', 'getUnsubscribeGroups'];

/** The SendGrid calls a run made, each once, sorted. */
const methodsOf = (api) => [...new Set(api.calls.map(({ method }) => method))].sort();

// A run's options with the SendGrid key in its env, the brand's own.
const KEYED = { env: ownEnv({ OMEGA_WEBHOOK_KEY: WEBHOOK_KEY, SENDGRID_API_KEY: 'sg-fixture-key' }) };

// Each run has an env of its own that holds the webhook key, unless `options` names one.
function runService(config, { sendgrid, cloudflare = null, options = {}, brandRoot } = {}) {
  return service.run({
    brandId: 'fixture-brand',
    brandRoot: brandRoot || makeBrandRoot(WRITEBACK_CONFIG), // the list op writes into config/omega.json5 here
    brandConfig: config,
    brand: { id: 'fixture-brand', config, enabledTargets: Object.keys(config.targets || {}), targets: [] },
    targets: [],
    operations: OPERATIONS.campaigns,
    options: { env: ownEnv({ OMEGA_WEBHOOK_KEY: WEBHOOK_KEY }), ...options },
    sendgridApi: sendgrid,
    cloudflareApi: cloudflare,
  });
}

/** One run over a converged account whose key SendGrid lists <scopes> for, read by the real client. */
async function runWithScopes(t, scopes, config = {}) {
  // The client calls the global fetch, which has no seam
  t.mock.method(globalThis, 'fetch', await liveSite(t, { 'https://api.sendgrid.com/v3/scopes': { status: 200, body: { scopes } } }));
  const env = ownEnv({ OMEGA_WEBHOOK_KEY: WEBHOOK_KEY, SENDGRID_API_KEY: 'sg-made-up' });
  const api = fakeSendgrid({ ...convergedResponses(), getScopes: () => new SendGridAPI({ env }).getScopes() });

  const result = await runService(brandConfig(config), { sendgrid: api, options: { env } });

  return { api, env, result };
}

describe('campaigns', () => {
  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('campaigns: switched off with no key skips, asks for nothing and names both', async () => {
    const tty = openTtyPrompt();
    try {
      // An ask would wait on keys never typed, so the run settling proves there was none
      const result = await runService(brandConfig({ campaigns: { enabled: false } }));

      assert.strictEqual(result.status, 'skipped');
      assert.strictEqual(result.reason, 'marketing.campaigns.enabled = false, and no SENDGRID_API_KEY for account email');
      assert.strictEqual(result.missingEnv, undefined, 'the key is no missing one of the run');
    } finally {
      tty.close();
    }
  });

  // ─── Switched off: account email's own setup ─────────────────────────────────
  test('campaigns: switched off with a key makes the seven groups, writes their ids, and touches nothing of marketing', async () => {
    const api = fakeSendgrid({
      ...convergedResponses(),
      getUnsubscribeGroups: [],
      createUnsubscribeGroup: (name, description) => ({ id: GROUP_IDS[GROUP_KEYS.find((key) => GROUP_DEFINITIONS[key].name === name)], name, description }),
    });
    const brandRoot = makeBrandRoot(switchedOff(WRITEBACK_CONFIG));

    const result = await runService(brandConfig({ campaigns: { enabled: false } }), { sendgrid: api, brandRoot, options: KEYED });

    assert.strictEqual(result.status, 'success', result.error || result.reason);
    assert.deepStrictEqual(methodsOf(api), [...ACCOUNT_EMAIL_READS, 'createUnsubscribeGroup'].sort(), 'no sender, list, field, segment or webhook is read or written');

    const written = readConfigSource(brandRoot);
    for (const key of GROUP_KEYS) {
      assert.ok(written.includes(`${key}: ${GROUP_IDS[key]},`), `${key} id landed in omega.json5`);
    }
    assert.ok(written.includes('enabled: false,'), 'marketing stays off');
  });

  test('campaigns: switched off with everything in place reads the account steps and changes nothing', async () => {
    const api = fakeSendgrid(convergedResponses());
    const brandRoot = makeBrandRoot(switchedOff(GROUPS_WRITEBACK_CONFIG));
    const before = readConfigSource(brandRoot);

    const result = await runService(brandConfig({ groups: GROUP_IDS, campaigns: { enabled: false } }), { sendgrid: api, brandRoot, options: KEYED });

    assert.strictEqual(result.status, 'success', result.error || result.reason);
    assert.deepStrictEqual(methodsOf(api), ACCOUNT_EMAIL_READS);
    assert.strictEqual(readConfigSource(brandRoot), before);
  });

  test('campaigns: a different campaigns provider skips the service', async () => {
    const result = await runService(brandConfig({ campaigns: { providers: { other: {} } } }), { sendgrid: fakeSendgrid() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /marketing\.campaigns\.providers\.other/);
  });

  test('campaigns: an empty providers block has the role\'s own service, and one turned off there skips', async () => {
    const empty = await runService(brandConfig({ campaigns: { providers: {} } })); // no injected api, so the credential check applies
    assert.ok(empty.reason.includes(emailProviderForRole('campaigns').envKey));

    const off = await runService(brandConfig({ campaigns: { providers: { sendgrid: false } } }), { sendgrid: fakeSendgrid() });
    assert.strictEqual(off.status, 'skipped');
    assert.match(off.reason, /no marketing\.campaigns\.providers entry/);
  });

  test('campaigns: the service answers to the provider row of the campaigns role', async () => {
    const row = emailProviderForRole('campaigns');
    const otherRole = emailProviderForRole('newsletter');

    const unkeyed = await runService(brandConfig()); // no injected api, so the credential check applies
    assert.strictEqual(unkeyed.status, 'skipped');
    assert.ok(unkeyed.reason.includes(row.envKey), 'the missing credential is the row\'s env key');

    // The newsletter role's provider chosen under campaigns is not this service's
    const misrouted = await runService(brandConfig({ campaigns: { providers: { [otherRole.id]: {} } } }), { sendgrid: fakeSendgrid() });
    assert.strictEqual(misrouted.status, 'skipped');
    assert.ok(misrouted.reason.includes(`marketing.campaigns.providers.${otherRole.id}`));
  });

  test('campaigns: skips without brand.url', async () => {
    const result = await runService(brandConfig({ url: '' }), { sendgrid: fakeSendgrid() });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /brand\.url/);
  });

  test('campaigns: a default Pages brand.url is no domain, so setup skips with the one reason before any client call', async () => {
    const sendgrid = fakeSendgrid();
    const cloudflare = fakeCf();

    const result = await runService(brandConfig({ url: 'https://dreamr-design.github.io/dreamr-web' }), { sendgrid, cloudflare });

    assert.strictEqual(result.status, 'skipped');
    assert.strictEqual(result.reason, 'brand.url is the hosting provider\'s default address (dreamr-design.github.io): no domain to manage');
    assert.deepStrictEqual(sendgrid.calls, []);
    assert.deepStrictEqual(cloudflare.requests, []);
  });

  test('campaigns: the defaults carry no company parent URL', () => {
    // The parent IS the resolved company, so the defaults layer carries no
    // `parent` and leaves the choice to config.
    assert.strictEqual('parent' in DEFAULTS, false);
  });

  // ─── Converged no-op ─────────────────────────────────────────────────────────
  test('campaigns: fully converged brand is a zero-mutation no-op across every operation', async () => {
    const api = fakeSendgrid(convergedResponses());

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(result.changes, undefined);
    assert.strictEqual(result.state.listId, 'lst_1');
  });

  test('campaigns: a brand.url with a path works with what SendGrid holds of the bare domain', async () => {
    const api = fakeSendgrid(convergedResponses());

    const result = await runService(brandConfig({ url: `https://${DOMAIN}/shop` }), { sendgrid: api });

    assert.deepStrictEqual(api.mutations(), [], 'neither the domain nor its link host is asked for a second time');
    assert.deepStrictEqual(result.output.domainAuth, { id: 111, valid: true });
  });

  // ─── What the key may do, looked at before it is needed ──────────────────────
  test('permissions: a key without two permissions is a warning that names both, each once in the summary, and every other step runs', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const lacks = ['mail.send', 'whitelabel.create'];

    const { api, env, result } = await runWithScopes(t, WHOLE_KEY.filter((scope) => !lacks.includes(scope)));

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(operationsOf(result.warned), ['permissions']);
    assert.match(result.warned[0].reason, /^SENDGRID_API_KEY is missing 2 permission/);
    assert.ok(api.callsTo('getEventWebhookSettings').length > 0, 'the last step ran');

    const printed = stripVTControlCharacters(lines.join('\n'));
    for (const said of [missingPermissionsOf(t, env), printed]) {
      assert.strictEqual(said.split('SENDGRID_API_KEY is missing the permission "Mail Send": without it omega cannot send any email. Add it at https://app.sendgrid.com/settings/api_keys').length - 1, 1, said);
      assert.strictEqual(said.split('SENDGRID_API_KEY is missing the permission "Sender Authentication"').length - 1, 1, said);
    }
  });

  test('permissions: a key that holds them all passes, and the summary lists nothing', async (t) => {
    const { api, env, result } = await runWithScopes(t, WHOLE_KEY);

    assert.strictEqual(result.status, 'success', result.reason);
    assert.strictEqual(api.callsTo('getScopes').length, 1, 'the check is one read');
    assert.strictEqual(missingPermissionsOf(t, env), '');
  });

  test('permissions: a key without what only marketing email needs is a warning, and passes while marketing is off', async (t) => {
    const forAccounts = WHOLE_KEY.filter((scope) => !/^(marketing|user\.webhooks)/.test(scope));

    const on = await runWithScopes(t, forAccounts);
    assert.match(on.result.warned?.[0].reason, /^SENDGRID_API_KEY is missing 2 permission/);

    const off = await runWithScopes(t, forAccounts, { campaigns: { enabled: false } });
    assert.strictEqual(off.result.status, 'success', off.result.reason);
    assert.strictEqual(off.api.callsTo('getScopes').length, 1, 'the check ran');
    assert.strictEqual(missingPermissionsOf(t, off.env), '');
  });

  // ─── What SendGrid and Cloudflare refuse ─────────────────────────────────────
  for (const [what, { step, drift, made = 0, unsent }] of Object.entries(REFUSALS)) {
    test(`${step}: ${what} refused fails the step with SendGrid's reason, and the later steps run`, async () => {
      const api = fakeSendgrid({ ...convergedResponses(), ...drift() });
      const cf = fakeCf();

      const result = await runService(brandConfig(), { sendgrid: api, cloudflare: cf });

      assertRefusedAlone(result, step, /access forbidden/);
      assert.deepStrictEqual(ended(result, step).toSorted(), ['failed', ...Array(made).fill('made')]);
      assert.ok(api.callsTo('getEventWebhookSettings').length > 0, 'the last step ran');
      if (unsent) assert.deepStrictEqual(api.callsTo(unsent), [], `${unsent} builds on it`);
      assert.deepStrictEqual(cf.writes(), [], 'no record stands for a thing that was not made');
    });
  }

  for (const [step, { drift, records, record, sent, confirm }] of Object.entries(UNCONFIRMED)) {
    test(`${step}: a record Cloudflare refuses fails the step, SendGrid is never asked to confirm, and the link stays off the proxy`, async () => {
      const api = fakeSendgrid({ ...convergedResponses(), ...drift });
      const cf = fakeCf({ records, refuse: ({ body }) => { if (body.name === record) forbidden(); } });
      const tty = openTtyPrompt();

      try {
        // At a terminal a wait asks SendGrid again and again, so no question asked is no wait
        const result = await runService(brandConfig(), { sendgrid: api, cloudflare: cf });

        assertRefusedAlone(result, step, /Authentication error/);
        assert.deepStrictEqual(api.callsTo(confirm), []);
        assert.deepStrictEqual(cf.writes().map(({ body }) => [body.name, body.proxied]), sent.map((name) => [name, false]), 'every record is tried, and none is proxied');
      } finally {
        tty.close();
      }
    });
  }

  for (const [step, { drift, dns }] of Object.entries(UNCONFIRMED)) {
    test(`${step}: a dry run over an entry SendGrid has not confirmed, its records all there, warns and asks nothing of SendGrid`, async () => {
      const api = fakeSendgrid({ ...convergedResponses(), ...drift });
      const cf = fakeCf({ records: Object.values(dns).map(({ host, data }, i) => ({ id: `rec-${i}`, type: 'CNAME', name: host, content: data, proxied: false })) });

      const result = await runService(brandConfig(), { sendgrid: api, cloudflare: cf, options: { dryRun: true } });

      assert.strictEqual(result.status, 'warned');
      assert.deepStrictEqual(operationsOf(result.warned), [step]);
      assert.deepStrictEqual([api.mutations(), cf.writes()], [[], []]);
    });
  }

  // ─── domain-auth ─────────────────────────────────────────────────────────────
  test('campaigns: missing domain auth is created, DNS written, validated once — pending warns', async () => {
    const api = fakeSendgrid({
      ...convergedResponses(),
      getAuthenticatedDomains: [],
      authenticateDomain: { id: 111, domain: DOMAIN, dns: DNS_FIXTURE },
      validateDomain: VALIDATION_PENDING,
    });
    const cf = fakeCf();

    const result = await runService(brandConfig(), { sendgrid: api, cloudflare: cf });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(api.callsTo('authenticateDomain')[0].args, [DOMAIN, 'emailauth']);
    assert.strictEqual(api.callsTo('validateDomain').length, 1); // ONCE — no poll loop

    const writes = cf.writes();
    assert.strictEqual(writes.length, 3);
    assert.deepStrictEqual(writes[0], {
      method: 'POST',
      path: '/zones/zone-1/dns_records',
      body: { type: 'CNAME', name: `emailauth.${DOMAIN}`, content: 'u123.wl001.sendgrid.net', ttl: 1, proxied: false, comment: 'SendGrid mail_cname' },
    });
    assert.strictEqual(result.output.domainAuth.valid, false);
  });

  test('campaigns: invalid domain auth with a wrong DNS record patches it and converges when validation passes', async () => {
    const api = fakeSendgrid({
      ...convergedResponses(),
      getAuthenticatedDomains: [{ id: 111, domain: DOMAIN, valid: false, dns: DNS_FIXTURE }],
      validateDomain: VALIDATION_OK,
    });
    const cf = fakeCf({
      records: [{ id: 'rec-1', type: 'CNAME', name: `emailauth.${DOMAIN}`, content: 'stale.sendgrid.net' }],
    });

    const result = await runService(brandConfig(), { sendgrid: api, cloudflare: cf });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.callsTo('authenticateDomain').length, 0); // reused, not recreated

    const writes = cf.writes();
    assert.strictEqual(writes.length, 3);
    assert.strictEqual(writes[0].method, 'PATCH');
    assert.strictEqual(writes[0].path, '/zones/zone-1/dns_records/rec-1');
    assert.strictEqual(writes[1].method, 'POST');
    assert.strictEqual(result.output.domainAuth.valid, true);
  });

  test('campaigns: no Cloudflare token → manual records + validation still attempted', async () => {
    const api = fakeSendgrid({
      ...convergedResponses(),
      getAuthenticatedDomains: [],
      authenticateDomain: { id: 111, domain: DOMAIN, dns: DNS_FIXTURE },
      validateDomain: VALIDATION_PENDING,
    });

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(api.callsTo('validateDomain').length, 1);
    assert.strictEqual(result.output.domainAuth.manualRecords.length, 3);
    assert.strictEqual(result.output.domainAuth.manualRecords[0].name, `emailauth.${DOMAIN}`);
  });

  // ─── link-branding ────────────────────────────────────────────────────
  // Run 1 on a fresh brand: the edge service wrote NO SendGrid records (its live
  // domain-auth read found nothing yet), so this operation owns both link CNAMEs
  // — and they must land BEFORE SendGrid is asked to validate them.
  test('campaigns: a fresh brand gets both link CNAMEs written, then validated, then proxied', async () => {
    const cf = fakeCf(); // empty zone — nothing wrote the emailurl record yet
    let writesAtValidation = null;

    const api = fakeSendgrid({
      ...convergedResponses(),
      getBrandedLinks: [],
      createBrandedLink: { id: 333, domain: DOMAIN, subdomain: LINK_SUBDOMAIN, valid: false, dns: LINK_DNS_FIXTURE },
      validateBrandedLink: () => {
        writesAtValidation = cf.writes().length;
        return structuredClone(LINK_VALIDATION_OK);
      },
    });

    const result = await runService(brandConfig(), { sendgrid: api, cloudflare: cf });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('createBrandedLink')[0].args, [DOMAIN, LINK_SUBDOMAIN]);
    assert.strictEqual(writesAtValidation, 2, 'both CNAMEs land BEFORE SendGrid is asked to validate');

    const writes = cf.writes();
    assert.strictEqual(writes.length, 3);
    assert.deepStrictEqual(writes[0], {
      method: 'POST',
      path: '/zones/zone-1/dns_records',
      body: { type: 'CNAME', name: LINK_HOST, content: 'sendgrid.net', ttl: 1, proxied: false, comment: 'SendGrid domain_cname' },
    });
    assert.deepStrictEqual(writes[1].body, { type: 'CNAME', name: LINK_OWNER_HOST, content: 'sendgrid.net', ttl: 1, proxied: false, comment: 'SendGrid owner_cname' });
    assert.strictEqual(writes[2].method, 'PATCH', 'and only then does the record ride the proxy');
    assert.strictEqual(writes[2].body.name, LINK_HOST);
    assert.strictEqual(writes[2].body.proxied, true);
    assert.strictEqual(result.output.linkBranding.valid, true);
  });

  test('campaigns: missing link branding is created and validated once — pending warns', async () => {
    const api = fakeSendgrid({
      ...convergedResponses(),
      getBrandedLinks: [],
      createBrandedLink: { id: 333, domain: DOMAIN, subdomain: LINK_SUBDOMAIN, valid: false, dns: LINK_DNS_FIXTURE },
      validateBrandedLink: LINK_VALIDATION_PENDING,
    });
    // The emailurl CNAME the edge service already wrote this run, grey
    const cf = fakeCf({ records: [EMAILURL_RECORD] });

    const result = await runService(brandConfig(), { sendgrid: api, cloudflare: cf });

    assert.strictEqual(result.status, 'warned');
    assert.deepStrictEqual(api.callsTo('createBrandedLink')[0].args, [DOMAIN, LINK_SUBDOMAIN]);
    assert.strictEqual(api.callsTo('validateBrandedLink').length, 1); // ONCE — no poll loop
    assert.strictEqual(result.output.linkBranding.valid, false);

    const writes = cf.writes();
    assert.strictEqual(writes.length, 1, 'the matching emailurl record is left alone; only the owner CNAME is missing');
    assert.strictEqual(writes[0].body.name, LINK_OWNER_HOST);
    assert.ok(!writes.some((w) => w.method === 'PATCH'), 'nothing is proxied until SendGrid validates');
  });

  test('campaigns: link branding that already validated is a read-only converge that still flips a grey record', async () => {
    const api = fakeSendgrid(convergedResponses());
    const cf = fakeCf({ records: [EMAILURL_RECORD] });

    const result = await runService(brandConfig(), { sendgrid: api, cloudflare: cf });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.callsTo('createBrandedLink').length, 0);
    assert.strictEqual(api.callsTo('validateBrandedLink').length, 0);
    assert.strictEqual(result.output.linkBranding.valid, true);

    // A validated branding whose record is still grey costs no extra walk
    assert.deepStrictEqual(cf.writes(), [{
      method: 'PATCH',
      path: '/zones/zone-1/dns_records/rec-url',
      body: { type: 'CNAME', name: LINK_HOST, content: 'sendgrid.net', ttl: 1, proxied: true, comment: 'SendGrid URL tracking' },
    }]);
  });

  test('campaigns: an interactive run waits for validation, then flips the emailurl CNAME proxied', async () => {
    let validations = 0;
    const api = fakeSendgrid({
      ...convergedResponses(),
      getBrandedLinks: [{ id: 333, domain: DOMAIN, subdomain: LINK_SUBDOMAIN, valid: false, dns: LINK_DNS_FIXTURE }],
      validateBrandedLink: () => {
        validations++;
        return structuredClone(validations === 1 ? LINK_VALIDATION_PENDING : LINK_VALIDATION_OK);
      },
    });
    const cf = fakeCf({ records: [EMAILURL_RECORD] });
    const tty = openTtyPrompt();

    try {
      const result = await runService(brandConfig(), { sendgrid: api, cloudflare: cf });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(api.callsTo('createBrandedLink').length, 0); // reused, not recreated
      assert.strictEqual(validations, 2); // initial attempt + the poll's first re-check
      assert.strictEqual(result.output.linkBranding.valid, true);

      const writes = cf.writes();
      assert.strictEqual(writes[0].body.name, LINK_OWNER_HOST); // the missing half of the record set
      assert.deepStrictEqual(writes[1], {
        method: 'PATCH',
        path: '/zones/zone-1/dns_records/rec-url',
        body: { type: 'CNAME', name: LINK_HOST, content: 'sendgrid.net', ttl: 1, proxied: true, comment: 'SendGrid URL tracking' },
      });
    } finally {
      tty.close();
    }
  });

  test('campaigns: no Cloudflare token → the validated branding warns with the manual flip', async () => {
    const api = fakeSendgrid({
      ...convergedResponses(),
      getBrandedLinks: [{ id: 333, domain: DOMAIN, subdomain: LINK_SUBDOMAIN, valid: false, dns: LINK_DNS_FIXTURE }],
      validateBrandedLink: LINK_VALIDATION_OK,
    });

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.output.linkBranding.valid, true);
  });

  // A subdomain brand's apex records belong to the PARENT brand's walk — the
  // same line the edge service draws — so a branding created here would wait on
  // CNAMEs this brand never writes.
  test('campaigns: a subdomain project leaves link branding to the parent brand', async () => {
    const api = fakeSendgrid({
      ...convergedResponses(),
      getAuthenticatedDomains: [],
      authenticateDomain: { id: 112, domain: `app.${DOMAIN}`, dns: DNS_FIXTURE },
      validateDomain: VALIDATION_OK,
    });
    const cf = fakeCf();

    // An unresolved company keeps the run to the operations under test: the
    // webhook op has nothing to point at, exactly as its own test pins.
    const result = await runService(brandConfig({ url: `https://app.${DOMAIN}`, company: { id: 'parent-brand', url: null, images: {} } }), { sendgrid: api, cloudflare: cf });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.callsTo('getBrandedLinks').length, 0, 'the operation steps aside before it reads');
    assert.strictEqual(result.output.linkBranding, undefined);
  });

  // ─── sender-identity ─────────────────────────────────────────────────────────
  test('campaigns: a brand with no verified sender gets one per backend sender row', async () => {
    const api = fakeSendgrid({ ...convergedResponses(), ...senderAccount().responses });

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'success', result.error);
    assert.deepStrictEqual(createdSenders(api), expectedSenders(SENDER_KEYS), 'each row made with its address, name and nickname');
    assert.deepStrictEqual(api.callsTo('deleteVerifiedSender'), []);
  });

  test('campaigns: a verified offers@ sender is kept whatever its nickname, and the other rows are made', async () => {
    const offers = { id: 222, nickname: BRAND_NAME, from_email: SENDER_ROWS.marketing.email, verified: true };
    const api = fakeSendgrid({ ...convergedResponses(), ...senderAccount([offers]).responses });

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'success', result.error);
    assert.deepStrictEqual(api.callsTo('deleteVerifiedSender'), [], 'the verified offers@ sender is kept');
    assert.deepStrictEqual(createdSenders(api), expectedSenders(SENDER_KEYS.filter((key) => key !== 'marketing')));
  });

  test('campaigns: a second sender-identity run on a finished brand writes nothing', async () => {
    const account = senderAccount();
    const api = fakeSendgrid({ ...convergedResponses(), ...account.responses });

    await runService(brandConfig(), { sendgrid: api });
    const firstRunWrites = api.mutations().length;

    assert.deepStrictEqual(account.senders.map((sender) => sender.from_email).sort(), SENDER_KEYS.map((key) => SENDER_ROWS[key].email).sort(), 'the first run finished every row');

    const second = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(second.status, 'success', second.error);
    assert.deepStrictEqual(api.mutations().slice(firstRunWrites), [], 'the second run makes no call that writes');
  });

  test('campaigns: one row\'s unverified sender is remade and the other rows are left alone', async () => {
    const senders = rowSenders().map((sender) => (sender.from_email === SENDER_ROWS.hello.email ? { ...sender, verified: false } : sender));
    const unverified = senders.find((sender) => !sender.verified);
    const api = fakeSendgrid({ ...convergedResponses(), ...senderAccount(senders).responses });

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'success', result.error);
    assert.deepStrictEqual(api.callsTo('deleteVerifiedSender').map((call) => call.args), [[unverified.id]], 'only the unverified one is removed');
    assert.deepStrictEqual(createdSenders(api), [expectedSender('hello')], 'only that row is made again');
  });

  test('campaigns: a row\'s nickname on another address is replaced when unverified and warns when verified, for that row only', async () => {
    // The newsletter row's nickname holds an address from before the contact domain moved
    const squatted = (verified) => rowSenders().map((sender) => (sender.nickname === nicknameOf('newsletter')
      ? { id: 9376, nickname: sender.nickname, from_email: 'newsletter@old-domain.test', verified }
      : sender));

    const unverifiedApi = fakeSendgrid({ ...convergedResponses(), ...senderAccount(squatted(false)).responses });
    const replaced = await runService(brandConfig(), { sendgrid: unverifiedApi });

    assert.strictEqual(replaced.status, 'success', replaced.error);
    assert.deepStrictEqual(unverifiedApi.callsTo('deleteVerifiedSender').map((call) => call.args), [[9376]], 'the unverified squatter is removed');
    assert.deepStrictEqual(createdSenders(unverifiedApi), [expectedSender('newsletter')], 'and that row alone is made');

    const verifiedApi = fakeSendgrid({ ...convergedResponses(), ...senderAccount(squatted(true)).responses });
    const warned = await runService(brandConfig(), { sendgrid: verifiedApi });
    const identities = warned.output.senderIdentities;

    assert.strictEqual(warned.status, 'warned');
    assert.deepStrictEqual(verifiedApi.mutations(), [], 'a verified squatter is never deleted, and nothing else is written');
    assert.strictEqual(identities.newsletter.staleNickname, 'newsletter@old-domain.test', 'the warning is on the newsletter row');
    assert.deepStrictEqual(SENDER_KEYS.filter((key) => key !== 'newsletter' && identities[key]?.staleNickname), [], 'no other row warns');
  });

  test('campaigns: no brand.address and no prompt warns once and makes no sender', async () => {
    const api = fakeSendgrid({ ...convergedResponses(), ...senderAccount().responses });

    const result = await runService(brandConfig({ address: null }), { sendgrid: api });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.warned.filter((entry) => entry.operation === 'sender-identity').length, 1, 'one warning for the operation');
    assert.deepStrictEqual(api.callsTo('createVerifiedSender'), []);
  });

  test('campaigns: a missing brand.address is ASKED for once, behind ONE gate, and every row is made with it', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSendgrid({ ...convergedResponses(), ...senderAccount().responses });

    const tty = openTtyPrompt();
    try {
      const run = runService(brandConfig({ address: null }), { sendgrid: api, brandRoot });
      await tty.answer('Set up now?', '\r');                       // ONE gate for all five fields
      await tty.answer('Street address', '500 Fixture Ave\r');
      await tty.answer('City', 'Testville\r');
      await tty.answer('State / region', 'CA\r');
      await tty.answer('Postal code', '90210\r');
      await tty.answer('Country', 'USA\r');
      const result = await run;

      // A second ask would wait on keys never typed, so the run settling proves one ask
      assert.strictEqual(result.status, 'success', result.error);
      assert.deepStrictEqual(createdSenders(api), expectedSenders(SENDER_KEYS, {
        line1: '500 Fixture Ave', line2: '', city: 'Testville', region: 'CA', postalCode: '90210', country: 'USA',
      }), 'every row is made on the address just entered');
      // ...and it landed as ONE brand.address object, comments intact
      const written = readConfigSource(brandRoot);
      assert.match(written, /500 Fixture Ave/);
      assert.match(written, /Testville/);
      assert.match(written, /\/\/ stays single-quoted/);
    } finally {
      tty.close();
    }
  });

  test('campaigns: skipping the address gate keeps the CAN-SPAM warn and writes nothing', async () => {
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const api = fakeSendgrid({ ...convergedResponses(), getVerifiedSenders: [] });

    const tty = openTtyPrompt();
    try {
      const run = runService(brandConfig({ address: null }), { sendgrid: api, brandRoot });
      await tty.answer('Set up now?', `${DOWN_ARROW}\r`);                 // Skip for now
      const result = await run;

      assert.strictEqual(result.status, 'warned');
      assert.strictEqual(result.warned.filter((entry) => entry.operation === 'sender-identity').length, 1);
      assert.strictEqual(api.callsTo('createVerifiedSender').length, 0);
      assert.doesNotMatch(readConfigSource(brandRoot), /address/);
    } finally {
      tty.close();
    }
  });

  // ─── list ────────────────────────────────────────────────────────────────────
  test('campaigns: a configured listId is verified and kept', async () => {
    const api = fakeSendgrid({
      ...convergedResponses(),
      getList: { id: 'lst_cfg', name: 'Renamed In SendGrid' },
    });

    const result = await runService(brandConfig({ listId: 'lst_cfg' }), { sendgrid: api });

    assert.deepStrictEqual(api.callsTo('getList')[0].args, ['lst_cfg']);
    assert.strictEqual(api.callsTo('createList').length, 0);
    assert.strictEqual(result.state.listId, 'lst_cfg');
  });

  test('campaigns: a stale configured listId falls back to name lookup', async () => {
    const api = fakeSendgrid({
      ...convergedResponses(),
      getList: () => null,
      getListByName: { id: 'lst_2', name: BRAND_NAME },
    });

    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const result = await runService(brandConfig({ listId: 'lst_gone' }), { sendgrid: api, brandRoot });

    assert.deepStrictEqual(api.callsTo('getList')[0].args, ['lst_gone']);
    assert.strictEqual(result.state.listId, 'lst_2');
    assert.strictEqual(api.callsTo('createList').length, 0);

    const written = readConfigSource(brandRoot);
    assert.ok(written.includes('listId: "lst_2",'));
    assert.ok(written.includes("id: 'fixture-brand', // stays single-quoted"));
  });

  test('campaigns: no list anywhere → created and written into omega.json5', async () => {
    const api = fakeSendgrid({
      ...convergedResponses(),
      getListByName: () => undefined,
      createList: { id: 'lst_new', name: BRAND_NAME },
    });

    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const result = await runService(brandConfig(), { sendgrid: api, brandRoot });

    assert.deepStrictEqual(api.callsTo('createList')[0].args, [BRAND_NAME]);
    assert.strictEqual(result.state.listId, 'lst_new');
    assert.strictEqual(api.callsTo('getList').length, 0); // nothing known to verify

    const written = readConfigSource(brandRoot);
    assert.ok(written.includes('listId: "lst_new",'));
    assert.ok(written.includes('// Fixture Brand — hand-edited writeback target'));
  });

  test('campaigns: a config-known id writes nothing', async () => {
    // The group ids are in the file too, or the unsubscribe-groups op would land them
    const configuredRoot = makeBrandRoot(GROUPS_WRITEBACK_CONFIG);
    const before = readConfigSource(configuredRoot);
    await runService(brandConfig({ listId: 'lst_1', groups: GROUP_IDS }), { sendgrid: fakeSendgrid(convergedResponses()), brandRoot: configuredRoot });
    assert.strictEqual(readConfigSource(configuredRoot), before);
  });

  // ─── unsubscribe-groups ──────────────────────────────────────────────────────
  test('campaigns: the group table covers every key @omega.js/backend sends through', () => {
    // The keys are @omega.js/backend's SSOT; the names/descriptions are this
    // service's. A key with no row would send through a group nothing provisions.
    assert.deepStrictEqual(GROUP_KEYS, BACKEND_GROUP_KEYS);
    for (const key of BACKEND_GROUP_KEYS) {
      assert.ok(GROUP_DEFINITIONS[key].name, `${key} has a group name`);
      assert.ok(GROUP_DEFINITIONS[key].description, `${key} has a recipient-facing description`);
    }
    // Brand-neutral names: sibling brands on ONE account must match the same groups
    const names = BACKEND_GROUP_KEYS.map((key) => GROUP_DEFINITIONS[key].name);
    assert.strictEqual(new Set(names).size, names.length, 'group names are unique');
    assert.ok(!names.some((name) => name.includes(BRAND_NAME)), 'no brand name in a group name');
  });

  test('campaigns: an account with no groups gets all seven created, ids written to omega.json5', async () => {
    const created = [];
    const api = fakeSendgrid({
      ...convergedResponses(),
      getUnsubscribeGroups: [],
      createUnsubscribeGroup: (name, description) => {
        created.push({ name, description });
        return groupMade(name, description);
      },
    });

    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const result = await runService(brandConfig(), { sendgrid: api, brandRoot });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(created, GROUP_KEYS.map((key) => ({ name: GROUP_DEFINITIONS[key].name, description: GROUP_DEFINITIONS[key].description })));
    assert.deepStrictEqual(ended(result, 'unsubscribe-groups'), Array(GROUP_KEYS.length).fill('made'));

    const written = readConfigSource(brandRoot);
    for (const key of GROUP_KEYS) {
      assert.ok(written.includes(`${key}: ${GROUP_IDS[key]},`), `${key} id landed in omega.json5`);
    }
    assert.ok(written.includes('// Fixture Brand — hand-edited writeback target'));
  });

  test('unsubscribe-groups: one group of seven refused fails the step, and the ids of the other six are in omega.json5', async () => {
    const api = fakeSendgrid({
      ...convergedResponses(),
      getUnsubscribeGroups: [],
      createUnsubscribeGroup: (name, description) => (name === GROUP_DEFINITIONS.security.name ? refused() : groupMade(name, description)),
    });
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);

    const result = await runService(brandConfig(), { sendgrid: api, brandRoot });

    assertRefusedAlone(result, 'unsubscribe-groups', /access forbidden/);
    const written = readConfigSource(brandRoot);
    assert.deepStrictEqual(GROUP_KEYS.filter((key) => written.includes(`${key}: ${GROUP_IDS[key]},`)), GROUP_KEYS.filter((key) => key !== 'security'));
    assert.ok(!written.includes('security:'), 'the refused group has no id to write');
    assert.ok(api.callsTo('getEventWebhookSettings').length > 0, 'the last step ran');
  });

  test('campaigns: groups already on the account are matched by NAME, never recreated', async () => {
    // The sibling-brand case: another brand on this SendGrid account made them,
    // so this brand adopts the SAME ids instead of creating duplicates
    const api = fakeSendgrid(convergedResponses());

    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const result = await runService(brandConfig(), { sendgrid: api, brandRoot });

    assert.strictEqual(api.callsTo('createUnsubscribeGroup').length, 0);
    assert.strictEqual(result.changes, undefined);

    const written = readConfigSource(brandRoot);
    for (const key of GROUP_KEYS) {
      assert.ok(written.includes(`${key}: ${GROUP_IDS[key]},`), `${key} id landed in omega.json5`);
    }
  });

  test('campaigns: only the groups missing from the account are created', async () => {
    const present = GROUP_KEYS.filter((key) => key !== 'security' && key !== 'internal');
    const api = fakeSendgrid({
      ...convergedResponses(),
      getUnsubscribeGroups: accountGroups(present),
      createUnsubscribeGroup: groupMade,
    });

    await runService(brandConfig(), { sendgrid: api, brandRoot: makeBrandRoot(WRITEBACK_CONFIG) });

    assert.deepStrictEqual(api.callsTo('createUnsubscribeGroup').map((c) => c.args[0]), [GROUP_DEFINITIONS.security.name, GROUP_DEFINITIONS.internal.name]);
  });

  // ─── custom-fields ───────────────────────────────────────────────────────────
  test('campaigns: the two name fields SendGrid stores natively are never custom fields', async () => {
    // First/last name live in SendGrid's RESERVED contact columns, native on its
    // provider row, so the one `fieldsForProvider()` derivation leaves them out on
    // BOTH sides: never provisioned here, never written by the contact sync.
    const names = SENDGRID_FIELDS.map((field) => field.name);
    assert.ok(!names.includes('user_personal_name_first'), `the first-name field is native, got ${names.join(', ')}`);
    assert.ok(!names.includes('user_personal_name_last'), `the last-name field is native, got ${names.join(', ')}`);

    // And an account carrying that view converges with nothing created — the two
    // names are not missing fields, they are fields SendGrid owns
    const api = fakeSendgrid(convergedResponses());

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('createCustomField'), []);
  });

  test('campaigns: missing and type-mismatched fields are created/recreated from the SSOT', async () => {
    const converged = convergedResponses().getCustomFields;
    const initial = converged.slice(1); // first field missing
    initial[0] = { ...initial[0], field_type: 'Text' === initial[0].field_type ? 'Number' : 'Text' }; // second mismatched

    let reads = 0;
    const api = fakeSendgrid({
      ...convergedResponses(),
      getCustomFields: () => (reads += 1) === 1 ? structuredClone(initial) : structuredClone(converged),
      deleteCustomField: null,
      createCustomField: { id: 'f_new' },
    });

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('deleteCustomField')[0].args, [initial[0].id]);
    assert.strictEqual(api.callsTo('createCustomField').length, 2); // the missing one + the recreated one
    assert.deepStrictEqual(ended(result, 'custom-fields'), ['made', 'made'], 'one change for each field');
  });

  test('custom-fields: a field of the wrong type SendGrid will not remove fails the step, and is not made a second time', async () => {
    const [field, ...others] = convergedResponses().getCustomFields;
    const api = fakeSendgrid({
      ...convergedResponses(),
      getCustomFields: [{ ...field, field_type: 'Date' }, ...others],
      deleteCustomField: refused,
      createCustomField: { id: 'f_new' },
    });

    const result = await runService(brandConfig(), { sendgrid: api });

    assertRefusedAlone(result, 'custom-fields', /access forbidden/);
    assert.deepStrictEqual(api.callsTo('deleteCustomField').map((call) => call.args), [[field.id]]);
    assert.deepStrictEqual(api.callsTo('createCustomField'), []);
  });

  // ─── segments ────────────────────────────────────────────────────────────────
  test('campaigns: stale segments PATCH in place, missing ones are created, this brand\'s __temp_ orphans are swept', async () => {
    const list = convergedResponses().getSegments;
    const initial = [{ id: 'tmp1', name: '__temp_fixture-brand_1765700000000' }, ...list.slice(1)]; // segment 0 missing
    const expectedDsl = (i) => buildQueryDsl(SENDGRID_SEGMENTS[i].conditions, SENDGRID_SEGMENTS[i].logic);

    let reads = 0;
    const api = fakeSendgrid({
      ...convergedResponses(),
      ...staleSegment('seg1'),
      getSegments: () => (reads += 1) === 1 ? structuredClone(initial) : structuredClone(list),
      updateSegment: {},
      deleteSegment: null,
      createSegment: { id: 'seg_new' },
    });

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('deleteSegment')[0].args, ['tmp1']);
    assert.deepStrictEqual(api.callsTo('updateSegment')[0].args, ['seg1', SENDGRID_SEGMENTS[1].name, expectedDsl(1)]);
    assert.deepStrictEqual(api.callsTo('createSegment')[0].args, [SENDGRID_SEGMENTS[0].name, expectedDsl(0)]);
  });

  test('segments: an account with none gets every group of the brand but the test one', async () => {
    const made = [];
    const api = fakeSendgrid({
      ...convergedResponses(),
      getSegments: () => made.map((name, i) => ({ id: `seg${i}`, name })),
      createSegment: (name) => { made.push(name); return { id: `seg${made.length}`, name }; },
    });

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'success', JSON.stringify(result.failed));
    // Beehiiv keeps all of them
    const everyGroup = segmentsFor('beehiiv', brandConfig()).map(({ name }) => name);
    assert.deepStrictEqual(everyGroup.filter((name) => !made.includes(name)), [`test_admin support@${DOMAIN}`]);
    assert.deepStrictEqual(made.filter((name) => !everyGroup.includes(name)), []);
  });

  // Another brand on the account, on an older omega, may still send its tests to it
  test('segments: an old test_admin that asks for another address is left as it is, and all are said to exist', async (t) => {
    const lines = captureConsole(t);
    const { getSegments: listed, getSegment } = convergedResponses();
    const api = fakeSendgrid({
      ...convergedResponses(),
      getSegments: [...listed.filter(({ name }) => name !== 'test_admin'), { id: 'seg_old', name: 'test_admin' }],
      getSegment: (id) => (id === 'seg_old'
        ? { id, name: 'test_admin', query_dsl: 'SELECT contact_id, updated_at FROM contact_data WHERE email = \'stranger@other-company.test\'' }
        : getSegment(id)),
    });

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.deepStrictEqual(api.mutations(), []);
    assert.strictEqual(result.status, 'success');
    assert.ok(lines.map(stripVTControlCharacters).some((line) => /All \d+ segments exist/.test(line)), lines.join('\n'));
  });

  test('segments: SendGrid refusing the change itself (400) gets the segment deleted and made again, and a busy or broken one (429, 500) leaves it as it is', async (t) => {
    const errors = (message) => ({ errors: [{ field: null, message }] });
    // The client calls the global fetch, which has no seam: one answer for each run below
    t.mock.method(globalThis, 'fetch', await liveSite(t, {
      'https://api.sendgrid.com/v3/marketing/segments/2.0/seg2': [
        { status: 429, body: errors('too many requests') },
        { status: 500, body: errors('internal server error') },
        { status: 400, body: errors('this segment cannot be updated') },
      ],
    }));
    const client = new SendGridAPI({ apiKey: 'sg-made-up' });
    const api = fakeSendgrid({
      ...convergedResponses(),
      ...staleSegment('seg2'),
      updateSegment: (...args) => client.updateSegment(...args),
      deleteSegment: null,
      createSegment: { id: 'seg_recreated' },
    });

    for (const reason of [/too many requests/, /internal server error/]) {
      assertRefusedAlone(await runService(brandConfig(), { sendgrid: api }), 'segments', reason);
    }
    assert.deepStrictEqual([api.callsTo('deleteSegment'), api.callsTo('createSegment')], [[], []]);

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(ended(result, 'segments'), ['made']);
    assert.deepStrictEqual(api.callsTo('deleteSegment').map((call) => call.args), [['seg2']]);
    assert.deepStrictEqual(api.callsTo('createSegment').map((call) => call.args[0]), ['subscription_trialing']);
  });

  test('segments: a stale one that asks for a field SendGrid refused is left as it is, and a line names the field it waits for', async (t) => {
    const lines = captureConsole(t);
    const api = fakeSendgrid({
      ...convergedResponses(),
      ...staleSegment('seg2'),
      getCustomFields: convergedResponses().getCustomFields.filter(({ name }) => name !== 'user_subscription_trialing'),
      createCustomField: refused,
      updateSegment: {},
      deleteSegment: null,
      createSegment: { id: 'seg_recreated' },
    });

    const result = await runService(brandConfig(), { sendgrid: api });

    assertRefusedAlone(result, 'custom-fields', /access forbidden/);
    assert.deepStrictEqual(api.mutations().map(({ method }) => method), ['createCustomField'], 'no segment is changed, deleted or made');
    // The field's own step names it too, so only what is printed after it counts
    const printed = lines.map(stripVTControlCharacters);
    const after = printed.slice(printed.findIndex((line) => line.trim() === '→ segments'));
    assert.ok(after.some((line) => line.includes('user_subscription_trialing')), after.join('\n'));
  });

  // Another brand on the account may be sending with its temp segment right now
  test('campaigns: the sweep deletes this brand\'s leftover segments only', async () => {
    const api = leftoverAccount([
      { id: 'tmp-own', name: '__temp_fixture-brand_1765700000001' },
      { id: 'tmp-other', name: '__temp_other-brand_1765700000002' },
      { id: 'tmp-prefix', name: '__temp_fixture-brand-eu_1765700000003' },
    ]);

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('deleteSegment').map((call) => call.args[0]), ['tmp-own']);
  });

  test('campaigns: a dry run\'s removed line names this brand\'s leftover segments alone', async (t) => {
    const api = leftoverAccount([
      { id: 'tmp-own', name: '__temp_fixture-brand_1765700000001' },
      { id: 'tmp-other', name: '__temp_other-brand_1765700000002' },
      { id: 'tmp-prefix', name: '__temp_fixture-brand-eu_1765700000003' },
    ]);
    const lines = captureConsole(t);

    await runService(brandConfig(), { sendgrid: api, options: { dryRun: true } });

    assert.deepStrictEqual(api.mutations(), []);
    assert.deepStrictEqual(removedNames(lines), [['__temp_fixture-brand_1765700000001']]);
  });

  test('campaigns: a temp segment name the backend builds is one the sweep takes', async () => {
    const { tempSegmentPrefix } = require('@omega.js/backend/lib/email-constants');
    const api = leftoverAccount([{ id: 'tmp-built', name: `${tempSegmentPrefix('fixture-brand')}1765700000004` }]);

    await runService(brandConfig(), { sendgrid: api });

    assert.deepStrictEqual(api.callsTo('deleteSegment').map((call) => call.args[0]), ['tmp-built']);
  });

  // ─── event-webhook ───────────────────────────────────────────────────────────
  test('campaigns: a missing OMEGA_WEBHOOK_KEY is MINTED in place — the webhook is managed, never skipped', async () => {
    const api = fakeSendgrid({ ...convergedResponses(), updateEventWebhookSettings: {} });

    const env = ownEnv(['OMEGA_WEBHOOK_KEY']);

    await runService(brandConfig(), { sendgrid: api, options: { env } });

    // OMEGA mints its own key, so the run never steps aside for it
    const minted = env.OMEGA_WEBHOOK_KEY;
    assert.match(minted, /^[A-Za-z0-9_-]{43}$/);
    // ...and the freshly minted key is what the forwarder URL is built from
    assert.strictEqual(api.callsTo('getEventWebhookSettings').length, 1);
    assert.deepStrictEqual(api.callsTo('updateEventWebhookSettings').map((c) => c.args), [
      [{ url: `https://api.${DOMAIN}/omega/marketing/webhook/forward?provider=sendgrid&key=${minted}` }],
    ]);
  });

  test('campaigns: the Event Webhook setup called with no OMEGA_WEBHOOK_KEY throws, naming the campaigns setup', async () => {
    const ensureEventWebhook = require('../../../src/services/campaigns/ensure/event-webhook.js');

    await assert.rejects(ensureEventWebhook({
      brandId: 'fixture-brand',
      brandConfig: brandConfig(),
      options: { env: ownEnv(['OMEGA_WEBHOOK_KEY']) },
      sendgridApi: fakeSendgrid(convergedResponses()),
      domain: DOMAIN,
      serviceData: {},
    }), { message: 'OMEGA_WEBHOOK_KEY absent after the campaigns setup ran: its REQUIRES entry or its requestServiceInput call is missing' });
  });

  test('campaigns: a company that resolved no url → nothing to point the webhook at', async () => {
    const api = fakeSendgrid(convergedResponses());

    const result = await runService(brandConfig({ company: { id: 'parent-brand', url: null, images: {} } }), { sendgrid: api });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.callsTo('getEventWebhookSettings').length, 0);
  });

  test('campaigns: a company on a default Pages host points the Event Webhook at its project\'s Cloud Functions forwarder', async () => {
    const api = fakeSendgrid({ ...convergedResponses(), updateEventWebhookSettings: {} });

    const result = await runService(
      brandConfig({ company: { id: 'parent-brand', url: 'https://parent-org.github.io/parent-brand-web', images: {}, cloud: { config: { projectId: 'parent-app' } } } }),
      { sendgrid: api },
    );

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('updateEventWebhookSettings')[0].args[0], {
      url: `https://us-central1-parent-app.cloudfunctions.net/omega_api/omega/marketing/webhook/forward?provider=sendgrid&key=${WEBHOOK_KEY}`,
    });
  });

  test('campaigns: a company on a default Pages host with no project id is no forwarder to point the Event Webhook at', async () => {
    const api = fakeSendgrid(convergedResponses());

    const result = await runService(brandConfig({ company: { id: 'parent-brand', url: 'https://parent-org.github.io/parent-brand-web', images: {}, cloud: { config: {} } } }), { sendgrid: api });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.callsTo('getEventWebhookSettings').length, 0, 'never api.parent-org.github.io, a host nobody serves');
  });

  test('campaigns: company.webhooks = false is the deliberate account opt-out', async () => {
    // The playground's real state: the SendGrid ACCOUNT is shared with brands
    // this walk does not own, and its one account-level webhook is theirs.
    const api = fakeSendgrid(convergedResponses());

    const result = await runService(brandConfig({ webhooks: false }), { sendgrid: api });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(api.callsTo('getEventWebhookSettings').length, 0);
  });

  test('campaigns: webhook drift is patched with the minimum diff against the parent forwarder', async () => {
    const parentUrl = `https://api.parent-brand.test/omega/marketing/webhook/forward?provider=sendgrid&key=${WEBHOOK_KEY}`;
    const api = fakeSendgrid({
      ...convergedResponses(),
      getEventWebhookSettings: {
        enabled: true, url: 'https://old.example.com/hook',
        bounce: true, dropped: false, spam_report: true, unsubscribe: true, group_unsubscribe: true,
      },
      updateEventWebhookSettings: {},
    });

    const result = await runService(brandConfig({ company: { id: 'parent-brand', url: 'https://parent-brand.test', images: {} } }), { sendgrid: api });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(api.callsTo('updateEventWebhookSettings')[0].args[0], { url: parentUrl, dropped: true });
  });

  test('event-webhook: a refusal that repeats the address shows its key in no line, no reason and no change', async (t) => {
    const lines = captureConsole(t, ['log', 'warn', 'error']);
    const api = fakeSendgrid({
      ...convergedResponses(),
      getEventWebhookSettings: { ...convergedResponses().getEventWebhookSettings, url: 'https://old.example.com/hook' },
      updateEventWebhookSettings: ({ url }) => { throw new Error(`SendGrid API error (400): Webhook at '${url}' already exists. Please provide a unique URL.`); },
    });

    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(api.callsTo('updateEventWebhookSettings')[0].args[0].url, WEBHOOK_URL, 'SendGrid was sent the key');
    assertRefusedAlone(result, 'event-webhook', /already exists/);
    assert.deepStrictEqual([...lines, JSON.stringify(result)].filter((text) => text.includes(WEBHOOK_KEY)), []);
  });

  // ─── no person ───────────────────────────────────────────────────────────────
  test('campaigns: the walk has no contact-person operation and converges without a person', async () => {
    assert.strictEqual(OPERATIONS.campaigns.map((operation) => operation.name).includes('contact-person'), false);

    const api = fakeSendgrid(convergedResponses());
    const result = await runService(brandConfig(), { sendgrid: api });

    assert.strictEqual(result.status, 'success', result.error);
    assert.deepStrictEqual(api.mutations(), []);
  });

  // ─── Dry-run ─────────────────────────────────────────────────────────────────
  test('campaigns: a dry run of a brand with everything still to make writes nothing, and each change is one "would" line and one planned entry', async (t) => {
    const api = fakeSendgrid({
      ...convergedResponses(),
      getAuthenticatedDomains: [],
      getBrandedLinks: [],
      getVerifiedSenders: [],
      getListByName: () => undefined,
      getUnsubscribeGroups: [],
      getCustomFields: [],
      getSegments: [{ id: 'tmp1', name: '__temp_fixture-brand_1765700000000' }],
      getEventWebhookSettings: { enabled: false, url: '', bounce: false, dropped: false, spam_report: false, unsubscribe: false, group_unsubscribe: false },
    });
    const cf = fakeCf();
    const brandRoot = makeBrandRoot(WRITEBACK_CONFIG);
    const lines = captureConsole(t);

    const result = await runService(brandConfig(), { sendgrid: api, cloudflare: cf, brandRoot, options: { dryRun: true } });

    assert.deepStrictEqual(api.mutations(), []);
    assert.deepStrictEqual(cf.writes(), []);
    assert.strictEqual(readConfigSource(brandRoot), WRITEBACK_CONFIG);

    const planned = Object.groupBy(result.changes, ({ operation }) => operation);
    // The first step only reads what the key may do
    assert.deepStrictEqual(Object.keys(planned), OPERATIONS.campaigns.map(({ name }) => name).filter((name) => name !== 'permissions'), 'every other step plans a change');
    assert.deepStrictEqual([...new Set(ended(result))], ['planned']);
    assert.deepStrictEqual(unsaid(result, lines), []);

    assert.strictEqual(planned['sender-identity'].length, SENDER_KEYS.length, 'one for each row');
    assert.strictEqual(planned['custom-fields'].length, SENDGRID_FIELDS.length, 'one for each field');
    assert.strictEqual(planned.segments.length, SENDGRID_SEGMENTS.length + 1, 'one for each segment, and the leftover');
    const groups = planned['unsubscribe-groups'].map(({ what }) => what);
    assert.strictEqual(groups.length, GROUP_KEYS.length);
    assert.deepStrictEqual(GROUP_KEYS.filter((key) => !groups.some((what) => what.includes(GROUP_DEFINITIONS[key].name))), [], 'each group is named');
  });

  // ─── domain-auth: interactive validation poll ────────────────────────────────
  test('campaigns: interactive run polls validation until DNS propagates', async () => {
    let validations = 0;
    const api = fakeSendgrid({
      ...convergedResponses(),
      getAuthenticatedDomains: [],
      authenticateDomain: { id: 111, domain: DOMAIN, dns: DNS_FIXTURE },
      validateDomain: () => {
        validations++;
        return structuredClone(validations === 1 ? VALIDATION_PENDING : VALIDATION_OK);
      },
    });
    const cf = fakeCf();
    const tty = openTtyPrompt();

    try {
      const result = await runService(brandConfig(), { sendgrid: api, cloudflare: cf });

      assert.strictEqual(result.status, 'success');
      assert.strictEqual(result.output.domainAuth.valid, true);
      assert.strictEqual(validations, 2); // initial attempt + the poll's first re-check
    } finally {
      tty.close();
    }
  });
});
