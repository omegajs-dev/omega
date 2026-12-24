/**
 * Unsubscribe-group resolution test — the ASM group a send attaches comes from
 * CONFIG, never from a constant.
 *
 * SendGrid's ids are per ACCOUNT, so one account's id exists in no other brand's.
 * The manager's campaigns service provisions the groups by name and writes each id
 * into `marketing.campaigns.providers.sendgrid.groups.<key>`. prepare.js reads it
 * there, and a missing one is a LOUD failure (the manage walk never ran), never a
 * silent send under someone else's group. The real build on a real instance, whose
 * config alone each case changes.
 */
const { GROUP_KEYS, DEFAULT_GROUP_KEY } = require('../../dist/omega/libraries/email/constants.js');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/backend/test');
const { buildEmail } = require('../lib/_built-email.js');

// This brand's own account ids, deliberately nothing like the parent company's or the fixture's.
const GROUP_IDS = {
  orders: 810001,
  hello: 810002,
  account: 810003,
  marketing: 810004,
  security: 810005,
  newsletter: 810006,
  internal: 810007,
};

/** One email on a brand whose SendGrid groups are `groups`, null for none, and whose marketing email is `enabled`. */
function build(settings, { groups = GROUP_IDS, enabled = true } = {}) {
  return buildEmail({ subject: 'Group resolution', data: { content: { message: 'Hi' } }, ...settings }, (config) => {
    config.marketing = groups ? { campaigns: { enabled, providers: { sendgrid: { groups } } } } : {};
  });
}

describe('Unsubscribe group ids resolve from config', () => {
  test('constants carry KEYS only — no compiled-in ASM ids', () => {
    const constants = require('../../dist/omega/libraries/email/constants.js');

    assert.ok(!('GROUPS' in constants), 'the hardcoded id map is gone');
    assert.deepStrictEqual(GROUP_KEYS, ['orders', 'hello', 'account', 'marketing', 'security', 'newsletter', 'internal']);
    for (const sender of Object.values(constants.SENDERS)) {
      assert.ok(GROUP_KEYS.includes(sender.group), `sender names a group KEY, got ${sender.group}`);
    }
  });

  test("a sender's group id comes from this brand's config", async () => {
    const email = await build({ sender: 'orders' });

    assert.strictEqual(email.asm.groupId, GROUP_IDS.orders);
  });

  test('a brand with its marketing email off still builds a receipt with its own group', async () => {
    const email = await build({ sender: 'orders' }, { enabled: false });

    assert.strictEqual(email.asm.groupId, GROUP_IDS.orders);
  });

  test('every sender category resolves its own configured id', async () => {
    const { SENDERS } = require('../../dist/omega/libraries/email/constants.js');

    for (const [sender, config] of Object.entries(SENDERS)) {
      const email = await build({ sender });
      assert.strictEqual(email.asm.groupId, GROUP_IDS[config.group], `${sender} attached the wrong group`);
    }
  });

  test('a send naming no sender falls back to the configured account group', async () => {
    const email = await build({});

    assert.strictEqual(email.asm.groupId, GROUP_IDS[DEFAULT_GROUP_KEY]);
  });

  test('an explicit group KEY resolves from config; a raw id passes through', async () => {
    const byKey = await build({ sender: 'orders', group: 'security' });
    assert.strictEqual(byKey.asm.groupId, GROUP_IDS.security, 'the key won over the sender default');

    const byId = await build({ sender: 'orders', group: 424242 });
    assert.strictEqual(byId.asm.groupId, 424242, 'a caller-supplied id is used as-is');
  });

  test('a missing group id fails LOUDLY — it never sends under a guessed group', async () => {
    // The programmer error this guards: the manage walk never ran, so the
    // brand has no groups of its own. Sending anyway would attach an id
    // belonging to whichever account it was created in.
    await assert.rejects((() => build({ sender: 'orders' }, { groups: null }))(), (error) => {
        assert.strictEqual(error.code, 400, 'classed as a build failure');
        assert.match(error.message, /marketing\.campaigns\.providers\.sendgrid\.groups\.orders/, 'names the config path to set');
        return true;
      });
  });

  test('one missing key fails even when the others are configured', async () => {
    const { security, ...rest } = GROUP_IDS;

    await assert.rejects((() => build({ sender: 'security' }, { groups: rest }))(), { message: /groups\.security/ });
  });
});
