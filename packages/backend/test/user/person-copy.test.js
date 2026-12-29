/**
 * Test: what stands in the copy of a person's data. It holds every document whose `owner` the
 * person is, in whatever collection, with what lies under it, and their sessions. It holds nothing
 * of anybody else, no secret, and nothing the brand's config leaves out.
 *
 * Each case has the real copy written over a project of its own on the emulators, and reads it as
 * the JSON a person opens. When it is made, and where it lies: test/events/data-copy.test.js.
 */
const assert = require('node:assert/strict');
const { Writable } = require('node:stream');
const { finished } = require('node:stream/promises');
const { describe, test } = require('@omega.js/backend/test');
const { stamp } = require('@omega.js/client/modules/stamp.js');
const { deepMerge } = require('../../dist/vendor/config/merge.js');
const { writeCopy } = require('../../dist/omega/libraries/person/copy.js');
const { loadHandler } = require('../../dist/omega/libraries/load-handler.js');
const { ownFirestore } = require('../lib/_own-firestore.js');
const { ownOmega, ownContext, ownMailer } = require('../lib/_own-omega.js');

// The job that sends the mails that wait
const queued = loadHandler(require.resolve('../../dist/omega/events/cron/frequent/email-queue.js'));

const DAY = 24 * 60 * 60;
const NOW = stamp();
const ADA = { owner: 'ada', auth: { uid: 'ada', email: 'ada@example.com' } };

/**
 * The copy of Ada's data.
 * @param {object} [options]
 * @param {Object<string, object>} [options.docs] - The documents beside her record, by path
 * @param {object} [options.records] - What the brand's config says of its collections
 * @param {object} [options.rooms] - What the Realtime Database holds
 * @returns {Promise<object>}
 */
async function copyOf({ docs = {}, records = {}, rooms } = {}) {
  const { admin } = await ownFirestore({ docs: { 'users/ada': ADA, ...docs }, authUids: ['ada'] });
  const omega = ownOmega({ admin });
  omega.config.records = deepMerge(omega.config.records, records);
  if (rooms) await admin.database().ref().set(rooms);

  return JSON.parse(await textOf(omega));
}

/** The copy of Ada's data over the project of this instance, as the text of its file. */
async function textOf(omega) {
  const chunks = [];
  const stream = new Writable({ write(chunk, encoding, done) { chunks.push(chunk); done(); } });
  await writeCopy({ ctx: ownContext(omega).ctx, omega, uid: 'ada', stream });
  // Whoever ends it, all is in it by now
  if (!stream.writableEnded) stream.end();
  await finished(stream);

  return Buffer.concat(chunks).toString();
}

describe('the copy of a person\'s data', () => {
  test('holds their documents of a collection no setting names, and nobody else\'s', async () => {
    const copy = await copyOf({ docs: { 'essays/a': { owner: 'ada', title: 'Bees' }, 'essays/b': { owner: 'ben', title: 'Wasps' } } });

    assert.deepStrictEqual(copy.essays, [{ owner: 'ada', title: 'Bees', id: 'a' }]);
  });

  test('holds what lies under a document, under a key of its own', async () => {
    const copy = await copyOf({ docs: {
      'chats/a': { owner: 'ada' }, 'chats/a/messages/b': { text: 'Hello' }, 'chats/a/messages/b/marks/c': { mark: 'read' }, 'chats/d': { owner: 'ada' }, 'chats/d/messages/e': { text: 'Bye' },
      'chats/f': { owner: 'ben' }, 'chats/f/messages/g': { text: 'Not hers' },
    } });

    assert.deepStrictEqual(copy.chats, [{ owner: 'ada', id: 'a' }, { owner: 'ada', id: 'd' }]);
    assert.deepStrictEqual(
      Object.fromEntries(Object.entries(copy).filter(([key]) => key.startsWith('chats/'))),
      { 'chats/a/messages': [{ text: 'Hello', id: 'b' }], 'chats/a/messages/b/marks': [{ mark: 'read', id: 'c' }], 'chats/d/messages': [{ text: 'Bye', id: 'e' }] },
    );
  });

  test('holds neither a collection the brand leaves out nor the counters of the day', async () => {
    const copy = await copyOf({
      records: { 'spam-scores': { download: false, reason: 'It would show how spam is found' } },
      docs: { 'essays/a': { owner: 'ada' }, 'spam-scores/a': { owner: 'ada', score: 7 }, 'usage/ada': { owner: 'ada', connections: { google: { csrf: 'secret-of-the-case' } } } },
    });

    assert.deepStrictEqual(['essays', 'spam-scores', 'usage'].filter((collection) => collection in copy), ['essays']);
  });

  test('holds no document of somebody else that names them', async () => {
    const copy = await copyOf({ docs: { 'orders/a': { owner: 'ada', seller: 'ben' }, 'orders/b': { owner: 'ben', seller: 'ada' } } });

    assert.deepStrictEqual(copy.orders, [{ owner: 'ada', seller: 'ben', id: 'a' }]);
  });

  test('holds each of their sessions, in whatever room it is, and behind them what a brand keeps under the same name', async () => {
    const at = (owner, platform) => ({ owner, platform, timestampUNIX: NOW.timestampUNIX });
    const copy = await copyOf({
      docs: { 'sessions/d': at('ada', 'her yoga class'), 'sessions/e': at('ben', 'his yoga class') },
      rooms: { sessions: { app: { a: at('ada', 'her laptop') }, online: { b: at('ada', 'her phone'), c: at('ben', 'his tablet') } } },
    });

    assert.deepStrictEqual(copy.sessions.map(({ platform }) => platform), ['her laptop', 'her phone', 'her yoga class']);
  });

  test('holds their record in a list of one, with neither their API key nor a token of a connected service, one in the old one-level shape included', async () => {
    const SECRETS = ['key-of-the-case', 'access-of-the-case', 'refresh-of-the-case'];
    const [privateKey, access_token, refresh_token] = SECRETS;
    const linked = (id, name) => ({ type: 'oauth2', token: { access_token, refresh_token }, identity: { id, name } });
    const copy = await copyOf({ docs: {
      'users/ada': { ...ADA, api: { clientId: 'client-1', privateKey }, connections: { twitch: { 77: linked('77', 'Zoë on Twitch') }, google: linked('g-1', 'Zoë on Google') } },
    } });

    assert.strictEqual(copy.users.length, 1, 'their record is the one account in it');
    const [{ auth, api, connections }] = copy.users;
    assert.deepStrictEqual(
      [auth.email, api.clientId, connections.twitch[77].identity.name, connections.google.identity.name],
      ['ada@example.com', 'client-1', 'Zoë on Twitch', 'Zoë on Google'],
    );
    assert.deepStrictEqual(SECRETS.filter((secret) => JSON.stringify(copy).includes(secret)), []);
  });

  test('holds nothing secret of an account in a mail that waits for its day, and the mail reaches everybody on it when it is due', async (t) => {
    const accountOf = (uid) => ({
      owner: uid, auth: { uid, email: `${uid}@example.com` }, api: { clientId: `client-${uid}`, privateKey: `key-of-${uid}` },
      connections: { google: { [uid]: { type: 'oauth2', token: { access_token: `token-of-${uid}` }, identity: { id: uid } } } },
    });
    const people = ['ada', 'ben', 'cem'];
    const [ada, ben, cem] = people.map(accountOf);
    const own = await ownFirestore({ docs: { 'users/ada': ada, 'users/ben': ben, 'users/cem': cem }, authUids: ['ada'] });
    const { omega, ctx, statuses, mails } = ownMailer({ admin: own.admin });
    const asked = Date.now();
    await ctx.email.send({
      to: ada, cc: ben, bcc: [cem, { email: 'dora@example.com', name: 'Dora' }], subject: 'Your essay', template: 'card', data: { content: { title: 'Hi', message: 'It is due' } }, sendAt: Math.floor(asked / 1000) + (5 * DAY),
    });

    const queue = JSON.stringify([...await own.all()].filter(([docPath]) => docPath.startsWith('emails-queue/')));
    const copy = await textOf(omega);
    t.mock.timers.enable({ apis: ['Date'], now: asked + (3 * DAY * 1000) });
    await queued({ ctx, omega, context: {} });

    assert.strictEqual(JSON.parse(copy)['emails-queue'].length, 1, 'the premise: it waits, and is Ada\'s');
    const secretsIn = (text) => people.flatMap((uid) => [`key-of-${uid}`, `token-of-${uid}`]).filter((secret) => text.includes(secret));
    assert.deepStrictEqual({ queue: secretsIn(queue), copy: secretsIn(copy) }, { queue: [], copy: [] });
    assert.deepStrictEqual(people.filter((uid) => queue.includes(`${uid}@example.com`)), [], 'an account lies there as its id alone');
    assert.deepStrictEqual(await statuses(), ['queued', 'captured']);
    const { to, cc, bcc } = (await mails())[1];
    // The brand itself gets a copy of each mail
    const readers = [to, cc, bcc].map((list) => list.map(({ email }) => email).filter((email) => email !== omega.config.brand.contact.email).sort());
    assert.deepStrictEqual(readers, [['ada@example.com'], ['ben@example.com'], ['cem@example.com', 'dora@example.com']]);
  });

  test('holds a mail they were sent, and no address of the brand\'s that got it unseen', async (t) => {
    const { admin } = await ownFirestore({ docs: { 'users/ada': ADA }, authUids: ['ada'] });
    const omega = ownOmega({ admin, env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined, SENDGRID_API_KEY: 'SG.key-of-the-case' } });
    omega.config.brand.contact.carbonCopy = [{ email: 'audit@example.com' }];
    // SendGrid is a cloud, so its one call is answered here
    const { mock } = t.mock.method(omega.require('@sendgrid/mail').client, 'request', async () => [{ statusCode: 202, headers: { 'x-message-id': 'message-1' }, body: '' }, '']);
    await ownContext(omega).ctx.email.send({ to: 'ada', subject: 'Your order', template: 'order' });

    const text = await textOf(omega);

    assert.ok(JSON.stringify(mock.calls[0].arguments).includes('audit@example.com'), 'the premise: it went there too');
    assert.deepStrictEqual(JSON.parse(text).emails.map(({ request }) => request.subject), ['Your order']);
    assert.strictEqual(text.includes('audit@example.com'), false);
  });

  test('without their record is an error that names the migration which gives it its owner', async () => {
    const { owner, ...record } = ADA;

    await assert.rejects(copyOf({ docs: { 'users/ada': record, 'essays/a': { owner } } }), /users\/ada has no owner.*--migration=users/);
  });
});
