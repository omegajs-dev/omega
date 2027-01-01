/**
 * Test: what goes with a deleted account. The backend finds the person's documents by itself,
 * omega's and the brand's alike, and the job `users-deletions/{uid}` removes them, with their
 * files and their sessions. What a collection keeps does not name the person.
 *
 * The real functions of a full boot, over a project of each case's own on the emulators. No
 * function of the run answers its documents, so a case decides when the job runs, and how often.
 */
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { deletionLane, answerSessions, recordOf, addressOf, DELETE_USER, DELETIONS } = require('../lib/_deletion-lane.js');
const { jobFile, jobDoc, runEvent } = require('../lib/_jobs-lane.js');
const { person } = require('../lib/_signup-lane.js');
const { aroundReads } = require('../lib/_firestore-faults.js');

const JOB = `${DELETIONS}/ada`;
const ADDRESS = addressOf('ada');
const NOW = stamp();
const IN_AN_HOUR = NOW.timestampUNIX + 3600;

/** A person's session in the Realtime Database. */
const session = (owner) => ({ owner, platform: 'macos', timestampUNIX: NOW.timestampUNIX });

/** A deletion's job, with `fields` laid over it. */
const jobOf = (fields = {}) => ({ id: 'ada', owner: 'ada', status: 'pending', retryCount: 0, error: null, deadLetter: false, metadata: { created: NOW, updated: NOW }, ...fields });

/**
 * Ask about each write on its way to Firestore, whichever call made it.
 * @param {object} admin - The case's own admin
 * @param {function(string): Promise<string|void>|string|void} ask - Awaited with a write's path. What it
 *   answers is Firestore's refusal of that one write
 */
function onTheWire(admin, ask) {
  const db = admin.firestore();
  const send = db.request.bind(db);
  const pathOf = ({ delete: gone, update }) => (gone || update.name).split('/documents/')[1];
  // Google's own code of a write it does not allow, which no client tries again
  const PERMISSION_DENIED = 7;

  db.request = async (method, request, ...rest) => {
    if (!['batchWrite', 'commit'].includes(method)) return send(method, request, ...rest);

    const refusals = await Promise.all(request.writes.map(async (write) => ask(pathOf(write))));
    if (!refusals.some(Boolean)) return send(method, request, ...rest);
    if (method === 'commit') throw Object.assign(new Error(refusals.find(Boolean)), { code: PERMISSION_DENIED });

    const writes = request.writes.filter((write, at) => !refusals[at]);
    const { writeResults, status } = writes.length ? await send(method, { ...request, writes }, ...rest) : { writeResults: [], status: [] };

    return {
      writeResults: refusals.map((refusal) => (refusal ? {} : writeResults.shift())),
      status: refusals.map((refusal) => (refusal ? { code: PERMISSION_DENIED, message: refusal } : status.shift())),
    };
  };
}

/** Refuse the write of every essay while `refused()` says so. */
const refuseEssays = (lane, refused = () => true) => onTheWire(lane.admin, (docPath) => (docPath.startsWith('essays/') && refused() ? 'essays are locked' : undefined));

describe('a deleted account takes the person\'s documents with it', () => {
  test('all of them in a collection no setting names, and nobody else\'s', async (t) => {
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada'), 'essays/a': { owner: 'ada' }, 'essays/b': { owner: 'ada' }, 'essays/c': { owner: 'ben' } } });

    await lane.forget();
    const atOnce = await lane.left();
    await lane.lookAgain();

    assert.deepStrictEqual([atOnce, await lane.left()], [['essays/c'], ['essays/c']]);
    assert.strictEqual(await lane.deletion(), undefined, 'the job is gone after its second look');
  });

  test('omega\'s own and a brand\'s go one way, by their owner and never by the id they stand under, and one line names them all', async (t) => {
    const own = { owner: 'ada' };
    const lane = await deletionLane(t, {
      docs: { 'users/ada': recordOf('ada'), 'users-signups/ada': { ...own, id: 'ada', status: 'completed' }, 'payments-carts/ada': own, 'usage/ada': own, 'profiles/ada': own, 'gifts/ada': { owner: 'ben' } },
    });

    await lane.forget();

    assert.deepStrictEqual(await lane.left(), ['gifts/ada']);
    const lines = lane.said('log', ' are gone');
    assert.strictEqual(lines.length, 1, lines.join('\n'));
    assert.ok(lines[0].includes('Deletion of ada: '), lines[0]);
    for (const collection of ['users', 'users-signups', 'payments-carts', 'usage', 'profiles']) {
      assert.ok(lines[0].includes(` ${collection} 1`), `${collection}: ${lines[0]}`);
    }
  });

  test('what lies under a document goes with it', async (t) => {
    const chat = (id, owner) => ({ [`chats/${id}`]: { owner }, [`chats/${id}/messages/b`]: { text: 'Hello' } });
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada'), ...chat('a', 'ada'), ...chat('c', 'ben') } });

    await lane.forget();

    assert.deepStrictEqual(await lane.left(), ['chats/c', 'chats/c/messages/b']);
  });

  test('requests, devices, feedback and mails go, and a mail that waits is never sent', async (t) => {
    const own = { owner: 'ada' };
    const waiting = { ...own, settings: { to: recordOf('ada'), subject: 'Your order', template: 'order' }, sendAt: IN_AN_HOUR };
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada'), 'data-requests/a': own, 'notifications/a': own, 'feedback/a': own, 'emails/a': own, 'emails-queue/a': waiting } });

    await lane.forget();
    await lane.cron();

    assert.deepStrictEqual(await lane.left(), []);
    assert.deepStrictEqual(await lane.mails('ada'), []);
  });

  test('a mail that waits for several people loses this one, and is sent while somebody is left on it', async (t) => {
    const mail = (subject, settings, owner = null) => ({ owner, settings: { subject, template: 'order', ...settings }, sendAt: IN_AN_HOUR });
    const lane = await deletionLane(t, {
      people: ['ada', 'ben', 'cem'].map((uid) => person(uid)),
      docs: {
        ...Object.fromEntries(['ada', 'ben', 'cem'].map((uid) => [`users/${uid}`, recordOf(uid)])),
        'emails-queue/shared': mail('To both', { to: ['ada', 'ben'] }),
        'emails-queue/copied': mail('With copies', { to: 'ben', cc: 'ada', bcc: ['ada'] }, 'ben'),
        'emails-queue/nobody-left': mail('To nobody', { to: ['ada', 'cem'] }),
      },
    });

    await lane.forget('ada');
    assert.deepStrictEqual(await lane.naming('ada'), [], 'no mail names her');
    await lane.forget('cem');
    await lane.cron();

    assert.deepStrictEqual((await lane.mails('ben')).sort(), ['To both', 'With copies']);
    assert.deepStrictEqual([await lane.mails('ada'), await lane.mails('cem')], [[], []]);
    assert.strictEqual(await lane.read('emails-queue/nobody-left'), undefined);
    assert.deepStrictEqual([...lane.said('error', 'nobody-left'), ...lane.said('warn', 'nobody-left')], [], 'a deletion leaves such a mail behind, so it is no fault');
  });

  test('1,200 documents of one collection are gone after one run', async (t) => {
    const essays = Array.from({ length: 1200 }, (_, at) => [`essays/${at}`, { owner: 'ada' }]);
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada'), ...Object.fromEntries(essays) } });

    await lane.forget();

    assert.deepStrictEqual(await lane.left(), []);
  });

  for (const [who, uid, account] of [['an anonymous visitor', 'guest', { by: 'anonymous' }], ['an account with no record', 'ada', {}]]) {
    test(`${who} takes theirs too`, async (t) => {
      const lane = await deletionLane(t, { people: [person(uid, account)], docs: { 'essays/a': { owner: uid } } });

      await lane.forget(uid);

      assert.deepStrictEqual(await lane.left(), []);
    });
  }

  test('an account deleted while its record is being written leaves nothing in the end', async (t) => {
    const lane = await deletionLane(t);
    let deleted = false;
    aroundReads(lane.admin, {
      after: async (docPath) => {
        if (docPath !== 'users/ada' || deleted) return;
        deleted = true;
        await lane.admin.auth().deleteUser('ada');
      },
    });

    await lane.created('ada');
    await lane.erase('ada');

    assert.strictEqual(deleted, true, 'the account went in between');
    assert.deepStrictEqual(await lane.left(), []);
  });
});

describe('a record that no search would find', () => {
  const RECORDS = { 'with no owner': { auth: { uid: 'ada', email: ADDRESS } }, 'that names somebody else': recordOf('ada', { owner: 'ben' }) };
  const faults = (lane) => lane.said('error', '--migration=users');

  for (const [what, record] of Object.entries(RECORDS)) {
    test(`one ${what} goes all the same, and the log and Sentry hear of it`, async (t) => {
      const lane = await deletionLane(t, { docs: { 'users/ada': record, 'users/ben': recordOf('ben') } });

      await lane.forget();

      assert.deepStrictEqual(await lane.left(), ['users/ben']);
      assert.strictEqual(faults(lane).length, 1, faults(lane).join('\n'));
      assert.ok(faults(lane)[0].includes('users/ada'), faults(lane)[0]);
      assert.ok(lane.reported.some((message) => message.includes('users/ada')), lane.reported.join('\n'));
    });
  }

  test('one with its owner goes without such a word', async (t) => {
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada') } });

    await lane.forget();

    assert.deepStrictEqual([await lane.left(), faults(lane), lane.reported], [[], [], []]);
  });
});

describe('a document that is kept no longer names the person', () => {
  const WORDS = 'I moved to Berlin';
  const SOLD = { product: { id: 'premium', name: 'Premium' }, status: 'cancelled', payment: { provider: 'stripe', orderId: 'order-1', resourceId: 'sub_1', unitAmount: 499, currency: 'USD' } };
  const TRACES = {
    request: { ip: '203.0.113.9', userAgent: 'Mozilla/5.0' },
    attribution: { affiliate: { code: 'RITA' }, cookies: { _fbp: 'fb.1.2' } },
    trackingConsent: { analytics: true, marketing: true },
    supplemental: { shipTo: 'Ada Lovelace, London' },
  };
  const EVENT = { type: 'charge.refunded', category: 'subscription', resourceType: 'subscription', resourceId: 'sub_1', chargeId: 'in_1', refundId: 're_1' };
  const RAW = { id: 'evt_1', data: { object: { metadata: { uid: 'ada' }, billing_details: { name: 'Ada Lovelace', email: ADDRESS } } } };
  const ASKED = { reason: WORDS, feedback: WORDS, date: NOW };

  // Each payment record as the pipeline stores it, and what the brand's books keep of it
  const PAYMENTS = {
    'payments-orders/order-1': [
      { id: 'order-1', type: 'subscription', owner: 'ada', provider: 'stripe', resourceId: 'sub_1', unified: SOLD, ...TRACES, requests: { cancellation: ASKED, refund: { ...ASKED, unitAmount: 499, currency: 'USD', full: true } } },
      { id: 'order-1', type: 'subscription', owner: null, provider: 'stripe', resourceId: 'sub_1', unified: SOLD, requests: { cancellation: { date: NOW }, refund: { unitAmount: 499, currency: 'USD', full: true, date: NOW } } },
    ],
    'payments-intents/order-1': [
      { id: 'order-1', provider: 'stripe', owner: 'ada', status: 'completed', productId: 'premium', unitAmount: 499, currency: 'USD', ...TRACES },
      { id: 'order-1', provider: 'stripe', owner: null, status: 'completed', productId: 'premium', unitAmount: 499, currency: 'USD' },
    ],
    'payments-webhooks/evt_1': [
      { id: 'evt_1', provider: 'stripe', status: 'completed', owner: 'ada', orderId: 'order-1', event: EVENT, raw: RAW, refusal: null },
      { id: 'evt_1', provider: 'stripe', status: 'completed', owner: null, orderId: 'order-1', event: EVENT, refusal: null },
    ],
    'payments-webhooks/evt_2': [
      { id: 'evt_2', provider: 'stripe', status: 'completed', owner: 'ada', event: EVENT, raw: RAW, refusal: { reason: 'uid-mismatch', payloadUid: 'ada', providerUid: 'ben', source: 'record' } },
      { id: 'evt_2', provider: 'stripe', status: 'completed', owner: null, event: EVENT, refusal: { reason: 'uid-mismatch', source: 'record' } },
    ],
    'payments-disputes/alert-1': [
      {
        id: 'alert-1', provider: 'chargeblast', status: 'resolved', owner: 'ada', raw: { card: '424242', customerEmail: ADDRESS },
        alert: { id: 'alert-1', unitAmount: 499, currency: 'USD', transactionDate: '2026-01-05', chargeId: 'ch_1', card: { last4: '4242', brand: 'visa' }, customerEmail: ADDRESS },
        match: { customerId: 'cus_1', chargeId: 'ch_1', email: ADDRESS, amountRefunded: 499, currency: 'USD' },
      },
      {
        id: 'alert-1', provider: 'chargeblast', status: 'resolved', owner: null,
        alert: { id: 'alert-1', unitAmount: 499, currency: 'USD', transactionDate: '2026-01-05', chargeId: 'ch_1' },
        match: { customerId: 'cus_1', chargeId: 'ch_1', amountRefunded: 499, currency: 'USD' },
      },
    ],
  };

  /** Every document that is left but `metadata`, by path, once Ada's account went. */
  async function kept(lane) {
    await lane.forget();

    return Object.fromEntries(await Promise.all((await lane.left()).map(async (docPath) => {
      const { metadata, ...data } = await lane.read(docPath);

      return [docPath, data];
    })));
  }

  test('a payment\'s records stay with the amount, the dates and the payment service\'s number, and nothing of the person', async (t) => {
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada'), ...Object.fromEntries(Object.entries(PAYMENTS).map(([docPath, [stored]]) => [docPath, { ...stored, metadata: { created: NOW } }])) } });

    const now = await kept(lane);

    assert.deepStrictEqual(now, Object.fromEntries(Object.entries(PAYMENTS).map(([docPath, [, books]]) => [docPath, books])));
    assert.deepStrictEqual((await lane.read('payments-orders/order-1')).metadata.created, NOW);
    assert.strictEqual(lane.said('log', 'Deletion of ada: ').filter((line) => line.includes('payments-orders 1')).length, 1, 'the line counts what is kept');
  });

  test('an order nobody asked to end gets no empty field', async (t) => {
    const order = { id: 'order-2', type: 'one-time', provider: 'stripe', resourceId: 'cs_1', unified: SOLD };
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada'), 'payments-orders/order-2': { ...order, owner: 'ada' } } });

    assert.deepStrictEqual(await kept(lane), { 'payments-orders/order-2': { ...order, owner: null } });
  });

  test('a collection the brand keeps loses the owner and the fields the brand names, and no other', async (t) => {
    const lane = await deletionLane(t, {
      records: { orders: { keep: true, remove: ['address'], reason: 'The seller still needs the order' } },
      docs: { 'users/ada': recordOf('ada'), 'orders/a': { owner: 'ada', seller: 'ben', address: '1 Main Street', title: 'A lamp' } },
    });

    assert.deepStrictEqual(await kept(lane), { 'orders/a': { owner: null, seller: 'ben', title: 'A lamp' } });
  });

  test('a brand that does not keep its orders has none left, and still its payment events', async (t) => {
    const [order] = PAYMENTS['payments-orders/order-1'];
    const [event, books] = PAYMENTS['payments-webhooks/evt_1'];
    const lane = await deletionLane(t, {
      records: { 'payments-orders': { keep: false, reason: 'The books are kept elsewhere' } },
      docs: { 'users/ada': recordOf('ada'), 'payments-orders/order-1': order, 'payments-webhooks/evt_1': event },
    });

    assert.deepStrictEqual(await kept(lane), { 'payments-webhooks/evt_1': books });
  });

  test('somebody else\'s document that names the person stays theirs, without the id', async (t) => {
    const lane = await deletionLane(t, {
      docs: { 'users/ada': recordOf('ada'), 'orders/b': { owner: 'ben', seller: 'ada' }, 'teams/c': { owner: 'ben', members: ['ada', 'cem'] } },
    });

    assert.deepStrictEqual(await kept(lane), { 'orders/b': { owner: 'ben', seller: null }, 'teams/c': { owner: 'ben', members: ['cem'] } });
  });

  test('and so does a document of nobody\'s, with nothing where the id stood', async (t) => {
    const lane = await deletionLane(t, {
      records: { boards: { owner: false, reason: 'Every visitor reads them' } },
      docs: { 'users/ada': recordOf('ada'), 'boards/a': { title: 'Lamps', seller: 'ada', members: ['ada', 'ben'] } },
    });

    assert.deepStrictEqual(await kept(lane), { 'boards/a': { title: 'Lamps', seller: null, members: ['ben'] } });
  });
});

describe('a record of omega\'s own that names the person where no owner stands', () => {
  // A push to the admin who tries it out, one to a single person, and one for everybody
  const push = (settings) => ({ status: 'pending', type: 'push', sendAt: NOW.timestampUNIX, settings: { name: 'News', body: 'Hello', ...settings } });
  const CAMPAIGNS = {
    'marketing-campaigns/test': push({ test: true, _testUid: 'ada' }),
    'marketing-campaigns/personal': push({ filters: { owner: 'ada' } }),
    'marketing-campaigns/everybody': push({ data: { writtenBy: 'ada' } }),
  };

  test('is there without the id: a campaign, the project\'s own numbers and a mail to somebody else', async (t) => {
    const lane = await deletionLane(t, {
      docs: {
        'users/ada': recordOf('ada'),
        ...CAMPAIGNS,
        'meta/stats': { users: { total: 2 }, syncUsers: { lastPageToken: 'ada' } },
        'emails-queue/invitation': { owner: 'ben', settings: { to: 'ben', subject: 'An invitation', template: 'order', data: { invitedBy: 'ada', note: 'See you' } }, sendAt: IN_AN_HOUR },
      },
    });

    await lane.forget();

    assert.deepStrictEqual(await lane.left(), ['emails-queue/invitation', ...Object.keys(CAMPAIGNS)].sort());
    assert.deepStrictEqual(await lane.naming('ada'), []);
    assert.strictEqual((await lane.read('emails-queue/invitation')).settings.data.note, 'See you', 'the mail has its other words');
  });

  test('and a push that was for the person alone reaches nobody else', async (t) => {
    const lane = await deletionLane(t, { docs: { 'users/ada': recordOf('ada'), ...CAMPAIGNS, 'notifications/of-ben': { owner: 'ben', token: 'of-ben' } } });

    await lane.forget();
    await lane.cron();

    const reached = await Promise.all(['test', 'personal', 'everybody'].map(async (id) => (await lane.read(`marketing-campaigns/${id}`)).results?.push?.subscribers ?? 0));
    assert.deepStrictEqual(reached, [0, 0, 1]);
  });
});

describe('a deletion that does not end at once', () => {
  const DOCS = { 'users/ada': recordOf('ada'), 'essays/a': { owner: 'ada' }, 'gifts/a': { owner: 'ada' }, 'chats/a': { owner: 'ada' } };

  test('a collection that fails stops no other, the log names it, and the next run finishes', async (t) => {
    const lane = await deletionLane(t, { docs: DOCS });
    let locked = true;
    refuseEssays(lane, () => locked);

    await lane.forget();

    assert.deepStrictEqual(await lane.left(), ['essays/a']);
    assert.strictEqual((await lane.deletion())?.status, 'failed');
    const lines = lane.said('error', 'Deletion of ada is not finished');
    assert.strictEqual(lines.length, 1, lines.join('\n'));
    assert.match(lines[0], /still there: essays \([^,]*essays are locked/);

    locked = false;
    await lane.cron();
    await lane.erase('ada');
    assert.deepStrictEqual(await lane.left(), []);

    await lane.lookAgain();
    assert.strictEqual(await lane.deletion(), undefined, 'the job is gone after its second look');
  });

  test('a run that was cut off half way goes on with what is left, once a sweep finds it after 31 minutes', async (t) => {
    const lane = await deletionLane(t, { people: [], docs: { 'essays/a': { owner: 'ada' }, [JOB]: jobOf({ status: 'processing' }) } });

    await lane.sweepIn(31);
    assert.deepStrictEqual(await lane.left(), []);

    await lane.lookAgain();
    assert.strictEqual(await lane.deletion(), undefined, 'the job is gone after its second look');
  });

  test('one that failed five times is given up with one loud line, until somebody starts it again', async (t) => {
    const lane = await deletionLane(t, { docs: DOCS });
    let locked = true;
    refuseEssays(lane, () => locked);

    await lane.deleted('ada');
    for (let run = 0; run < 5; run++) {
      await lane.erase('ada');
      await lane.cron();
    }
    await lane.cron();

    const { status, retryCount, deadLetter } = await lane.deletion() ?? {};
    assert.deepStrictEqual({ status, retryCount, deadLetter }, { status: 'failed', retryCount: 5, deadLetter: true });
    assert.strictEqual(lane.said('error', `Dead-lettering ${JOB}`).length, 1);

    locked = false;
    await lane.admin.firestore().doc(JOB).update({ status: 'pending' });
    await lane.erase('ada');
    await lane.lookAgain();

    assert.deepStrictEqual([await lane.left(), await lane.deletion()], [[], undefined]);
  });

  test('an account that still exists loses nothing, and its job goes with a warning', async (t) => {
    const lane = await deletionLane(t, { docs: { ...DOCS, [JOB]: jobOf() } });

    await lane.erase('ada');

    assert.deepStrictEqual([await lane.left(), await lane.deletion()], [Object.keys(DOCS).sort(), undefined]);
    assert.strictEqual(lane.said('warn', 'Deletion of ada stopped: the account still exists').length, 1);
  });

  test('an event that comes twice, before the job ran, between its two looks or after both, leaves no job and no fault', async (t) => {
    const lane = await deletionLane(t, { docs: DOCS });
    const { deleted, toldAgain } = lane;

    for (const word of [() => deleted('ada'), toldAgain, toldAgain]) {
      await word();
      await toldAgain();
      await lane.erase('ada');
      await toldAgain();
      await lane.erase('ada');
      await lane.lookAgain();

      assert.deepStrictEqual([await lane.left(), await lane.deletion()], [[], undefined]);
    }
    assert.deepStrictEqual([lane.said('error', 'Deletion of ada'), lane.said('error', 'users/ada')], [[], []]);
  });

  test('where Google never tells of the deleted account, the job the route stored waits, and a sweep starts it after half an hour', async (t) => {
    const lane = await deletionLane(t, { docs: DOCS });
    answerSessions(t);

    const [{ status }] = await lane.requests([['ada', DELETE_USER]]);
    const job = await lane.deletion();
    await lane.sweepIn(31);

    assert.strictEqual(status, 200);
    assert.deepStrictEqual(job && [job.id, job.owner, job.status], ['ada', 'ada', 'processing']);
    assert.strictEqual(JSON.stringify(job).includes('@'), false, 'it holds no address');
    assert.deepStrictEqual(await lane.left(), []);
  });

  test('where the sign-in cannot be deleted, no job is left and nothing is gone', async (t) => {
    const lane = await deletionLane(t, { docs: DOCS });
    answerSessions(t);
    const seen = [];
    t.mock.method(lane.admin.auth(), 'deleteUser', async () => {
      seen.push(await lane.deletion());
      throw new Error('Auth is down');
    });

    const [{ status }] = await lane.requests([['ada', DELETE_USER]]);

    assert.strictEqual(status, 500);
    assert.strictEqual(seen[0]?.owner, 'ada', 'the job was stored before the sign-in went');
    assert.deepStrictEqual([await lane.left(), await lane.deletion()], [Object.keys(DOCS).sort(), undefined]);
  });

  // A page that lost the connection asks once more. A finished account ends at once on an admin's word alone
  for (const [when, ask] of [
    ['one after the other', async (lane, request) => [...await lane.requests([request]), ...await lane.requests([request])]],
    ['at the same moment', (lane, request) => lane.requests([request, request])],
  ]) {
    test(`an admin who asks twice for somebody's finished account, ${when}, is told twice that it is done, its person gets one mail, and all of theirs goes`, async (t) => {
      const lane = await deletionLane(t, { docs: { ...DOCS, 'users/ada': recordOf('ada', { flags: { signupProcessed: true } }), 'users/ben': recordOf('ben', { roles: { admin: true } }) } });
      answerSessions(t);

      const answers = await ask(lane, ['ben', { ...DELETE_USER, body: { uid: 'ada' } }]);
      const mails = await lane.mails('ada');
      const held = await lane.deletion();
      await lane.sweepIn(31);

      assert.deepStrictEqual(answers.map(({ status, body }) => [status, body]), [[200, { success: true }], [200, { success: true }]]);
      assert.strictEqual(mails.length, 1, mails.join(', '));
      assert.strictEqual(held?.owner, 'ada', 'the job the first request stored stays');
      assert.deepStrictEqual(await lane.left(), ['users/ben']);
    });
  }

  test('the record goes before any other document does, and from then on the account\'s API key is a visitor\'s', async (t) => {
    const lane = await deletionLane(t, { docs: { 'essays/a': { owner: 'ada' }, 'gifts/a': { owner: 'ada' } } });
    await lane.created('ada');
    const { api: { privateKey } } = await lane.record('ada');
    const withKey = async () => (await lane.requests([['ada', { route: 'omega/user/subscription', method: 'GET', headers: { authorization: `Bearer ${privateKey}` } }]]))[0].status;
    assert.strictEqual(await withKey(), 200, 'the premise');

    const reached = Promise.withResolvers();
    const goOn = Promise.withResolvers();
    await lane.deleted('ada');
    onTheWire(lane.admin, async (docPath) => {
      if (/^users(-deletions)?\//.test(docPath)) return;
      reached.resolve({ record: await lane.record('ada') });
      await goOn.promise;
    });

    const running = lane.erase('ada');
    const first = await Promise.race([reached.promise, running.then(() => 'no other document went')]);
    const status = await withKey();
    goOn.resolve();
    await running;

    assert.deepStrictEqual([first, status], [{ record: undefined }, 401]);
    assert.deepStrictEqual(await lane.left(), []);
  });
});

describe('what is no document goes too', () => {
  const DOCS = { 'users/ada': recordOf('ada') };

  test('the files under the person\'s folder, and none under a folder whose name begins the same', async (t) => {
    const lane = await deletionLane(t, { docs: DOCS });
    await Promise.all(['owner/ada/photo.jpg', 'owner/ada/trips/rome.jpg', 'owner/ada-lee/photo.jpg', 'owner/ben/photo.jpg'].map((name) => lane.bucket.file(name).save('a picture', { resumable: false })));

    await lane.forget();

    assert.deepStrictEqual(await lane.files(), ['owner/ada-lee/photo.jpg', 'owner/ben/photo.jpg']);
  });

  for (const [what, takeAway] of [
    ['whose config names no bucket', ({ omega }) => { delete omega.config.cloud.config.storageBucket; }],
    // The emulator makes a bucket as it is asked for, so Google's answer about a missing one is given here
    ['whose bucket was never made', ({ admin }) => {
      const missing = async () => { throw Object.assign(new Error('The specified bucket does not exist.'), { code: 404 }); };
      admin.storage = () => ({ bucket: () => ({ getFiles: missing, deleteFiles: missing }) });
    }],
  ]) {
    test(`a project ${what} has no file to lose, and that is no failure`, async (t) => {
      const lane = await deletionLane(t, { docs: DOCS });
      takeAway(lane);

      await lane.forget();

      assert.deepStrictEqual(await lane.left(), []);
      assert.deepStrictEqual(lane.said('error', 'Deletion of ada'), []);
    });
  }

  test('the sessions, in each of the rooms', async (t) => {
    const lane = await deletionLane(t, { docs: DOCS });
    const rooms = lane.admin.database().ref();
    await rooms.set({ sessions: { app: { a: session('ada') }, online: { b: session('ada'), c: session('ben') } } });

    await lane.forget();

    assert.deepStrictEqual((await rooms.get()).val(), { sessions: { online: { c: session('ben') } } });
  });

  test('the files of a background job, with the job', async (t) => {
    const files = { photo: { size: 9 } };
    const lane = await deletionLane(t, {
      docs: { ...DOCS, 'background-jobs/job-a': jobDoc('job-a', { files }), 'background-jobs/job-b': jobDoc('job-b', { files, owner: 'ben' }) },
    });
    await Promise.all(['job-a', 'job-b'].map((id) => lane.bucket.file(`background-jobs/${id}/photo`).save('a picture', { resumable: false })));

    await lane.forget();

    assert.deepStrictEqual([await lane.left(), await lane.files()], [['background-jobs/job-b'], ['background-jobs/job-b/photo']]);
  });

  test('a background job that still runs then writes nothing anew', async (t) => {
    const lane = await deletionLane(t, { docs: { ...DOCS, 'background-jobs/job-a': jobDoc('job-a') }, files: { 'jobs/essay.js': jobFile('essay') } });
    const begun = Promise.withResolvers();
    const written = Promise.withResolvers();
    lane.omega.work = { essay: ({ progress }) => { progress('Once upon'); begun.resolve(); return written.promise; } };

    const running = runEvent(lane.omega, await lane.admin.firestore().doc('background-jobs/job-a').get());
    await Promise.race([begun.promise, running]);
    await lane.forget();
    written.resolve('Once upon a time');
    await running;

    assert.deepStrictEqual(await lane.left(), []);
  });
});
