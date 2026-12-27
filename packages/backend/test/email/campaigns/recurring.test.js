/**
 * The frequent cron ensures the five recurring campaigns (created when missing,
 * enforced fields put back, each only while its list and its own switch are both on),
 * and runs a newsletter generator campaign: an empty generation retries, the
 * attempts cap skips a recurring occurrence and fails a one-off. Each definition is
 * stamped with the clock's whole second.
 *
 * The real cron, in-process with the real `ctx` on the emulator, on an instance of
 * each case's own whose switches the case sets (the run's brand may set them
 * either way). The five recurring ids are global, so each case that reads them starts them anew.
 */
const assert = require('node:assert/strict');
const { describe, test, emulator, SPAWN_TIMEOUT, SUITE_TIMEOUT } = require('@omega.js/backend/test');
const { loadHandler } = require('../../../dist/omega/libraries/load-handler.js');
const { GENERATOR_MAX_ATTEMPTS } = require('../../../dist/omega/events/cron/helpers/marketing-campaigns.js');
const { recurringCampaigns } = require('../../../dist/omega/libraries/email/recurring-campaigns.js');
const { stagedOmegaWith } = require('../../lib/_staged-omega.js');
const { recurringNewsletter } = require('../../lib/_campaign-harness.js');

const cron = loadHandler(require.resolve('../../../dist/omega/events/cron/frequent/marketing-campaigns.js'));

const SALES = ['_recurring-sale-free', '_recurring-sale-churned-trial', '_recurring-sale-churned-paid', '_recurring-sale-cancelled'];
const IDS = [...SALES, '_recurring-newsletter'];

// A list the brand wrote no line about
const UNWRITTEN = { enabled: undefined, recurring: undefined };

/** Every recurring campaign doc, keyed by id; a missing one reads null. */
async function readAll(firestore) {
  const docs = {};

  for (const id of IDS) {
    docs[id] = await firestore.get(`marketing-campaigns/${id}`);
  }

  return docs;
}

/**
 * One cron run on the case's own instance. Both lists are on, and omega's own campaigns in each, with
 * `campaigns` and `newsletter` laid over them, where an undefined key is one the brand never wrote.
 */
async function runCron({ campaigns = {}, newsletter = {} } = {}) {
  const { ctx, config } = await emulator();
  const on = { enabled: true, recurring: { enabled: true } };
  const omega = stagedOmegaWith(config, (staged) => {
    staged.marketing = {
      ...staged.marketing,
      campaigns: { ...staged.marketing?.campaigns, ...on, ...campaigns },
      newsletter: { ...staged.marketing?.newsletter, ...on, ...newsletter },
    };
  });

  await cron({ ctx, omega });
}

/** Delete the five, then one cron run on `sections`, runCron's: what is there after it, that run made. */
async function makeAll(sections) {
  const { firestore } = await emulator();

  for (const id of IDS) {
    await firestore.delete(`marketing-campaigns/${id}`);
  }

  await runCron(sections);
}

/** Write the case's own due campaign doc, deleted when the case ends. */
async function seedCampaign(t, id, doc) {
  const { firestore } = await emulator();

  await firestore.set(`marketing-campaigns/${id}`, doc);
  t.after(() => firestore.delete(`marketing-campaigns/${id}`));
}

/**
 * Delete the draft a case's own run made at Beehiiv, which keeps none of it, and wait until its id answers a 404.
 * A post that is anything but a draft stays: a testing run makes no other.
 * @param {object} t - The case
 * @param {string} postId - The post, by the id the run stored
 */
async function deleteDraft(t, postId) {
  const { config, omega } = await emulator();
  const url = `https://api.beehiiv.com/v2/publications/${config.marketing.newsletter.providers.beehiiv.publicationId}/posts/${postId}`;
  const ask = (method) => fetch(url, { method, headers: { Authorization: `Bearer ${omega.env.get('BEEHIIV_API_KEY')}` } });

  const found = await ask('GET');
  assert.equal(found.status, 200, `Beehiiv shows the post ${postId}`);
  assert.equal((await found.json()).data.status, 'draft', `the post ${postId} is a draft, or it is left alone`);

  const deleted = await ask('DELETE');
  assert.ok(deleted.ok, `Beehiiv deletes the draft ${postId}, got ${deleted.status}`);
  await t.waitFor(async () => assert.equal((await ask('GET')).status, 404, `the draft ${postId} is gone`), { timeout: SPAWN_TIMEOUT, interval: 1000 });
}

describe('The frequent cron ensures the recurring campaigns', () => {
  test('the-cron-run-creates-all-five', async () => {
    const { firestore } = await emulator();
    const now = Math.round(Date.now() / 1000);

    await makeAll();
    const docs = await readAll(firestore);

    for (const id of IDS) {
      assert.ok(docs[id], `${id} is created`);
      assert.equal(docs[id].status, 'pending', `${id} waits for its first send`);
      assert.equal(docs[id].type, 'email');
      assert.ok(docs[id].recurrence, `${id} recurs`);
      assert.ok(docs[id].sendAt > now, `${id} is first due in the future`);
    }

    assert.equal(docs['_recurring-newsletter'].generator, 'newsletter');
    assert.deepEqual(docs['_recurring-sale-free'].settings.segments, ['subscription_free']);
  });

  test('a-second-run-changes-nothing', async () => {
    const { firestore } = await emulator();

    await makeAll();
    const before = await readAll(firestore);
    await runCron();

    assert.deepEqual(await readAll(firestore), before);
  });

  test('an-edited-non-enforced-field-survives-a-run', async () => {
    const { firestore } = await emulator();

    await makeAll();
    await firestore.set('marketing-campaigns/_recurring-sale-free', { settings: { subject: 'The brand edited this' } }, { merge: true });
    await runCron();

    const doc = await firestore.get('marketing-campaigns/_recurring-sale-free');
    assert.equal(doc.settings.subject, 'The brand edited this');
  });

  test('an-edited-enforced-field-is-put-back', async () => {
    const { firestore } = await emulator();

    await makeAll();
    await firestore.set('marketing-campaigns/_recurring-sale-free', { settings: { subject: 'The brand edited this', sender: 'hello', segments: ['subscription_paid'] } }, { merge: true });
    await firestore.set('marketing-campaigns/_recurring-newsletter', { generator: 'digest' }, { merge: true });
    await runCron();

    const sale = await firestore.get('marketing-campaigns/_recurring-sale-free');
    const newsletter = await firestore.get('marketing-campaigns/_recurring-newsletter');

    assert.equal(sale.settings.sender, 'marketing');
    assert.deepEqual(sale.settings.segments, ['subscription_free']);
    assert.equal(sale.settings.subject, 'The brand edited this', 'the brand\'s own edit is untouched');
    assert.equal(newsletter.generator, 'newsletter');
  });

  test('a-due-newsletter-with-the-newsletter-off-skips-its-occurrence', async () => {
    const { firestore } = await emulator();
    const now = Math.round(Date.now() / 1000);
    const history = () => firestore.collection('marketing-campaigns').where('generatedFrom', '==', '_recurring-newsletter').get();
    const historyBefore = (await history()).size;

    await firestore.set('marketing-campaigns/_recurring-newsletter', { ...recurringNewsletter().doc, sendAt: now - 3600 });
    await runCron({ newsletter: { enabled: false } });

    const doc = await firestore.get('marketing-campaigns/_recurring-newsletter');
    assert.ok(doc, 'the brand\'s newsletter doc is kept');
    assert.equal(doc.status, 'pending');
    assert.ok(doc.sendAt > now, `sendAt advances to a future occurrence, got ${doc.sendAt}`);
    assert.equal(doc.generatorAttempts, undefined, 'the generator never ran');
    assert.equal((await history()).size, historyBefore, 'no history doc is written');
  });

  test('a-due-one-off-newsletter-with-the-newsletter-off-is-failed', async (t) => {
    const { firestore } = await emulator();
    const now = Math.round(Date.now() / 1000);

    await seedCampaign(t, '_test-oneoff-newsletter-off', {
      status: 'pending',
      type: 'email',
      generator: 'newsletter',
      sendAt: now - 3600,
      settings: { name: '[TEST] One-off newsletter' },
    });
    await runCron({ newsletter: { enabled: false } });

    const doc = await firestore.get('marketing-campaigns/_test-oneoff-newsletter-off');
    assert.equal(doc.status, 'failed');
    assert.match(doc.error, /marketing\.newsletter\.enabled/, 'the error names the switch');
    assert.equal(doc.generatorAttempts, undefined, 'the generator never ran');
  });

  for (const [who, sections, made] of [
    ['that-writes-nothing', { campaigns: UNWRITTEN, newsletter: UNWRITTEN }, []],
    ['with-the-sales-switch-alone', { campaigns: { enabled: undefined }, newsletter: UNWRITTEN }, SALES],
    ['with-the-newsletters-switch-alone', { campaigns: UNWRITTEN, newsletter: { enabled: undefined } }, ['_recurring-newsletter']],
    ['with-the-campaigns-list-off', { campaigns: { enabled: false } }, ['_recurring-newsletter']],
    ['with-the-newsletter-list-off', { newsletter: { enabled: false } }, SALES],
    ['with-beehiiv-off', { newsletter: { providers: { beehiiv: false } } }, SALES],
  ]) {
    test(`a-brand-${who}-gets-${made.length}-of-the-five-and-a-deleted-one-of-the-rest-stays-gone`, async () => {
      const { firestore } = await emulator();

      await makeAll(sections);
      const docs = await readAll(firestore);

      assert.deepEqual(IDS.filter((id) => docs[id]), made);
    });
  }

  for (const [how, providers] of [['no-providers', undefined], ['an-empty-providers', {}]]) {
    test(`a-brand-with-${how}-keeps-its-newsletter`, async () => {
      const { firestore } = await emulator();

      await makeAll({ newsletter: { providers } });

      assert.ok(await firestore.get('marketing-campaigns/_recurring-newsletter'), 'the default provider keeps it on');
    });
  }

  for (const [how, newsletter] of [['beehiiv-off', { providers: { beehiiv: false } }], ['its-own-switch-off', { recurring: undefined }]]) {
    test(`an-existing-newsletter-campaign-is-left-alone-with-${how}`, async () => {
      const { firestore } = await emulator();
      const before = { ...recurringNewsletter().doc, generator: 'the-brand-edited-this' };

      await firestore.set('marketing-campaigns/_recurring-newsletter', before);
      await runCron({ newsletter });

      assert.deepEqual(await firestore.get('marketing-campaigns/_recurring-newsletter'), before);
    });
  }
});

describe('The frequent cron runs a newsletter generator campaign', () => {
  const NEWSLETTER = recurringNewsletter();
  const WEEK = 7 * 86400;
  // The newsletter generator yields nothing in a plain run, and runs the real pipeline under --extended
  const PLAIN_ONLY = process.env.TEST_EXTENDED_MODE ? 'the generator runs the real pipeline under --extended' : false;

  test('an-empty-generation-stays-pending-and-counts-one-attempt', { skip: PLAIN_ONLY }, async (t) => {
    const { firestore } = await emulator();
    const sendAt = Math.round(Date.now() / 1000) - 600;

    await seedCampaign(t, '_test-gen-retry', { ...NEWSLETTER.doc, sendAt });
    await runCron();

    const doc = await firestore.get('marketing-campaigns/_test-gen-retry');
    assert.equal(doc.status, 'pending', 'it waits for the next run');
    assert.equal(doc.sendAt, sendAt, 'sendAt stays for the retry');
    assert.equal(doc.generatorAttempts, 1, 'the attempt is counted');
  });

  test('a-recurring-campaign-at-the-attempts-cap-skips-to-a-future-occurrence', { skip: PLAIN_ONLY }, async (t) => {
    const { firestore } = await emulator();
    const now = Math.round(Date.now() / 1000);

    await seedCampaign(t, '_test-gen-cap-recurring', { ...NEWSLETTER.doc, sendAt: now - (3 * WEEK) - 600, generatorAttempts: GENERATOR_MAX_ATTEMPTS - 1 });
    await runCron();

    const doc = await firestore.get('marketing-campaigns/_test-gen-cap-recurring');
    assert.equal(doc.status, 'pending');
    assert.ok(doc.sendAt > now, `sendAt moves to a future occurrence, got ${doc.sendAt}`);
    assert.equal(doc.generatorAttempts, undefined, 'the attempts counter resets');
  });

  test('a-one-off-campaign-at-the-attempts-cap-is-failed', { skip: PLAIN_ONLY }, async (t) => {
    const { firestore } = await emulator();
    const { recurrence: _recurrence, ...oneOff } = NEWSLETTER.doc;

    await seedCampaign(t, '_test-gen-cap-oneoff', { ...oneOff, sendAt: Math.round(Date.now() / 1000) - 600, generatorAttempts: GENERATOR_MAX_ATTEMPTS - 1 });
    await runCron();

    const doc = await firestore.get('marketing-campaigns/_test-gen-cap-oneoff');
    assert.equal(doc.status, 'failed');
    assert.match(doc.error, /yielded no content after \d+ attempts/, 'the error names the attempts cap');
  });

  test('an-extended-run-sends-advances-and-writes-a-history-doc', { timeout: SUITE_TIMEOUT }, async (t) => {
    const { firestore, config, omega } = await emulator();

    // runCron turns the switch on; the real pipeline still needs the brand's content config and AI key
    if (!process.env.TEST_EXTENDED_MODE || !config.marketing?.newsletter?.content || !omega.env.has('OPENAI_API_KEY')) {
      return t.skip('the real newsletter pipeline needs --extended, the brand\'s marketing.newsletter.content and an OPENAI_API_KEY');
    }

    const now = Math.round(Date.now() / 1000);

    await seedCampaign(t, '_test-gen-run', { ...NEWSLETTER.doc, sendAt: now - 600 });
    await runCron();

    const history = await firestore.collection('marketing-campaigns').where('generatedFrom', '==', '_test-gen-run').get();
    t.after(() => Promise.all(history.docs.map((entry) => entry.ref.delete())));

    // Ahead of the other checks, so one that fails leaves no draft behind. A failed send made none
    for (const made of history.docs) {
      const { success, id } = made.data().results?.newsletter || {};
      if (success) await deleteDraft(t, id);
    }

    const doc = await firestore.get('marketing-campaigns/_test-gen-run');
    assert.equal(doc.status, 'pending', 'a recurring campaign returns to pending');
    assert.ok(doc.sendAt > now, 'sendAt advances to a future occurrence');
    assert.equal(history.size, 1, 'one history doc is written');

    const entry = history.docs[0].data();
    assert.ok(['sent', 'failed'].includes(entry.status), `the history doc is sent or failed, got ${entry.status}`);
    assert.equal(entry.assets.folderUrl, null, 'the history doc names no folder: a testing run uploads nothing');
    assert.equal(entry.generator, undefined, 'the history doc carries no generator');
    assert.equal(entry.settings?.article, undefined, 'the history settings carry no article');
  });
});

describe('recurringCampaigns(): when each definition was written', () => {
  test('both-halves-of-created-and-updated-name-the-clocks-whole-second', (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: 1700000000500 });
    const pair = { timestamp: '2023-11-14T22:13:20.000Z', timestampUNIX: 1700000000 };
    const campaigns = recurringCampaigns();

    assert.ok(campaigns.length > 0, 'there are definitions to read');

    for (const campaign of campaigns) {
      assert.deepStrictEqual(campaign.doc.metadata.created, pair, `${campaign.id} was created in the second the clock is in, never the next`);
      assert.deepStrictEqual(campaign.doc.metadata.updated, pair, `${campaign.id} was updated in that same second`);
    }
  });
});
