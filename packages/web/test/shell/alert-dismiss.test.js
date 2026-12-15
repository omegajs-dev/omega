/**
 * The site alerts' dismiss: pressing the × on a `.main-alert` closes it.
 *
 * The handler is delegated off `document`, so the alerts in
 * `core/_includes/core/body.html` stay pure markup and an alert injected after
 * boot is dismissible too. Each case arms it in a page of its own and presses
 * the real control.
 */
const assert = require('node:assert/strict');
const { describe, test, casePage } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');
const { CORE_DIR } = require('../lib/web-target.js');

const ENTRY = path.join(CORE_DIR, 'js', 'libs', 'alert-dismiss.js');
const BODY_INCLUDE = path.join(CORE_DIR, '_includes', 'core', 'body.html');

/** One alert, shaped like the ones body.html ships: a close button, and a body with a link. */
const alertMarkup = (variant) => `
  <div id="${variant}" class="main-alert main-alert-top main-alert-fixed main-alert-${variant} bg-danger">
    <button class="main-alert-close">×</button>
    <div>Trouble: <a href="#${variant}-help">click here</a></div>
  </div>`;

/**
 * A page showing these alerts, the handler armed before they are in it.
 * @param {string[]} variants
 * @returns {Promise<{press: Function, seen: Function}>} `press(selector)` is a
 *   visitor's click, `seen()` which alerts are hidden, whether the last click
 *   was prevented and where the page's address now points
 */
async function alertPage(...variants) {
  const { load, call, page } = await casePage();
  await load({ alerts: ENTRY });
  await call(({ alerts }, html) => {
    alerts.setupAlertDismiss();
    // On the window, so it hears each click after the handler on the document has.
    window.addEventListener('click', (event) => { window.lastPrevented = event.defaultPrevented; });
    document.body.innerHTML = html;
  }, variants.map(alertMarkup).join(''));

  return {
    press: (selector) => page.click(selector),
    seen: () => call(() => ({
      hidden: Object.fromEntries([...document.querySelectorAll('.main-alert')].map((alert) => [alert.id, alert.hidden])),
      prevented: window.lastPrevented,
      hash: window.location.hash,
    })),
  };
}

describe('alert-dismiss', () => {
  test('the shipped alerts carry the class the handler listens for', () => {
    // The handler is markup wiring, so the markup is half the contract: every
    // alert body.html ships must reach it.
    const body = fs.readFileSync(BODY_INCLUDE, 'utf8');
    const alerts = body.match(/class="main-alert /g) || [];
    const closes = body.match(/<button[^>]*class="main-alert-close"/g) || [];

    assert.ok(alerts.length > 0, 'body.html ships alerts');
    assert.strictEqual(closes.length, alerts.length, 'every shipped alert has a real close button the handler can find');
  });

  test('pressing the close button hides its own alert', async () => {
    const { press, seen } = await alertPage('outdated');

    await press('#outdated .main-alert-close');

    const { hidden, prevented } = await seen();
    assert.deepStrictEqual(hidden, { outdated: true }, 'the alert the button sits in is hidden');
    assert.strictEqual(prevented, true, 'the dismiss owns the click');
  });

  test('only the nearest alert closes: a second banner stays up', async () => {
    // Two alerts can be on screen at once (an outdated browser AND a failed
    // payment method), and dismissing one is not an answer about the other.
    const { press, seen } = await alertPage('outdated', 'suspended');

    await press('#suspended .main-alert-close');

    assert.deepStrictEqual((await seen()).hidden, { outdated: false, suspended: true }, 'the pressed alert closes and the other one is untouched');
  });

  test('a click elsewhere in the alert leaves it open', async () => {
    // The alerts carry links ("click here to update your browser"): a click on
    // the message is not a dismiss, and must keep its default navigation.
    const { press, seen } = await alertPage('outdated');

    await press('#outdated a');

    const { hidden, prevented, hash } = await seen();
    assert.deepStrictEqual(hidden, { outdated: false }, 'the message is not a dismiss target');
    assert.strictEqual(prevented, false, 'the click keeps its default');
    assert.strictEqual(hash, '#outdated-help', 'and the link navigates');
  });
});
