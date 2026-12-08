const assert = require('node:assert/strict');
const { describe, test, before, after } = require('@omega.js/devkit/test');
require('./setup.js');
const { getOmega, TEST_CONFIG, createOmega, clearStorage, disposeOmega } = require('./helpers.js');

const beforeEachHook = clearStorage;

describe('utilities', () => {
  before(() => createOmega());
  after(() => disposeOmega());

  {
    let beforeHookRun;
    const beforeHook = () => (beforeHookRun ||= Promise.resolve().then(() => (async () => {
      await getOmega().initialize(TEST_CONFIG);
    })()));

    test('Utilities Module > escapeHTML > should escape HTML strings', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      assert.strictEqual(u.escapeHTML('<script>alert("xss")</script>'), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
    });

    test('Utilities Module > escapeHTML > should escape objects recursively', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      const input = {
        name: '<b>John</b>',
        email: 'john@example.com',
        nested: { bio: '<img src=x onerror=alert(1)>', count: 42, active: true },
      };
      const escaped = u.escapeHTML(input);

      assert.strictEqual(escaped.name, '&lt;b&gt;John&lt;/b&gt;');
      assert.strictEqual(escaped.email, 'john@example.com');
      assert.strictEqual(escaped.nested.bio, '&lt;img src=x onerror=alert(1)&gt;');
      assert.strictEqual(escaped.nested.count, 42);
      assert.strictEqual(escaped.nested.active, true);

      // Original is not mutated
      assert.strictEqual(input.name, '<b>John</b>');
    });

    test('Utilities Module > escapeHTML > should escape arrays', async () => {
      await beforeHook();
      await beforeEachHook();
      const escaped = getOmega().utilities.escapeHTML(['<b>bold</b>', 'safe', 123]);
      assert.strictEqual(escaped[0], '&lt;b&gt;bold&lt;/b&gt;');
      assert.strictEqual(escaped[1], 'safe');
      assert.strictEqual(escaped[2], 123);
    });

    test('Utilities Module > escapeHTML > should pass through null, undefined, numbers, and booleans', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      assert.strictEqual(u.escapeHTML(null), null);
      assert.strictEqual(u.escapeHTML(undefined), undefined);
      assert.strictEqual(u.escapeHTML(42), 42);
      assert.strictEqual(u.escapeHTML(true), true);
    });

    test('Utilities Module > escapeHTML > should work when detached from the utilities instance', async () => {
      await beforeHook();
      await beforeEachHook();
      // Methods are arrow class fields — `this` is permanently bound to the instance,
      // so destructuring, aliasing, or passing as a callback must all work.
      const utilities = getOmega().utilities;

      // Destructured
      const { escapeHTML } = utilities;
      assert.strictEqual(escapeHTML('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;');

      // Aliased via property access
      const escape = utilities.escapeHTML;
      assert.strictEqual(escape('<b>x</b>'), '&lt;b&gt;x&lt;/b&gt;');

      // Passed as a callback
      const result = ['<a>', '<b>'].map(utilities.escapeHTML);
      assert.strictEqual(result[0], '&lt;a&gt;');
      assert.strictEqual(result[1], '&lt;b&gt;');
    });

    test('Utilities Module > Detection methods > getPlatform should return a string', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(typeof getOmega().utilities.getPlatform(), 'string');
    });

    test('Utilities Module > Detection methods > getBrowser should return string or null', async () => {
      await beforeHook();
      await beforeEachHook();
      const browser = getOmega().utilities.getBrowser();
      assert.ok(browser === null || typeof browser === 'string');
    });

    test('Utilities Module > Detection methods > getRuntime should return web by default', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(getOmega().utilities.getRuntime(), 'web');
    });

    test('Utilities Module > Detection methods > getRuntime should use config override', async () => {
      await beforeHook();
      await beforeEachHook();
      const omega = getOmega();
      await omega.initialize({ ...TEST_CONFIG, runtime: 'electron' });
      assert.strictEqual(omega.utilities.getRuntime(), 'electron');
      await omega.initialize(TEST_CONFIG);
    });

    test('Utilities Module > Detection methods > isMobile should return a boolean', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(typeof getOmega().utilities.isMobile(), 'boolean');
    });

    test('Utilities Module > Detection methods > getDevice should return mobile, tablet, or desktop', async () => {
      await beforeHook();
      await beforeEachHook();
      const device = getOmega().utilities.getDevice();
      assert.ok(['mobile', 'tablet', 'desktop'].includes(device));
    });

    test('Utilities Module > sanitizeURL > should keep an http(s) URL and reject every other scheme', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      assert.strictEqual(u.sanitizeURL('https://example.com/a'), 'https://example.com/a');
      assert.strictEqual(u.sanitizeURL('javascript:alert(1)'), '');
      assert.strictEqual(u.sanitizeURL('data:text/html;base64,AAAA'), '');
    });

    test('Utilities Module > renderMarkdown > should render nothing for an empty body, so the caller can say what that means', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      assert.strictEqual(u.renderMarkdown(''), '');
      assert.strictEqual(u.renderMarkdown('   \n\n'), '');
      assert.strictEqual(u.renderMarkdown(null), '');
      assert.strictEqual(u.renderMarkdown(undefined), '');
    });

    test('Utilities Module > renderMarkdown > should render markup in the source as text, whatever the grammar around it', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(getOmega().utilities.renderMarkdown('<script>alert(1)</script>\n\n- <img src=x onerror=alert(1)>'), '<p>&lt;script&gt;alert(1)&lt;/script&gt;</p><ul><li>&lt;img src=x onerror=alert(1)&gt;</li></ul>');
    });

    test('Utilities Module > renderMarkdown > should escape the quotes an attribute injection would need', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(getOmega().utilities.renderMarkdown('see [say "hi"](https://ok.com/a"b)'), '<p>see <a href="https://ok.com/a&quot;b" target="_blank" rel="noopener">say &quot;hi&quot;</a></p>');
      assert.strictEqual(getOmega().utilities.renderMarkdown(`it's <b>fine</b>`), '<p>it&#039;s &lt;b&gt;fine&lt;/b&gt;</p>');
    });

    test('Utilities Module > renderMarkdown > should render the small grammar the renderer claims', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(getOmega().utilities.renderMarkdown('## Spec\n\nOne **bold** and `code`.\n\n- first\n- second\n\n1. step'), '<h5 class="h6 mt-3 mb-2">Spec</h5>'
          + '<p>One <strong>bold</strong> and <code>code</code>.</p>'
          + '<ul><li>first</li><li>second</li></ul>'
          + '<ol><li>step</li></ol>');
    });

    test('Utilities Module > renderMarkdown > should start headings below the host page title and floor them at h6', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      assert.strictEqual(u.renderMarkdown('# Title'), '<h4 class="h6 mt-3 mb-2">Title</h4>');
      assert.strictEqual(u.renderMarkdown('#### Deep'), '<h6 class="h6 mt-3 mb-2">Deep</h6>');
      assert.strictEqual(u.renderMarkdown('###### Deepest'), '<h6 class="h6 mt-3 mb-2">Deepest</h6>');
    });

    test('Utilities Module > renderMarkdown > should render italics and join the lines of one paragraph', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      assert.strictEqual(u.renderMarkdown('an *italic* word'), '<p>an <em>italic</em> word</p>');
      assert.strictEqual(u.renderMarkdown('line one\nline two'), '<p>line one<br>line two</p>');
    });

    test('Utilities Module > renderMarkdown > should treat a fenced block as literal, emphasis and all', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(getOmega().utilities.renderMarkdown('```\nrm -rf *not*bold*\n<b>x</b>\n```'), '<pre class="p-2 rounded"><code>rm -rf *not*bold*\n&lt;b&gt;x&lt;/b&gt;</code></pre>');
    });

    test('Utilities Module > renderMarkdown > should keep the content of an unterminated fence instead of dropping it', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(getOmega().utilities.renderMarkdown('```\nhalf a block'), '<pre class="p-2 rounded"><code>half a block</code></pre>');
    });

    test('Utilities Module > renderMarkdown > should link only the schemes a browser may follow', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      assert.strictEqual(u.renderMarkdown('see [the spec](https://example.com/a)'), '<p>see <a href="https://example.com/a" target="_blank" rel="noopener">the spec</a></p>');
      assert.strictEqual(u.renderMarkdown('see [click](javascript:alert(1))'), '<p>see [click](javascript:alert(1))</p>');
      assert.strictEqual(u.renderMarkdown('see [x](data:text/html;base64,AAAA)'), '<p>see [x](data:text/html;base64,AAAA)</p>');
      assert.strictEqual(u.renderMarkdown('see [x](/relative/path)'), '<p>see [x](/relative/path)</p>');
    });

    test('Utilities Module > renderMarkdown > should carry an href holding asterisks through the emphasis pass untouched', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(getOmega().utilities.renderMarkdown('see [x](https://ok.com/*a*b*)'), '<p>see <a href="https://ok.com/*a*b*" target="_blank" rel="noopener">x</a></p>');
    });

    test('Utilities Module > renderMarkdown > should work when detached from the utilities instance', async () => {
      await beforeHook();
      await beforeEachHook();
      const { renderMarkdown } = getOmega().utilities;
      assert.strictEqual(renderMarkdown('**bold**'), '<p><strong>bold</strong></p>');
    });

    test('Utilities Module > getContext > should return client and geolocation objects', async () => {
      await beforeHook();
      await beforeEachHook();
      const context = getOmega().utilities.getContext();
      assert.ok(context.client);
      assert.ok(context.geolocation);
      assert.strictEqual(typeof context.client.mobile, 'boolean');
      assert.strictEqual(typeof context.client.device, 'string');
      assert.strictEqual(typeof context.client.url, 'string');
    });

    test('Utilities Module > should have clipboardCopy method', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(typeof getOmega().utilities.clipboardCopy, 'function');
    });

    {
        // The whole contract is FAILURE ([#726](https://github.com/Omega-JS-Stack/omega/issues/726)):
        // every caller shows a confirmation off this promise, so a refused clipboard
        // that resolves tells the visitor their key is in the buffer when it is not.
        // The two browser seams are swapped per test and put back.
        const realClipboard = navigator.clipboard;
        const realExecCommand = document.execCommand;
        const realCreateElement = document.createElement;

        const afterEachHook = () => {
          navigator.clipboard = realClipboard;
          document.execCommand = realExecCommand;
          document.createElement = realCreateElement;
        };

        // The textareas the fallback lane mints, in order.
        function captureElements() {
          const created = [];

          document.createElement = (tag) => {
            const element = realCreateElement(tag);
            created.push(element);
            return element;
          };

          return created;
        }

        test('Utilities Module > clipboardCopy > should resolve when the modern clipboard API takes the text', async (t) => {
          await beforeHook();
          await beforeEachHook();
          t.after(afterEachHook);
          const written = [];
          navigator.clipboard = { writeText: async (text) => { written.push(text); } };

          await getOmega().utilities.clipboardCopy('modern lane');

          assert.deepStrictEqual(written, ['modern lane']);
        });

        test('Utilities Module > clipboardCopy > should fall back to execCommand when writeText rejects', async (t) => {
          await beforeHook();
          await beforeEachHook();
          t.after(afterEachHook);
          // A denied permission or a blurred document — not a failure yet.
          navigator.clipboard = { writeText: async () => { throw new Error('denied'); } };
          document.execCommand = () => true;

          const created = captureElements();

          await getOmega().utilities.clipboardCopy('fallback lane');

          assert.strictEqual(created.length, 1, 'the fallback minted its textarea');
          assert.strictEqual(created[0].value, 'fallback lane', 'the text reached the fallback');
        });

        test('Utilities Module > clipboardCopy > should reject when execCommand reports failure', async (t) => {
          await beforeHook();
          await beforeEachHook();
          t.after(afterEachHook);
          // `execCommand` says no with a FALSE RETURN, never a throw — the unchecked
          // return is what made every refusal look like a success.
          navigator.clipboard = undefined;
          document.execCommand = () => false;

          await assert.rejects((() => getOmega().utilities.clipboardCopy('refused'))(), { message: /Failed to copy to clipboard/ });
        });

        test('Utilities Module > clipboardCopy > should reject when both lanes fail', async (t) => {
          await beforeHook();
          await beforeEachHook();
          t.after(afterEachHook);
          navigator.clipboard = { writeText: async () => { throw new Error('denied'); } };
          document.execCommand = () => { throw new Error('not allowed'); };

          await assert.rejects((() => getOmega().utilities.clipboardCopy('refused'))());
        });
    }

    test('Utilities Module > should have showNotification method', async () => {
      await beforeHook();
      await beforeEachHook();
      assert.strictEqual(typeof getOmega().utilities.showNotification, 'function');
    });
  }
});
