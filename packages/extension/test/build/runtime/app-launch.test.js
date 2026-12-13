// Which extension contexts count as a LAUNCH: the toolbar popup, the injected page
// and the side panel fire `app_launch`; the OPTIONS page does not (opening settings
// is maintenance, not a session with the product). The four page contexts are ONE
// class (page-context.js), which calls trackAppLaunch(this) once; lib/analytics.js
// decides by the context name. The helper imports nothing, so it runs for real here.

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const assert = require('node:assert/strict');
const { describe, test, steps } = require('@omega.js/extension/test');

const SRC = path.join(__dirname, '..', '..', '..', 'dist');
const ANALYTICS = pathToFileURL(path.join(SRC, 'lib', 'analytics.js')).href;

/** A page context's launch surface: its name, and the events its analytics sent. */
function makeContext(context) {
  const events = [];
  return { events, omega: { context, analytics: { event: (name) => events.push(name) } } };
}

/** The page class's source, with comments blanked: only what RUNS counts. */
function pageContextSource() {
  return fs.readFileSync(path.join(SRC, 'page-context.js'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, (match, before) => before + ' '.repeat(match.length - before.length));
}

describe('app_launch: the contexts that count as a launch', () => {
  const step = steps();

  test('the popup, the page and the side panel each fire app_launch once', step(async () => {
    const { trackAppLaunch } = await import(ANALYTICS);

    for (const name of ['popup', 'page', 'sidepanel']) {
      const { events, omega } = makeContext(name);
      trackAppLaunch(omega);
      assert.deepStrictEqual(events, ['app_launch']);
    }
  }));

  test('the options page fires nothing: settings is not a launch', step(async () => {
    const { trackAppLaunch, LAUNCH_CONTEXTS } = await import(ANALYTICS);
    const { events, omega } = makeContext('options');

    trackAppLaunch(omega);

    assert.deepStrictEqual(events, []);
    assert.strictEqual(LAUNCH_CONTEXTS.includes('options'), false);
  }));

  test('a failing analytics never throws at a boot', step(async () => {
    const { trackAppLaunch } = await import(ANALYTICS);
    const omega = { context: 'popup', analytics: { event: () => { throw new Error('transport down'); } } };

    assert.doesNotThrow(() => trackAppLaunch(omega));
  }));

  test('the page class fires it exactly once, after the client boots', step(() => {
    const source = pageContextSource();

    assert.strictEqual((source.match(/trackAppLaunch\(this\)/g) || []).length, 1);
    assert.strictEqual(source.includes("from './lib/analytics.js'"), true);
    assert.strictEqual(/await super\.initialize\([^)]*\);[\s\S]*trackAppLaunch\(this\);/.test(source), true);
  }));
});
