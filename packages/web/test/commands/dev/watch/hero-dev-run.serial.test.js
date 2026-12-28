/**
 * What an edit does to a running `omega dev`, over the files only the verb itself wires
 * up: a brand's hero animation (`src/_hero/<name>/`), its service worker, and the word an
 * open page gets of an asset build. The verb runs in a process of its own, each edit is
 * saved once, and it is read back over HTTP, as a browser's next page load gets it.
 */
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { describe, test, suiteTimeout } = require('@omega.js/web/test');

const { caseTimeoutMs, rebuildTimeoutMs, waitForRebuild } = require('../../../lib/timeouts.js');
const { startDevRun, openPage } = require('../../../lib/dev-run.js');

// Three cases at caseTimeoutMs(), so a case ends on its own verdict first
suiteTimeout(1_620_000);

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

// Each read on a connection of its own: the server drops an idle one, and a busy machine polls too slowly to keep it
const get = async (address, url) => (await fetch(new URL(address, url), { headers: { connection: 'close' } })).text();

/** What a wait's failure says of a run: all it printed. */
const printed = (dev) => ({ describe: () => `the run printed:\n${dev.output()}` });

describe('omega dev over a brand hero animation', () => {
  test('a script edit and then a markup edit reach the running server', { timeout: caseTimeoutMs() }, async (t) => {
    const { dir, url, dev } = await startDevRun(t, {
      'src/pages/index.md': PAGE,
      'src/_hero/toy-hero/index.html': markup('MARKUP-BEFORE'),
      'src/_hero/toy-hero/script.js': script('SCRIPT-BEFORE'),
    }, { timeout: caseTimeoutMs() });
    const save = (file, contents) => fs.writeFileSync(path.join(dir, 'src', '_hero', 'toy-hero', file), contents);

    const page = () => get('/', url);
    const booted = await page();
    assert.match(booted, /data-toy-hero="MARKUP-BEFORE"/);
    // Read once: a dev run's entry names are stable, and a page polled while it is rewritten can be cut short
    const tag = booted.match(/<script type="module" src="([^"]*\/main[^"]*\.js[^"]*)"/);
    assert.ok(tag, `the page names no main script; the run's output:\n${dev.output()}`);
    const mainScript = () => get(tag[1], url);
    assert.match(await mainScript(), /SCRIPT-BEFORE/);

    save('script.js', script('SCRIPT-AFTER'));
    await waitForRebuild({ read: mainScript, pattern: /SCRIPT-AFTER/, message: 'the main script carries the edited hero script', builds: printed(dev) });
    // The asset watch sees the markup too, but only Eleventy builds it into the page
    save('index.html', markup('MARKUP-AFTER'));
    await waitForRebuild({ read: page, pattern: /data-toy-hero="MARKUP-AFTER"/, message: 'the page carries the edited hero markup', builds: printed(dev) });
  });
});

describe('omega dev on a system that tells its watches nothing', () => {
  test('a service worker an editor replaces twice is built twice', { timeout: caseTimeoutMs() }, async (t) => {
    const worker = (marker) => `import '@omega.js/web/service-worker';\nself.toyWorker = '${marker}';\n`;
    const { dir, url, dev } = await startDevRun(t, { 'src/service-worker.js': worker('WORKER-BEFORE') }, { timeout: caseTimeoutMs(), silent: true });
    const served = () => get('/service-worker.js', url);
    assert.match(await served(), /WORKER-BEFORE/);

    for (const marker of ['WORKER-SECOND', 'WORKER-THIRD']) {
      // As many editors save: a new file written beside the old one, then put in its place
      const beside = path.join(dir, 'src', 'service-worker.js.new');
      fs.writeFileSync(beside, worker(marker));
      fs.renameSync(beside, path.join(dir, 'src', 'service-worker.js'));
      await waitForRebuild({ read: served, pattern: new RegExp(marker), message: `the site serves the worker of the save ${marker}`, builds: printed(dev) });
    }
  });

  test('an asset build tells an open page once: to swap its styles for a style alone, to reload for the rest, and by the render it causes when it moves the manifest', { timeout: caseTimeoutMs() }, async (t) => {
    // The page carries what the asset manifest preloads, so a moved list renders it again
    const notes = (marker) => `---\npermalink: /notes\n---\n<p>${marker}</p>{% for font in assetManifest.fontPreloads %}<i>{{ font }}</i>{% endfor %}\n`;
    const { dir, url, dev } = await startDevRun(t, {
      'src/pages/notes.html': notes('ONE'),
      'src/assets/css/main.scss': '.toy { color: red; }\n',
      'src/assets/js/main.js': 'export default () => { document.title = \'ONE\'; };\n',
    }, { timeout: caseTimeoutMs(), silent: true });
    const told = await openPage(t, url);
    const save = (file, contents) => fs.writeFileSync(path.join(dir, 'src', file), contents);
    const words = (count) => t.waitFor(() => assert.ok(told.length >= count, `${JSON.stringify(told)}; ${dev.output()}`), { timeout: rebuildTimeoutMs() });

    save('assets/css/main.scss', '.toy { color: blue; }\n');
    await words(1);
    save('assets/js/main.js', 'export default () => { document.title = \'TWO\'; };\n');
    await words(2);
    // A font of a style is preloaded, so this one moves the manifest: at the word the page has it already
    save('assets/css/main.scss', '@font-face { font-family: Toy; src: url("https://fonts.brand.test/toy.woff2") format("woff2"); }\n');
    await words(3);
    const carried = await get('/notes', url);
    assert.ok(carried.includes('<i>https://fonts.brand.test/toy.woff2</i>'), carried);
    // Its build is the last to tell the page, so a second word about an asset build would stand ahead of it
    save('pages/notes.html', notes('TWO'));
    await words(4);

    assert.match(await get('/notes', url), /<p>TWO<\/p>/);
    assert.deepStrictEqual(told, ['css', 'reload', 'reload', 'reload']);
  });
});
