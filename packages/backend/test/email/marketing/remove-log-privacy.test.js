/**
 * Test: the `Marketing` contact methods log identifiers, not payloads.
 *
 * Each of remove(), add() and sync() opens and closes with a line in Cloud
 * Logging: neither carries the address nor a provider's results object. What
 * stays at `log` is the verdict per provider; the address and the payloads sit
 * at `debug`. One case set per method, driven down each one's happy path.
 *
 * Plain-node (no emulator, no network): the provider modules are swapped in
 * place for the call and restored after, so an ambient API key can never reach
 * a real provider.
 */
const Marketing = require('../../../dist/omega/libraries/email/marketing/index.js');
const sendgridProvider = require('../../../dist/omega/libraries/email/providers/sendgrid.js');
const beehiivProvider = require('../../../dist/omega/libraries/email/providers/beehiiv.js');
const assert = require('node:assert/strict');
const { describe, test, withEnv } = require('@omega.js/backend/test');

const EMAIL = 'contact.person@omegajs-test.dev';

// What each provider answers a contact call with: the payloads the closing line
// must never serialize whole.
const SENDGRID_RESULT = { success: true, jobId: 'job-710', contact: { id: 'contact-710', email: EMAIL } };
const BEEHIIV_RESULT = { success: true, subscriber: { id: 'sub-710', email: EMAIL } };

// The user doc sync() reads: the address, plus the name its provider fields are
// built from: more of the same PII class riding the same two lines.
const USER_DOC = {
  auth: { uid: 'uid-710', email: EMAIL },
  personal: { name: { first: 'Contact', last: 'Person' } },
};

// An address the validation pipeline refuses offline: a `_test.` local part.
const REFUSED_EMAIL = '_test.refused-contact@omegajs-test.dev';
// One it refuses on its domain: the failed check holds the domain itself.
const CORPORATE_EMAIL = 'contact.person@instagram.com';
const REVOKED = { consent: { marketing: { status: 'revoked' } } };

// The log seam: every level the library writes to, recorded verbatim, and every
// line in the order it was written.
function createRecorder(admin) {
  const calls = { log: [], debug: [], warn: [], error: [], order: [] };
  const record = (level) => (...args) => {
    calls[level].push(args);
    calls.order.push({ level: level, line: render(args) });
  };

  return {
    calls: calls,
    ctx: {
      omega: { firebase: { admin: admin || null }, config: {} },
      isTesting: () => false,
      log: record('log'),
      debug: record('debug'),
      warn: record('warn'),
      error: record('error'),
    },
  };
}

/**
 * The one Firestore read add() makes: its consent gate looks the address up, and
 * an empty result (no `userDoc`) is the "pure newsletter contact" path.
 */
function userAdmin(userDoc = null) {
  return {
    firestore: () => ({
      collection: () => ({
        where: () => ({
          limit: () => ({
            get: async () => (userDoc
              ? { empty: false, docs: [{ id: 'uid-710', data: () => userDoc }] }
              : { empty: true, docs: [] }),
          }),
        }),
      }),
    }),
  };
}

// A call as one string, the way it lands in Cloud Logging.
function render(args) {
  return args.map((arg) => (typeof arg === 'string' ? arg : JSON.stringify(arg))).join(' ');
}

/**
 * Run `fn` with both providers enabled and the named provider functions swapped
 * for the call, always restoring the modules and the env keys afterwards.
 *
 * @param {Array<[object, string, Function]>} stubs - [module, function name, stand-in]
 * @param {Function} fn - The call to make while they are in place.
 */
async function withProviders(stubs, fn) {
  const originals = stubs.map(([module, name]) => module[name]);

  stubs.forEach(([module, name, impl]) => { module[name] = impl; });

  try {
    return await withEnv({ SENDGRID_API_KEY: 'sg-test-710', BEEHIIV_API_KEY: 'bh-test-710' }, fn);
  } finally {
    stubs.forEach(([module, name], index) => { module[name] = originals[index]; });
  }
}

async function runRemove() {
  const { calls, ctx } = createRecorder();

  await withProviders([
    [sendgridProvider, 'removeContact', async () => SENDGRID_RESULT],
    [beehiivProvider, 'removeContact', async () => BEEHIIV_RESULT],
  ], () => new Marketing(ctx).remove(EMAIL));

  return calls;
}

async function runAdd() {
  const { calls, ctx } = createRecorder(userAdmin());

  await withProviders([
    [sendgridProvider, 'addContact', async () => SENDGRID_RESULT],
    [beehiivProvider, 'addContact', async () => BEEHIIV_RESULT],
  ], () => new Marketing(ctx).add({ email: EMAIL, firstName: 'Contact', lastName: 'Person' }));

  return calls;
}

async function runSync() {
  const { calls, ctx } = createRecorder();

  // buildFields() is stubbed alongside the writes: the real ones read a
  // module-level omega config, and SendGrid's fetches the account's
  // custom-field ids over the network.
  await withProviders([
    [sendgridProvider, 'buildFields', async () => ({})],
    [sendgridProvider, 'addContact', async () => SENDGRID_RESULT],
    [beehiivProvider, 'buildFields', () => []],
    [beehiivProvider, 'addContact', async () => BEEHIIV_RESULT],
  ], () => new Marketing(ctx).sync(USER_DOC));

  return calls;
}

/**
 * Drive one skip path with every provider write recorded, so a skip that still
 * reaches a provider shows in `reached`.
 *
 * @param {object|null} admin - The Firestore stand-in add()'s gate reads, or null.
 * @param {Function} call - (marketing) => the add() or sync() call to make.
 */
async function runSkip(admin, call) {
  const { calls, ctx } = createRecorder(admin);
  const reached = [];
  const write = (name, result) => async () => { reached.push(name); return result; };

  await withProviders([
    [sendgridProvider, 'buildFields', async () => ({})],
    [sendgridProvider, 'addContact', write('sendgrid', SENDGRID_RESULT)],
    [beehiivProvider, 'buildFields', () => []],
    [beehiivProvider, 'addContact', write('beehiiv', BEEHIIV_RESULT)],
  ], () => call(new Marketing(ctx)));

  return { calls, reached };
}

// Each skip of add() and sync(): consent revoked, and an address validation refuses.
const SKIPS = [
  {
    name: 'add-consent-revoked',
    email: EMAIL,
    run: () => runSkip(userAdmin({ ...USER_DOC, ...REVOKED }), (marketing) => marketing.add({ email: EMAIL })),
  },
  {
    name: 'add-validation-failed',
    email: REFUSED_EMAIL,
    check: 'localPart: Matches junk pattern',
    run: () => runSkip(userAdmin(), (marketing) => marketing.add({ email: REFUSED_EMAIL })),
  },
  {
    name: 'add-validation-failed-on-the-domain',
    email: CORPORATE_EMAIL,
    check: 'corporate: Corporate/social-media domain',
    run: () => runSkip(userAdmin(), (marketing) => marketing.add({ email: CORPORATE_EMAIL })),
  },
  {
    name: 'sync-consent-revoked',
    email: EMAIL,
    run: () => runSkip(null, (marketing) => marketing.sync({ ...USER_DOC, ...REVOKED })),
  },
  {
    name: 'sync-validation-failed',
    email: REFUSED_EMAIL,
    check: 'localPart: Matches junk pattern',
    run: () => runSkip(null, (marketing) => marketing.sync({ ...USER_DOC, auth: { uid: 'uid-710', email: REFUSED_EMAIL } })),
  },
];

describe('Marketing add()/sync()/remove() log the verdict, never the address or the payloads', () => {
  for (const [method, drive] of [['remove', runRemove], ['add', runAdd], ['sync', runSync]]) {
    test(`${method}-no-log-line-carries-the-address`, async () => {
      const calls = await drive();

      for (const args of [...calls.log, ...calls.warn, ...calls.error]) {
        assert.strictEqual(render(args).includes(EMAIL), false, `address written to a log line: ${render(args)}`);
      }
    });

    test(`${method}-no-log-line-carries-a-provider-payload`, async () => {
      const calls = await drive();

      for (const args of [...calls.log, ...calls.warn, ...calls.error]) {
        const line = render(args);

        assert.strictEqual(line.includes('job-710'), false, `the SendGrid payload rides a log line: ${line}`);
        assert.strictEqual(line.includes('sub-710'), false, `the Beehiiv payload rides a log line: ${line}`);
      }
    });

    test(`${method}-the-result-line-names-each-provider-and-its-verdict`, async () => {
      const calls = await drive();
      const line = calls.log.map(render).find((entry) => entry.includes(`Marketing.${method}() result:`));

      assert.ok(line, `no result line was logged: ${calls.log.map(render).join(' | ')}`);
      assert.match(line, /campaigns/, 'the result line should name the campaigns provider');
      assert.match(line, /newsletter/, 'the result line should name the newsletter provider');
      assert.match(line, /ok/, 'the result line should carry each provider\'s verdict');
    });

    test(`${method}-the-address-and-the-payloads-stay-reachable-at-debug`, async () => {
      const calls = await drive();
      const debugged = calls.debug.map(render).join(' | ');

      assert.match(debugged, new RegExp(EMAIL), `the address should stay reachable at debug: ${debugged}`);
      assert.match(debugged, /job-710/, `the SendGrid payload should stay reachable at debug: ${debugged}`);
      assert.match(debugged, /sub-710/, `the Beehiiv payload should stay reachable at debug: ${debugged}`);
    });
  }

  // A skip warns with no part of the address (a validation skip naming the failed
  // check and its reason), and the debug line right after the warn carries it.
  for (const { name, email, check, run: drive } of SKIPS) {
    test(`${name}-warns-with-no-address-and-debugs-it`, async () => {
      const { calls, reached } = await drive();
      const written = calls.order.map((entry) => `${entry.level}: ${entry.line}`).join(' | ');
      const warnAt = calls.order.findIndex((entry) => entry.level === 'warn');
      const beside = calls.order[warnAt + 1];

      assert.deepStrictEqual(reached, [], 'a skipped contact never reaches a provider');
      assert.notStrictEqual(warnAt, -1, `the skip logs a warn line: ${written}`);

      for (const args of calls.warn) {
        for (const part of [email, ...email.split('@')]) {
          assert.strictEqual(render(args).includes(part), false, `"${part}" written to a warn line: ${render(args)}`);
        }
      }

      if (check) {
        assert.ok(render(calls.warn[0]).includes(check), 'the warn line names the failed check and its reason');
      }

      assert.strictEqual(Boolean(beside) && beside.level === 'debug' && beside.line.includes(email), true, `the line after the warn is a debug line with the address: ${written}`);
    });
  }
});
