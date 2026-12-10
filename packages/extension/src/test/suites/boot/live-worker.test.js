// Boot-layer test for ctx.extension.worker(): it attaches the LIVE service worker at
// the moment a case asks, so a worker stopped and restarted earlier in the run
// still answers instead of leaving the case on a stale handle.

const defineCases = require('@omega.js/devkit/test/define-cases');
const { evaluateInWorker } = require('../../runners/service-worker.js');
const { stopWorker, wakeWorker } = require('../../utils/worker-cycle.js');

module.exports = defineCases({
  type: 'group',
  layer: 'boot',
  timeout: 45000,
  description: 'ctx.extension.worker() attaches the live service worker',
  tests: [
    {
      name: 'a worker stopped and restarted before the call answers its own extension id',
      run: async (ctx) => {
        const extId = ctx.extension.id;
        await stopWorker(ctx, ctx.page, extId);
        const hello = wakeWorker(ctx.page, ctx.extension.popupUrl, { type: 'fixture:hello' });

        const session = await ctx.extension.worker();
        ctx.expect(await evaluateInWorker(session, extId, 'chrome.runtime.id')).toBe(extId);
        ctx.expect((await hello).ok).toBe(true);
      },
    },
    {
      name: 'evaluateInWorker answers a promise-valued expression by its awaited value',
      run: async (ctx) => {
        const session = await ctx.extension.worker();
        const key = `live-worker-${Date.now()}`;
        const read = `chrome.storage.local.set({ '${key}': { n: 1 } }).then(() => chrome.storage.local.get('${key}'))`;
        ctx.expect(await evaluateInWorker(session, ctx.extension.id, read)).toEqual({ [key]: { n: 1 } });
      },
    },
  ],
});
