// A background fixture whose worker ends mid-case: the extension uninstalls
// itself and the case never settles, so the worker's end is the only way out.

const { inApp } = require('@omega.js/extension/test');

inApp('background', ({ test }) => {
  test('worker reports before it ends', () => {});
  test('worker uninstalls itself mid-case', async () => {
    chrome.management.uninstallSelf();
    await new Promise(() => {});
  });
  test('worker case after the end', () => {});
});
