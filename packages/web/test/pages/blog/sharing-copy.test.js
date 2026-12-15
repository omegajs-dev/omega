/**
 * The social sharing bar's "Copy Link" confirmation.
 *
 * The share icon is an `<i>` the module builds itself, so the swap moves that
 * `<i>`'s own name class to `fa-check` and the runtime icon watcher re-renders it
 * on the class change. A guard that matches nothing changes only the label.
 *
 * Each case renders the real bar in a page of its own and copies to that
 * browser's own clipboard. The page's clock is stepped across the 2 s revert.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { describe, test, PAGE_CONFIG, SPAWN_TIMEOUT } = require('@omega.js/web/test');
const { brandPage } = require('../../lib/brand-page.js');
const { CORE_DIR } = require('../../lib/web-target.js');

const ENTRY = path.join(CORE_DIR, 'js', 'core', 'social-sharing.js');

// One Chrome holds one clipboard for the whole file, so a case that reads it shares a post of its own.
const POST = 'https://example.com/blog/post';

/** What the copy button shows. Runs in the page. */
function shownByCopy() {
  const $copy = document.querySelector('[data-platform="copy"]');
  const $icon = $copy.querySelector('i');

  return { icon: $icon && [...$icon.classList], label: $copy.querySelector('span')?.textContent ?? null };
}

/**
 * Render one sharing bar, then pause its clock.
 * @param {object} t - the case
 * @param {object} [options] - the `post` shared, `showLabels`, and `refuses` for a clipboard that takes no copy
 * @returns {Promise<object>} `click()` presses the copy button, `look()` is what it shows, `confirmed()`
 *   waits for its check, `advance(ms)` moves the clock, `errors` is what the page logged as one
 */
async function boot(t, { post = POST, showLabels = true, refuses = false } = {}) {
  const { call, clock, page } = await brandPage({
    url: post,
    html: `<title>A post worth sharing</title><div data-social-share data-url="${post}"></div>`,
    permissions: refuses ? ['clipboard-read'] : ['clipboard-read', 'clipboard-sanitized-write'],
    modules: { sharing: ENTRY },
    config: { ...PAGE_CONFIG, socialSharing: { config: { defaultPlatforms: ['facebook', 'copy'], showLabels } } },
  });
  const errors = [];
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });

  await call(async ({ sharing, omega }) => {
    sharing.default({ omega });
    // The bar renders behind this same promise, ahead of this line
    await omega.dom.ready();
  });

  // With its permission denied the copy falls back to the old command, which
  // Chrome grants every page a test drives: the one refusal stood in for.
  if (refuses) await call(() => { document.execCommand = () => false; });
  await clock.pause();

  const look = () => call(shownByCopy);
  // The clipboard answers only while the page's clock moves, so each look moves it.
  const after = (check) => t.waitFor(async () => {
    await clock.advance(1);
    return check();
  }, { timeout: SPAWN_TIMEOUT });

  return {
    call,
    look,
    after,
    errors,
    advance: clock.advance,
    click: () => call(() => document.querySelector('[data-platform="copy"]').click()),
    confirmed: () => after(async () => {
      const shown = await look();
      assert.ok(shown.icon.includes('fa-check'), 'the icon confirms the copy');
      return shown;
    }),
    copied: async () => {
      await call(() => { navigator.clipboard.readText().then((text) => { globalThis.pasted = text; }); });
      return after(async () => {
        const pasted = await call(() => globalThis.pasted ?? null);
        assert.notStrictEqual(pasted, null, 'the clipboard was read');
        return pasted;
      });
    },
  };
}

describe('social-sharing-copy', () => {
  test('the source names no ICON_BASE_URL and no data-icon-type guard', async () => {
    const source = fs.readFileSync(ENTRY, 'utf8');

    assert.ok(!source.includes('ICON_BASE_URL'), 'no reference to a constant nothing defines');
    assert.ok(!source.includes('data-icon-type'), 'no guard on markup the module never builds');
  });

  test('the copy button is built with a real `<i>` icon, not an `<img>`', async (t) => {
    // The premise of the whole bug: the guard looked for markup the module never
    // creates, so the confirmation could not fire.
    const bar = await boot(t);

    const { icon } = await bar.look();
    assert.ok(icon, 'the button carries an icon element');
    assert.ok(icon.includes('fa-link'), 'the share state is the link icon');
    assert.strictEqual(await bar.call(() => document.querySelectorAll('[data-platform="copy"] [data-icon-type]').length), 0, 'nothing carries the attribute the dead guard matched');
  });

  test('copying a link swaps the icon to a check, then puts it back', async (t) => {
    const bar = await boot(t, { post: 'https://example.com/blog/copied' });

    await bar.click();

    const { icon } = await bar.confirmed();
    assert.ok(!icon.includes('fa-link'), 'the link icon is gone while confirming');
    assert.ok(icon.includes('fa-solid'), 'the style class the icon watcher reads survives the swap');

    await bar.advance(1900);
    assert.ok((await bar.look()).icon.includes('fa-check'), 'the check stays for two seconds');

    await bar.advance(200);
    const reverted = (await bar.look()).icon;
    assert.ok(reverted.includes('fa-link'), 'the icon goes back to the link');
    assert.ok(!reverted.includes('fa-check'), 'the check is cleared');

    assert.strictEqual(await bar.copied(), 'https://example.com/blog/copied', 'the share URL was copied');
  });

  test('the label confirms and reverts alongside the icon', async (t) => {
    const bar = await boot(t);
    assert.strictEqual((await bar.look()).label, 'Copy Link');

    await bar.click();
    assert.strictEqual((await bar.confirmed()).label, 'Copied!');

    await bar.advance(2100);
    assert.strictEqual((await bar.look()).label, 'Copy Link');
  });

  test('a double click leaves the button named "Copy Link", not "Copied!" forever', async (t) => {
    // A revert that put back whatever the label READ when the click landed would
    // let a second click inside the 2000ms window capture 'Copied!' as the
    // original, so the button would keep that name for the rest of the page's life.
    const bar = await boot(t);
    await bar.call(() => {
      const $label = document.querySelector('[data-platform="copy"] span');
      globalThis.names = [];
      new MutationObserver((writes) => globalThis.names.push(...writes.map((write) => write.addedNodes[0].textContent)))
        .observe($label, { childList: true });
    });
    const named = (count) => bar.after(async () => {
      const names = await bar.call(() => globalThis.names);
      assert.strictEqual(names.length, count, `the button was named ${count} times`);
      return names;
    });

    await bar.click();
    await named(1);
    await bar.click();
    assert.deepStrictEqual(await named(2), ['Copied!', 'Copied!'], 'the second click confirms too');

    await bar.advance(2100);
    assert.deepStrictEqual(await named(4), ['Copied!', 'Copied!', 'Copy Link', 'Copy Link'], 'both reverts give the button its own name again');
  });

  test('a refused clipboard confirms nothing', async (t) => {
    // The clipboard rejects on a real refusal: a check mark would claim a copy
    // that never happened.
    const bar = await boot(t, { post: 'https://example.com/blog/refused', refuses: true });

    await bar.click();
    await bar.after(() => assert.ok(bar.errors.some((line) => line.startsWith('Failed to copy the share link:')), 'the refusal was heard'));

    assert.notStrictEqual(await bar.copied(), 'https://example.com/blog/refused', 'nothing reached the clipboard');
    const { icon, label } = await bar.look();
    assert.ok(icon.includes('fa-link'), 'the icon still says copy');
    assert.strictEqual(label, 'Copy Link', 'the label still says copy');
  });

  test('a bar with no labels still confirms', async (t) => {
    // `showLabels: false` is the default: with no span to change, the icon IS
    // the entire confirmation, which is what made the dead guard invisible.
    const bar = await boot(t, { showLabels: false });
    assert.strictEqual((await bar.look()).label, null, 'no label was rendered');

    await bar.click();
    await bar.confirmed();

    await bar.advance(2100);
    assert.ok((await bar.look()).icon.includes('fa-link'));
  });
});
