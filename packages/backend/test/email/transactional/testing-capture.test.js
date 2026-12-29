/**
 * Test: the testing-mode email capture, the sink that stands in for SendGrid.
 *
 * The gate lives in `Transactional.send()`, past `build()`: the brand, the
 * recipients, the template data and the MJML render all run for real, and what
 * would have gone to SendGrid is recorded instead.
 *
 * Plain-node (no emulator, no network): the store is a file, for the reason the
 * module header of src/test/utils/email-capture.js gives. The extended lane is
 * asserted through the GATE only: an extended send delivers real mail.
 */
const path = require('path');
const jetpack = require('fs-jetpack');
const { isCapturing } = require('../../../dist/omega/libraries/capture-gate.js');
const capture = require('../../../dist/test/utils/email-capture.js');
const assert = require('node:assert/strict');
const { describe, test, emulator, ownEnv, mkTmp, applyEnv } = require('@omega.js/backend/test');
const { Omega } = require('../../../dist/omega/index.js');
const { ownOmega, ownContext } = require('../../lib/_own-omega.js');

// A project root of the store tests' own, so they never disturb the real
// project's `.temp/` (which the mailer case below uses for real).
const SCRATCH_DIR = mkTmp('_test-omega-email-capture-');
const scratchOmega = () => instanceOn(SCRATCH_DIR);

// One email, as the mailer hands it to the store
const HELLO = { to: [{ email: 'hello@test.dev' }], template: 'card', subject: 'Hello', html: '<p>Hello</p>' };

/** An instance of the project in `projectDir`, its stack's hub on `hub`; with none, no stack is up. */
function instanceOn(projectDir, hub) {
  return ownOmega({ cwd: path.join(projectDir, 'dist'), env: { OMEGA_HUB_PORT: hub && String(hub) } });
}

/** A ctx on a testing instance, and on a production one */
const { ctx: testingCtx } = ownContext(ownOmega());
const { ctx: productionCtx } = ownContext(ownOmega({ env: { OMEGA_ENVIRONMENT: 'production', GCLOUD_PROJECT: undefined } }));

describe('Testing-mode email capture: the sink that stands in for SendGrid', () => {
  test('testing-mode captures, extended mode and production do not', () => {
    const env = ownEnv(['TEST_EXTENDED_MODE']);

    assert.strictEqual(isCapturing(testingCtx, { env }), true, 'a testing send is captured');
    assert.strictEqual(isCapturing(productionCtx, { env }), false, 'a production send is delivered');

    // The lane that deliberately sends real mail is untouched by the capture.
    env.TEST_EXTENDED_MODE = 'true';
    assert.strictEqual(isCapturing(testingCtx, { env }), false, 'extended mode still delivers');

    // Read per call, never cached: the test command flips this on a RUNNING
    // emulator through a file.
    delete env.TEST_EXTENDED_MODE;
    assert.strictEqual(isCapturing(testingCtx, { env }), true, 'and flips back within the same process');

    // The one direction a fallback must never take: a ctx that cannot answer
    // would read as "not testing", which hands a test's email to SendGrid.
    assert.throws(() => isCapturing({}, { env }), { message: /no isTesting/ }, 'a ctx that cannot answer fails loudly');
    assert.throws(() => isCapturing(null, { env }), { message: /no isTesting/ }, 'and so does no ctx at all');
  });

  test('the store sits one project up from the staged tree, named for the stack that wrote it', () => {
    const projectDir = mkTmp('_test-omega-email-store-');

    // The emulator's workers and the test runner are different processes with
    // different staged trees; the parent of each is the same project root.
    for (const hub of [undefined, 24400, 24401]) capture.recordCaptured(instanceOn(projectDir, hub), HELLO);

    assert.deepStrictEqual(jetpack.list(path.join(projectDir, '.temp')).sort(), ['test-emails-24400.jsonl', 'test-emails-24401.jsonl', 'test-emails.jsonl']);
    assert.throws(() => capture.resolveProjectDir(new Omega()), { message: /omega\.cwd is unset/ }, 'an omega that never booted fails loudly rather than writing to some other directory');
  });

  test('of two stacks of one project, the one that clears its emails leaves the other its own', () => {
    const projectDir = mkTmp('_test-omega-email-store-');
    const [clears, keeps] = [instanceOn(projectDir, 24400), instanceOn(projectDir, 24401)];
    capture.recordCaptured(clears, HELLO);
    capture.recordCaptured(keeps, { ...HELLO, subject: 'Hello from the other' });

    capture.clearCaptured(clears);

    const subjects = [clears, keeps].map((omega) => capture.readCaptured(omega).map(({ subject }) => subject));
    assert.deepStrictEqual(subjects, [[], ['Hello from the other']]);
  });

  test('records round-trip through the store, in send order, and clear empties it', () => {
    const omega = scratchOmega();

    capture.clearCaptured(omega);
    assert.deepStrictEqual(capture.readCaptured(omega), [], 'a missing store reads as no emails, never as an error');

    capture.recordCaptured(omega, {
      to: [{ email: 'first@test.dev', name: 'First' }],
      template: 'card',
      subject: 'Welcome aboard',
      html: '<p>Hello <strong>First</strong></p>',
    });
    capture.recordCaptured(omega, {
      to: [{ email: 'second@test.dev' }, { email: 'cc@test.dev' }],
      template: 'order',
      subject: 'Your order',
      html: '<p>Receipt</p>',
      sendAt: 1900000000,
    });

    const records = capture.readCaptured(omega);

    assert.strictEqual(records.length, 2, 'both sends are recorded');
    assert.deepStrictEqual(records[0].to, ['first@test.dev'], 'the record names the recipient by address');
    assert.strictEqual(records[0].template, 'card');
    assert.strictEqual(records[0].subject, 'Welcome aboard');
    assert.strictEqual(records[0].summary, 'Hello First', 'and carries the rendered text');
    assert.strictEqual(records[0].sendAt, null, 'an immediate send is scheduled for nothing');
    assert.deepStrictEqual(records[1].to, ['second@test.dev', 'cc@test.dev'], 'every recipient of a send lands in one record');
    assert.strictEqual(records[1].sendAt, 1900000000, 'a scheduled send records the second it is due');

    capture.clearCaptured(omega);
    assert.deepStrictEqual(capture.readCaptured(omega), [], 'clear empties the store, so a test reads only its own act');
  });

  test('a rendered body reduces to the visible text a test asserts against', () => {
    const html = `
          <style>.x { color: red; }</style>
          <!-- a comment -->
          <h2>Order&nbsp;confirmed</h2>
          <p><strong>Sandbox Brand&amp;Co Premium</strong><br/><span>Billed monthly</span></p>
          <p>&#128512; &ndash; total</p>
        `;

    assert.strictEqual(capture.summarize(html), 'Order confirmed Sandbox Brand&Co Premium Billed monthly 😀 – total', 'styles and markup drop out, entities decode, whitespace collapses');
    assert.strictEqual(capture.summarize(''), '', 'an empty body summarizes to nothing');
    assert.strictEqual(capture.summarize(undefined), '', 'and so does a missing one');
    assert.strictEqual(capture.summarize('x'.repeat(capture.SUMMARY_LIMIT + 500)).length, capture.SUMMARY_LIMIT, 'a long body is capped');
  });

  test('a record stays inside the atomic-append bound, so two processes never tear a line', () => {
    const omega = scratchOmega();

    capture.clearCaptured(omega);
    capture.recordCaptured(omega, {
      to: [{ email: 'huge@test.dev' }],
      template: 'card',
      subject: 'A very long email',
      // Every character survives summarize() as itself, so this is the worst case
      html: 'w'.repeat(50000),
    });

    const contents = jetpack.read(path.join(SCRATCH_DIR, '.temp', 'test-emails.jsonl'), 'utf8');
    const lines = contents.split('\n').filter((line) => line.trim());

    assert.strictEqual(lines.length, 1, 'one send is one line');
    assert.ok(lines[0].length <= capture.LINE_LIMIT, `a record must fit the PIPE_BUF bound the appends rely on, got ${lines[0].length}`);
    assert.strictEqual(capture.readCaptured(omega).length, 1, 'and it still parses');

    capture.clearCaptured(omega);
    jetpack.remove(SCRATCH_DIR);
  });

  test('a record that cannot be trimmed under the bound throws instead of tearing the store', () => {
    const omega = scratchOmega();

    capture.clearCaptured(omega);

    // The bound lives on the ENVELOPE too: a recipient list this long fills the
    // line on its own, so there is nothing left for the summary to give back.
    // Appending it would tear a concurrent process's line and lose both records.
    const bulk = Array.from({ length: 200 }, (unused, index) => ({ email: `_test-bulk-${index}@a-fairly-long-domain.example.com` }));

    assert.throws(() => capture.recordCaptured(omega, { to: bulk, template: 'card', subject: 'Bulk', html: '<p>hi</p>' }), { message: /nothing left to trim/ }, 'an unrecordable send fails loudly rather than corrupting the store');
    assert.deepStrictEqual(capture.readCaptured(omega), [], 'and nothing was written');

    jetpack.remove(SCRATCH_DIR);
  });

  test('the mailer records instead of sending, past a real render', async () => {
    const { omega, ctx } = await emulator();
    // The REAL mailer, the REAL brand, the REAL MJML render: only the delivery
    // is replaced, so a template that throws fails here.
    capture.clearCaptured(omega);

    const result = await ctx.email.send({
      sender: 'account',
      to: '_test.capture-seam@test.dev',
      subject: 'The seam records this one',
      template: 'card',
      categories: ['account/checkup'],
      copy: false,
      data: {
        content: {
          title: 'Captured',
          message: 'This email was never handed to SendGrid.',
        },
      },
    });

    assert.strictEqual(result.status, 'captured', 'a testing send reports what happened to it');
    assert.ok(result.options.content[0].value.includes('<html'), 'and it went through the full render on the way');

    const records = capture.readCaptured(omega);

    assert.strictEqual(records.length, 1, `exactly one email was recorded, got ${records.length}`);
    assert.deepStrictEqual(records[0].to, ['_test.capture-seam@test.dev']);
    assert.strictEqual(records[0].template, 'card');
    assert.strictEqual(records[0].subject, 'The seam records this one');
    assert.match(records[0].summary, /This email was never handed to SendGrid\./, 'the summary carries the rendered body text');

    capture.clearCaptured(omega);
  });

  test('a send naming no template renders card', async () => {
    const { omega, ctx } = await emulator();
    capture.clearCaptured(omega);

    await ctx.email.send({
      sender: 'account',
      to: '_test.capture-no-template@test.dev',
      subject: 'No template named',
      categories: ['account/checkup'],
      copy: false,
      data: { content: { title: 'Defaulted', message: 'This one names no template.' } },
    });
    const records = capture.readCaptured(omega);

    capture.clearCaptured(omega);
    assert.strictEqual(records[0].template, 'card', `the send renders card, got ${records[0].template}`);
  });

  test('a send time with no offset is read as UTC, wherever the machine sits', async (t) => {
    const { omega, ctx } = await emulator();

    // The zone belongs to the whole process, so the case sets it and puts it back
    t.after(applyEnv({ TZ: 'America/Los_Angeles' }));
    capture.clearCaptured(omega);

    const result = await ctx.email.send({
      sender: 'account',
      to: '_test.capture-send-at@test.dev',
      subject: 'Scheduled with no offset',
      template: 'card',
      categories: ['account/checkup'],
      copy: false,
      sendAt: '2026-01-01T03:00:00',
      data: { content: { title: 'Scheduled', message: 'Due at three in the morning, UTC.' } },
    });
    const records = capture.readCaptured(omega);

    capture.clearCaptured(omega);
    assert.strictEqual(result.status, 'captured', `the send is recorded, got ${result.status}`);
    assert.strictEqual(records[0].sendAt, 1767236400, 'due at 2026-01-01T03:00:00Z, never three in the morning in Los Angeles');
  });
});
