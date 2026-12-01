const { describe, test, before, after, expect } = require('@omega.js/devkit/test');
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
      expect(u.escapeHTML('<script>alert("xss")</script>')).toBe('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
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

      expect(escaped.name).toBe('&lt;b&gt;John&lt;/b&gt;');
      expect(escaped.email).toBe('john@example.com');
      expect(escaped.nested.bio).toBe('&lt;img src=x onerror=alert(1)&gt;');
      expect(escaped.nested.count).toBe(42);
      expect(escaped.nested.active).toBe(true);

      // Original is not mutated
      expect(input.name).toBe('<b>John</b>');
    });

    test('Utilities Module > escapeHTML > should escape arrays', async () => {
      await beforeHook();
      await beforeEachHook();
      const escaped = getOmega().utilities.escapeHTML(['<b>bold</b>', 'safe', 123]);
      expect(escaped[0]).toBe('&lt;b&gt;bold&lt;/b&gt;');
      expect(escaped[1]).toBe('safe');
      expect(escaped[2]).toBe(123);
    });

    test('Utilities Module > escapeHTML > should pass through null, undefined, numbers, and booleans', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      expect(u.escapeHTML(null)).toBe(null);
      expect(u.escapeHTML(undefined)).toBe(undefined);
      expect(u.escapeHTML(42)).toBe(42);
      expect(u.escapeHTML(true)).toBe(true);
    });

    test('Utilities Module > escapeHTML > should work when detached from the utilities instance', async () => {
      await beforeHook();
      await beforeEachHook();
      // Methods are arrow class fields — `this` is permanently bound to the instance,
      // so destructuring, aliasing, or passing as a callback must all work.
      const utilities = getOmega().utilities;

      // Destructured
      const { escapeHTML } = utilities;
      expect(escapeHTML('<b>x</b>')).toBe('&lt;b&gt;x&lt;/b&gt;');

      // Aliased via property access
      const escape = utilities.escapeHTML;
      expect(escape('<b>x</b>')).toBe('&lt;b&gt;x&lt;/b&gt;');

      // Passed as a callback
      const result = ['<a>', '<b>'].map(utilities.escapeHTML);
      expect(result[0]).toBe('&lt;a&gt;');
      expect(result[1]).toBe('&lt;b&gt;');
    });

    test('Utilities Module > Detection methods > getPlatform should return a string', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(typeof getOmega().utilities.getPlatform() === 'string').toBeTruthy();
    });

    test('Utilities Module > Detection methods > getBrowser should return string or null', async () => {
      await beforeHook();
      await beforeEachHook();
      const browser = getOmega().utilities.getBrowser();
      expect(browser === null || typeof browser === 'string').toBeTruthy();
    });

    test('Utilities Module > Detection methods > getRuntime should return web by default', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(getOmega().utilities.getRuntime()).toBe('web');
    });

    test('Utilities Module > Detection methods > getRuntime should use config override', async () => {
      await beforeHook();
      await beforeEachHook();
      const omega = getOmega();
      await omega.initialize({ ...TEST_CONFIG, runtime: 'electron' });
      expect(omega.utilities.getRuntime()).toBe('electron');
      await omega.initialize(TEST_CONFIG);
    });

    test('Utilities Module > Detection methods > isMobile should return a boolean', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(typeof getOmega().utilities.isMobile()).toBe('boolean');
    });

    test('Utilities Module > Detection methods > getDevice should return mobile, tablet, or desktop', async () => {
      await beforeHook();
      await beforeEachHook();
      const device = getOmega().utilities.getDevice();
      expect(['mobile', 'tablet', 'desktop'].includes(device)).toBeTruthy();
    });

    test('Utilities Module > sanitizeURL > should keep an http(s) URL and reject every other scheme', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      expect(u.sanitizeURL('https://example.com/a')).toBe('https://example.com/a');
      expect(u.sanitizeURL('javascript:alert(1)')).toBe('');
      expect(u.sanitizeURL('data:text/html;base64,AAAA')).toBe('');
    });

    test('Utilities Module > renderMarkdown > should render nothing for an empty body, so the caller can say what that means', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      expect(u.renderMarkdown('')).toBe('');
      expect(u.renderMarkdown('   \n\n')).toBe('');
      expect(u.renderMarkdown(null)).toBe('');
      expect(u.renderMarkdown(undefined)).toBe('');
    });

    test('Utilities Module > renderMarkdown > should render markup in the source as text, whatever the grammar around it', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(getOmega().utilities.renderMarkdown('<script>alert(1)</script>\n\n- <img src=x onerror=alert(1)>')).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p><ul><li>&lt;img src=x onerror=alert(1)&gt;</li></ul>');
    });

    test('Utilities Module > renderMarkdown > should escape the quotes an attribute injection would need', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(getOmega().utilities.renderMarkdown('see [say "hi"](https://ok.com/a"b)')).toBe('<p>see <a href="https://ok.com/a&quot;b" target="_blank" rel="noopener">say &quot;hi&quot;</a></p>');
      expect(getOmega().utilities.renderMarkdown(`it's <b>fine</b>`)).toBe('<p>it&#039;s &lt;b&gt;fine&lt;/b&gt;</p>');
    });

    test('Utilities Module > renderMarkdown > should render the small grammar the renderer claims', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(getOmega().utilities.renderMarkdown('## Spec\n\nOne **bold** and `code`.\n\n- first\n- second\n\n1. step')).toBe('<h5 class="h6 mt-3 mb-2">Spec</h5>'
          + '<p>One <strong>bold</strong> and <code>code</code>.</p>'
          + '<ul><li>first</li><li>second</li></ul>'
          + '<ol><li>step</li></ol>');
    });

    test('Utilities Module > renderMarkdown > should start headings below the host page title and floor them at h6', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      expect(u.renderMarkdown('# Title')).toBe('<h4 class="h6 mt-3 mb-2">Title</h4>');
      expect(u.renderMarkdown('#### Deep')).toBe('<h6 class="h6 mt-3 mb-2">Deep</h6>');
      expect(u.renderMarkdown('###### Deepest')).toBe('<h6 class="h6 mt-3 mb-2">Deepest</h6>');
    });

    test('Utilities Module > renderMarkdown > should render italics and join the lines of one paragraph', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      expect(u.renderMarkdown('an *italic* word')).toBe('<p>an <em>italic</em> word</p>');
      expect(u.renderMarkdown('line one\nline two')).toBe('<p>line one<br>line two</p>');
    });

    test('Utilities Module > renderMarkdown > should treat a fenced block as literal, emphasis and all', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(getOmega().utilities.renderMarkdown('```\nrm -rf *not*bold*\n<b>x</b>\n```')).toBe('<pre class="p-2 rounded"><code>rm -rf *not*bold*\n&lt;b&gt;x&lt;/b&gt;</code></pre>');
    });

    test('Utilities Module > renderMarkdown > should keep the content of an unterminated fence instead of dropping it', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(getOmega().utilities.renderMarkdown('```\nhalf a block')).toBe('<pre class="p-2 rounded"><code>half a block</code></pre>');
    });

    test('Utilities Module > renderMarkdown > should link only the schemes a browser may follow', async () => {
      await beforeHook();
      await beforeEachHook();
      const u = getOmega().utilities;
      expect(u.renderMarkdown('see [the spec](https://example.com/a)')).toBe('<p>see <a href="https://example.com/a" target="_blank" rel="noopener">the spec</a></p>');
      expect(u.renderMarkdown('see [click](javascript:alert(1))')).toBe('<p>see [click](javascript:alert(1))</p>');
      expect(u.renderMarkdown('see [x](data:text/html;base64,AAAA)')).toBe('<p>see [x](data:text/html;base64,AAAA)</p>');
      expect(u.renderMarkdown('see [x](/relative/path)')).toBe('<p>see [x](/relative/path)</p>');
    });

    test('Utilities Module > renderMarkdown > should carry an href holding asterisks through the emphasis pass untouched', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(getOmega().utilities.renderMarkdown('see [x](https://ok.com/*a*b*)')).toBe('<p>see <a href="https://ok.com/*a*b*" target="_blank" rel="noopener">x</a></p>');
    });

    test('Utilities Module > renderMarkdown > should work when detached from the utilities instance', async () => {
      await beforeHook();
      await beforeEachHook();
      const { renderMarkdown } = getOmega().utilities;
      expect(renderMarkdown('**bold**')).toBe('<p><strong>bold</strong></p>');
    });

    test('Utilities Module > getContext > should return client and geolocation objects', async () => {
      await beforeHook();
      await beforeEachHook();
      const context = getOmega().utilities.getContext();
      expect(context.client).toBeTruthy();
      expect(context.geolocation).toBeTruthy();
      expect(typeof context.client.mobile === 'boolean').toBeTruthy();
      expect(typeof context.client.device === 'string').toBeTruthy();
      expect(typeof context.client.url === 'string').toBeTruthy();
    });

    test('Utilities Module > should have clipboardCopy method', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(typeof getOmega().utilities.clipboardCopy === 'function').toBeTruthy();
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

          expect(written).toStrictEqual(['modern lane']);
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

          expect(created.length, 'the fallback minted its textarea').toBe(1);
          expect(created[0].value, 'the text reached the fallback').toBe('fallback lane');
        });

        test('Utilities Module > clipboardCopy > should reject when execCommand reports failure', async (t) => {
          await beforeHook();
          await beforeEachHook();
          t.after(afterEachHook);
          // `execCommand` says no with a FALSE RETURN, never a throw — the unchecked
          // return is what made every refusal look like a success.
          navigator.clipboard = undefined;
          document.execCommand = () => false;

          await expect((() => getOmega().utilities.clipboardCopy('refused'))()).rejects.toThrow(/Failed to copy to clipboard/);
        });

        test('Utilities Module > clipboardCopy > should reject when both lanes fail', async (t) => {
          await beforeHook();
          await beforeEachHook();
          t.after(afterEachHook);
          navigator.clipboard = { writeText: async () => { throw new Error('denied'); } };
          document.execCommand = () => { throw new Error('not allowed'); };

          await expect((() => getOmega().utilities.clipboardCopy('refused'))()).rejects.toThrow();
        });
    }

    test('Utilities Module > should have showNotification method', async () => {
      await beforeHook();
      await beforeEachHook();
      expect(typeof getOmega().utilities.showNotification === 'function').toBeTruthy();
    });
  }
});
