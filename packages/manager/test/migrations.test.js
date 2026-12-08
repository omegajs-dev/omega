/**
 * Migrations service tests — the notifications, users, orders,
 * payments-intents and payment-provider (#428) migrations against a
 * method-level recording fake of the
 * FirestoreREST client (and the auth admin for orphan detection), with the
 * fix pipeline, conflict resolution, and REST patch construction real.
 * Proves the --migration gating (flag, name filter, shared-project and
 * service-account skips), pinned patch payloads for the legacy transforms
 * (including the #384 attribution fold on all four surfaces), orphan
 * deletion, the converged zero-mutation no-op, the warned status on write
 * failures and schema-invalid docs, --ids / --limit / pagination behavior,
 * before/after snapshots under .omega/migrations/, and the --execute write
 * gate: a run without it audits and mutates nothing.
 */
const assert = require('node:assert/strict');
const { describe, test, mock } = require('@omega.js/devkit/test');
const { join } = require('node:path');
const jetpack = require('fs-jetpack');

const { SERVICE_ORDER, OPERATIONS } = require('../src/config.js');
const { FieldValue } = require('../src/services/migrations/lib/migration-runner.js');
const { validateDocument } = require('../src/services/migrations/lib/schema-validator.js');
const { createSanitizeFix } = require('../src/services/migrations/lib/sanitize-strings.js');
const { createMetadataFix } = require('../src/services/migrations/lib/ensure-metadata.js');
const { createAttributionFoldFix } = require('../src/services/migrations/lib/attribution-touch.js');
const { DEFAULT_USER } = require('../src/services/migrations/lib/user-schema.js');
const {
  CREATION_TIME, USER_RECORD, tsObj, stageBrand, brandConfig,
  fakeAuth, fakeFirestore, collectionOf, runService, convergedUser,
} = require('./lib/migrations-fixtures.js');

/** A notifications doc already in the canonical shape (client keys in DEFAULT order). */
function convergedNotification(id = 'notif-1') {
  return {
    id,
    createTime: '2023-05-01T00:00:00.000000Z',
    updateTime: '2023-06-01T00:00:00.000000Z',
    data: {
      token: 'tok-1',
      owner: 'uid-1',
      tags: ['news'],
      attribution: {},
      metadata: { created: tsObj('2023-05-01T00:00:00.000Z'), updated: tsObj('2023-06-01T00:00:00.000Z') },
      context: {
        client: {
          language: 'en', mobile: false, device: null, platform: 'MacIntel', browser: null,
          vendor: null, runtime: null, userAgent: 'UA', url: 'https://fixture-brand.test/',
        },
      },
    },
  };
}

/** The pre-#384 attribution: one `utm` blob, last-tagged-wins, no first/last touch. */
function legacyAttribution() {
  return {
    affiliate: {
      code: 'AFF1234',
      timestamp: '2024-02-01T00:00:00.000Z',
      url: 'https://fixture-brand.test/?aff=AFF1234',
      page: '/',
    },
    utm: {
      tags: { utm_source: 'newsletter', utm_medium: 'email' },
      timestamp: '2024-02-02T00:00:00.000Z',
      url: 'https://fixture-brand.test/pricing?utm_source=newsletter',
      page: '/pricing',
    },
  };
}

/** The touch that blob folds into — no clickIds/referrer husks, they were never captured. */
function foldedTouch() {
  return {
    tags: { utm_source: 'newsletter', utm_medium: 'email' },
    referrer: null,
    url: 'https://fixture-brand.test/pricing?utm_source=newsletter',
    page: '/pricing',
    timestamp: '2024-02-02T00:00:00.000Z',
  };
}

// ─── connections keyed by identity id ───

const GOOGLE_RECORD = () => ({ type: 'oauth2', token: { refresh_token: 'r-1' }, identity: { id: 'google-sub-1', sub: 'google-sub-1', email: 'g@example.com' } });
const KICK_RECORD = () => ({ type: 'oauth2', token: { refresh_token: 'r-2' }, identity: { user_id: 8675309, name: 'ianwieds' } });

/** The document one patchDoc leaves: every masked path set from the body, or deleted. */
function patched(data, [, sets, mask]) {
  const after = structuredClone(data);

  for (const dotted of mask) {
    const parts = dotted.split('.');
    const leaf = parts.pop();
    const parent = parts.reduce((node, part) => (node[part] ??= {}), after);
    const value = parts.reduce((node, part) => node?.[part], sets)?.[leaf];

    if (value === undefined) {
      delete parent[leaf];
    } else {
      parent[leaf] = structuredClone(value);
    }
  }

  return after;
}

async function runUsers(doc, { execute = true } = {}) {
  const firestore = collectionOf([doc]);
  const result = await runService(brandConfig(), {
    auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute },
  });

  return { result, firestore };
}

// ─── Orders / payments-intents migrations ────────────────────────────────────

/** A payments-orders or payments-intents doc carrying an attribution object. */
function paymentDoc(id, attribution) {
  return {
    id,
    createTime: '2024-02-02T00:00:00.000000Z',
    updateTime: '2024-02-02T00:00:00.000000Z',
    data: { id, owner: 'uid-1', attribution },
  };
}

// ─── payment-provider migration (#428) ───────────────────────────────────────

/** A doc in any payment-touching collection, carrying whatever provider shape. */
function providerDoc(collection, id, fields) {
  return {
    id,
    createTime: '2024-02-02T00:00:00.000000Z',
    updateTime: '2024-02-02T00:00:00.000000Z',
    data: { id, ...fields },
  };
}

/** Run ONLY the payment-provider migration, with one collection stocked. */
async function runProviderMigration(docsByCollection, options = {}) {
  const firestore = fakeFirestore({
    countDocs: (collection) => (docsByCollection[collection] || []).length,
    listDocs: (collection) => ({ docs: docsByCollection[collection] || [], nextPageToken: null }),
    patchDoc: {},
  });

  const result = await runService(brandConfig(), {
    ...options,
    auth: fakeAuth({}),
    firestore,
    options: { migration: 'payment-provider', ...(options.options || {}) },
  });

  return { result, firestore };
}

// ─── state-retirement (#434): the LOCAL migration ────────────────────────────

const stateRetirement = require('../src/services/migrations/ensure/state-retirement.js');

const FIXTURE_STATE = {
  edge: { zoneId: 'zone-abc' },
  repo: { repo: { fullName: 'org/fixture', htmlUrl: 'https://github.com/org/fixture', private: false } },
  search: { propertyUrl: 'sc-domain:fixture-brand.test', permissionLevel: 'siteOwner', gaLinked: true },
  analytics: {
    streams: {
      web: { streamId: '111', measurementId: 'G-WEB', apiSecret: 'web-secret', uri: 'https://fixture-brand.test' },
      backend: { streamId: '222', measurementId: 'G-API', apiSecret: 'api-secret', uri: 'https://api.fixture-brand.test' },
    },
    firebaseLink: { propertyId: '999', linked: true },
  },
  payment: {
    stripeAccountId: 'acct_1',
    radarConfirmed: true,
    disputesConfirmed: false,
    stripeProducts: { premium: 'prod_1' },
    paypalProducts: { premium: 'PROD-1' },
  },
  cloud: {
    sdkConfig: { apiKey: 'key-1', projectId: 'fixture-project', measurementId: '' },
    authentication: { oauthRedirectsConfigured: true },
    cloudMessaging: { vapidPublicKey: 'B-public', vapidPrivateKey: 'private-half' },
    billing: { enabled: true },
  },
  campaigns: { listId: 'list-1', listName: 'Fixture Brand' },
  newsletter: { publicationId: 'pub-1' },
  monitoring: { org: 'fixture-org', projectMap: { web: { id: '1', slug: 'fixture-web' } } },
  captcha: { domainsConfirmed: ['fixture-brand.test', 'www.fixture-brand.test'] },
};

const RETIREMENT_CONFIG_SOURCE = [
  '{',
  '  brand: {',
  '    id: "fixture-brand",',
  '  },',
  '  payment: {',
  '    products: [',
  '      { id: "premium", name: "Premium" },',
  '    ],',
  '  },',
  '}',
  '',
].join('\n');

// The same catalog the source above authors — planMoves reads it to know a
// [id=…] edit path has something to address
const RETIREMENT_CONFIG = { payment: { products: [{ id: 'premium', name: 'Premium' }] } };

function stageRetirementBrand({ state = FIXTURE_STATE } = {}) {
  const root = stageBrand();
  jetpack.write(join(root, 'config', 'omega.json5'), RETIREMENT_CONFIG_SOURCE);
  if (state) {
    jetpack.write(join(root, '.omega', 'state.json'), state, { jsonIndent: 2 });
  }
  return root;
}

function runRetirement(root, options = {}) {
  return stateRetirement({ brandRoot: root, brandConfig: RETIREMENT_CONFIG, options });
}

// ─── targets-rename (#443): the other LOCAL migration ────────────────────────

const targetsRename = require('../src/services/migrations/ensure/targets-rename.js');

/**
 * A brand monorepo on disk: a root manifest with the given workspaces globs,
 * and target dirs under `apps/`, `targets/`, or both.
 */
function stageRenameBrand({ apps = null, targets = null, workspaces = ['apps/*'] } = {}) {
  const root = stageBrand();

  jetpack.write(join(root, 'package.json'), `${JSON.stringify({ name: 'fixture-brand', private: true, workspaces }, null, 2)}\n`);

  for (const [dir, names] of [['apps', apps], ['targets', targets]]) {
    for (const name of names || []) {
      jetpack.write(join(root, dir, name, 'package.json'), `${JSON.stringify({ name })}
`);
    }
  }

  return root;
}

const readManifest = (root) => jetpack.read(join(root, 'package.json'), 'json');

const runRename = (root, options = {}) => targetsRename({ brandRoot: root, options });

// ─── platform-names (#867): the third LOCAL migration ────────────────────────

const platformNames = require('../src/services/migrations/ensure/platform-names.js');

const runPlatformNames = (root, options = {}) => platformNames({ brandRoot: root, options });

/** A brand whose config (and optionally a target's own) still says `win`/`snap`. */
function stagePlatformBrand({ brand = null, target = null, icons = [] } = {}) {
  const root = stageBrand();

  if (brand) jetpack.write(join(root, 'config', 'omega.json5'), brand);
  if (target) jetpack.write(join(root, 'targets', 'desktop', 'config', 'omega.json5'), target);
  for (const dir of icons) jetpack.write(join(root, dir, 'config', 'icons', 'macos', 'icon.png'), 'png-bytes');

  return root;
}

const readJson5 = (file) => require('json5').parse(jetpack.read(file));

describe('migrations', () => {
  // ─── Registry / sentinel / lib units ─────────────────────────────────────────
  test('migrations: registered after account, before bookmark, with every collection handler', () => {
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('account') + 1], 'migrations');
    assert.strictEqual(SERVICE_ORDER[SERVICE_ORDER.indexOf('migrations') + 1], 'bookmark');
    assert.deepStrictEqual(OPERATIONS.migrations.map((o) => o.name), ['targets-rename', 'platform-names', 'notifications', 'users', 'orders', 'payments-intents', 'payment-provider', 'state-retirement']);
    // the three LOCAL migrations: the brand's own files, not Firestore
    assert.deepStrictEqual(OPERATIONS.migrations.filter((o) => o.local).map((o) => o.name), ['targets-rename', 'platform-names', 'state-retirement']);
  });

  test('migrations: FieldValue.delete() is a stable identity sentinel', () => {
    assert.strictEqual(FieldValue.delete(), FieldValue.delete());
  });

  test('schema-validator: type, required, nullable, and array item checks with dotted paths', () => {
    const schema = {
      token: { type: 'string', required: true },
      owner: { type: 'string', required: true, nullable: true },
      tags: { type: 'array', required: true, itemType: 'string' },
      metadata: {
        type: 'object',
        required: true,
        properties: { created: { type: 'object', required: true } },
      },
    };

    assert.deepStrictEqual(validateDocument({ token: 't', owner: null, tags: ['a'], metadata: { created: {} } }, schema), { valid: true, errors: [] });

    const result = validateDocument({ token: null, tags: ['a', 7], metadata: {} }, schema);
    assert.strictEqual(result.valid, false);
    assert.deepStrictEqual(result.errors.map((e) => [e.field, e.message]), [
      ['token', 'Expected string, got null (field is not nullable)'],
      ['owner', 'Missing required field'],
      ['tags[1]', 'Array item expected string, got number'],
      ['metadata.created', 'Missing required field'],
    ]);
  });

  test('sanitize fix: trims nested strings and array items, no-ops on clean docs', () => {
    const fix = createSanitizeFix();

    assert.strictEqual(fix({ name: 'clean', nested: { ok: 'yes' }, tags: ['a'] }), null);

    const updates = fix({ name: '  padded  ', nested: { ok: 'yes', bad: 'x ' }, tags: [' t1', 't2'] });
    const logs = updates.__logs__;
    delete updates.__logs__;
    assert.deepStrictEqual(updates, { name: 'padded', 'nested.bad': 'x', tags: ['t1', 't2'] });
    assert.strictEqual(logs.length, 3);
  });

  test('metadata fix: moves legacy fields, falls back to server times, no-ops when converged', () => {
    const fix = createMetadataFix({ legacyCreatedFields: ['created'], legacyUpdatedFields: ['updated'] });
    const doc = { id: 'd1', createTime: '2023-01-15T12:00:00.500000Z', updateTime: '2023-02-01T00:00:00.000000Z' };

    // Legacy fields move into metadata.* and are deleted
    const created = tsObj('2022-01-01T00:00:00.000Z');
    const updated = tsObj('2022-06-01T00:00:00.000Z');
    assert.deepStrictEqual(fix({ created, updated }, doc), {
      'metadata.created': created,
      created: FieldValue.delete(),
      'metadata.updated': updated,
      updated: FieldValue.delete(),
    });

    // No legacy, no metadata → server timestamps (ISO strings, rounded UNIX)
    assert.deepStrictEqual(fix({}, doc), {
      'metadata.created': { timestamp: '2023-01-15T12:00:00.500Z', timestampUNIX: 1673784001 },
      'metadata.updated': { timestamp: '2023-02-01T00:00:00.000Z', timestampUNIX: 1675209600 },
    });

    // Already converged → no-op
    assert.strictEqual(fix({ metadata: { created, updated } }, doc), null);
  });

  test('attribution fold: the legacy utm blob becomes both touches, with no husks, and utm is dropped', () => {
    const fix = createAttributionFoldFix();

    assert.deepStrictEqual(fix({ attribution: legacyAttribution() }), {
      'attribution.first': foldedTouch(),
      'attribution.last': foldedTouch(),
      'attribution.utm': FieldValue.delete(),
    });

    // An untagged blob folds to a touch with no `tags` key at all — never `{}`
    const untagged = fix({ attribution: { utm: { tags: {}, timestamp: null, url: null, page: null } } });
    assert.deepStrictEqual(untagged['attribution.first'], {
      referrer: null, url: null, page: null, timestamp: null,
    });

    // The two touches are separate objects, not one shared reference
    const updates = fix({ attribution: legacyAttribution() });
    assert.notStrictEqual(updates['attribution.first'], updates['attribution.last']);
  });

  test('attribution fold: rebuilt, absent, and half-migrated docs are never re-folded', () => {
    const fix = createAttributionFoldFix();

    // Post-#384 doc → strict no-op
    assert.strictEqual(fix({ attribution: { affiliate: {}, first: foldedTouch(), last: foldedTouch() } }), null);

    // No attribution at all, or no legacy blob → no-op (nothing is synthesized)
    assert.strictEqual(fix({}), null);
    assert.strictEqual(fix({ attribution: {} }), null);
    assert.strictEqual(fix({ attribution: { affiliate: { code: 'AFF1234' } } }), null);

    // A doc carrying BOTH shapes keeps its touches — only the leftover blob goes
    assert.deepStrictEqual(fix({ attribution: { first: foldedTouch(), last: foldedTouch(), utm: { tags: { utm_source: 'stale' } } } }), {
      'attribution.utm': FieldValue.delete(),
    });
  });

  // ─── Setup / skip semantics ──────────────────────────────────────────────────
  test('migrations: no --migration flag skips the service', async () => {
    const result = await runService(brandConfig(), { options: {} });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /--migration flag not set/);
  });

  test('migrations: no backend target skips the service', async () => {
    const config = brandConfig();
    delete config.targets.backend;
    const result = await runService(config);
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /no backend target/);
  });

  test('migrations: shared Firebase project skips the service', async () => {
    const result = await runService(brandConfig({ cloud: { shared: true } }));
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /shared Firebase project/);
  });

  test('migrations: unknown --migration name skips with the available list', async () => {
    const result = await runService(brandConfig(), { options: { migration: 'nope' } });
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /migration "nope" not found/);
  });

  test('migrations: missing service account skips with firebase-service guidance', async () => {
    const result = await runService(brandConfig());
    assert.strictEqual(result.status, 'skipped');
    assert.match(result.reason, /\.omega\/secrets\/service-account\.json.*cloud service/);
  });

  test('migrations: --migration=<name> runs only that migration', async () => {
    const firestore = collectionOf([]);
    const auth = fakeAuth({});

    const result = await runService(brandConfig(), {
      auth, firestore, options: { migration: 'notifications' },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('countDocs').map((c) => c.args), [['notifications']]);
    assert.deepStrictEqual(auth.calls, []);
  });

  // ─── Notifications migration ─────────────────────────────────────────────────
  test('notifications: legacy doc converges in one pinned REST patch', async () => {
    const created = tsObj('2023-05-01T00:00:00.000Z');
    const updated = tsObj('2023-06-01T00:00:00.000Z');
    const doc = {
      id: 'notif-1',
      createTime: '2023-05-01T00:00:00.000000Z',
      updateTime: '2023-06-01T00:00:00.000000Z',
      data: {
        token: 'tok-1',
        uid: 'uid-1',
        tags: ['news'],
        created,
        updated,
        url: 'https://fixture-brand.test/page',
      },
    };
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'notifications', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [[
      'notifications/notif-1',
      {
        owner: 'uid-1',
        metadata: { created, updated },
        context: {
          client: {
            language: null, mobile: null, device: null, platform: null, browser: null,
            vendor: null, runtime: null, userAgent: null, url: 'https://fixture-brand.test/page',
          },
        },
        attribution: {},
      },
      ['uid', 'owner', 'metadata.created', 'created', 'metadata.updated', 'updated', 'context', 'url', 'attribution'],
    ]]);
    assert.deepStrictEqual(result.output.notifications, {
      totalDocs: 1,
      validDocs: 1,
      invalidDocs: 0,
      docsFixed: 1,
      docsDeleted: undefined,
      errors: undefined,
      errorDocIds: undefined,
      invalidDocIds: undefined,
    });
  });

  test('notifications: converged doc is a zero-mutation no-op', async () => {
    const firestore = collectionOf([convergedNotification()]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'notifications', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.mutations(), []);
    assert.strictEqual(result.output.notifications.docsFixed, 0);
    assert.strictEqual(result.output.notifications.validDocs, 1);
  });

  test('notifications: schema-invalid doc downgrades the service to warned', async () => {
    const doc = convergedNotification('notif-bad');
    delete doc.data.token;
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'notifications', execute: true },
    });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.output.notifications.invalidDocs, 1);
    assert.deepStrictEqual(result.output.notifications.invalidDocIds, ['notif-bad']);
  });

  test('notifications: a failed write is counted and downgrades to warned', async () => {
    const doc = convergedNotification('notif-1');
    doc.data.uid = 'uid-legacy';
    delete doc.data.owner;
    const firestore = collectionOf([doc], {
      patchDoc: () => { throw new Error('firestore unavailable'); },
    });

    const result = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'notifications', execute: true },
    });

    assert.strictEqual(result.status, 'warned');
    assert.strictEqual(result.output.notifications.errors, 1);
    assert.deepStrictEqual(result.output.notifications.errorDocIds, [
      { id: 'notif-1', errors: ['Write failed: firestore unavailable'] },
    ]);
  });

  test('migrations: the default pass audits — counted and snapshotted, never written; --execute is the write gate', async () => {
    const root = stageBrand();
    const legacyDoc = () => {
      const doc = convergedNotification('notif-1');
      doc.data.uid = 'uid-legacy';
      delete doc.data.owner;
      return doc;
    };

    // No flag: the same work is planned and recorded, and nothing is written
    const audit = collectionOf([legacyDoc()]);
    const result = await runService(brandConfig(), {
      root, auth: fakeAuth({}), firestore: audit, options: { migration: 'notifications' },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(audit.mutations(), []);
    assert.strictEqual(result.output.notifications.docsFixed, 1);

    const snapshots = jetpack.find(join(root, '.omega', 'migrations', 'notifications'), { matching: '*.json' });
    const docSnapshot = snapshots.find((p) => p.endsWith('notif-1.json'));
    const summary = snapshots.find((p) => p.endsWith('_summary.json'));
    assert.ok(docSnapshot && summary);
    const { before, after, fixed } = jetpack.read(docSnapshot, 'json');
    assert.strictEqual(before.uid, 'uid-legacy');
    assert.strictEqual(after.owner, 'uid-legacy');
    assert.strictEqual(fixed, true);
    assert.strictEqual(jetpack.read(summary, 'json').execute, false);

    // --execute: the only pass that reaches Firestore
    const executed = collectionOf([legacyDoc()]);
    await runService(brandConfig(), {
      auth: fakeAuth({}), firestore: executed, options: { migration: 'notifications', execute: true },
    });

    assert.deepStrictEqual(executed.of('patchDoc').map((c) => c.args[0]), ['notifications/notif-1']);

    // The manage-wide --dry-run vetoes --execute: both flags together never write
    const vetoed = collectionOf([legacyDoc()]);
    await runService(brandConfig(), {
      auth: fakeAuth({}), firestore: vetoed, options: { migration: 'notifications', execute: true, dryRun: true },
    });

    assert.deepStrictEqual(vetoed.mutations(), []);
  });

  test('notifications: the legacy utm blob folds into first/last in a pinned patch', async () => {
    const doc = convergedNotification('notif-1');
    doc.data.attribution = legacyAttribution();
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'notifications', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [[
      'notifications/notif-1',
      { attribution: { first: foldedTouch(), last: foldedTouch() } },
      ['attribution.first', 'attribution.last', 'attribution.utm'],
    ]]);
    assert.strictEqual(result.output.notifications.validDocs, 1);
  });

  test('notifications: fold and backfill never synthesize husks — a blob folds, a bare doc gets {}', async () => {
    // A doc with the blob keeps its folded touches; a doc with no attribution at
    // all gets the empty object, never a synthesized touch.
    const folded = convergedNotification('notif-blob');
    folded.data.attribution = { utm: legacyAttribution().utm };
    const bare = convergedNotification('notif-bare');
    delete bare.data.attribution;
    const firestore = collectionOf([folded, bare]);

    await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'notifications', execute: true },
    });

    const patches = new Map(firestore.of('patchDoc').map((c) => [c.args[0], c.args[1]]));
    assert.deepStrictEqual(patches.get('notifications/notif-blob').attribution.first, foldedTouch());
    assert.strictEqual('clickIds' in patches.get('notifications/notif-blob').attribution.first, false);
    assert.deepStrictEqual(patches.get('notifications/notif-bare').attribution, {});
  });

  // ─── Users migration ─────────────────────────────────────────────────────────
  test('users: orphaned doc (no auth record) is deleted with a snapshot', async () => {
    const root = stageBrand();
    const doc = { id: 'uid-ghost', createTime: '2024-01-01T00:00:00Z', updateTime: '2024-01-01T00:00:00Z', data: { auth: { uid: 'uid-ghost' } } };
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      root, auth: fakeAuth({ getUser: null }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('deleteDoc').map((c) => c.args), [['users/uid-ghost']]);
    assert.deepStrictEqual(firestore.of('patchDoc'), []);
    assert.strictEqual(result.output.users.docsDeleted, 1);

    const snapshot = jetpack.find(join(root, '.omega', 'migrations', 'users'), { matching: 'uid-ghost.json' })[0];
    assert.deepStrictEqual(jetpack.read(snapshot, 'json'), {
      before: { auth: { uid: 'uid-ghost' } },
      after: null,
      deleted: true,
    });
  });

  test('users: converged doc is a zero-mutation no-op that validates', async () => {
    const firestore = collectionOf([convergedUser()]);
    const auth = fakeAuth({ getUser: USER_RECORD });

    const result = await runService(brandConfig(), {
      auth, firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.mutations(), []);
    assert.deepStrictEqual(auth.of('getUser').map((c) => c.args), [['uid-1']]);
    assert.deepStrictEqual(result.output.users, {
      totalDocs: 1,
      validDocs: 1,
      invalidDocs: 0,
      docsFixed: 0,
      docsDeleted: undefined,
      errors: undefined,
      errorDocIds: undefined,
      invalidDocIds: undefined,
    });
  });

  test('users: legacy plan field is deleted in a pinned patch (subscription wins)', async () => {
    const doc = convergedUser();
    doc.data.plan = { id: 'legacy' };
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [['users/uid-1', {}, ['plan']]]);
  });

  test('users: flat subscription.id/name become subscription.product in a pinned patch', async () => {
    const doc = convergedUser();
    delete doc.data.subscription.product;
    doc.data.subscription.id = 'premium';
    doc.data.subscription.name = 'Premium';
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [[
      'users/uid-1',
      { subscription: { product: { id: 'premium', name: 'Premium' } } },
      ['subscription.product', 'subscription.id', 'subscription.name'],
    ]]);
    assert.strictEqual(result.output.users.validDocs, 1);
  });

  test('users: sparse doc gets the full @omega.js/account backfill with auth-reconciled metadata and consent', async () => {
    const doc = { id: 'uid-1', createTime: '2023-01-15T12:00:00.000000Z', updateTime: '2023-02-01T00:00:00.000000Z', data: {} };
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(result.output.users.docsFixed, 1);
    assert.strictEqual(result.output.users.validDocs, 1);

    const [docPath, sets, fieldPaths] = firestore.of('patchDoc')[0].args;
    assert.strictEqual(docPath, 'users/uid-1');

    // Dotted descendants were absorbed into their top-level ancestors
    assert.deepStrictEqual([...fieldPaths].sort(), [
      'activity', 'affiliate', 'api', 'attribution', 'auth', 'connections',
      'consent', 'flags', 'metadata.created', 'metadata.updated', 'owns', 'personal',
      'roles', 'subscription', 'trackingConsent', 'usage',
    ]);

    // Firebase Auth is canonical for identity and creation time
    assert.deepStrictEqual(sets.auth, { uid: 'uid-1', email: USER_RECORD.email, temporary: false });
    assert.deepStrictEqual(sets.metadata.created, tsObj(CREATION_TIME));
    assert.deepStrictEqual(sets.metadata.updated, tsObj('2023-02-01T00:00:00.000Z'));

    // Consent backfilled as an implicit signup grant at the reconciled creation time
    assert.strictEqual(sets.consent.legal.status, 'granted');
    assert.strictEqual(sets.consent.legal.grantedAt.timestampUNIX, tsObj(CREATION_TIME).timestampUNIX);
    assert.match(sets.consent.legal.grantedAt.text, /Fixture Brand's Terms of Service/);
    assert.strictEqual(sets.consent.marketing.status, 'granted');

    // Dynamic values generated per-doc
    assert.match(sets.affiliate.code, /^[0-9a-zA-Z]{7}$/);
    assert.match(sets.api.clientId, /^[0-9a-f-]{36}$/);
    assert.match(sets.api.privateKey, /^[0-9a-f]{64}$/);

    assert.deepStrictEqual(sets.subscription, DEFAULT_USER.subscription);
    assert.deepStrictEqual(sets.usage, {});
  });

  test('#788: users: oauth2 moves to connections, each record stamped with its kind', async () => {
    const doc = convergedUser();
    doc.data.oauth2 = {
      google: { token: { refresh_token: 'r-1' }, identity: { id: 'google-sub-1', email: 'g@example.com' } },
      discord: { token: { refresh_token: 'r-2' }, identity: { id: 'discord-1' } },
    };
    delete doc.data.connections;
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [[
      'users/uid-1',
      {
        connections: {
          google: { 'google-sub-1': { token: { refresh_token: 'r-1' }, identity: { id: 'google-sub-1', email: 'g@example.com' }, type: 'oauth2' } },
          discord: { 'discord-1': { token: { refresh_token: 'r-2' }, identity: { id: 'discord-1' }, type: 'oauth2' } },
        },
      },
      ['connections', 'oauth2'],
    ]]);
    assert.strictEqual(result.output.users.validDocs, 1);
  });

  test('#793: users: a moved record gets the identity.id the connections route matches on', async () => {
    // The lane matches a connection on `connections.<provider>.identity.id`
    // ([#793](https://github.com/Omega-JS-Stack/omega/issues/793)), and a legacy
    // record has whatever its provider answered: Google's `sub`, Kick's numeric
    // `user_id`. The move fills the id beside them and deletes nothing.
    const doc = convergedUser();
    doc.data.oauth2 = {
      google: { token: { refresh_token: 'r-1' }, identity: { sub: 'google-sub-1', email: 'g@example.com' } },
      kick: { token: { refresh_token: 'r-2' }, identity: { user_id: 8675309, name: 'ianwieds' } },
      twitch: { token: { refresh_token: 'r-3' }, identity: { id: 'twitch-1', login: 'ianwieds' } },
    };
    delete doc.data.connections;
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [[
      'users/uid-1',
      {
        connections: {
          google: { 'google-sub-1': { token: { refresh_token: 'r-1' }, identity: { sub: 'google-sub-1', email: 'g@example.com', id: 'google-sub-1' }, type: 'oauth2' } },
          kick: { 8675309: { token: { refresh_token: 'r-2' }, identity: { user_id: 8675309, name: 'ianwieds', id: '8675309' }, type: 'oauth2' } },
          twitch: { 'twitch-1': { token: { refresh_token: 'r-3' }, identity: { id: 'twitch-1', login: 'ianwieds' }, type: 'oauth2' } },
        },
      },
      ['connections', 'oauth2'],
    ]]);
  });

  test('#788: users: a document already moved is a zero-mutation no-op', async () => {
    const doc = convergedUser();
    doc.data.connections = { google: { 'google-sub-1': { token: { refresh_token: 'r-1' }, identity: { id: 'google-sub-1' }, type: 'oauth2' } } };
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.mutations(), []);
  });

  test('#793: users: a document already at connections still gains the identity.id it lacks', async () => {
    // The rename shipped before the id did, so a document moved by the #788 code
    // sits at `connections` with no `oauth2` left to trigger a move — and the
    // route matches on `connections.<provider>.identity.id`. The backfill runs
    // over the existing map too, and nothing is deleted.
    const doc = convergedUser();
    doc.data.connections = {
      google: { token: { refresh_token: 'r-1' }, identity: { sub: 'google-sub-1', email: 'g@example.com' }, type: 'oauth2' },
      kick: { token: { refresh_token: 'r-2' }, identity: { user_id: 8675309 }, type: 'oauth2' },
      twitch: { token: { refresh_token: 'r-3' }, identity: { id: 'twitch-1' }, type: 'oauth2' },
    };
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [[
      'users/uid-1',
      {
        connections: {
          google: { 'google-sub-1': { token: { refresh_token: 'r-1' }, identity: { sub: 'google-sub-1', email: 'g@example.com', id: 'google-sub-1' }, type: 'oauth2' } },
          kick: { 8675309: { token: { refresh_token: 'r-2' }, identity: { user_id: 8675309, id: '8675309' }, type: 'oauth2' } },
          twitch: { 'twitch-1': { token: { refresh_token: 'r-3' }, identity: { id: 'twitch-1' }, type: 'oauth2' } },
        },
      },
      ['connections'],
    ]], 'only `connections` is written: there is no oauth2 key to delete');
  });

  test('#793: users: a document whose connections need nothing is a zero-mutation no-op', async () => {
    const doc = convergedUser();
    doc.data.connections = {
      google: { 'google-sub-1': { token: { refresh_token: 'r-1' }, identity: { id: 'google-sub-1', sub: 'google-sub-1' }, type: 'oauth2' } },
    };
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.mutations(), [], 'a complete record is never rewritten');
  });

  test('#788: users: both keys present keeps connections and deletes oauth2 only', async () => {
    const doc = convergedUser();
    doc.data.connections = { google: { 'google-sub-1': { token: { refresh_token: 'current' }, identity: { id: 'google-sub-1' }, type: 'oauth2' } } };
    doc.data.oauth2 = {
      google: { token: { refresh_token: 'stale' }, identity: { id: 'google-sub-1' } },
      discord: { token: { refresh_token: 'r-2' }, identity: { id: 'discord-1' } },
    };
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [[
      'users/uid-1',
      {
        connections: {
          google: { 'google-sub-1': { token: { refresh_token: 'current' }, identity: { id: 'google-sub-1' }, type: 'oauth2' } },
          discord: { 'discord-1': { token: { refresh_token: 'r-2' }, identity: { id: 'discord-1' }, type: 'oauth2' } },
        },
      },
      ['connections', 'oauth2'],
    ]]);
  });

  test('#1061: users: an old one-level connection record moves under its identity id', async () => {
    // Kick's record predates `identity.id`: the earlier backfill fills it in, and
    // the move keys the record by it in the same run
    const doc = convergedUser();
    doc.data.connections = { google: GOOGLE_RECORD(), kick: KICK_RECORD() };

    const { result, firestore } = await runUsers(doc);

    assert.strictEqual(result.status, 'success');

    const patches = firestore.of('patchDoc').map((c) => c.args);

    assert.strictEqual(patches.length, 1, 'one write for the document');
    assert.strictEqual(patches[0][0], 'users/uid-1');
    assert.deepStrictEqual(patched(doc.data, patches[0]).connections, {
      google: { 'google-sub-1': GOOGLE_RECORD() },
      kick: { 8675309: { ...KICK_RECORD(), identity: { user_id: 8675309, name: 'ianwieds', id: '8675309' } } },
    }, 'each record sits one level down, under its identity id, its shape unchanged');
  });

  test('#1061: users: a second run of the connections move changes nothing', async () => {
    const doc = convergedUser();
    doc.data.connections = { google: GOOGLE_RECORD(), kick: KICK_RECORD() };

    const first = await runUsers(doc);
    const moved = { ...doc, data: patched(doc.data, first.firestore.of('patchDoc')[0].args) };

    assert.deepStrictEqual(Object.keys(moved.data.connections.google), ['google-sub-1'], 'the first run keyed the records');

    const { result, firestore } = await runUsers(moved);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.mutations(), [], 'a document in the keyed shape is never rewritten');
  });

  test('#1061: users: a record already keyed by its identity id is left alone', async () => {
    const doc = convergedUser();
    doc.data.connections = {
      google: { 'google-sub-1': GOOGLE_RECORD(), 'google-sub-2': { ...GOOGLE_RECORD(), identity: { id: 'google-sub-2' } } },
      discord: { type: 'oauth2', token: { refresh_token: 'r-3' }, identity: { id: 'discord-1', username: 'ian' } },
    };

    const { result, firestore } = await runUsers(doc);

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(firestore.of('patchDoc').length, 1, 'the old record beside them is written');

    const after = patched(doc.data, firestore.of('patchDoc')[0].args).connections;

    assert.deepStrictEqual(after.google, doc.data.connections.google, 'the keyed accounts are untouched');
    assert.deepStrictEqual(after.discord, { 'discord-1': doc.data.connections.discord }, 'while the old record beside them moves');
  });

  test('#1061: users: an old record with no identity id is dropped, and the log names the user and the provider', async (t) => {
    const printed = mock.method(console, 'log', () => {});
    t.after(() => mock.reset());
    const doc = convergedUser();
    doc.data.connections = { google: GOOGLE_RECORD(), discord: { type: 'oauth2', token: { refresh_token: 'r-3' } } };

    const { result, firestore } = await runUsers(doc);

    assert.strictEqual(result.status, 'success');
    assert.strictEqual(firestore.of('patchDoc').length, 1, 'one write for the document');
    assert.deepStrictEqual(patched(doc.data, firestore.of('patchDoc')[0].args).connections, {
      google: { 'google-sub-1': GOOGLE_RECORD() },
    }, 'the record no route could address is gone, never keyed and never left one level up');

    const lines = () => printed.mock.calls.map((call) => call.arguments.join(' ').replace(/\x1b\[[0-9;]*m/g, ''));
    const dropLines = () => lines().filter((line) => line.includes('uid-1') && line.includes('discord'));

    assert.strictEqual(dropLines().length, 1, `one log line names the user and the provider: ${lines().join(' | ')}`);
    assert.ok(dropLines()[0].includes('Dropped connections.discord'), `with --execute it says the record was dropped: ${dropLines()[0]}`);

    // The audit computes the same drop and says it only would
    printed.mock.resetCalls();
    const audit = convergedUser();
    audit.data.connections = { discord: { type: 'oauth2', token: { refresh_token: 'r-3' } } };

    const audited = await runUsers(audit, { execute: false });

    assert.deepStrictEqual(audited.firestore.mutations(), [], 'the audit writes nothing');
    assert.strictEqual(dropLines().length, 1, `the audit names the user and the provider too: ${lines().join(' | ')}`);
    assert.ok(dropLines()[0].includes('Would drop connections.discord'), `in the audit's own words: ${dropLines()[0]}`);
  });

  test('#1061: users: a ghost entry with no token beside a keyed account keeps the account', async () => {
    const doc = convergedUser();
    const ghost = { refreshing: { instance: 'gone-instance', timestampUNIX: 1 } };
    doc.data.connections = { google: { 'google-sub-1': GOOGLE_RECORD(), 'google-sub-2': ghost } };

    const { result, firestore } = await runUsers(doc);

    assert.strictEqual(result.status, 'success');

    const patches = firestore.of('patchDoc');
    const after = patches.length ? patched(doc.data, patches[0].args).connections : doc.data.connections;

    assert.deepStrictEqual(after.google['google-sub-1'], GOOGLE_RECORD(), 'the valid account is kept where it is');
  });

  test('#1061: users: an account connected beside the old fields before the migration ends as a sibling', async () => {
    // A user still in the old shape can connect again before the migration runs:
    // the new account lands keyed, beside the old record's own top-level fields
    const doc = convergedUser();
    const fresh = { type: 'oauth2', token: { refresh_token: 'fresh-2' }, identity: { id: 'google-sub-2' } };
    doc.data.connections = { google: { ...GOOGLE_RECORD(), 'google-sub-2': fresh } };

    const { result, firestore } = await runUsers(doc);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(patched(doc.data, firestore.of('patchDoc')[0].args).connections, {
      google: { 'google-sub-1': GOOGLE_RECORD(), 'google-sub-2': fresh },
    }, 'the old record moves under its id, and the fresh account stays its sibling');
  });

  test('#1061: users: the same identity reconnected before the migration keeps only the fresh record', async (t) => {
    const printed = mock.method(console, 'log', () => {});
    t.after(() => mock.reset());
    const doc = convergedUser();
    const fresh = { type: 'oauth2', token: { refresh_token: 'fresh-1' }, identity: { id: 'google-sub-1' } };
    doc.data.connections = { google: { ...GOOGLE_RECORD(), 'google-sub-1': fresh } };

    const { result, firestore } = await runUsers(doc);

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(patched(doc.data, firestore.of('patchDoc')[0].args).connections, {
      google: { 'google-sub-1': fresh },
    }, 'the reconnect wins, and none of the stale fields survive');

    const lines = printed.mock.calls.map((call) => call.arguments.join(' ').replace(/\x1b\[[0-9;]*m/g, ''));

    assert.ok(lines.some((line) => line.includes('Dropped connections.google') && line.includes('uid-1')), `the stale record's drop is logged: ${lines.join(' | ')}`);
  });

  test('users: usage period → monthly migration and zero-total cleanup in one pinned patch', async () => {
    const doc = convergedUser();
    doc.data.usage = {
      requests: { total: 5, period: 3, monthly: 1 },
      old: { total: 0, monthly: 0, daily: 0 },
    };
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [[
      'users/uid-1',
      { usage: { requests: { total: 5, monthly: 4, daily: 0 } } },
      ['usage.requests', 'usage.old'],
    ]]);
  });

  test('users: affiliate.referrer resolves to the referrer\'s code via DB lookup', async () => {
    const doc = convergedUser();
    doc.data.affiliate.referrer = 'uid-referrer';
    const firestore = collectionOf([doc], {
      getDoc: { affiliate: { code: 'REF4567' } },
    });

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('getDoc').map((c) => c.args), [['users/uid-referrer']]);
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [[
      'users/uid-1',
      { attribution: { affiliate: { code: 'REF4567' } } },
      ['attribution.affiliate.code', 'affiliate.referrer'],
    ]]);
  });

  test('users: the legacy utm blob folds into first/last in a pinned patch', async () => {
    const doc = convergedUser();
    doc.data.attribution = legacyAttribution();
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [[
      'users/uid-1',
      { attribution: { first: foldedTouch(), last: foldedTouch() } },
      ['attribution.first', 'attribution.last', 'attribution.utm'],
    ]]);
    assert.strictEqual(result.output.users.validDocs, 1);
  });

  test('users: the defaults backfill never re-injects the legacy utm blob or empty touch husks', async () => {
    const doc = { id: 'uid-1', createTime: '2023-01-15T12:00:00.000000Z', updateTime: '2023-02-01T00:00:00.000000Z', data: {} };
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    const [, sets] = firestore.of('patchDoc')[0].args;
    assert.strictEqual(sets.attribution.utm, undefined);
    assert.deepStrictEqual(sets.attribution.first, { referrer: null, url: null, page: null, timestamp: null });
    assert.deepStrictEqual(sets.attribution.last, { referrer: null, url: null, page: null, timestamp: null });
    assert.strictEqual(result.output.users.validDocs, 1);
  });

  test('users: a blob with no affiliate is absorbed into one attribution set, blob and all', async () => {
    // The defaults backfill also patches `attribution` here, so the runner folds the
    // three dotted paths into that one ancestor — the utm DELETE leaves the mask and
    // the wholesale set is what has to drop the blob.
    const doc = convergedUser();
    doc.data.attribution = { utm: legacyAttribution().utm };
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [[
      'users/uid-1',
      {
        attribution: {
          affiliate: { code: null, timestamp: null, url: null, page: null },
          first: foldedTouch(),
          last: foldedTouch(),
        },
      },
      ['attribution'],
    ]]);
    assert.strictEqual(result.output.users.validDocs, 1);
  });

  test('users: a doc already carrying the touch shape keeps it (no re-fold, no mutation)', async () => {
    const doc = convergedUser();
    doc.data.attribution = { affiliate: legacyAttribution().affiliate, first: foldedTouch(), last: foldedTouch() };
    const firestore = collectionOf([doc]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: 'users', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.mutations(), []);
    assert.strictEqual(result.output.users.validDocs, 1);
  });

  test('users: the default pass plans the backfill and the orphan delete without mutating', async () => {
    const sparse = { id: 'uid-1', createTime: '2023-01-15T12:00:00Z', updateTime: '2023-02-01T00:00:00Z', data: {} };
    const ghost = { id: 'uid-ghost', createTime: '2024-01-01T00:00:00Z', updateTime: '2024-01-01T00:00:00Z', data: {} };
    const firestore = collectionOf([sparse, ghost]);
    const auth = fakeAuth({ getUser: (uid) => (uid === 'uid-1' ? structuredClone(USER_RECORD) : null) });

    const result = await runService(brandConfig(), {
      auth, firestore, options: { migration: 'users' },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.mutations(), []);
    assert.strictEqual(result.output.users.docsFixed, 1);
    assert.strictEqual(result.output.users.docsDeleted, 1);
  });

  test('orders: the legacy utm blob folds into first/last on payments-orders', async () => {
    const firestore = collectionOf([paymentDoc('order-1', legacyAttribution())]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'orders', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('countDocs').map((c) => c.args), [['payments-orders']]);
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [[
      'payments-orders/order-1',
      { attribution: { first: foldedTouch(), last: foldedTouch() } },
      ['attribution.first', 'attribution.last', 'attribution.utm'],
    ]]);
    assert.strictEqual(result.output['payments-orders'].docsFixed, 1);
  });

  test('orders: a rebuilt order and one with no attribution are zero-mutation no-ops', async () => {
    const rebuilt = paymentDoc('order-new', { affiliate: {}, first: foldedTouch(), last: foldedTouch() });
    const bare = { id: 'order-bare', createTime: '2024-02-02T00:00:00.000000Z', updateTime: '2024-02-02T00:00:00.000000Z', data: { id: 'order-bare' } };
    const firestore = collectionOf([rebuilt, bare]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'orders', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.mutations(), []);
    assert.strictEqual(result.output['payments-orders'].totalDocs, 2);
    assert.strictEqual(result.output['payments-orders'].docsFixed, 0);
  });

  test('orders: the default pass is the audit — the fold is counted and snapshotted, nothing is written', async () => {
    const root = stageBrand();
    const firestore = collectionOf([paymentDoc('order-1', legacyAttribution()), paymentDoc('order-new', { first: foldedTouch(), last: foldedTouch() })]);

    const result = await runService(brandConfig(), {
      root, auth: fakeAuth({}), firestore, options: { migration: 'orders' },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.mutations(), []);
    assert.strictEqual(result.output['payments-orders'].totalDocs, 2);
    assert.strictEqual(result.output['payments-orders'].docsFixed, 1);

    const summaryPath = jetpack.find(join(root, '.omega', 'migrations', 'payments-orders'), { matching: '_summary.json' })[0];
    const summary = jetpack.read(summaryPath, 'json');
    assert.strictEqual(summary.execute, false);
    assert.strictEqual(summary.stats.docsFixed, 1);
  });

  test('payments-intents: the legacy utm blob folds into first/last and affiliate is untouched', async () => {
    const firestore = collectionOf([paymentDoc('intent-1', legacyAttribution())]);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'payments-intents', execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('countDocs').map((c) => c.args), [['payments-intents']]);

    const [docPath, sets, fieldPaths] = firestore.of('patchDoc')[0].args;
    assert.strictEqual(docPath, 'payments-intents/intent-1');
    assert.deepStrictEqual(fieldPaths, ['attribution.first', 'attribution.last', 'attribution.utm']);
    assert.strictEqual(sets.attribution.affiliate, undefined);
    assert.deepStrictEqual(sets.attribution.first, foldedTouch());
    assert.strictEqual(result.output['payments-intents'].docsFixed, 1);
  });

  test('payments-intents: trackingConsent is never synthesized by the fold', async () => {
    const firestore = collectionOf([paymentDoc('intent-1', legacyAttribution())]);

    await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'payments-intents', execute: true },
    });

    const [, sets, fieldPaths] = firestore.of('patchDoc')[0].args;
    assert.strictEqual(sets.trackingConsent, undefined);
    assert.strictEqual(fieldPaths.includes('trackingConsent'), false);
  });

  test('payment-provider: the stored word moves on every collection, at that collection’s own path', async () => {
    const { result, firestore } = await runProviderMigration({
      users: [providerDoc('users', 'uid-1', { subscription: { payment: { processor: 'stripe', resourceId: 'sub_1' } } })],
      'payments-orders': [providerDoc('payments-orders', 'order-1', { processor: 'paypal' })],
      'payments-intents': [providerDoc('payments-intents', 'intent-1', { processor: 'chargebee' })],
      'payments-webhooks': [providerDoc('payments-webhooks', 'evt-1', { processor: 'stripe' })],
      'payments-disputes': [providerDoc('payments-disputes', 'alert-1', { provider: 'chargeblast', alert: { processor: 'stripe' } })],
    }, { options: { execute: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('patchDoc').map((c) => c.args), [
      ['users/uid-1', { subscription: { payment: { provider: 'stripe' } } }, ['subscription.payment.provider', 'subscription.payment.processor']],
      ['payments-orders/order-1', { provider: 'paypal' }, ['provider', 'processor']],
      ['payments-intents/intent-1', { provider: 'chargebee' }, ['provider', 'processor']],
      ['payments-webhooks/evt-1', { provider: 'stripe' }, ['provider', 'processor']],
      ['payments-disputes/alert-1', { alert: { provider: 'stripe' } }, ['alert.provider', 'alert.processor']],
    ]);

    // The dispute doc's own top-level `provider` (the ALERT source, chargeblast)
    // is a different field and is never in the mask
    assert.strictEqual(firestore.of('patchDoc')[4].args[1].provider, undefined);

    for (const collection of ['users', 'payments-orders', 'payments-intents', 'payments-webhooks', 'payments-disputes']) {
      assert.strictEqual(result.output[`payment-provider:${collection}`].docsFixed, 1, `${collection} fixed one doc`);
    }
  });

  test('payment-provider: a null value still moves — the retired key never survives', async () => {
    const { firestore } = await runProviderMigration({
      users: [providerDoc('users', 'uid-free', { subscription: { payment: { processor: null } } })],
    }, { options: { execute: true } });

    assert.deepStrictEqual(firestore.of('patchDoc')[0].args, [
      'users/uid-free',
      { subscription: { payment: { provider: null } } },
      ['subscription.payment.provider', 'subscription.payment.processor'],
    ]);
  });

  test('payment-provider: a doc carrying BOTH keeps `provider` and drops only the leftover', async () => {
    const { firestore } = await runProviderMigration({
      'payments-orders': [providerDoc('payments-orders', 'order-both', { provider: 'stripe', processor: 'paypal' })],
    }, { options: { execute: true } });

    assert.deepStrictEqual(firestore.of('patchDoc')[0].args, ['payments-orders/order-both', {}, ['processor']]);
  });

  test('payment-provider: a converged brand is a zero-mutation no-op on every collection', async () => {
    const { result, firestore } = await runProviderMigration({
      users: [providerDoc('users', 'uid-1', { subscription: { payment: { provider: 'stripe' } } })],
      'payments-orders': [providerDoc('payments-orders', 'order-1', { provider: 'paypal' })],
      'payments-intents': [providerDoc('payments-intents', 'intent-1', { provider: 'chargebee' })],
      'payments-webhooks': [providerDoc('payments-webhooks', 'evt-1', { provider: 'stripe' })],
      'payments-disputes': [providerDoc('payments-disputes', 'alert-1', { provider: 'chargeblast', alert: { provider: 'stripe' } })],
    }, { options: { execute: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.mutations(), []);
    assert.strictEqual(result.output['payment-provider:users'].totalDocs, 1);
    assert.strictEqual(result.output['payment-provider:users'].docsFixed, 0);
  });

  test('payment-provider: a doc with no payment field at all is untouched', async () => {
    const { result, firestore } = await runProviderMigration({
      users: [providerDoc('users', 'uid-bare', { subscription: {} })],
    }, { options: { execute: true } });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.mutations(), []);
    assert.strictEqual(result.output['payment-provider:users'].docsFixed, 0);
  });

  test('payment-provider: the default pass is the audit — counted and snapshotted, nothing written', async () => {
    const root = stageBrand();
    const { result, firestore } = await runProviderMigration({
      'payments-orders': [
        providerDoc('payments-orders', 'order-1', { processor: 'stripe' }),
        providerDoc('payments-orders', 'order-new', { provider: 'stripe' }),
      ],
    }, { root });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.mutations(), [], 'the audit writes nothing');
    assert.strictEqual(result.output['payment-provider:payments-orders'].totalDocs, 2);
    assert.strictEqual(result.output['payment-provider:payments-orders'].docsFixed, 1, 'and still counts what it WOULD change');

    const summaryPath = jetpack.find(join(root, '.omega', 'migrations', 'payments-orders'), { matching: '_summary.json' })[0];
    const summary = jetpack.read(summaryPath, 'json');
    assert.strictEqual(summary.execute, false);
    assert.strictEqual(summary.stats.docsFixed, 1);
  });

  // ─── Runner mechanics: --migration (all), --ids, --limit, pagination ─────────
  test('migrations: bare --migration runs every registered migration in order', async () => {
    const converged = {
      notifications: convergedNotification(),
      users: convergedUser(),
      'payments-orders': paymentDoc('order-new', { first: foldedTouch(), last: foldedTouch() }),
      'payments-intents': paymentDoc('intent-new', { first: foldedTouch(), last: foldedTouch() }),
      'payments-webhooks': providerDoc('payments-webhooks', 'evt-new', { provider: 'stripe' }),
      'payments-disputes': providerDoc('payments-disputes', 'alert-new', { alert: { provider: 'stripe' } }),
    };
    const firestore = fakeFirestore({
      countDocs: 1,
      listDocs: (collection) => ({ docs: [converged[collection]], nextPageToken: null }),
    });

    const result = await runService(brandConfig(), {
      auth: fakeAuth({ getUser: USER_RECORD }), firestore, options: { migration: true, execute: true },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('countDocs').map((c) => c.args), [
      ['notifications'], ['users'], ['payments-orders'], ['payments-intents'],
      // then payment-provider's own sweep of all five payment-touching collections
      ['users'], ['payments-orders'], ['payments-intents'], ['payments-webhooks'], ['payments-disputes'],
    ]);
    assert.deepStrictEqual(firestore.mutations(), []);
    assert.deepStrictEqual(Object.keys(result.output), [
      // The folder shape comes first: nothing to rename under the fixture root,
      // and no retired platform key in its config either
      'targetsRename', 'platformNames',
      'notifications', 'users', 'payments-orders', 'payments-intents',
      'payment-provider:users', 'payment-provider:payments-orders', 'payment-provider:payments-intents',
      'payment-provider:payments-webhooks', 'payment-provider:payments-disputes',
      // The one local migration: no .omega/state.json under the fixture root
      'stateRetirement',
    ]);
  });

  test('migrations: --ids fetches exactly those docs and warns on missing ones', async () => {
    const firestore = fakeFirestore({
      getDocWithMeta: (path) => (path === 'notifications/notif-1' ? convergedNotification() : null),
    });

    const result = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'notifications', ids: 'notif-1,missing' },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('getDocWithMeta').map((c) => c.args), [['notifications/notif-1'], ['notifications/missing']]);
    assert.deepStrictEqual(firestore.of('countDocs'), []);
    assert.deepStrictEqual(firestore.of('listDocs'), []);
    assert.strictEqual(result.output.notifications.totalDocs, 1);
  });

  test('migrations: --limit caps processed docs and the page size', async () => {
    const docs = [convergedNotification('n1'), convergedNotification('n2'), convergedNotification('n3')];
    const firestore = collectionOf(docs);

    const result = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'notifications', limit: 2 },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('listDocs').map((c) => c.args), [['notifications', { pageSize: 2, pageToken: null }]]);
    assert.strictEqual(result.output.notifications.totalDocs, 2);
  });

  test('migrations: --limit arrives from the CLI as a STRING, and "0" is no limit (#920)', async () => {
    const docs = [convergedNotification('n1'), convergedNotification('n2'), convergedNotification('n3')];

    // The parse hands a value flag through as text, so the cap has to be read as
    // a number: `'0' || 0` is truthy, which capped the batch at zero documents.
    const capped = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore: collectionOf(docs), options: { migration: 'notifications', limit: '2' },
    });
    assert.strictEqual(capped.output.notifications.totalDocs, 2);

    const firestore = collectionOf(docs);
    const unlimited = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'notifications', limit: '0' },
    });
    assert.strictEqual(unlimited.output.notifications.totalDocs, 3, '--limit 0 processes everything');
    assert.deepStrictEqual(firestore.of('listDocs').map((c) => c.args), [['notifications', { pageSize: 500, pageToken: null }]]);
  });

  test('migrations: pagination follows nextPageToken across pages', async () => {
    const firestore = fakeFirestore({
      countDocs: 2,
      listDocs: (collection, { pageToken }) => (pageToken
        ? { docs: [convergedNotification('n2')], nextPageToken: null }
        : { docs: [convergedNotification('n1')], nextPageToken: 'page-2' }),
    });

    const result = await runService(brandConfig(), {
      auth: fakeAuth({}), firestore, options: { migration: 'notifications' },
    });

    assert.strictEqual(result.status, 'success');
    assert.deepStrictEqual(firestore.of('listDocs').map((c) => c.args), [
      ['notifications', { pageSize: 500, pageToken: null }],
      ['notifications', { pageSize: 500, pageToken: 'page-2' }],
    ]);
    assert.strictEqual(result.output.notifications.totalDocs, 2);
  });

  test('state-retirement: every state key is either moved to a named home or explicitly dropped', () => {
    const moves = stateRetirement.planMoves(FIXTURE_STATE, RETIREMENT_CONFIG);
    const by = (from) => moves.find((move) => move.from === from);

    // Public ids + confirmations → config, in the #425 provider shape
    assert.deepStrictEqual(by('edge.zoneId'), { from: 'edge.zoneId', config: 'edge.providers.cloudflare.zone', value: 'zone-abc' });
    assert.strictEqual(by('search.gaLinked').config, 'search.providers.searchConsole.gaLinked');
    assert.strictEqual(by('analytics.streams.backend.measurementId').config, 'targets.backend.analytics.providers.google.id');
    assert.strictEqual(by('payment.radarConfirmed').config, 'payment.providers.stripe.radarConfirmed');
    assert.strictEqual(by('payment.stripeProducts.premium').config, 'payment.products[id=premium].stripe.productId');
    assert.strictEqual(by('payment.paypalProducts.premium').config, 'payment.products[id=premium].paypal.productId');
    assert.strictEqual(by('cloud.sdkConfig.apiKey').config, 'cloud.config.apiKey');
    assert.strictEqual(by('cloud.authentication.oauthRedirectsConfigured').config, 'cloud.oauthRedirectsConfigured');
    assert.strictEqual(by('cloud.cloudMessaging.vapidPublicKey').config, 'cloud.messaging.vapidKey');
    assert.strictEqual(by('campaigns.listId').config, 'marketing.campaigns.providers.sendgrid.listId');
    assert.strictEqual(by('newsletter.publicationId').config, 'marketing.newsletter.providers.beehiiv.publicationId');
    assert.strictEqual(by('monitoring.org').config, 'monitoring.providers.sentry.org');
    assert.deepStrictEqual(by('captcha.domainsConfirmed').value, ['fixture-brand.test', 'www.fixture-brand.test']);

    // Secrets → the brand .env, per target, NEVER config (the loader hard-fails
    // secret-shaped keys)
    assert.strictEqual(by('analytics.streams.web.apiSecret').env, 'GOOGLE_ANALYTICS_SECRET_WEB');
    assert.strictEqual(by('analytics.streams.backend.apiSecret').env, 'GOOGLE_ANALYTICS_SECRET_BACKEND');
    assert.strictEqual(by('cloud.cloudMessaging.vapidPrivateKey').env, 'VAPID_PRIVATE_KEY');
    assert.ok(moves.every((move) => !move.config || !/secret$|privateKey$/i.test(move.config.split('.').pop())));

    // A false confirmation is the ABSENCE of a fact, and an empty string would
    // erase a real config value
    assert.strictEqual(by('payment.disputesConfirmed'), undefined);
    assert.strictEqual(by('cloud.sdkConfig.measurementId'), undefined);

    // Re-derived on the next run: nothing claims a home for them
    for (const derived of [
      'repo.repo.fullName', 'search.propertyUrl', 'analytics.streams.web.streamId',
      'analytics.firebaseLink.linked', 'payment.stripeAccountId', 'cloud.billing.enabled',
      'campaigns.listName', 'monitoring.projectMap.web.slug',
    ]) {
      assert.strictEqual(by(derived), undefined, `${derived} should not be moved`);
    }
  });

  test('state-retirement: a legacy `website` stream key lands on the web target (#505)', () => {
    // omega-manager-era state files key the web stream by its DIR name — passed
    // through it composes `targets.website`, a target the brand never declares
    const moves = stateRetirement.planMoves({
      analytics: { streams: { website: { measurementId: 'G-LEGACY', apiSecret: 'legacy-secret' } } },
    }, RETIREMENT_CONFIG);

    const by = (from) => moves.find((move) => move.from === from);
    assert.strictEqual(by('analytics.streams.website.measurementId').config, 'targets.web.analytics.providers.google.id');
    assert.strictEqual(by('analytics.streams.website.apiSecret').env, 'GOOGLE_ANALYTICS_SECRET_WEB');
    assert.ok(moves.every((move) => !(move.config || '').startsWith('targets.website')), 'no move composes targets.website');
  });

  test('state-retirement: a brand that DECLARES `website` keeps its own name (#886)', () => {
    // `website: { type: 'web' }` is a legal target name now, so the legacy
    // remap must not rewrite a key the brand is actually using
    const moves = stateRetirement.planMoves({
      analytics: { streams: { website: { measurementId: 'G-OWN', apiSecret: 'own-secret' } } },
    }, { targets: { website: { type: 'web' } } });

    const by = (from) => moves.find((move) => move.from === from);
    assert.strictEqual(by('analytics.streams.website.measurementId').config, 'targets.website.analytics.providers.google.id');
    // The .env key is the env schema's, spelled per TYPE (#678): only
    // GOOGLE_ANALYTICS_SECRET_WEB is declared for a web stream
    assert.strictEqual(by('analytics.streams.website.apiSecret').env, 'GOOGLE_ANALYTICS_SECRET_WEB');
  });

  test('state-retirement: an audit run reports the plan and writes nothing', async () => {
    const root = stageRetirementBrand();
    const configBefore = jetpack.read(join(root, 'config', 'omega.json5'));

    const result = await runRetirement(root);

    assert.strictEqual(result.output.stateRetirement.audit, true);
    assert.ok(result.output.stateRetirement.config.includes('edge.providers.cloudflare.zone'));
    assert.deepStrictEqual(result.output.stateRetirement.env, ['GOOGLE_ANALYTICS_SECRET_WEB', 'GOOGLE_ANALYTICS_SECRET_BACKEND', 'VAPID_PRIVATE_KEY']);
    assert.ok(result.output.stateRetirement.dropped.includes('payment.stripeAccountId'));

    assert.strictEqual(jetpack.read(join(root, 'config', 'omega.json5')), configBefore);
    assert.strictEqual(jetpack.exists(join(root, '.env')), false);
    assert.ok(jetpack.exists(join(root, '.omega', 'state.json')));
  });

  test('state-retirement: --execute lands both homes, deletes the file, and re-runs clean', async () => {
    const root = stageRetirementBrand();
    delete process.env.GOOGLE_ANALYTICS_SECRET_WEB;
    delete process.env.GOOGLE_ANALYTICS_SECRET_BACKEND;
    delete process.env.VAPID_PRIVATE_KEY;

    const result = await runRetirement(root, { execute: true });

    const config = jetpack.read(join(root, 'config', 'omega.json5'));
    assert.match(config, /zone: "zone-abc"/);
    assert.match(config, /gaLinked: true/);
    assert.match(config, /radarConfirmed: true/);
    assert.match(config, /oauthRedirectsConfigured: true/);
    assert.match(config, /vapidKey: "B-public"/);
    assert.match(config, /org: "fixture-org"/);
    // Secrets are NOT in config
    assert.ok(!config.includes('web-secret'));
    assert.ok(!config.includes('private-half'));

    const env = jetpack.read(join(root, '.env'));
    assert.match(env, /GOOGLE_ANALYTICS_SECRET_WEB="web-secret"/);
    assert.match(env, /GOOGLE_ANALYTICS_SECRET_BACKEND="api-secret"/);
    assert.match(env, /VAPID_PRIVATE_KEY="private-half"/);

    assert.strictEqual(jetpack.exists(join(root, '.omega', 'state.json')), false);
    assert.strictEqual(result.output.stateRetirement.audit, undefined);

    // Idempotent: the second run has nothing to do
    const again = await runRetirement(root, { execute: true });
    assert.deepStrictEqual(again.output.stateRetirement, { retired: true });
  });

  test('state-retirement: the devkit deploy record survives — the file is trimmed, not deleted', async () => {
    const deploy = { web: { at: '2026-07-17T00:00:00.000Z', method: 'direct' } };
    const root = stageRetirementBrand({ state: { ...FIXTURE_STATE, deploy } });

    const result = await runRetirement(root, { execute: true });

    assert.deepStrictEqual(jetpack.read(join(root, '.omega', 'state.json'), 'json'), { deploy });
    assert.deepStrictEqual(result.output.stateRetirement.kept, ['deploy']);
    // and it is never reported as a dropped fact
    assert.ok(result.output.stateRetirement.dropped.every((path) => !path.startsWith('deploy')));

    // A trimmed file is already retired — the re-run leaves it alone
    const again = await runRetirement(root, { execute: true });
    assert.deepStrictEqual(again.output.stateRetirement, { retired: true, kept: ['deploy'] });
    assert.deepStrictEqual(jetpack.read(join(root, '.omega', 'state.json'), 'json'), { deploy });
  });

  test('state-retirement: a record section it does not recognize survives untouched (#479)', async () => {
    const deploy = { web: { at: '2026-07-17T00:00:00.000Z', method: 'direct' } };
    const install = { lastCheck: '2026-08-22T00:00:00.000Z', packages: ['web'] };
    const root = stageRetirementBrand({ state: { ...FIXTURE_STATE, deploy, install } });

    const result = await runRetirement(root, { execute: true });

    // The retired CONTENT moves out; state.json lives on as the record file, and
    // this migration owns only the sections it retires
    assert.deepStrictEqual(jetpack.read(join(root, '.omega', 'state.json'), 'json'), { deploy, install });
    assert.deepStrictEqual(result.output.stateRetirement.kept.sort(), ['deploy', 'install']);
    assert.ok(result.output.stateRetirement.dropped.every((path) => !path.startsWith('install')), 'an unrecognized section is never a dropped fact');

    const again = await runRetirement(root, { execute: true });
    assert.deepStrictEqual(again.output.stateRetirement, { retired: true, kept: ['deploy', 'install'] });
  });

  test('targets-rename: the default run audits — the plan is reported, nothing moves', async () => {
    const root = stageRenameBrand({ apps: ['website', 'backend'] });
    const before = jetpack.read(join(root, 'package.json'));

    const result = await runRename(root);

    assert.strictEqual(result.output.targetsRename.audit, true);
    assert.strictEqual(result.output.targetsRename.folder, true);
    assert.strictEqual(result.output.targetsRename.workspaces, true);
    assert.deepStrictEqual(result.output.targetsRename.targets.sort(), ['backend', 'website']);

    assert.strictEqual(jetpack.exists(join(root, 'apps', 'website')), 'dir', 'the folder is untouched');
    assert.strictEqual(jetpack.exists(join(root, 'targets')), false, 'nothing is created');
    assert.strictEqual(jetpack.read(join(root, 'package.json')), before, 'the manifest is byte-identical');
  });

  test('targets-rename: --execute renames apps/ → targets/ once, contents and other globs intact', async () => {
    const root = stageRenameBrand({ apps: ['website', 'backend'], workspaces: ['apps/*', 'tools/*'] });

    const result = await runRename(root, { execute: true });

    assert.strictEqual(result.output.targetsRename.migrated, true);
    assert.strictEqual(jetpack.exists(join(root, 'apps')), false, 'apps/ is gone');
    assert.deepStrictEqual(jetpack.list(join(root, 'targets')).sort(), ['backend', 'website']);
    assert.strictEqual(jetpack.read(join(root, 'targets', 'website', 'package.json'), 'json').name, 'website', 'target contents travel with the folder');
    assert.deepStrictEqual(readManifest(root).workspaces, ['targets/*', 'tools/*'], 'the glob flips, every other entry survives');
  });

  test('targets-rename: idempotent — a migrated brand re-runs as a clean no-op', async () => {
    const root = stageRenameBrand({ apps: ['website'] });

    await runRename(root, { execute: true });
    const after = jetpack.read(join(root, 'package.json'));

    const again = await runRename(root, { execute: true });

    assert.deepStrictEqual(again.output.targetsRename, { migrated: false });
    assert.strictEqual(jetpack.read(join(root, 'package.json')), after, 'the manifest is untouched');
    assert.deepStrictEqual(jetpack.list(join(root, 'targets')), ['website']);
  });

  test('targets-rename: a brand born on targets/ is never touched', async () => {
    const root = stageRenameBrand({ targets: ['website'], workspaces: ['targets/*'] });

    const result = await runRename(root, { execute: true });

    assert.deepStrictEqual(result.output.targetsRename, { migrated: false });
    assert.deepStrictEqual(readManifest(root).workspaces, ['targets/*']);
  });

  test('targets-rename: a hand-renamed folder still heals the workspaces glob', async () => {
    const root = stageRenameBrand({ targets: ['website'], workspaces: ['apps/*'] });

    const audit = await runRename(root);
    assert.deepStrictEqual(audit.output.targetsRename, { audit: true, folder: false, workspaces: true, targets: [] });
    assert.deepStrictEqual(readManifest(root).workspaces, ['apps/*'], 'the audit writes nothing');

    const result = await runRename(root, { execute: true });

    assert.strictEqual(result.output.targetsRename.migrated, true);
    assert.deepStrictEqual(readManifest(root).workspaces, ['targets/*']);
  });

  test('targets-rename: BOTH folders fails loudly instead of guessing', async () => {
    const root = stageRenameBrand({ apps: ['website'], targets: ['website'] });

    await assert.rejects((() => runRename(root, { execute: true }))(), { message: /carries BOTH apps\/ and targets\// });

    assert.strictEqual(jetpack.exists(join(root, 'apps', 'website')), 'dir', 'nothing is moved');
    assert.deepStrictEqual(readManifest(root).workspaces, ['apps/*'], 'nothing is rewritten');
  });

  test('platform-names: a converged brand is a clean no-op', async () => {
    const root = stagePlatformBrand({
      brand: '{\n  brand: { id: "b" },\n  targets: {\n    desktop: { type: "desktop", platforms: { windows: { arch: ["x64"] }, linux: { formats: { snap: {} } } } },\n  },\n}\n',
    });

    const result = await runPlatformNames(root, { execute: true });

    assert.deepStrictEqual(result.output.platformNames, { migrated: false });
  });

  test('platform-names: the default run audits, naming every key, writing nothing', async () => {
    const brand = '{\n  brand: { id: "b" },\n  targets: {\n    desktop: {\n      type: "desktop",\n      platforms: {\n        win: { arch: ["x64"], oneClick: false },\n        linux: { snap: { enabled: true, channels: ["edge"] } },\n      },\n    },\n  },\n}\n';
    const root = stagePlatformBrand({ brand, icons: ['.'] });
    const before = jetpack.read(join(root, 'config', 'omega.json5'));

    const result = await runPlatformNames(root);

    assert.strictEqual(result.output.platformNames.audit, true);
    assert.deepStrictEqual(result.output.platformNames.keys, ['targets.desktop.platforms.win', 'targets.desktop.platforms.linux.snap']);
    assert.deepStrictEqual(result.output.platformNames.icons, [root]);
    assert.strictEqual(jetpack.read(join(root, 'config', 'omega.json5')), before, 'the file is byte-identical');
    assert.strictEqual(jetpack.exists(join(root, 'config', 'icons', 'macos')), 'dir', 'the icon dir is untouched');
  });

  test('platform-names: --execute rewrites the keys, keeps the settings, and renames the icon dir', async () => {
    const brand = '{\n  brand: { id: "b" },\n  targets: {\n    desktop: {\n      type: "desktop",\n      platforms: {\n        win: { arch: ["x64"], oneClick: false },\n        linux: { arch: ["x64"], snap: { enabled: true, channels: ["edge"], grade: "devel" } },\n      },\n    },\n  },\n}\n';
    const root = stagePlatformBrand({ brand, icons: ['.', join('targets', 'desktop')] });

    const result = await runPlatformNames(root, { execute: true });

    assert.strictEqual(result.output.platformNames.migrated, true);

    const config = readJson5(join(root, 'config', 'omega.json5'));
    const platforms = config.targets.desktop.platforms;
    assert.strictEqual(platforms.win, undefined, 'the retired key is gone: there is no dual read');
    assert.deepStrictEqual(platforms.windows, { arch: ['x64'], oneClick: false }, 'every setting travels');
    assert.strictEqual(platforms.linux.snap, undefined);
    assert.deepStrictEqual(platforms.linux.formats.snap, { channels: ['edge'], grade: 'devel' }, 'the snap settings move INSIDE the format, and the `enabled` flag is dropped');
    assert.deepStrictEqual(platforms.linux.arch, ['x64'], 'the platform keeps its own install knobs');

    for (const dir of [root, join(root, 'targets', 'desktop')]) {
      assert.strictEqual(jetpack.exists(join(dir, 'config', 'icons', 'macos')), false);
      assert.strictEqual(jetpack.read(join(dir, 'config', 'icons', 'mac', 'icon.png')), 'png-bytes');
    }

    // Idempotent: the rerun finds nothing left to move
    const again = await runPlatformNames(root, { execute: true });
    assert.deepStrictEqual(again.output.platformNames, { migrated: false });
  });

  test('platform-names: a disabled snap becomes the `false` that drops the format', async () => {
    const root = stagePlatformBrand({
      target: '{\n  platforms: {\n    linux: { snap: { enabled: false, channels: ["stable"] } },\n  },\n}\n',
    });

    const result = await runPlatformNames(root, { execute: true });

    assert.deepStrictEqual(result.output.platformNames.keys, ['platforms.linux.snap']);
    const config = readJson5(join(root, 'targets', 'desktop', 'config', 'omega.json5'));
    assert.strictEqual(config.platforms.linux.formats.snap, false, 'presence is the switch, so `false` is the whole statement');
  });

  test('platform-names: the keys are swept in EVERY file a brand owns, target files included', async () => {
    const root = stagePlatformBrand({
      brand: '{\n  brand: { id: "b" },\n  targets: {\n    app: { type: "desktop", platforms: { win: { arch: ["x64"] } } },\n  },\n}\n',
      target: '{\n  platforms: {\n    win: { oneClick: true },\n  },\n}\n',
    });

    const result = await runPlatformNames(root, { execute: true });

    assert.deepStrictEqual(result.output.platformNames.keys, ['targets.app.platforms.win', 'platforms.win'], 'the brand file names the key under its target, the target file at the top level');
    assert.deepStrictEqual(readJson5(join(root, 'config', 'omega.json5')).targets.app.platforms.windows, { arch: ['x64'] });
    assert.deepStrictEqual(readJson5(join(root, 'targets', 'desktop', 'config', 'omega.json5')).platforms.windows, { oneClick: true });
  });
});
