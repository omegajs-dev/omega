/**
 * Test: events/auth/on-delete.js: the function of a deleted account does what needs the account
 * as Google hands it over, or its record: the mailing lists, the brand's hook, and its traces in
 * the referrer's list and in the prune's logs. It starts the job that removes the documents at
 * its very end, however the rest went. A function's machine may stop the moment it ends, so
 * what it did not wait for may never happen.
 *
 * The real handler over a project of the case's own on the emulator. The mailing lists are a
 * cloud, so their one call is answered here.
 */
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const onDelete = loadHandler(require.resolve('../../../dist/omega/events/auth/on-delete.js'));
const assert = require('node:assert/strict');
const { describe, test, happensWithin, writeTree } = require('@omega.js/backend/test');
const { failWrites } = require('../../lib/_firestore-faults.js');
const { ownFirestore } = require('../../lib/_own-firestore.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');

const UID = 'deleted-ada';
const EMAIL = 'deleted-ada@example.com';
const JOB = `users-deletions/${UID}`;
const RECORD = { owner: UID, auth: { uid: UID, email: EMAIL }, flags: { signupProcessed: true }, attribution: { affiliate: { code: 'RITA7' } } };
const DOCS = {
  'meta/stats': { users: { total: 1 } },
  [`users/${UID}`]: RECORD,
  'essays/a': { owner: UID, title: 'Bees' },
};

/** Whether a write stores the job anew, and does not change one that is there. */
const isNewJob = (docPath, data) => docPath === JOB && data.status === 'processing';

/**
 * The handler over a project holding the account's record.
 * @param {object} [options]
 * @param {function(string): Promise<object>} [options.remove] - The mailing lists' answer
 * @param {string} [options.hook] - The brand's own hooks/auth/on-delete.js
 * @param {Object<string, object>} [options.docs] - More documents, by path
 */
async function deletion({ remove = async () => ({}), hook, docs = {} } = {}) {
  const own = await ownFirestore({ docs: { ...DOCS, ...docs } });
  const cwd = writeTree(hook ? { 'hooks/auth/on-delete.js': hook } : {}, 'omega-on-delete-');
  const omega = ownOmega({ admin: own.admin, cwd });
  const { ctx, calls } = ownContext(omega);
  ctx.email.remove = remove;
  const linesOf = (level) => calls.filter((call) => call.level === level).map(({ line }) => line);

  return {
    own,
    omega,
    errors: () => linesOf('error'),
    lines: () => linesOf('log'),
    status: async () => (await own.read(JOB))?.status,
    run: () => onDelete({ ctx, omega, user: { uid: UID, email: EMAIL }, context: { eventType: 'providers/firebase.auth/eventTypes/user.delete' } }),
  };
}

describe('the function of a deleted account', () => {
  test('ends only after a slow mailing list has dropped the address, and starts the job then', async (t) => {
    const asked = Promise.withResolvers();
    const dropped = Promise.withResolvers();
    const { status, run } = await deletion({
      remove: (address) => {
        asked.resolve(address);
        return dropped.promise;
      },
    });
    let ended = false;

    const running = run().then(() => { ended = true; });
    assert.strictEqual(await asked.promise, EMAIL);
    const endedEarly = await happensWithin(t, () => assert.ok(ended), { timeout: 500, interval: 1 });
    const meanwhile = await status();
    dropped.resolve({});
    await running;

    assert.strictEqual(endedEarly, false, 'it waits for the lists');
    assert.deepStrictEqual([meanwhile, await status()], ['processing', 'pending']);
  });

  test('the brand\'s hook can still read everything of the person, their record too', async () => {
    const { omega, run } = await deletion({
      hook: `export default async ({ omega, user }) => {
        const db = omega.firebase.admin.firestore();
        const essays = await db.collection('essays').where('owner', '==', user.uid).get();
        omega.found = { record: (await db.doc('users/' + user.uid).get()).data(), essays: essays.docs.map((doc) => doc.data().title) };
      };
      `,
    });

    await run();

    assert.deepStrictEqual(omega.found, { record: RECORD, essays: ['Bees'] });
  });

  for (const [what, words, fault] of [
    ['a hook that throws', 'the hook is broken', { hook: 'export default async () => { throw new Error(\'the hook is broken\'); };\n' }],
    ['a mailing list that is down', 'the mailing list is down', { remove: async () => { throw new Error('the mailing list is down'); } }],
  ]) {
    test(`${what} starts the job all the same, and the error is in the log, naming the account`, async () => {
      const { errors, status, run } = await deletion(fault);

      await run();

      assert.strictEqual(await status(), 'pending');
      assert.ok(errors().some((line) => line.startsWith(`Goodbye of ${UID}: `) && line.includes(words)), errors().join('\n'));
    });
  }

  test('a job that could not be stored at first is stored after the goodbye, and starts', async () => {
    const asked = [];
    const { own, status, run } = await deletion({ remove: async (address) => { asked.push(address); return {}; } });
    let tries = 0;
    failWrites(own.admin, (docPath, data) => isNewJob(docPath, data) && ++tries === 1);

    await run();

    assert.deepStrictEqual(asked, [EMAIL], 'the goodbye is said once');
    assert.strictEqual(await status(), 'pending');
  });

  test('a job that cannot be stored at all ends the function in an error that names the account, and no line says it completed', async () => {
    const { own, lines, run } = await deletion();
    failWrites(own.admin, isNewJob);

    await assert.rejects(run(), ({ message }) => message.includes(`The deletion of ${UID} `));

    assert.deepStrictEqual(lines().filter((line) => line.includes('Completed')), []);
  });

  test('the one whose link brought the person keeps the entry, without the id', async () => {
    const [ofAda, ofCem] = [{ uid: UID, timestamp: '2026-01-05T00:00:00.000Z' }, { uid: 'cem', timestamp: '2026-01-06T00:00:00.000Z' }];
    const { own, run } = await deletion({ docs: { 'users/rita': { owner: 'rita', auth: { uid: 'rita' }, affiliate: { code: 'RITA7', referrals: [ofAda, ofCem] } } } });

    await run();

    assert.deepStrictEqual((await own.read('users/rita')).affiliate.referrals, [{ ...ofAda, uid: null }, ofCem]);
  });

  test('the address is taken out of each month the prune logged it in, and no other one is', async () => {
    const { own, omega, run } = await deletion();
    const runs = own.admin.firestore().collection(`marketing-prune-logs/${omega.config.brand.id}/runs`);
    await Promise.all([['2026-01', [EMAIL, 'cem@example.com']], ['2026-02-newsletter', ['ben@example.com', EMAIL]]].map(([month, emails]) => runs.doc(month).set({ emails })));

    await run();

    const { docs } = await runs.get();
    assert.deepStrictEqual(docs.map((doc) => doc.data().emails), [['cem@example.com'], ['ben@example.com']]);
  });
});
