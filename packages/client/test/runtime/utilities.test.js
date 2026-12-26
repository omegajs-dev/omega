const assert = require('node:assert/strict');
const { describe, test, clientPage, PAGE_CONFIG } = require('../lib/door.js');

// What one page answers for each input of a table, by the row's name.
async function answersOf(method, rows) {
  const { call } = await clientPage({ config: PAGE_CONFIG });
  return call(({ omega }, name, table) => (
    Object.fromEntries(Object.entries(table).map(([row, [input]]) => [row, omega.utilities[name](input)]))
  ), method, rows);
}

const expectedOf = (rows) => Object.fromEntries(Object.entries(rows).map(([row, [, expected]]) => [row, expected]));

// Copy <text> in a page of its own, <sinceClick> after the visitor's last click: the text of each
// copy event of the legacy lane, the textareas left behind, and the error the promise rejected
// with. Chrome refuses the legacy lane once a click is more than 5 seconds old.
async function copied(text, { sinceClick = 0, ...options }) {
  const { call, clock } = await clientPage({ ...options, config: PAGE_CONFIG });
  await clock.pause();
  const ended = call(async ({ omega }, input, wait) => {
    const legacy = [];
    document.addEventListener('copy', () => legacy.push(document.activeElement.value));
    if (wait) await new Promise((resolve) => { setTimeout(resolve, wait); });
    const error = await omega.utilities.clipboardCopy(input).then(() => null, ({ message }) => message);
    return { legacy, left: document.querySelectorAll('textarea').length, error };
  }, text, sinceClick);
  await clock.advance(sinceClick + 1000);
  // Chrome's own refusal of the modern lane can land once the paused clock has stopped again.
  let seen = null;
  ended.then((answer) => { seen = answer; }, () => {});
  while (!seen) await Promise.race([ended, clock.advance(100)]);
  return seen;
}

describe('utilities', () => {
  test('Utilities Module > escapeHTML > should escape HTML strings, objects and arrays, recursively', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const seen = await call(({ omega }) => {
      const { escapeHTML } = omega.utilities;
      const input = {
        name: '<b>John</b>',
        email: 'john@example.com',
        nested: { bio: '<img src=x onerror=alert(1)>', count: 42, active: true },
      };
      return {
        string: escapeHTML('<script>alert("xss")</script>'),
        object: escapeHTML(input),
        original: input.name,
        array: escapeHTML(['<b>bold</b>', 'safe', 123]),
      };
    });

    assert.strictEqual(seen.string, '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    assert.deepStrictEqual(seen.object, {
      name: '&lt;b&gt;John&lt;/b&gt;',
      email: 'john@example.com',
      nested: { bio: '&lt;img src=x onerror=alert(1)&gt;', count: 42, active: true },
    });
    assert.strictEqual(seen.original, '<b>John</b>', 'the original is not mutated');
    assert.deepStrictEqual(seen.array, ['&lt;b&gt;bold&lt;/b&gt;', 'safe', 123]);
  });

  test('Utilities Module > escapeHTML > should pass through null, undefined, numbers, and booleans', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const same = await call(({ omega }) => [null, undefined, 42, true].map((value) => omega.utilities.escapeHTML(value) === value));
    assert.deepStrictEqual(same, [true, true, true, true]);
  });

  // Methods are arrow class fields: `this` is permanently bound to the instance, so
  // destructuring, aliasing, or passing as a callback must all work.
  test('Utilities Module > should work when a method is detached from the utilities instance', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const seen = await call(({ omega }) => {
      const { escapeHTML, renderMarkdown } = omega.utilities;
      const escape = omega.utilities.escapeHTML;
      return {
        destructured: escapeHTML('<b>x</b>'),
        aliased: escape('<b>x</b>'),
        callback: ['<a>', '<b>'].map(omega.utilities.escapeHTML),
        markdown: renderMarkdown('**bold**'),
      };
    });
    assert.deepStrictEqual(seen, {
      destructured: '&lt;b&gt;x&lt;/b&gt;',
      aliased: '&lt;b&gt;x&lt;/b&gt;',
      callback: ['&lt;a&gt;', '&lt;b&gt;'],
      markdown: '<p><strong>bold</strong></p>',
    });
  });

  test('Utilities Module > Detection methods > should answer for the browser it runs in, and take a runtime override', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const detect = () => call(({ omega }) => {
      const { getPlatform, getBrowser, getRuntime, isMobile, getDevice } = omega.utilities;
      return { platform: getPlatform(), browser: getBrowser(), runtime: getRuntime(), mobile: isMobile(), device: getDevice(), width: window.innerWidth };
    });

    const { platform, width, ...seen } = await detect();
    assert.strictEqual(platform, { darwin: 'mac', win32: 'windows', linux: 'linux' }[process.platform]);
    assert.strictEqual(width, 800, 'puppeteer\'s own window, a tablet by the breakpoints');
    assert.deepStrictEqual(seen, { browser: 'chrome', runtime: 'web', mobile: false, device: 'tablet' });

    await call(async ({ omega }, config) => { await omega.initialize(config); }, { ...PAGE_CONFIG, runtime: 'electron' });
    assert.strictEqual((await detect()).runtime, 'electron');
  });

  test('Utilities Module > Detection methods > getDevice should tell mobile, tablet and desktop by the window\'s width', async () => {
    const { call, page } = await clientPage({ config: PAGE_CONFIG });
    const devices = [];
    for (const width of [767, 768, 1199, 1200]) {
      await page.setViewport({ width, height: 800 });
      devices.push(await call(({ omega }) => omega.utilities.getDevice()));
    }
    assert.deepStrictEqual(devices, ['mobile', 'tablet', 'tablet', 'desktop']);
  });

  test('Utilities Module > sanitizeURL > should keep an http(s) URL and reject every other scheme', async () => {
    const rows = {
      https: ['https://example.com/a', 'https://example.com/a'],
      script: ['javascript:alert(1)', ''],
      data: ['data:text/html;base64,AAAA', ''],
    };
    assert.deepStrictEqual(await answersOf('sanitizeURL', rows), expectedOf(rows));
  });

  test('Utilities Module > renderMarkdown > should render nothing for an empty body, so the caller can say what that means', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    assert.deepStrictEqual(await call(({ omega }) => ['', '   \n\n', null, undefined].map(omega.utilities.renderMarkdown)), ['', '', '', '']);
  });

  test('Utilities Module > renderMarkdown > should render markup in the source as text, whatever the grammar around it', async () => {
    const rows = {
      'a tag in a paragraph and in a list': [
        '<script>alert(1)</script>\n\n- <img src=x onerror=alert(1)>',
        '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p><ul><li>&lt;img src=x onerror=alert(1)&gt;</li></ul>',
      ],
      'the quotes an attribute injection would need': [
        'see [say "hi"](https://ok.com/a"b)',
        '<p>see <a href="https://ok.com/a&quot;b" target="_blank" rel="noopener">say &quot;hi&quot;</a></p>',
      ],
      'a single quote': [`it's <b>fine</b>`, '<p>it&#039;s &lt;b&gt;fine&lt;/b&gt;</p>'],
    };
    assert.deepStrictEqual(await answersOf('renderMarkdown', rows), expectedOf(rows));
  });

  test('Utilities Module > renderMarkdown > should render the small grammar the renderer claims', async () => {
    const rows = {
      'headings, emphasis, code and lists': [
        '## Spec\n\nOne **bold** and `code`.\n\n- first\n- second\n\n1. step',
        '<h5 class="h6 mt-3 mb-2">Spec</h5>'
          + '<p>One <strong>bold</strong> and <code>code</code>.</p>'
          + '<ul><li>first</li><li>second</li></ul>'
          + '<ol><li>step</li></ol>',
      ],
      // Headings start below the host page's own title, and floor at h6
      'a first heading': ['# Title', '<h4 class="h6 mt-3 mb-2">Title</h4>'],
      'a deep heading': ['#### Deep', '<h6 class="h6 mt-3 mb-2">Deep</h6>'],
      'the deepest heading': ['###### Deepest', '<h6 class="h6 mt-3 mb-2">Deepest</h6>'],
      italics: ['an *italic* word', '<p>an <em>italic</em> word</p>'],
      'the lines of one paragraph': ['line one\nline two', '<p>line one<br>line two</p>'],
      'a fenced block, literal, emphasis and all': [
        '```\nrm -rf *not*bold*\n<b>x</b>\n```',
        '<pre class="p-2 rounded"><code>rm -rf *not*bold*\n&lt;b&gt;x&lt;/b&gt;</code></pre>',
      ],
      'an unterminated fence, its content kept': ['```\nhalf a block', '<pre class="p-2 rounded"><code>half a block</code></pre>'],
    };
    assert.deepStrictEqual(await answersOf('renderMarkdown', rows), expectedOf(rows));
  });

  test('Utilities Module > renderMarkdown > should link only the schemes a browser may follow', async () => {
    const rows = {
      https: ['see [the spec](https://example.com/a)', '<p>see <a href="https://example.com/a" target="_blank" rel="noopener">the spec</a></p>'],
      script: ['see [click](javascript:alert(1))', '<p>see [click](javascript:alert(1))</p>'],
      data: ['see [x](data:text/html;base64,AAAA)', '<p>see [x](data:text/html;base64,AAAA)</p>'],
      relative: ['see [x](/relative/path)', '<p>see [x](/relative/path)</p>'],
      'an href holding asterisks, untouched by the emphasis pass': [
        'see [x](https://ok.com/*a*b*)',
        '<p>see <a href="https://ok.com/*a*b*" target="_blank" rel="noopener">x</a></p>',
      ],
    };
    assert.deepStrictEqual(await answersOf('renderMarkdown', rows), expectedOf(rows));
  });

  test('Utilities Module > getContext > should return client and geolocation objects', async () => {
    const { call } = await clientPage({ url: 'https://brand.test/pricing?plan=a', config: PAGE_CONFIG });
    const context = await call(({ omega }) => omega.utilities.getContext());
    assert.strictEqual(context.client.url, 'https://brand.test/pricing?plan=a');
    assert.strictEqual(context.client.mobile, false);
    assert.strictEqual(context.client.device, 'tablet');
    assert.deepStrictEqual(Object.keys(context.geolocation), ['ip', 'country', 'region', 'city', 'latitude', 'longitude']);
  });

  // The whole contract is FAILURE: every caller shows a confirmation off this
  // promise, so a refused clipboard that resolves tells the visitor their key is
  // in the buffer when it is not.
  test('Utilities Module > clipboardCopy > should resolve when the modern clipboard API takes the text', async () => {
    const { call } = await clientPage({ permissions: ['clipboard-read', 'clipboard-sanitized-write'], config: PAGE_CONFIG });
    const pasted = await call(async ({ omega }) => {
      await omega.utilities.clipboardCopy('modern lane');
      return navigator.clipboard.readText();
    });
    assert.strictEqual(pasted, 'modern lane');
  });

  test('Utilities Module > clipboardCopy > should fall back to execCommand when writeText rejects', async () => {
    // A denied permission is not a failure yet.
    assert.deepStrictEqual(await copied('fallback lane', { permissions: [] }), { legacy: ['fallback lane'], left: 0, error: null });
  });

  test('Utilities Module > clipboardCopy > should reject when execCommand reports failure', async () => {
    // `execCommand` says no with a FALSE RETURN, never a throw: the unchecked return is
    // what made every refusal look like a success. Plain http has no clipboard API.
    const url = 'http://insecure.test/';
    assert.deepStrictEqual(await copied('taken', { url }), { legacy: ['taken'], left: 0, error: null });
    assert.deepStrictEqual(await copied('refused', { url, sinceClick: 10000 }), { legacy: [], left: 0, error: 'Failed to copy to clipboard' });
  });

  test('Utilities Module > clipboardCopy > should reject when both lanes fail', async () => {
    assert.deepStrictEqual(await copied('refused', { permissions: [], sinceClick: 10000 }), { legacy: [], left: 0, error: 'Failed to copy to clipboard' });
  });

  test('Utilities Module > showNotification > should show the text, never its markup, and take it away at its timeout', async () => {
    const { call, clock } = await clientPage({ config: PAGE_CONFIG });
    const shown = () => call(() => Array.from(document.querySelectorAll('.alert'), ({ className, textContent }) => [className.split(' ')[1], textContent]));

    await clock.pause();
    await call(({ omega }) => {
      omega.utilities.showNotification('<b>Saved</b>', { type: 'success' });
      omega.utilities.showNotification(new Error('It broke'), { timeout: 0 });
    });
    assert.deepStrictEqual(await shown(), [['alert-success', '<b>Saved</b>'], ['alert-danger', 'It broke']]);

    await clock.advance(6000);
    assert.deepStrictEqual(await shown(), [['alert-danger', 'It broke']], 'a timeout of 0 stays');
  });

  // Chrome's own accessibility tree, which a screen reader is given
  test('Utilities Module > showNotification > a screen reader is told: at once of what went wrong, in its turn of the rest, and its button has a name', async () => {
    const { call, page } = await clientPage({ config: PAGE_CONFIG });
    const roles = {};
    for (const type of ['danger', 'warning', 'success', 'info']) {
      await call(({ omega }, kind) => { omega.utilities.showNotification('Said', { type: kind, timeout: 0 }); }, type);
      const { role, children } = await page.accessibility.snapshot({ root: await page.$(`.alert-${type}`), interestingOnly: false });
      roles[type] = [role, children.filter((child) => child.role === 'button').map(({ name }) => name)];
    }

    assert.deepStrictEqual(roles, {
      danger: ['alert', ['Close']], warning: ['alert', ['Close']], success: ['status', ['Close']], info: ['status', ['Close']],
    });
  });

  // Whoever shows one that stays takes it away by it.
  test('Utilities Module > showNotification > should answer the element it put on the page', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const same = await call(({ omega }) => {
      omega.utilities.showNotification('Another one', { timeout: 0 });
      const $notice = omega.utilities.showNotification('It waits', { timeout: 0 });
      return Array.from(document.querySelectorAll('.alert')).filter(($alert) => $alert === $notice).map(({ textContent }) => textContent);
    });

    assert.deepStrictEqual(same, ['It waits']);
  });
});
