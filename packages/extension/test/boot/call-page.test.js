// Boot-layer test for callPage(tab, fn): the call a boot case awaits a page
// promise through, run in the page it is given. It reads the popup's own
// `<body>`, so it holds on any build that has a popup.

const assert = require('node:assert/strict');
const {
  describe, test, extension, callPage,
} = require('@omega.js/extension/test');

describe('ctx.callPage runs in the case\'s page', () => {
  test('ctx.callPage runs its function in the case\'s page with its arguments and answers the value', async () => {
    const { popupUrl, page } = await extension();
    const tab = await page();
    await tab.goto(popupUrl, { waitUntil: 'domcontentloaded' });

    const answer = await callPage(tab, async (selector, label) => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { label, tag: document.querySelector(selector).tagName, href: location.href };
    }, 'body', 'from the runner');

    assert.deepStrictEqual(answer, { label: 'from the runner', tag: 'BODY', href: popupUrl });
  });
});
