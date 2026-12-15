/**
 * Declarative copy-to-clipboard: an element carrying `data-omega-copy` IS a copy
 * control, with no page JS. One delegated `document` handler, so a row rendered after
 * boot works too. The value is RESOLVED: an explicit one the markup or the page set,
 * else a target named by selector, else the sibling input in the same input-group. The
 * explicit lane is load-bearing: a key-bearing row displays a mask and must copy the
 * real credential. Each case presses real controls and reads the page's real clipboard,
 * which headless Chrome keeps apart from the machine's own.
 */
const assert = require('node:assert/strict');
const { describe, test, casePage, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const fs = require('node:fs');
const path = require('node:path');
const { CORE_DIR, BASE_THEME } = require('../lib/web-target.js');

const ENTRY = path.join(CORE_DIR, 'js', 'libs', 'omega-copy.js');
const MAIN = path.join(CORE_DIR, 'js', 'main.js');
const API_KEYS = path.join(CORE_DIR, 'js', 'pages', 'dashboard', 'account', 'sections', 'api-keys.js');
const SECTIONS_DIR = path.join(CORE_DIR, 'js', 'pages', 'dashboard', 'account', 'sections');
const ACCOUNT_LAYOUT = path.join(BASE_THEME, '_layouts', 'frontend', 'pages', 'account', 'index.html');

// What the visitor's clipboard holds before anything is pressed.
const BEFORE = 'what was there before';

/** An input-group row: a displayed field and the copy button beside it. */
const row = (displayed, attributes = '') => `
  <div class="input-group">
    <input class="form-control" value="${displayed}">
    <button data-omega-copy ${attributes}><i class="fa-solid fa-copy">copy</i></button>
  </div>`;

/**
 * A page holding `html`, the real handler armed, its clipboard at `BEFORE`.
 * @param {object} t - the case
 * @param {string} html - the controls
 * @returns {Promise<object>} `call` and `page`, `press(selector)` for a visitor's
 *   click, `told(count)` for the notifications once there are that many, and `clipboard()`
 */
async function copyPage(t, html) {
  const { load, call, page } = await casePage({
    // Clear of the top of the page, where a notification lies over it.
    html: `<main style="padding-top: 200px">${html}</main>`,
    permissions: ['clipboard-read', 'clipboard-sanitized-write'],
  });
  await load({ copy: ENTRY });
  await call(async ({ copy }, held) => {
    copy.setupCopy();
    // On the window, so it hears each click after the handler on the document has.
    window.addEventListener('click', (event) => { window.lastPrevented = event.defaultPrevented; });
    await navigator.clipboard.writeText(held);
  }, BEFORE);

  return {
    call,
    page,
    press: (selector) => page.click(selector),
    told: (count = 1) => t.waitFor(async () => {
      const notifications = await call(() => [...document.querySelectorAll('.alert')].map((alert) => ({
        message: alert.querySelector('span').textContent,
        type: /\balert-(success|warning|danger|info)\b/.exec(alert.className)[1],
      })));
      assert.strictEqual(notifications.length, count, 'the visitor was told');
      return notifications;
    }, { timeout: SPAWN_TIMEOUT }),
    clipboard: () => call(() => navigator.clipboard.readText()),
  };
}

describe('omega-copy', () => {
  test('the account page rides the mechanism instead of wiring its own copies', () => {
    // Half the contract is the markup: the migration is only real if the page's
    // buttons carry the attribute AND its hand-rolled handlers are gone.
    const layout = fs.readFileSync(ACCOUNT_LAYOUT, 'utf8');
    const section = fs.readFileSync(API_KEYS, 'utf8');
    const main = fs.readFileSync(MAIN, 'utf8');

    assert.strictEqual((layout.match(/data-copy-target/g) || []).length, 0, 'the page-owned vocabulary is gone');
    assert.ok((layout.match(/data-omega-copy/g) || []).length >= 12, 'every copy button carries the mechanism\'s attribute');
    assert.ok(!/clipboardCopy/.test(section), 'the section copies nothing by hand');
    assert.ok(/setupCopy\(\)/.test(main), 'the global module arms the mechanism');
  });

  test('the account page has ONE copy-feedback shape: no section wires its own', () => {
    // A row keeping its own in-button `btn-success` swap would make the same page
    // answer a copy two different ways. The markup half and the JS half are one
    // assertion: the attribute is on, the handlers are gone.
    const layout = fs.readFileSync(ACCOUNT_LAYOUT, 'utf8');
    const buttons = ['copy-uid-btn', 'signin-link-copy-btn', 'copy-push-token-btn', 'copy-referral-code-btn'];

    buttons.forEach((id) => {
      const [, attributes] = new RegExp(`<button([^>]*id="${id}"[^>]*)>`).exec(layout) || [];

      assert.ok(attributes, `${id} is in the markup`);
      assert.ok(/\bdata-omega-copy\b/.test(attributes), `${id} rides the mechanism`);
      assert.ok(/\baria-label="/.test(attributes), `${id} names itself for a screen reader`);
    });

    ['profile.js', 'security.js', 'notifications.js', 'referrals.js'].forEach((file) => {
      const source = fs.readFileSync(path.join(SECTIONS_DIR, file), 'utf8');

      assert.ok(!/clipboardCopy|execCommand|clipboard\.writeText/.test(source), `${file} copies nothing by hand`);
      assert.ok(!/btn-success/.test(source), `${file} swaps no button into a confirmation of its own`);
    });
  });

  test('the explicit value lane copies the real credential, not the displayed mask', async (t) => {
    // switchboard's key rows: the field SHOWS `sk_live_••••`, the clipboard must
    // get the key. Display and clipboard are allowed to differ, by design.
    const { press, told, clipboard, call } = await copyPage(t, row('sk_live_••••••••', 'data-omega-copy-value="sk_live_abcdef123456"'));

    await press('button');
    await told();

    assert.strictEqual(await clipboard(), 'sk_live_abcdef123456', 'the real credential reached the clipboard');
    assert.strictEqual(await call(() => window.lastPrevented), true, 'the copy owns the click');
  });

  test('a value the page set as a property is copied', async (t) => {
    // The page-JS lane: a row rendered from data holds its value on the element
    // rather than in an attribute, so a secret never lands in the markup.
    const { press, told, clipboard, call } = await copyPage(t, row('••••'));
    await call(() => { document.querySelector('button').omegaCopyValue = 'from-the-page'; });

    await press('button');
    await told();

    assert.strictEqual(await clipboard(), 'from-the-page', 'the property is the copied value');
  });

  test('a selector names the target: an input by value, a block by its text', async (t) => {
    const { press, told, clipboard } = await copyPage(t, `
      <input id="mcp-url-input" value="https://api.example.com/mcp">
      <button id="of-input" data-omega-copy="#mcp-url-input">copy</button>
      <pre id="mcp-cmd-cursor">{\n  "mcpServers": {}\n}</pre>
      <button id="of-block" data-omega-copy="#mcp-cmd-cursor">copy</button>`);

    await press('#of-input');
    await told(1);
    assert.strictEqual(await clipboard(), 'https://api.example.com/mcp', 'the input answered with its value');

    await press('#of-block');
    await told(2);
    assert.strictEqual(await clipboard(), '{\n  "mcpServers": {}\n}', 'and the block with its text');
  });

  test('with neither, the sibling input in the same input-group is the value', async (t) => {
    const { press, told, clipboard } = await copyPage(t, row('omega_private_key'));

    // A click on the ICON inside the button still copies: the handler walks up
    // to the control, which is what delegation buys.
    await press('button i');
    await told();

    assert.strictEqual(await clipboard(), 'omega_private_key', 'the row beside the button was copied');
  });

  test('a successful copy says so, in the account page\'s words', async (t) => {
    const { press, told } = await copyPage(t, row('omega_private_key'));

    await press('button');

    assert.deepStrictEqual(await told(), [{ message: 'Copied!', type: 'success' }]);
  });

  test('a refused clipboard is reported, and never as a success', async (t) => {
    // A browser can deny the clipboard (permission, an insecure context); the
    // visitor must not be told their key is in the buffer when it is not.
    const { press, told, call, page } = await copyPage(t, row('omega_private_key'));
    await page.browserContext().overridePermissions('https://brand.test', []);
    // Chrome lets a click through the legacy lane whatever the permission says,
    // so that lane's refusal is the one thing here that is not the browser's own.
    await call(() => { document.execCommand = () => false; });

    await press('button');

    assert.deepStrictEqual(await told(), [{ message: 'Failed to copy', type: 'danger' }]);
  });

  test('a control that resolves nothing warns instead of copying an empty string', async (t) => {
    // An empty value resolves to "nothing to copy", never a silently emptied
    // clipboard. (The live api-key field ships value="Loading..." pre-load, not
    // empty, but that window is unreachable: the section stays d-none until
    // loadData has overwritten the value.)
    const { press, told, clipboard } = await copyPage(t, row(''));

    await press('button');

    assert.deepStrictEqual(await told(), [{ message: 'Nothing to copy', type: 'warning' }]);
    assert.strictEqual(await clipboard(), BEFORE, 'nothing reached the clipboard');
  });

  test('a click outside any copy control is left alone', async (t) => {
    const { press, told, clipboard, call } = await copyPage(t, '<a href="#elsewhere">elsewhere</a>');

    await press('a');

    assert.deepStrictEqual(await call(() => ({ prevented: window.lastPrevented, hash: window.location.hash })), { prevented: false, hash: '#elsewhere' }, 'the link still navigates');
    assert.deepStrictEqual(await told(0), [], 'nothing was said');
    assert.strictEqual(await clipboard(), BEFORE, 'and no copy happened');
  });

  test('a row added after wiring copies: the handler is delegated, not bound', async (t) => {
    const { press, told, clipboard, call } = await copyPage(t, '');

    // A dynamically rendered row is the case the delegation exists for.
    await call((_, late) => { document.querySelector('main').innerHTML = late; }, row('added-later'));
    await press('button');
    await told();

    assert.strictEqual(await clipboard(), 'added-later', 'the late row is a copy control too');
  });
});
