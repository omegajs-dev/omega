// Boot-layer test for ctx.callPage: the call a boot case awaits a page promise
// through, bound to the case's own page.

const defineCases = require('@omega.js/devkit/test/define-cases');

module.exports = defineCases({
  type: 'group',
  layer: 'boot',
  timeout: 45000,
  description: 'ctx.callPage runs in the case\'s page',
  tests: [
    {
      name: 'ctx.callPage runs its function in the case\'s page with its arguments and answers the value',
      run: async (ctx) => {
        await ctx.page.goto(ctx.extension.popupUrl, { waitUntil: 'domcontentloaded' });

        const answer = await ctx.callPage(async (selector, label) => {
          await new Promise((resolve) => setTimeout(resolve, 0));
          return { label, text: document.querySelector(selector).textContent, href: location.href };
        }, '#main-content', 'from the runner');

        ctx.expect(answer).toEqual({ label: 'from the runner', text: 'Fixture Popup', href: ctx.extension.popupUrl });
      },
    },
  ],
});
