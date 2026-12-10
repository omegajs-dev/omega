// Build-layer test for the boot lane's ctx.extension.worker(), driven through the
// verb's REAL boot driver on a Chrome of its own with the fixture extension: a worker
// gone for good rejects by name, a session a case opened is detached once that case
// reports, and an attach still pending then detaches itself and rejects.

const path = require('path');
const jetpack = require('fs-jetpack');
const defineCases = require('@omega.js/devkit/test/define-cases');
const { normalizeSpec } = require('@omega.js/devkit/test/run-case');
const { makeTempDir } = require('@omega.js/devkit/temp-dir');
const { evaluateInWorker } = require('../../runners/service-worker.js');
const { driveLane } = require('../../utils/drive-lane.js');
const { stopWorker, wakeWorker } = require('../../utils/worker-cycle.js');

const FIXTURE_DIST = path.join(__dirname, '..', '..', 'fixtures', 'consumer-extension', 'dist');

// A copy of the fixture extension in a folder of the case's own, removed once the case ends.
function fixtureCopy(ctx) {
  const dir = makeTempDir('extension-boot-worker-');
  ctx.after(() => dir.remove());
  jetpack.copy(FIXTURE_DIST, dir.path(), { overwrite: true });
  return dir.path();
}

// The boot driver over one boot `spec` on the extension in `dir`; resolves to each
// of its cases' status, or its error's message when it has one, in order.
async function driveSpec(dir, spec) {
  const suite = normalizeSpec(spec, { file: path.join(dir, 'probe.test.js') });
  const events = await driveLane('boot', dir, [suite], { OMEGA_TEST_BOOT_DIR: dir, OMEGA_TEST_BOOT_PROJECT: dir });
  const byId = Object.fromEntries(events.map((event) => [event.id, event]));
  return suite.cases.map((caseDef) => {
    const event = byId[caseDef.id];
    return event && (event.error ? event.error.message : event.status);
  });
}

module.exports = defineCases({
  type: 'group',
  layer: 'build',
  description: 'boot driver: ctx.extension.worker() rejects by name and ends with its case',
  timeout: 60000,
  tests: [
    {
      name: 'a worker gone for good rejects naming the extension',
      run: async (ctx) => {
        const dir = fixtureCopy(ctx);
        let extId = null;
        let error = null;

        const statuses = await driveSpec(dir, {
          type: 'group',
          layer: 'boot',
          description: 'gone',
          tests: [
            {
              name: 'uninstalls the extension',
              run: async (ctx) => {
                extId = ctx.extension.id;
                const session = await ctx.extension.worker();
                ctx.expect(await evaluateInWorker(session, extId, 'typeof chrome.management.uninstallSelf')).toBe('function');
                // The worker dies with the uninstall, so the evaluate may never answer.
                evaluateInWorker(session, extId, 'chrome.management.uninstallSelf()').catch(() => {});
                // The extension is gone once its own popup fails to load.
                await ctx.waitFor(() => ctx.page.goto(ctx.extension.popupUrl, { waitUntil: 'domcontentloaded' }).then(() => false, () => true));
              },
            },
            {
              name: 'asks for the worker',
              run: async (ctx) => {
                try { await ctx.extension.worker(); } catch (e) { error = e; }
              },
            },
          ],
        });

        ctx.expect(statuses).toEqual(['pass', 'pass']);
        ctx.expect(error && error.message).toBe(`service worker for ${extId} is not active`);
      },
    },
    {
      name: 'a session a case opened is detached once that case reports',
      run: async (ctx) => {
        let kept = null;
        const ids = [];
        let error = null;

        const statuses = await driveSpec(FIXTURE_DIST, {
          type: 'group',
          layer: 'boot',
          description: 'session lifetime',
          tests: [
            {
              name: 'opens a session',
              run: async (ctx) => {
                kept = await ctx.extension.worker();
                ids.push(await evaluateInWorker(kept, ctx.extension.id, 'chrome.runtime.id'));
              },
            },
            {
              name: 'uses the earlier case\'s session',
              run: async (ctx) => {
                // A fresh session answering shows the worker itself is still live.
                ids.push(await evaluateInWorker(await ctx.extension.worker(), ctx.extension.id, 'chrome.runtime.id'));
                try { await evaluateInWorker(kept, ctx.extension.id, 'chrome.runtime.id'); } catch (e) { error = e; }
              },
            },
          ],
        });

        ctx.expect(statuses).toEqual(['pass', 'pass']);
        ctx.expect(ids.length).toBe(2);
        ids.forEach((id) => ctx.expect(id).toMatch(/^[a-z]{32}$/));
        ctx.expect(error && error.message).toMatch(/Session closed/);
      },
    },
    {
      name: 'an attach that outlives its case detaches its own session and rejects',
      run: async (ctx) => {
        let extId = null;
        let lateAttach = null;
        let settled = null;

        const statuses = await driveSpec(FIXTURE_DIST, {
          type: 'group',
          layer: 'boot',
          description: 'late attach',
          tests: [
            {
              name: 'asks for a stopped worker and reports before it attaches',
              run: async (ctx) => {
                extId = ctx.extension.id;
                await stopWorker(ctx, ctx.page, extId);
                // The case reports before this attach can answer, so it outlives its case.
                lateAttach = ctx.extension.worker()
                  .then((session) => evaluateInWorker(session, extId, 'chrome.runtime.id'), (e) => e.message);
              },
            },
            {
              name: 'restarts the worker',
              run: async (ctx) => {
                await wakeWorker(ctx.page, ctx.extension.popupUrl, { type: 'fixture:hello' });
                settled = await lateAttach;
              },
            },
          ],
        });

        ctx.expect(statuses).toEqual(['pass', 'pass']);
        ctx.expect(settled).toBe(`the worker for ${extId} attached after its case reported, so it was detached`);
      },
    },
  ],
});
