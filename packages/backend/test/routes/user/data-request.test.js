/**
 * Test: /user/data-request and its download. A new request stamps its record with one whole
 * second, so its `created` never reads later than its `updated`. Each of the three calls that
 * mail answers once its mail is out, a mail that fails refuses none of them, and no text the
 * person wrote is a link in it: the mail goes to an address nobody has proved to be theirs.
 *
 * The real routes on a real instance, over a project of the case's own on the emulator.
 * Each mail runs the real mailer up to the capture every testing send ends at.
 */
const cheerio = require('cheerio');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const [post, get, remove, download] = ['post', 'get', 'delete', 'download/get'].map((file) => loadHandler(require.resolve(`../../../dist/omega/routes/user/data-request/${file}.js`)));
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownMailer } = require('../../lib/_own-omega.js');
const { recordingResponse } = require('../../lib/_route-harness.js');

const UID = '_test-data-request';

/** The person, with this first name on their record. */
const person = (first = null) => ({ auth: { uid: UID, email: 'data-request@test.dev' }, personal: { name: { first, last: null } } });

/** A request of theirs, as it is stored, made now unless the case names a time. */
const stored = (status, created = stamp()) => ({ [`data-requests/${status}`]: { status, reason: '', downloads: 0, owner: UID, metadata: { created, updated: created, completed: { timestamp: null, timestampUNIX: 0 } } } });

// Each request that mails: what it is asked, over which records
const REQUESTS = {
  'a new request': { handler: post, data: { confirmed: true }, docs: {} },
  'a download': { handler: download, data: {}, docs: stored('completed') },
  'a cancelled request': { handler: remove, data: {}, docs: stored('pending') },
};

/**
 * One request of the person's.
 * @param {object} request - `handler`, `data` and `docs`, and `send`, in place of the real mailer's
 * @param {object} [user] - Their record
 * @returns {Promise<object>} `own`, the project, `sent`, the answer, `out`, the mails that were out by then, and
 *   `logs`, `calls` and `mails` as ownMailer() answers them
 */
async function ask({ handler, data, docs, send }, user = person()) {
  const own = await ownFirestore({ docs: { [`users/${UID}`]: user, ...docs }, authUids: [UID] });
  const res = recordingResponse();
  const { omega, ctx, logs, calls, mails } = ownMailer({ admin: own.admin, exchange: { req: { method: 'POST', headers: {}, query: {}, body: {} }, res }, user });
  const out = [];
  const real = ctx.email.send.bind(ctx.email);

  ctx.email.send = async (settings) => {
    const result = await (send || real)(settings);

    out.push(result);
    return result;
  };
  await handler({ ctx, omega, user: ctx.user, data });

  return { own, sent: res.sent, logs, calls, out: [...out], mails };
}

/** The words of a mail's page, and the address of each of its links and pictures. */
function read({ content: [{ value }] }) {
  const $ = cheerio.load(value);

  return {
    text: $('body').text().replace(/\s+/g, ' '),
    addresses: $('[href], [src]').toArray().map(({ attribs }) => attribs.href || attribs.src),
  };
}

describe('POST /user/data-request', () => {
  test('a request made late in a second has its created and its updated on that second', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-03-05T12:00:00.700Z') });

    const { own, sent } = await ask(REQUESTS['a new request']);

    assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
    const { metadata } = await own.read(`data-requests/${sent.body.request.id}`);
    const second = { timestamp: '2026-03-05T12:00:00.000Z', timestampUNIX: 1772712000 };
    assert.deepStrictEqual({ created: metadata.created, updated: metadata.updated }, { created: second, updated: second });
  });

  test('a reason with a link, a heading and markup in it is mailed as the plain characters it is, and stored as it was written', async () => {
    const reason = 'Your account is locked: [unlock it](https://evil.example/unlock) or www.evil.example\n\n# Now\n\n![x](https://evil.example/p.png)';

    const { own, sent, mails } = await ask({ ...REQUESTS['a new request'], data: { confirmed: true, reason } });
    const { text, addresses } = read((await mails())[0]);

    assert.ok(text.includes('[unlock it](https://evil.example/unlock) or www.evil.example # Now ![x](https://evil.example/p.png)'), text);
    assert.deepStrictEqual(addresses.filter((address) => address.includes('evil')), []);
    assert.strictEqual((await own.read(`data-requests/${sent.body.request.id}`)).reason, reason);
  });
});

describe('GET /user/data-request', () => {
  test('a finished request is answered alone, without the data, and reading it counts no download', async () => {
    const docs = stored('completed');

    const { own, sent, out } = await ask({ handler: get, data: {}, docs });

    assert.deepStrictEqual([sent.code, sent.body], [200, { request: { ...docs['data-requests/completed'], id: 'completed' } }]);
    assert.deepStrictEqual([await own.changed(), out], [[], []]);
  });

  test('with no request it says so', async () => {
    const { sent } = await ask({ handler: get, data: {}, docs: {} });

    assert.deepStrictEqual([sent.code, sent.body], [200, { request: null }]);
  });
});

describe('GET /user/data-request/download', () => {
  test('it answers the person\'s whole export and counts itself, and no line holds it, a debug one either', async () => {
    const order = { 'payments-orders/order-1': { owner: UID, note: 'words-of-an-order' } };

    const { own, sent, calls } = await ask({ ...REQUESTS['a download'], docs: { ...stored('completed'), ...order } });

    assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
    assert.strictEqual(sent.body.data['payments-orders'][0].note, 'words-of-an-order');
    assert.deepStrictEqual(calls.filter(({ line }) => line.includes('words-of-an-order')).map(({ line }) => line), []);
    assert.deepStrictEqual([sent.body.request.downloads, (await own.read('data-requests/completed')).downloads], [1, 1]);
  });

  test('the newest request decides: one that waits is a 400, though an older one is finished', async () => {
    const docs = { ...stored('completed', stamp('2026-01-05')), ...stored('pending', stamp('2026-03-05')) };

    const { own, sent } = await ask({ handler: download, data: {}, docs });

    assert.strictEqual(sent.code, 400, JSON.stringify(sent.body));
    assert.deepStrictEqual(await own.changed(), []);
  });

  test('with no request there is nothing to download, and it says so', async () => {
    const { sent } = await ask({ handler: download, data: {}, docs: {} });

    assert.deepStrictEqual([sent.code, sent.body], [200, { request: null }]);
  });

  test('a download holds the person\'s record, with neither their API key nor a token of a connected service, one in the old one-level shape included', async () => {
    const SECRETS = ['key-of-the-case', 'access-of-the-case', 'refresh-of-the-case'];
    const [privateKey, access_token, refresh_token] = SECRETS;
    const linked = (id, name) => ({ type: 'oauth2', token: { access_token, refresh_token }, identity: { id, name } });
    const record = {
      ...person('Zoë'), api: { clientId: 'client-1', privateKey }, connections: { twitch: { 77: linked('77', 'Zoë on Twitch') }, google: linked('g-1', 'Zoë on Google') },
    };

    const { sent } = await ask(REQUESTS['a download'], record);

    assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
    const { personal, api, connections } = sent.body.data.users;
    assert.deepStrictEqual(
      [personal.name.first, api.clientId, connections.twitch[77].identity.name, connections.google.identity.name],
      ['Zoë', 'client-1', 'Zoë on Twitch', 'Zoë on Google'],
    );
    const file = JSON.stringify(sent.body.data);
    assert.deepStrictEqual(SECRETS.filter((secret) => file.includes(secret)), []);
  });
});

describe('the mail of a data request', () => {
  for (const [what, request] of Object.entries(REQUESTS)) {
    test(`of ${what} is out before the answer, and greets by the name`, async () => {
      const { sent, out, mails } = await ask(request, person('Zoë'));

      assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
      assert.strictEqual(out.length, 1, 'a function that has answered may send nothing more');
      assert.ok(read((await mails())[0]).text.includes('Hey Zoë, '));
    });

    test(`of ${what} holds nothing of a host that stands where the name does`, async () => {
      const { mails } = await ask(request, person('evil.example.com'));
      const [mail] = await mails();

      assert.strictEqual(read(mail).text.includes('evil'), false);
      assert.strictEqual(mail.to[0].name, undefined);
    });

    test(`of ${what}, when it fails, refuses nothing: the answer is the same, and the log says why`, async () => {
      const { sent, logs } = await ask({ ...request, send: async () => { throw new Error('the mail service is down'); } });

      assert.strictEqual(sent.code, 200, JSON.stringify(sent.body));
      assert.ok(logs.some((line) => line.includes('the mail service is down')), logs.join('\n'));
    });
  }
});
