/**
 * A brand's hero animation (`src/_hero/<name>/`) edited while the real `omega dev`
 * runs: the running server answers with the new script, then with the new markup.
 * The verb runs in a process of its own, so what it hands its own watchers is under
 * test, and each edit is read back over HTTP, as a browser's next page load gets it.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test } = require('@omega.js/web/test');

const { caseTimeoutMs, waitForRebuild } = require('../../../lib/timeouts.js');
const { startDevRun } = require('../../../lib/dev-run.js');

const markup = (marker) => `<canvas data-toy-hero="${marker}"></canvas>\n`;
const script = (marker) => `export default (el) => { el.dataset.toyHeroScript = '${marker}'; };\n`;

const PAGE = [
  '---', 'layout: frontend/core/base', 'permalink: /', '---',
  '{% section "marketing/hero" %}',
  'demo:',
  '  enabled: true',
  '  type: custom',
  '  name: toy-hero',
  '{% endsection %}',
  '',
].join('\n');

/** The asset rebuilds the run has printed, as the recorder `waitForRebuild` reads. */
function printedRebuilds(dev) {
  const count = () => dev.output().split('Assets rebuilt').length - 1;
  return {
    state: { get started() { return count(); } },
    describe: () => `the run printed ${count()} asset rebuild(s):\n${dev.output()}`,
  };
}

describe('omega dev over a brand hero animation', () => {
  test('a script edit and then a markup edit reach the running server', { timeout: caseTimeoutMs() }, async (t) => {
    const { dir, url, dev } = await startDevRun(t, {
      'src/pages/index.md': PAGE,
      'src/_hero/toy-hero/index.html': markup('MARKUP-BEFORE'),
      'src/_hero/toy-hero/script.js': script('SCRIPT-BEFORE'),
    }, { timeout: caseTimeoutMs() });
    const edit = (file, contents) => fs.writeFileSync(path.join(dir, 'src', '_hero', 'toy-hero', file), contents);
    const builds = printedRebuilds(dev);

    // Each read on a connection of its own: the server drops an idle one, and a busy machine polls too slowly to keep it
    const get = async (address) => (await fetch(new URL(address, url), { headers: { connection: 'close' } })).text();
    const page = () => get('/');
    const booted = await page();
    assert.match(booted, /data-toy-hero="MARKUP-BEFORE"/);
    // Read once: a dev run's entry names are stable, and a page polled while it is rewritten can be cut short
    const tag = booted.match(/<script type="module" src="([^"]*\/main[^"]*\.js[^"]*)"/);
    assert.ok(tag, `the page names no main script; the run's output:\n${dev.output()}`);
    const mainScript = () => get(tag[1]);
    assert.match(await mainScript(), /SCRIPT-BEFORE/);

    // The watch is seconds old and can miss the first save, so it is repeated until a rebuild is printed
    const editScript = () => edit('script.js', script('SCRIPT-AFTER'));
    editScript();
    await waitForRebuild({
      read: mainScript, pattern: /SCRIPT-AFTER/, message: 'the main script carries the edited hero script', builds, nudge: editScript,
    });

    edit('index.html', markup('MARKUP-AFTER'));
    await waitForRebuild({
      read: page, pattern: /data-toy-hero="MARKUP-AFTER"/, message: 'the page carries the edited hero markup', builds,
    });
  });
});
