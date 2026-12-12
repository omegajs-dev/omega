// A view fixture whose page ends mid-case: it closes its own tab and the case
// never settles, so the page's end is the only way out.

const { inApp } = require('@omega.js/extension/test');

inApp('view', { context: 'popup' }, ({ test }) => {
  test('page reports before it ends', () => {});
  test('page closes its own tab mid-case', async () => {
    const tab = await chrome.tabs.getCurrent();
    chrome.tabs.remove(tab.id);
    await new Promise(() => {});
  });
  test('page case after the end', () => {});
});
