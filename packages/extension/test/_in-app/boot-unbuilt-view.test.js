// A boot fixture naming a view the target never built (it builds only popup).

const { inApp } = require('@omega.js/extension/test');

inApp('boot', { view: 'sidepanel' }, ({ test }) => {
  test('unbuilt view first case', () => {});
  test('unbuilt view second case', () => {});
});
