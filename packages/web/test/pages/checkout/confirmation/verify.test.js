/**
 * /payment/confirmation must not call a purchase successful until it actually EXISTS.
 *
 * Entitlement is granted by the payment WEBHOOK, which lands after the provider has
 * redirected the browser here. The redirect's own URL params prove nothing: a
 * checkout with no webhook delivery (local dev) and one the backend DECLINED carry
 * the same params while the account never changes.
 *
 * The poll and the state it reports touch no browser, so they run here with the poll's
 * I/O seams (the account read, the sleep, the clock) injected and the loop at full speed.
 * The whole page runs in a real one, over the real client: the cases at the end.
 */
const assert = require('node:assert/strict');
const { describe, test, loadModule, casePage, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const path = require('node:path');
const { CLOUD } = require('../../../lib/google-auth.js');
const { keptSession } = require('../../../lib/kept-session.js');
const { CORE_DIR } = require('../../../lib/web-target.js');
const { entryModule } = require('../../../lib/entry-module.js');

const MODULES_DIR = path.join(CORE_DIR, 'js', 'pages', 'payment', 'confirmation', 'modules');

// One entry exporting both seams, so the REAL verify module and the REAL state
// module it reports against stay the same instance.
const ENTRY = entryModule(MODULES_DIR, [
  `export { verifyPurchase, purchaseLanded, isVerifiable, initialStatus } from './verify.js';`,
  `export { state, buildBindingsState } from './state.js';`,
].join('\n'));

// The REAL User, the class the client builds, so "does the account reflect the
// purchase" is answered by the same getters here as in a browser.
const { User } = require('../../../../dist/vendor/account/index.js');

// The shopper the page reads for: every doc read is built into a User for them.
const IDENTITY = { uid: 'test-uid' };
const asUser = (document) => new User(document, IDENTITY);

// The modules of a page nobody has drawn: no browser, and no client to read.
const loadModules = () => loadModule(ENTRY);

/**
 * The real page for a shopper whose session the browser kept, unknown until `settle()`.
 * @param {object} options
 * @param {string} [options.search] - the redirect's query string
 * @param {object[]} options.accounts - the account document at each read of it, the last one for good
 * @returns {Promise<object>} what `casePage` hands back, with `run()` (the page, to its end), `look()`
 *   (its paints and its celebration in order, and how many times it read the account) and `settle()`
 */
async function openPage({ search = '', accounts }) {
  const shopper = keptSession({ uid: 'test-uid', email: 'shopper@brand.test' });
  const opened = await casePage({
    url: `https://brand.test/payment/confirmation${search}`,
    routes: {
      ...shopper.routes,
      // The confetti library, a CDN's: its first burst is the celebration
      'GET https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.2/dist/confetti.browser.min.js': {
        body: 'window.confetti = () => { window.confetti = () => {}; window.celebrated(); };',
      },
    },
  });
  const { load, call } = opened;

  await shopper.keep(call);
  await load({
    confirmation: path.join(__dirname, '..', '..', '..', 'lib', 'page', 'confirmation.js'),
    verify: path.join(MODULES_DIR, 'verify.js'),
  });
  await call(({ confirmation }, config, documents) => confirmation.boot(config, documents), {
    ...PAGE_CONFIG, environment: 'production', cloud: CLOUD,
  }, accounts);

  return {
    ...opened,
    run: () => call(({ confirmation }) => confirmation.start()),
    look: () => call(({ confirmation }) => confirmation.look()),
    settle: shopper.settle,
  };
}

let builtPage = null;

// The rendered confirmation page, built once for every layout assertion here.
function confirmationPage() {
  builtPage ||= (async () => {
    const { buildWith, miniData } = require('../../../lib/build.js');
    const pages = await buildWith(miniData, {}, 'confirmation-verify-test');
    return pages.get('/payment/confirmation');
  })();

  return builtPage;
}

// The opening tag of the element that encloses `marker` in the rendered page.
function enclosingTag(page, marker, tagName = '<div') {
  const at = page.indexOf(marker);
  assert.ok(at > -1, `the page renders ${marker}`);
  const openAt = page.lastIndexOf(tagName, at);

  return page.slice(openAt, page.indexOf('>', openAt) + 1);
}

// Account shapes the webhook produces, as the client would read them.
const BASIC = { subscription: { product: { id: 'basic', name: 'Basic' }, status: 'active' } };
const PREMIUM = { subscription: { product: { id: 'premium', name: 'Premium' }, status: 'active' } };
const SUSPENDED = { subscription: { product: { id: 'premium', name: 'Premium' }, status: 'suspended' } };

// A subscription confirmation, as the intent route builds the redirect.
const SUBSCRIPTION = { productId: 'premium', frequency: 'annually' };

/**
 * Run the real poll with scripted account reads and a clock that only advances
 * when the loop sleeps, so a test never actually waits.
 *
 * @param {object} modules - the bundled modules
 * @param {Array} answers - one entry per read: an account, or an Error to throw
 * @param {object} [state] - the page state (defaults to a subscription buy)
 */
async function runPoll(modules, answers, state = SUBSCRIPTION) {
  const reads = [];
  let clock = 0;

  const outcome = await modules.verifyPurchase(state, {
    read: async () => {
      const answer = answers[Math.min(reads.length, answers.length - 1)];
      reads.push(answer);
      if (answer instanceof Error) throw answer;
      // What readAccount hands back: the reloaded User, or null when signed out
      return answer && asUser(answer);
    },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    intervalMs: 1000,
    timeoutMs: 10000,
  });

  return { outcome, reads, clock };
}

describe('confirmation-verify', () => {
  test('the page waits for the webhook rather than trusting the redirect', async () => {
    const modules = await loadModules();

    // The account is still basic for the first two reads (the webhook is in
    // flight), then the entitlement lands.
    const { outcome, reads } = await runPoll(modules, [BASIC, BASIC, PREMIUM]);

    assert.strictEqual(outcome, 'confirmed', 'the purchase is confirmed once the account actually carries it');
    assert.strictEqual(reads.length, 3, 'and it kept asking until then, rather than answering off the redirect');
  });

  test('a webhook that never lands times out instead of claiming success', async () => {
    const modules = await loadModules();

    // Local dev with no webhook delivery: the shape a local brand meets.
    const { outcome, clock } = await runPoll(modules, [BASIC]);

    assert.strictEqual(outcome, 'timeout', 'no entitlement, no success');
    assert.ok(clock >= 10000, 'the whole budget was spent asking before giving up');
  });

  test('a DECLINED checkout never renders success', async () => {
    const modules = await loadModules();

    // The backend declines, `checkout-declined` suspends the account, and the test
    // provider still returns the normal confirmation URL.
    const { outcome } = await runPoll(modules, [SUSPENDED]);

    assert.strictEqual(outcome, 'timeout', 'a suspended account is not a completed purchase');
  });

  test('a read that fails is not a NO: the poll keeps asking', async () => {
    const modules = await loadModules();

    // A network blip mid-poll must not fabricate a verdict in either direction.
    const { outcome, reads } = await runPoll(modules, [new Error('offline'), new Error('offline'), PREMIUM]);

    assert.strictEqual(outcome, 'confirmed', 'the answer comes from the account, not from a failed read');
    assert.strictEqual(reads.length, 3, 'both failures were retried');
  });

  test('the purchase must be the plan that was bought, not merely any plan', async () => {
    const modules = await loadModules();

    // A user who already held `premium` buying `pro` must not be confirmed by the
    // plan they walked in with.
    const { outcome } = await runPoll(modules, [PREMIUM], { productId: 'pro', frequency: 'annually' });

    assert.strictEqual(outcome, 'timeout', 'the wrong plan is not this purchase landing');
  });

  test('a one-time purchase has no account state to wait for', async () => {
    const modules = await loadModules();

    // A one-time buy arrives as `frequency=once` and writes nothing to the
    // account doc, so there is nothing to poll for: the receipt is the answer.
    const { outcome, reads } = await runPoll(modules, [BASIC], { productId: 'launch-kit', frequency: 'once' });

    assert.strictEqual(outcome, 'confirmed', 'a one-time purchase is not held behind a subscription poll');
    assert.strictEqual(reads.length, 0, 'and nothing is read at all');
    assert.strictEqual(modules.isVerifiable({ frequency: 'once' }), false, 'one-time is not verifiable against the account');
    assert.strictEqual(modules.isVerifiable({ frequency: 'annually' }), true, 'a real cadence is');
  });

  test('the product TYPE outranks the cadence: a one-time buy never polls', async () => {
    const modules = await loadModules();

    // A redirect saying `type=one-time, frequency=annually` must not poll for a
    // plan the purchase never writes (30 seconds of "still processing" on a
    // payment that had completed).
    const stranded = { productId: 'launch-kit', type: 'one-time', frequency: 'annually' };
    const { outcome, reads } = await runPoll(modules, [BASIC], stranded);

    assert.strictEqual(outcome, 'confirmed', 'the receipt opens answered, whatever cadence rode along with it');
    assert.strictEqual(reads.length, 0, 'and the account is never asked about a plan this purchase has nothing to do with');
    assert.strictEqual(modules.initialStatus(stranded), 'confirmed', 'so the page opens confirmed rather than processing');

    // The type is a second guard, never a replacement: the cadence still answers
    // a redirect old enough to carry no type at all.
    assert.strictEqual(modules.isVerifiable({ type: 'subscription', frequency: 'annually' }), true, 'a subscription still waits for its webhook');
    assert.strictEqual(modules.isVerifiable({ frequency: 'annually' }), true, 'and so does a redirect with no type on it');
  });

  test('the receipt renders processing, then success, never success first', async () => {
    const modules = await loadModules();

    modules.state.productId = 'premium';
    modules.state.frequency = 'annually';

    // The page opens unsure: the redirect has told it nothing it can trust.
    const opening = modules.buildBindingsState().confirmation;
    assert.strictEqual(opening.verification.processing, true, 'the page opens in processing');
    assert.strictEqual(opening.verification.confirmed, false, 'and claims nothing');
    assert.strictEqual(opening.verification.timedOut, false, 'and blames nothing yet');

    modules.state.status = 'confirmed';
    const confirmed = modules.buildBindingsState().confirmation;
    assert.strictEqual(confirmed.verification.confirmed, true, 'the success chrome is gated on the landed state');
    assert.strictEqual(confirmed.verification.processing, false, 'and the processing chrome goes away');

    modules.state.status = 'timeout';
    const timedOut = modules.buildBindingsState().confirmation;
    assert.strictEqual(timedOut.verification.timedOut, true, 'the timeout chrome is its own state');
    assert.strictEqual(timedOut.verification.confirmed, false, 'and is never success');
  });

  test('the built page gates its success chrome and offers support on timeout', async () => {
    // The state module can only refuse to say "confirmed": the PAGE is what
    // renders it, so the gating has to survive into the built markup.
    const page = await confirmationPage();
    assert.ok(page, 'confirmation page built');

    // Every one of the three moments is rendered by the layout.
    for (const flag of ['processing', 'confirmed', 'timedOut']) {
      assert.ok(page.includes(`data-omega-bind="@show confirmation.verification.${flag}"`), `the layout renders the ${flag} moment`);
    }

    // The success language must sit INSIDE the confirmed block. Anything after
    // the timeout block's open tag is not success chrome.
    const confirmedAt = page.indexOf('@show confirmation.verification.confirmed');
    const successAt = page.indexOf('Payment received');
    assert.ok(successAt > confirmedAt, '"Payment received" is gated behind the confirmed state');

    // The processing moment is the DEFAULT render: the other two start hidden,
    // so a page whose JS never runs shows the neutral state, not a false success.
    const confirmedTag = page.slice(page.lastIndexOf('<', confirmedAt), confirmedAt + 200);
    assert.match(confirmedTag, /hidden/, 'the success block starts hidden');

    // The timeout moment points at support, which is the whole point of having one.
    // Bounded by the next binding rather than a character count: the icons
    // inline their whole SVG, which is longer than any window worth guessing.
    const timedOutAt = page.indexOf('@show confirmation.verification.timedOut');
    const nextBindingAt = page.indexOf('data-omega-bind', timedOutAt + 1);
    const timeoutBlock = page.slice(timedOutAt, nextBindingAt === -1 ? undefined : nextBindingAt);
    assert.match(timeoutBlock, /\/contact/, 'the timeout message points at support');

    // Every confirmation binding the layout reads is one the state module builds.
    const modules = await loadModules();
    const built = modules.buildBindingsState();
    const paths = [...page.matchAll(/data-omega-bind="@(?:show|hide|text) (confirmation[\w.]*)"/g)].map((m) => m[1]);
    assert.ok(paths.length > 0, 'the layout binds confirmation state at all');

    for (const bindingPath of new Set(paths)) {
      const value = bindingPath.split('.').reduce((node, key) => (node == null ? undefined : node[key]), { confirmation: built.confirmation });
      assert.notStrictEqual(value, undefined, `the state module builds ${bindingPath}`);
    }
  });

  test('purchaseLanded reads the account, not the URL', async () => {
    const modules = await loadModules();

    assert.strictEqual(modules.purchaseLanded(asUser(PREMIUM), 'premium'), true, 'the bought plan, active');
    assert.strictEqual(modules.purchaseLanded(asUser(BASIC), 'premium'), false, 'still basic');
    assert.strictEqual(modules.purchaseLanded(asUser(SUSPENDED), 'premium'), false, 'suspended is not entitled');
    assert.strictEqual(modules.purchaseLanded(null, 'premium'), false, 'no account doc at all');
  });

  /**
   * A receipt beside a "Confirming your payment" spinner reads as broken. The
   * details are part of the ANSWER, so they wait for it and arrive with the
   * celebration, in one reveal, never off the redirect the instant it loads.
   */
  test('the order details wait for the answer: the processing moment is alone on the page', async () => {
    const page = await confirmationPage();

    // The receipt panel is gated on the processing moment, and starts hidden so
    // the numbers never flash before the bindings run.
    const panelTag = enclosingTag(page, 'omega-receipt__panel');
    assert.match(panelTag, /@hide confirmation\.verification\.processing/, 'the receipt panel is gated on the processing moment');
    assert.match(panelTag, /\bhidden\b/, 'and starts hidden, so the order never flashes before the answer');

    // Every order number lives inside that gate: none of them renders early.
    const panelAt = page.indexOf('omega-receipt__panel');
    for (const binding of ['confirmation.order.id', 'confirmation.order.productName', 'confirmation.order.total']) {
      assert.ok(page.indexOf(`@text ${binding}`) > panelAt, `${binding} renders inside the gated receipt`);
    }

    // The post-purchase ritual is the same claim in prose: it waits too.
    // The rendered TEXT, not the marker's first occurrence: the layout's own
    // comments survive into the output.
    const stepsTag = enclosingTag(page, '>What happens now<');
    assert.match(stepsTag, /@hide confirmation\.verification\.processing/, 'the "what happens now" block waits for the answer');
    assert.match(stepsTag, /\bhidden\b/, 'and starts hidden');
  });

  test('the timeout keeps the order reference but nothing celebratory', async () => {
    // A timeout SHOWS the receipt. The customer is being pointed at support, and
    // the order number is what support asks for: a reference, not a claim that
    // the payment went through.
    const modules = await loadModules();

    modules.state.productId = 'premium';
    modules.state.frequency = 'annually';
    modules.state.status = 'timeout';

    const timedOut = modules.buildBindingsState().confirmation;
    assert.strictEqual(timedOut.verification.processing, false, 'the details gate opens: the order number reaches support');
    assert.strictEqual(timedOut.verification.confirmed, false, 'and nothing says the payment landed');
    assert.strictEqual(timedOut.subscription.show, false, 'no "your subscription is active" on a timeout');

    // The celebratory rows live behind gates that both include `confirmed`
    // (subscription.show / purchase.show), so revealing the receipt on a
    // timeout reveals no congratulation with it.
    const page = await confirmationPage();
    const unlockedTag = enclosingTag(page, "Everything's unlocked");
    assert.match(unlockedTag, /@show confirmation\.subscription\.show/, 'the plan row belongs to a confirmed subscription');
    const purchaseTag = enclosingTag(page, 'your purchase is ready');
    assert.match(purchaseTag, /@show confirmation\.purchase\.show/, 'the purchase row belongs to a confirmed one-time buy');
  });

  /**
   * A page that is doing something has to LOOK like it is doing something, so the
   * processing block carries the framework's spinner idiom (Bootstrap's
   * `spinner-border`, the same one /status and the account page wait with), and
   * the reduced-motion visitor gets that indicator held still beside copy that
   * says what is happening (docs/shared/theming.md).
   */
  test('the processing moment carries a live waiting indicator, not static text', async () => {
    const page = await confirmationPage();

    // Bounded by the next moment: only the block that WAITS is under test.
    const processingAt = page.indexOf('@show confirmation.verification.processing');
    const confirmedAt = page.indexOf('@show confirmation.verification.confirmed');
    assert.ok(processingAt > -1 && confirmedAt > processingAt, 'the processing moment opens the three');
    const processingBlock = page.slice(processingAt, confirmedAt);

    assert.match(processingBlock, /class="[^"]*\bspinner-border\b/, 'the waiting moment spins while it waits');
    assert.match(processingBlock, /role="status"/, 'and announces itself as a live status');
    assert.match(processingBlock, /class="visually-hidden">[^<]+</, 'with a label for a screen reader that cannot see it spin');

    // The visible copy is the waiting state's own label, so a held-still spinner
    // is never a bare ring with nothing to explain it.
    assert.match(processingBlock, /Confirming your/, 'the headline says what is being waited on');
  });

  test('the confirmation spinner parks under reduced motion, leaving a labeled still state', () => {
    // Vendored Bootstrap only SLOWS its spinner for reduced motion
    // (themes/bootstrap/scss/_spinners.scss keeps upstream's behavior), so the
    // page that uses it owns the park: the ruling is a static state, not a
    // slower loop.
    const sheet = path.join(CORE_DIR, 'css', 'pages', 'payment', 'confirmation', 'index.scss');
    const { css } = require('sass').compile(sheet);

    const reduced = [...css.matchAll(/@media \(prefers-reduced-motion: reduce\) \{(.*?)\n\}/gs)].map((block) => block[1]).join('\n');
    assert.match(reduced, /\.spinner-border/, 'the page parks the spinner it renders');
    assert.match(reduced, /animation: none/, "and the park stops the loop outright, rather than slowing it");
  });

  test('a purchase with nothing to poll opens answered, and one with a poll opens unsure', async () => {
    const modules = await loadModules();

    assert.strictEqual(modules.initialStatus({ frequency: 'once' }), 'confirmed');
    assert.strictEqual(modules.initialStatus({ frequency: 'annually' }), 'processing');
  });

  // The page cases, last: once no Chrome is found, every case after them skips too.
  test('no account doc is never answered by the plan the shopper walked in with', async () => {
    // A signed-out read hands the page `null`. Answering it from the signed-in
    // User would confirm the purchase off the plan the shopper walked in with:
    // the receipt would congratulate a returning premium subscriber on a
    // checkout that never landed.
    const { call, settle } = await openPage({ accounts: [PREMIUM] });
    settle();

    const seen = await call(async ({ omega, verify }, state) => {
      await omega.auth.settled;

      let clock = 0;
      let reads = 0;
      const outcome = await verify.verifyPurchase(state, {
        read: async () => { reads += 1; return null; },
        sleep: async (ms) => { clock += ms; },
        now: () => clock,
      });
      return { plan: omega.auth.user.plan, landed: [null, undefined].map((read) => verify.purchaseLanded(read, 'premium')), outcome, reads };
    }, SUBSCRIPTION);

    assert.strictEqual(seen.plan, 'premium', 'the shopper walked in on the very plan this checkout sells');
    assert.deepStrictEqual(seen.landed, [false, false], 'a missing account doc is not a confirmation, and neither is no answer at all');
    assert.strictEqual(seen.outcome, 'timeout', 'the poll keeps waiting rather than reading the signed-in plan');
    assert.ok(seen.reads > 1, 'and it really did keep asking');
  });

  test('the details and the celebration are the same reveal', async (t) => {
    // The shopper walked in with no plan, and the webhook has landed by the time
    // the page asks, so the poll answers on its first read: the flip is what this
    // pins, not the waiting.
    const { run, look, settle } = await openPage({
      search: '?orderId=ORD-1&productId=premium&productName=Premium&amount=99&currency=USD&frequency=annually&paymentMethod=stripe',
      accounts: [{}, PREMIUM],
    });

    const finished = run();
    await t.waitFor(async () => assert.notStrictEqual((await look()).events.length, 0, 'the page painted'), { timeout: SPAWN_TIMEOUT });
    const opening = await look();
    assert.deepStrictEqual(opening.events.map(({ paint }) => paint.verification.processing), [true], 'the page opens in the processing moment');
    assert.strictEqual(opening.reads, 0, 'and waits for auth before asking the account');

    settle();
    await finished;

    // Exactly one update flips the page to confirmed, and the celebration rides
    // it: nothing renders between the reveal and the confetti.
    const { events } = await look();
    const celebrationAt = events.indexOf('celebration');
    assert.ok(celebrationAt > -1, 'the celebration fired for a purchase that landed');

    const reveals = events.filter((event) => event.paint?.verification.confirmed);
    assert.strictEqual(reveals.length, 1, 'one update reveals the answer');
    assert.strictEqual(events[celebrationAt - 1], reveals[0], 'the celebration rides that same update');
  });

  test('a one-time purchase renders immediately: there is nothing to wait for', async () => {
    // The session stays unknown throughout: a page that waited on it would never end
    const { run, look } = await openPage({
      search: '?orderId=ORD-2&productId=launch-kit&productName=Launch%20Kit&amount=49&currency=USD&frequency=once&paymentMethod=stripe',
      accounts: [BASIC],
    });
    await run();
    const { events, reads } = await look();

    assert.strictEqual(events[0].paint.verification.confirmed, true, 'the very first render is the answer');
    assert.strictEqual(events[0].paint.verification.processing, false, 'no processing moment at all');
    assert.strictEqual(events.indexOf('celebration'), events.length - 1, 'and the celebration follows that render');
    assert.strictEqual(reads, 0, 'and no account is read');
  });

  test('a one-time redirect renders its receipt without a single account read', async () => {
    // End to end through the REAL page, from the URL the intent route now builds,
    // for a shopper whose session stays unknown: nothing waits on auth to poll with.
    const { run, look } = await openPage({
      search: '?orderId=ORD-668&productId=launch-kit&productName=Starter%20Library&amount=49.99&currency=USD&type=one-time&frequency=annually&paymentMethod=stripe&trial=false',
      accounts: [BASIC],
    });
    await run();
    const { events, reads } = await look();

    assert.strictEqual(reads, 0, 'nothing is polled');

    const paints = events.filter((event) => event.paint).map((event) => event.paint);
    assert.strictEqual(paints.length, 1, 'the receipt is written once, on the first paint');
    assert.strictEqual(paints[0].verification.confirmed, true, 'and it opens confirmed');
    assert.strictEqual(paints[0].verification.processing, false, 'never on the processing chrome the live buy was stuck behind');
    assert.ok(events.includes('celebration'), 'a purchase that landed still gets its confetti');
  });
});
