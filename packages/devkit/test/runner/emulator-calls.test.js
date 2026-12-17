/**
 * The suite's own calls to an emulator (src/test/firebase-emulator.js), read off a
 * server on a loopback port: what `ask`, `seed` and `read` send, and what each answer means.
 * The client's and the manager's suites run them on the real emulators.
 */
const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const { describe, test } = require('@omega.js/devkit/test');

const { ask, seed, read, send } = require('@omega.js/devkit/test/firebase-emulator');

/** A server of the case's own that answers every request the same; `asked` holds each one it got. */
async function emulator(t, { status = 200, body = '{}' } = {}) {
  const asked = [];
  const server = http.createServer(async (request, response) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    const { method, url, headers: { authorization, connection } } = request;
    asked.push({ method, url, authorization, connection, body: text && JSON.parse(text) });
    response.writeHead(status).end(body);
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, asked };
}

describe('the suite\'s own calls to an emulator', () => {
  test('a call goes as an owner, on a connection no later call is handed', async (t) => {
    const { url, asked } = await emulator(t, { body: '{"name":"a"}' });

    assert.deepStrictEqual(await ask(`${url}/doc`), { name: 'a' });
    assert.deepStrictEqual(asked, [{ method: 'GET', url: '/doc', authorization: 'Bearer owner', connection: 'close', body: '' }]);
  });

  test('seed puts a whole document in place, in Firestore\'s typed values', async (t) => {
    const { url, asked } = await emulator(t);

    await seed(`${url}/documents`, 'users/u1', { plan: 'basic' });
    const [{ method, url: at, body }] = asked;
    assert.deepStrictEqual({ method, at, body }, { method: 'PATCH', at: '/documents/users/u1', body: { fields: { plan: { stringValue: 'basic' } } } });
  });

  test('read answers a document as it stands, its typed values decoded', async (t) => {
    const fields = { plan: { stringValue: 'pro' }, reminderIndex: { integerValue: '2' }, metadata: { mapValue: { fields: { open: { booleanValue: true } } } } };
    const { url, asked } = await emulator(t, { body: JSON.stringify({ name: 'users/u1', fields }) });

    assert.deepStrictEqual(await read(`${url}/documents`, 'users/u1'), { plan: 'pro', reminderIndex: 2, metadata: { open: true } });
    const [{ method, url: at, authorization }] = asked;
    assert.deepStrictEqual({ method, at, authorization }, { method: 'GET', at: '/documents/users/u1', authorization: 'Bearer owner' });
  });

  test('read of a document the emulator answers 404 for answers null', async (t) => {
    const { url } = await emulator(t, { status: 404, body: 'no such document' });
    assert.strictEqual(await read(`${url}/documents`, 'payments-carts/u1'), null);
  });

  test('a read of what is not there answers null, and a write that gets a 404 fails', async (t) => {
    const { url } = await emulator(t, { status: 404, body: 'no such path' });

    assert.strictEqual(await ask(`${url}/doc`), null);
    await assert.rejects(ask(`${url}/doc`, { method: 'POST', body: {} }), /POST .*\/doc answered 404: no such path/);
  });

  test('any other refusal fails, naming the call and its answer', async (t) => {
    const { url } = await emulator(t, { status: 400, body: 'bad fields' });
    await assert.rejects(ask(`${url}/doc`), /GET .*\/doc answered 400: bad fields/);
  });

  test('a read ends early once the text so far is enough, with the channel still open', async (t) => {
    const server = http.createServer((request, response) => { response.write('first'); }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });

    const { status, text } = await send(`http://127.0.0.1:${server.address().port}`, { method: 'GET', headers: {} }, (so) => so === 'first');
    assert.deepStrictEqual({ status, text }, { status: 200, text: 'first' });
  });
});
