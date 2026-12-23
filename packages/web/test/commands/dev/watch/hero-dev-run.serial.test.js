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

const { caseTimeoutMs, saveUntilHeard, waitForQuiet, waitForRebuild } = require('../../../lib/timeouts.js');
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

/** How many builds the run has printed as this line, and what a timeout says of them. */
function printedBuilds(dev, line) {
  const count = () => dev.output().match(new RegExp(line, 'g'))?.length ?? 0;
  return {
    count,
    describe: () => `the run printed ${count()} line(s) of ${line}:\n${dev.output()}`,
  };
}

describe('omega dev over a brand hero animation', () => {
  test('a script edit and then a markup edit reach the running server', { timeout: caseTimeoutMs() }, async (t) => {
    const { dir, url, dev } = await startDevRun(t, {
      'src/pages/index.md': PAGE,
      'src/_hero/toy-hero/index.html': markup('MARKUP-BEFORE'),
      'src/_hero/toy-hero/script.js': script('SCRIPT-BEFORE'),
    }, { timeout: caseTimeoutMs() });
    // Save until the run prints a build of the file, then wait until the served answer carries it
    const edit = async ({ file, contents, line, read, pattern, message }) => {
      const builds = printedBuilds(dev, line);
      // A build an earlier write still causes would count as this save heard. The run names an asset
      // build only once it has ended, so all it prints must stand still, not that one line
      await waitForQuiet({ events: () => dev.output().length, describe: builds.describe });
      const before = builds.count();
      await saveUntilHeard({
        save: () => fs.writeFileSync(path.join(dir, 'src', '_hero', 'toy-hero', file), contents),
        heard: () => builds.count() > before,
        message,
      });
      await waitForRebuild({ read, pattern, message, builds });
    };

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

    await edit({
      file: 'script.js', contents: script('SCRIPT-AFTER'), line: 'Assets rebuilt', read: mainScript, pattern: /SCRIPT-AFTER/, message: 'the main script carries the edited hero script',
    });
    // The asset watch hears the markup too, but only Eleventy builds it into the page
    await edit({
      file: 'index.html', contents: markup('MARKUP-AFTER'), line: 'File changed: .*toy-hero/index\\.html', read: page, pattern: /data-toy-hero="MARKUP-AFTER"/, message: 'the page carries the edited hero markup',
    });
  });
});
