/**
 * Test: the marketing routes name nobody in a normal log line: a person with an account by
 * its id, one without not at all. The address is in a `debug` line.
 *
 * Each case sends one whole request and reads every line the process wrote for it
 * (_request-lines.js). SendGrid, Beehiiv and the AI model are clouds, so their servers are
 * stood in for, and the run is a development one, since a testing one skips the first two.
 */
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { describe, test, applyEnv } = require('@omega.js/backend/test');
const { modelServer } = require('../../lib/_model-server.js');
const { failLookups } = require('../../lib/_firestore-faults.js');
const { ADMIN, mailingServices, ownBackend, frontsOf, assertNoneHolds, assertOneHolds, assertRequestLineHolds } = require('../../lib/_request-lines.js');

const WEBHOOK_KEY = 'made-up-key-of-the-mailing-services';
const UNSUBSCRIBE_KEY = 'unsubscribe-key';

// Both mailing roles on, and no reCAPTCHA secret, whose gate then passes. Empty, not absent:
// the boot's .env cascade fills an absent name.
applyEnv({
  SENDGRID_API_KEY: 'sendgrid-key',
  BEEHIIV_API_KEY: 'beehiiv-key',
  OMEGA_WEBHOOK_KEY: WEBHOOK_KEY,
  UNSUBSCRIBE_HMAC_KEY: UNSUBSCRIBE_KEY,
  RECAPTCHA_SECRET_KEY: '',
});

const CONFIG = {
  marketing: {
    campaigns: { enabled: true, providers: { sendgrid: { listId: 'list_1' } } },
    newsletter: { enabled: true, providers: { beehiiv: { publicationId: 'pub_1' } } },
  },
};

// Each word of the address is a word of the name, so two words find both
const UID = 'reader-1';
const EMAIL = 'quentin.featherstone@omegajs-test.dev';
const NAMED = ['quentin', 'featherstone'];
const READER = {
  [`users/${UID}`]: {
    auth: { uid: UID, email: EMAIL },
    personal: { name: { first: 'Quentin', last: 'Featherstone' } },
    consent: { marketing: { status: 'granted' } },
  },
};

/** A backend that reaches the mailing services, which answer by `services` when given, and `docs` in its Firestore. */
function marketingBackend(t, { docs, env, services } = {}) {
  mailingServices(t, services);

  return ownBackend(t, { docs, config: CONFIG, env: { OMEGA_ENVIRONMENT: 'development', ...env } });
}

describe('the newsletter form, sent by a visitor with no account', () => {
  // A phone's keyboard puts a space after an address it completes
  const FORM = { path: '/omega/marketing/contacts', method: 'POST', body: { email: `${EMAIL} `, source: 'footer' } };
  const NAMED_FORM = { ...FORM, body: { ...FORM.body, firstName: 'Quentin', lastName: 'Featherstone' } };

  /** That the visitor was signed up with both services, and that a line says so. */
  function assertSignedUp({ status, text, lines }) {
    assert.deepStrictEqual([status, text], [200, '{"success":true}']);
    assertOneHolds(lines, ['campaigns=ok', 'newsletter=ok']);
  }

  test('with a name: no line holds an id, the address or the name, and one says which service took it', async (t) => {
    const { ask } = await marketingBackend(t);

    const answer = await ask(NAMED_FORM);

    assertSignedUp(answer);
    assertNoneHolds(answer.lines, [...NAMED, 'uid=']);
  });

  test('without a name: no line holds the address, or the name and the company guessed from it', async (t) => {
    const asked = modelServer(t, [JSON.stringify({ firstName: 'quentin', lastName: 'featherstone', company: 'cogsworth', confidence: 0.9 })]);
    const { ask } = await marketingBackend(t);

    const answer = await ask(FORM);

    assertSignedUp(answer);
    assert.strictEqual(asked.length, 1, 'the name was guessed');
    assertNoneHolds(answer.lines, [...NAMED, 'cogsworth']);
  });

  test('without a name, the guess cut off midway: the line of the fault holds no word of it, and a debug line does', async (t) => {
    const guess = '{"firstName":"Quentin","lastName":"Featherstone","company":"Cogs';
    modelServer(t, [guess]);
    const { ask } = await marketingBackend(t, { env: { OMEGA_DEBUG: '1' } });

    const answer = await ask(FORM);

    assertSignedUp(answer);
    assertOneHolds(answer.lines, ['sent no readable JSON']);
    assertNoneHolds(answer.lines, [...NAMED, 'cogs']);
    assert.ok(answer.debug.some((line) => line.includes(guess)), `a debug line holds the reply: ${answer.debug.join('\n')}`);
  });

  test('with OMEGA_DEBUG on: a debug line holds the address, and still no other', async (t) => {
    const { ask } = await marketingBackend(t, { env: { OMEGA_DEBUG: '1' } });

    const { lines, debug } = await ask(NAMED_FORM);

    assert.ok(debug.some((line) => line.includes(EMAIL)), `a debug line holds the address: ${debug.join('\n')}`);
    assertNoneHolds(lines, NAMED);
  });
});

describe('an unsubscribe a mailing service tells of', () => {
  const EVENT_ID = 'event-7';
  // Each holds the name too, in a field of the service's own
  const SERVICES = {
    sendgrid: [{ sg_event_id: EVENT_ID, event: 'group_unsubscribe', email: EMAIL, timestamp: 1772712000, asm_group_id: 25928, reader: 'Quentin' }],
    beehiiv: { id: EVENT_ID, event: 'subscription.unsubscribed', email: EMAIL, publication_id: 'pub_1', created_at: '2026-03-05T12:00:00.000Z', data: { custom_fields: [{ name: 'First Name', value: 'Quentin' }] } },
  };
  const PEOPLE = [
    { who: 'a person with an account', docs: READER, says: 'the id and the event\'s id', held: [UID, EVENT_ID] },
    { who: 'a person with no account', docs: {}, says: 'the event\'s id', held: [EVENT_ID] },
    { who: 'a person whose account could not be looked up', docs: READER, unread: true, says: 'the event\'s id', held: [EVENT_ID] },
  ];

  for (const [provider, body] of Object.entries(SERVICES)) {
    for (const { who, docs, unread, says, held } of PEOPLE) {
      test(`${provider}, of ${who}: a line holds ${says}, and a debug line alone the address`, async (t) => {
        const { ask, admin } = await marketingBackend(t, { docs, env: { OMEGA_DEBUG: '1' } });
        if (unread) failLookups(admin, [EMAIL]);

        const { status, text, lines, debug } = await ask({ path: `/omega/marketing/webhook?provider=${provider}&key=${WEBHOOK_KEY}`, method: 'POST', body });

        assert.deepStrictEqual([status, JSON.parse(text)], [200, { received: true, processed: 1, skipped: 0, failed: 0 }]);
        assertOneHolds(lines, held);
        assertRequestLineHolds(lines, [EVENT_ID, [body].flat()[0].event]);
        assertNoneHolds(lines, NAMED);
        assert.ok(debug.some((line) => line.includes(EMAIL)), `a debug line holds the address: ${debug.join('\n')}`);
      });
    }

    test(`${provider}, to the company's one address, which hands it on: a line holds the event's id, and none the address or a name`, async (t) => {
      const { ask } = await ownBackend(t, { config: { company: { id: 'self' } } });

      const { status, text, lines } = await ask({ path: `/omega/marketing/webhook/forward?provider=${provider}&key=${WEBHOOK_KEY}`, method: 'POST', body });

      assert.deepStrictEqual([status, JSON.parse(text)], [200, { received: true, forwarded: 0 }]);
      assertRequestLineHolds(lines, [EVENT_ID]);
      assertNoneHolds(lines, NAMED);
    });
  }

  test('the key it comes with is in no line, the debug ones too, and what stands beside it is', async (t) => {
    const { ask } = await marketingBackend(t, { env: { OMEGA_DEBUG: '1' } });

    const { status, text, lines, debug } = await ask({ path: `/omega/marketing/webhook?provider=sendgrid&key=${WEBHOOK_KEY}`, method: 'POST', body: SERVICES.sendgrid });

    assert.deepStrictEqual([status, JSON.parse(text).processed], [200, 1], 'the key was taken');
    assert.ok(lines.some((line) => line.includes('"provider":"sendgrid"')), `the request has its line: ${lines.join('\n')}`);
    assertNoneHolds([...lines, ...debug], [WEBHOOK_KEY]);
  });
});

describe('the other requests about a person with an account', () => {
  const REVOKED = { [`users/${UID}`]: { ...READER[`users/${UID}`], consent: { marketing: { status: 'revoked' } } } };
  const REQUESTS = {
    'the unsubscribe link of a mail': {
      path: '/omega/marketing/email-preferences',
      method: 'POST',
      body: { email: EMAIL, asmId: '24077', action: 'unsubscribe', sig: crypto.createHmac('sha256', UNSUBSCRIBE_KEY).update(EMAIL).digest('hex') },
    },
    'an admin who removes the contact': { path: '/omega/marketing/contacts', method: 'DELETE', body: { email: EMAIL }, key: ADMIN.key },
    // The library answers this one with the address of the person it skipped
    'an admin who syncs a person who wants no mails': { path: '/omega/marketing/contacts', method: 'PUT', body: { uid: UID }, key: ADMIN.key, docs: REVOKED },
  };

  for (const [what, { docs = READER, ...request }] of Object.entries(REQUESTS)) {
    test(`${what}: a line of the route holds the id, and none the address or a name`, async (t) => {
      const { ask } = await marketingBackend(t, { docs: { ...docs, ...ADMIN.docs } });

      const { status, text, lines } = await ask(request);

      assert.strictEqual(status, 200, text);
      assertOneHolds(lines, [UID]);
      assertNoneHolds(lines, [...NAMED, ...ADMIN.named]);
    });
  }
});

describe('a contact an admin adds, syncs or removes', () => {
  // The mailbox of a made-up address cannot be looked up
  const ADD = { path: '/omega/marketing/contacts', method: 'POST', key: ADMIN.key, body: { email: EMAIL, firstName: 'Quentin', lastName: 'Featherstone', skipValidation: true } };
  const SYNC = { path: '/omega/marketing/contacts', method: 'PUT', key: ADMIN.key, body: { uid: UID } };
  const REMOVE = { path: '/omega/marketing/contacts', method: 'DELETE', key: ADMIN.key, body: { email: EMAIL } };

  const CONTACTS = {
    'added, with an account': { request: ADD, docs: READER, uid: UID },
    'synced': { request: SYNC, docs: READER, uid: UID },
    'removed, with an account': { request: REMOVE, docs: READER, uid: UID },
    'added, with no account': { request: ADD, docs: {}, uid: 'admin-1' },
    'removed, with no account': { request: REMOVE, docs: {}, uid: 'admin-1' },
  };

  for (const [what, { request, docs, uid }] of Object.entries(CONTACTS)) {
    test(`${what}: the mailing library's lines name ${uid === UID ? 'the person' : 'the admin'}, and none holds the address`, async (t) => {
      const { ask } = await marketingBackend(t, { docs: { ...docs, ...ADMIN.docs } });

      const { status, text, lines } = await ask(request);
      const own = lines.filter((line) => /Marketing\.|Beehiiv addSubscriber/.test(line));

      assert.strictEqual(status, 200, text);
      assert.ok(own.some((line) => line.includes('campaigns=ok')), `a line says how it went: ${own.join('\n')}`);
      assert.deepStrictEqual(own.filter((line) => frontsOf([line])[0].uid !== uid), []);
      assertNoneHolds(lines, [...NAMED, ...ADMIN.named]);
    });
  }

  test('one a mailing service refuses: the line of each refusal has the request\'s id and the person\'s, and never the address it quotes', async (t) => {
    const refusal = () => Response.json({ errors: [{ message: `${EMAIL} is not taken` }] }, { status: 400 });
    const { ask } = await marketingBackend(t, {
      docs: { ...READER, ...ADMIN.docs },
      services: {
        'api.sendgrid.com': (body, path) => (path.endsWith('/field_definitions') ? { custom_fields: [] } : refusal()),
        'api.beehiiv.com': refusal,
      },
    });

    for (const request of [ADD, SYNC, REMOVE]) {
      const { lines } = await ask(request);
      const [{ id }] = frontsOf(lines.filter((line) => line.includes('Middleware.process(): Request')));

      for (const service of ['SendGrid', 'Beehiiv']) {
        const refused = lines.filter((line) => new RegExp(`${service} \\w+ error`).test(line));

        assert.ok(refused.length, `${request.method}: ${service}'s refusal has a line: ${lines.join('\n')}`);
        assert.deepStrictEqual(frontsOf(refused), refused.map(() => ({ id, uid: UID })));
      }
      assertNoneHolds(lines, NAMED);
    }
  });
});
