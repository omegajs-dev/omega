/**
 * Test: the routes an admin alone may call, whoever else asks
 *
 * One rule in one wording: nobody signed in is a 401, and anybody signed in who is no admin a
 * 403, whatever other role they hold. Each route is asked in one whole request over a backend
 * of the case's own, with input it takes, so that a check left out would act on it.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, writeTree } = require('@omega.js/backend/test');
const { ADMIN, ownBackend } = require('../lib/_request-lines.js');
const withoutTag = require('../lib/_without-tag.js');

/** Each route, by its method and its path, with what a caller would send it. */
const ROUTES = {
  'GET verts': {},
  'POST verts': { title: 'A vert', link: 'https://shop.example/item' },
  'PUT verts': { id: 'vert-1', title: 'Another title' },
  'DELETE verts': { id: 'vert-1' },
  'GET marketing/campaigns': {},
  'POST marketing/campaigns': { name: 'A campaign', subject: 'A subject', sendAt: '2099-01-01' },
  'PUT marketing/campaigns': { id: 'campaign-1', subject: 'Another subject' },
  'DELETE marketing/campaigns': { id: 'campaign-1' },
  'PUT marketing/contacts': { uid: 'user-1' },
  'DELETE marketing/contacts': { email: 'user-1@omegajs-test.dev' },
  'GET admin/database': { path: '_test/admin-only' },
  'POST admin/database': { path: '_test/admin-only', document: { text: 'Written' } },
  'POST admin/emails': { to: 'user-1@omegajs-test.dev', subject: 'A subject' },
  'GET admin/firestore': { path: 'feedback/feedback-1' },
  'POST admin/firestore': { path: 'feedback/feedback-1', document: { text: 'Written over' } },
  'DELETE admin/firestore': { path: 'feedback/feedback-1' },
  'POST admin/firestore/query': { queries: [{ collection: 'feedback' }] },
  'POST admin/infer-contact': {},
  'POST admin/notifications': { notification: { title: 'A title', body: 'A body' } },
  'POST admin/payment': {},
  'GET admin/stats': { update: true },
  'POST admin/users': { kind: 'person', email: 'somebody-new@omegajs-test.dev' },
  'PUT admin/users': { uid: 'user-1', roles: { admin: true } },
  'POST handler/post': { url: 'a-post', title: 'A post', sendNotification: false },
  'POST restart': {},
};

const DOCS = {
  'users/user-1': {
    auth: { uid: 'user-1', email: 'user-1@omegajs-test.dev' },
    // Every role but the one asked for
    roles: { admin: false, blogger: true, developer: true, betaTester: true },
    api: { clientId: 'client-of-the-user', privateKey: 'key-of-the-user' },
  },
  'verts/vert-1': { title: 'A vert', link: 'https://shop.example/item' },
  'marketing-campaigns/campaign-1': { status: 'pending', sendAt: 4070919600, type: 'email', settings: { name: 'A campaign', subject: 'A subject' } },
  'feedback/feedback-1': { text: 'Nice' },
};

/**
 * Stand the process in a folder of its own for the rest of a case. `restart` removes the packages of the
 * folder it stands in, so a check left out there finds these.
 * @param {object} t - The case
 * @returns {string} The folder of the packages
 */
function standInScratch(t) {
  const home = process.cwd();
  const scratch = writeTree({ 'node_modules/kept/index.js': '' }, 'omega-admin-only-');

  process.chdir(scratch);
  t.after(() => process.chdir(home));

  return path.join(scratch, 'node_modules');
}

/**
 * What every route answers one caller, and what was changed by all of them.
 * @param {object} t - The case
 * @param {string} [key] - The API key the caller signs in with, none for nobody
 * @returns {Promise<{ answers: Object<string, string>, changed: string[] }>} Each answer as its status and its words, without
 *   the tag of its request, and the path of each document that is not as it was
 */
async function askAll(t, key) {
  const { ask, changed } = await ownBackend(t, { docs: DOCS });
  const answers = {};

  standInScratch(t);

  for (const [name, input] of Object.entries(ROUTES)) {
    const [method, route] = name.split(' ');
    const { status, text } = await ask(method === 'GET'
      ? { path: `/omega/${route}?${new URLSearchParams(input)}`, key }
      : { path: `/omega/${route}`, method, body: input, key });

    answers[name] = `${status} ${withoutTag(text)}`;
  }

  return { answers, changed: await changed() };
}

/** `askAll()`'s answer where every route says the same and none did anything. */
const refusedWith = (words) => ({ answers: Object.fromEntries(Object.keys(ROUTES).map((name) => [name, words])), changed: [] });

describe('The routes an admin alone may call', () => {
  test('nobody signed in: each answers 401 in one wording, and does nothing', async (t) => {
    assert.deepStrictEqual(await askAll(t), refusedWith('401 Authentication required'));
  });

  test('somebody signed in who is no admin: each answers 403 in one wording, and does nothing', async (t) => {
    assert.deepStrictEqual(await askAll(t, 'key-of-the-user'), refusedWith('403 Admin access required'));
  });

  test('a GET on restart is a 405 for an admin too, and ends nothing', async (t) => {
    const { ask } = await ownBackend(t, { docs: ADMIN.docs });
    const packages = standInScratch(t);

    const { status, text } = await ask({ path: '/omega/restart', key: ADMIN.key });

    assert.strictEqual(status, 405, text);
    assert.ok(fs.existsSync(path.join(packages, 'kept', 'index.js')), 'the packages of the running copy are still there');
  });
});
