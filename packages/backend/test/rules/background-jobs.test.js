/**
 * Test: Firestore Security Rules - Background job documents
 *
 * A job holds what a person sent and what came out of it. Its owner reads it by its id, whoever
 * knows the id reads a visitor's, and an id with no job answers that there is none, so a page can
 * tell "gone" from "not yours". Nobody but an admin lists jobs, and nobody but the backend writes one.
 *
 * Each document is one that has ended, which no trigger of the run answers.
 * @see templates/firestore.framework.rules (compiled into dist/firestore.rules)
 */
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { describe, test, emulator } = require('@omega.js/backend/test');
const { jobDoc, readBack } = require('../lib/_jobs-lane.js');

/** A job of the case's own that has ended, by this owner: its path. */
async function endedJob(owner) {
  const { firestore } = await emulator();
  const id = `rules-${randomUUID()}`;
  await firestore.set(`background-jobs/${id}`, jobDoc(id, { owner, status: 'completed', result: 'Done', use: null }));

  return `background-jobs/${id}`;
}

describe('Firestore security rules for background-jobs documents', () => {
  test('its-owner-reads-a-job-and-another-person-and-a-visitor-do-not', async () => {
    const { rules, accounts } = await emulator();
    const job = await endedJob(accounts.basic.uid);

    const read = await rules.expectSuccess(rules.asAccount('basic').doc(job).get());

    assert.strictEqual(readBack(read.data()).result, 'Done');
    await rules.expectFailure(rules.asUser('rules-somebody-else').doc(job).get());
    await rules.expectFailure(rules.asAnonymous().doc(job).get());
  });

  test('whoever-names-the-id-reads-the-job-of-a-visitor', async () => {
    const { rules } = await emulator();
    const job = await endedJob(null);

    for (const client of [rules.asAnonymous(), rules.asAccount('basic')]) {
      assert.strictEqual(readBack((await rules.expectSuccess(client.doc(job).get())).data()).result, 'Done');
    }
  });

  test('an-id-with-no-job-answers-that-there-is-none', async () => {
    const { rules } = await emulator();

    for (const client of [rules.asAnonymous(), rules.asAccount('basic')]) {
      assert.strictEqual((await rules.expectSuccess(client.doc(`background-jobs/rules-${randomUUID()}`).get())).exists, false);
    }
  });

  test('nobody-but-an-admin-lists-the-jobs-their-own-included', async () => {
    const { rules, accounts } = await emulator();
    const { uid } = accounts.basic;
    await endedJob(uid);

    await rules.expectFailure(rules.asAccount('basic').collection('background-jobs').get());
    await rules.expectFailure(rules.asAccount('basic').collection('background-jobs').where('owner', '==', uid).get());
    await rules.expectFailure(rules.asAnonymous().collection('background-jobs').where('owner', '==', null).get());
    await rules.expectSuccess(rules.asAccount('admin').collection('background-jobs').where('owner', '==', uid).get());
  });

  test('neither-its-owner-nor-a-visitor-makes-changes-or-deletes-a-job', async () => {
    const { rules, accounts } = await emulator();
    const { uid } = accounts.basic;

    for (const [client, owner] of [[rules.asAccount('basic'), uid], [rules.asAnonymous(), null]]) {
      const job = await endedJob(owner);
      const made = `rules-${randomUUID()}`;

      await rules.expectFailure(client.doc(`background-jobs/${made}`).set(jobDoc(made, { owner })));
      await rules.expectFailure(client.doc(job).update({ status: 'pending' }));
      await rules.expectFailure(client.doc(job).delete());
    }
  });
});
