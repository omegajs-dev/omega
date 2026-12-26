// Main-process tests for the outside-link guard on every window the framework
// makes: an http(s) or mailto: address goes to the system, never into the app, and
// nothing else gets out. A window that shows the brand's own website moves within it.
// Pages are driven from main through executeJavaScript;
// only shell.openExternal is swapped, for a recorder, so nothing leaves the machine.

const fs = require('fs');
const http = require('http');
const path = require('path');
const { pathToFileURL } = require('url');
const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

const OUTSIDE = 'https://example.invalid';
const MAILTO = 'mailto:someone@example.invalid';

// A named window loads its view from `<app>/dist/views/<name>/`, which the
// harness app has none of: each case stages its own there, two pages deep.
function viewsDir() {
  return path.join(require('electron').app.getAppPath(), 'dist', 'views');
}

function stageView(name) {
  const dir = path.join(viewsDir(), name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>own</title><a id="next" href="next.html">next</a>');
  fs.writeFileSync(path.join(dir, 'next.html'), '<!doctype html><title>next</title>');
  return dir;
}

// The staged folders go only when no other run still holds a view there.
function removeViewsDir() {
  for (const dir of [viewsDir(), path.dirname(viewsDir())]) {
    if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  }
}

// Run `fn` with a named window on its own staged view, every shell.openExternal
// call recorded, and every window and view the case made removed after it. Every case
// names a recorder of its own, so none is put back.
async function withNamedWindow({ omega, waitFor }, label, fn) {
  const electron = require('electron');
  const name = `external-links-${process.pid}-${label}`;
  const dir = stageView(name);
  const opened = [];
  const before = new Set(electron.BrowserWindow.getAllWindows());
  electron.shell.openExternal = async (url) => { opened.push(url); };
  try {
    const win = await omega.windows.create(name);
    await waitFor(() => !win.webContents.isLoading() && win.webContents.getURL().endsWith('/index.html'));
    const extraWindows = () => electron.BrowserWindow.getAllWindows().filter((each) => !before.has(each) && each !== win);
    return await fn({ win, dir, opened, extraWindows });
  } finally {
    for (const each of electron.BrowserWindow.getAllWindows()) {
      if (!before.has(each) && !each.isDestroyed()) each.destroy();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Run `fn` as withNamedWindow does, with the brand's website on a local server beside it: a page
// at every path of `host`, one with `?to=` redirecting there, and the site itself at `site`,
// which stands under the path `under`. Every case of that app names a site of its own to it.
async function withWebsite(handed, label, fn, { under = '' } = {}) {
  const server = http.createServer((request, response) => {
    const to = new URL(request.url, 'http://127.0.0.1').searchParams.get('to');
    if (to) return response.writeHead(302, { location: to }).end();
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<!doctype html><title>site</title>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const host = `http://127.0.0.1:${server.address().port}`;
  const site = `${host}${under}`;
  handed.omega.config.dev = { origin: site };
  try {
    return await withNamedWindow(handed, label, (named) => fn({ ...named, host, site }));
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

// Every move that goes out to the system browser, by the page the window is on and the link's address.
// The path beside the site's own starts the same: a check of the text alone would let it through.
const WAYS_OUT = {
  'the app\'s own files to the website': { to: ({ site }) => `${site}/pricing` },
  'the website to another site': { from: ({ site }) => `${site}/pricing`, to: () => `${OUTSIDE}/pricing` },
  'the website to another path of its host, where it stands under one': {
    under: '/repo', from: ({ site }) => `${site}/pricing`, to: ({ host }) => `${host}/repo-two/pricing`,
  },
};

// Arm a watch for the window's next finished load; the function it returns
// waits for that load under the shared timeout.
function nextLoad(waitFor, win) {
  let loaded = false;
  win.webContents.once('did-finish-load', () => { loaded = true; });
  return () => waitFor(() => loaded);
}

// Click a link to `url` in the window's page, in a new tab when `target` is given.
function clickLink(win, url, target) {
  return win.webContents.executeJavaScript(`
    const link = document.createElement('a');
    link.href = ${JSON.stringify(url)};
    ${target ? `link.target = ${JSON.stringify(target)};` : ''}
    document.body.append(link);
    link.click();
    true;
  `, true);
}

// Arm a watch for a navigation to `url`. This listener comes after the guard's, so
// once it fires the guard has judged; the function it returns waits for that, then
// for the window to finish whatever load followed.
function navigationJudged(waitFor, win, url) {
  let judged = false;
  const onNavigate = (event) => { if (event.url === url) judged = true; };
  win.webContents.on('will-navigate', onNavigate);
  return () => waitFor(() => judged && !win.webContents.isLoading())
    .finally(() => win.webContents.off('will-navigate', onNavigate));
}

// The window's page as a case reads it back: its address, the page it should be, and its title.
async function pageFacts(win, dir, page = 'index.html') {
  return {
    url: win.webContents.getURL(),
    ownUrl: pathToFileURL(path.join(dir, page)).href,
    title: await win.webContents.executeJavaScript('document.title'),
  };
}

describe('outside links in a named window open in the system browser (main)', () => {
  inApp('main', ({ test, after, waitFor, omega }) => {
    const handed = { omega, waitFor };
    after(removeViewsDir);

    test('window.open of an https address opens no window and asks the system browser once', () => withNamedWindow(handed, 'open', async ({ win, opened, extraWindows }) => {
      const url = `${OUTSIDE}/open`;
      const handle = await win.webContents.executeJavaScript(`window.open(${JSON.stringify(url)}) === null`, true);

      await waitFor(() => opened.length > 0);
      return { handle, url, opened, extra: extraWindows().length };
    }), ({ handle, url, opened, extra }) => {
      assert.strictEqual(handle, true, 'window.open was denied in the page');
      assert.deepStrictEqual(opened, [url]);
      assert.strictEqual(extra, 0);
    });

    test('a target="_blank" link to an https address opens no window and asks the system browser once', () => withNamedWindow(handed, 'blank', async ({ win, opened, extraWindows }) => {
      const url = `${OUTSIDE}/blank`;
      await clickLink(win, url, '_blank');

      await waitFor(() => opened.length > 0);
      return { url, opened, extra: extraWindows().length };
    }), ({ url, opened, extra }) => {
      assert.deepStrictEqual(opened, [url]);
      assert.strictEqual(extra, 0);
    });

    test('a plain link to an https address leaves the window on its own view and asks the system browser once', () => withNamedWindow(handed, 'plain', async ({ win, dir, opened }) => {
      const url = `${OUTSIDE}/plain`;
      await clickLink(win, url);

      await waitFor(() => opened.length > 0);
      return { url, opened, page: await pageFacts(win, dir) };
    }), ({ url, opened, page }) => {
      assert.deepStrictEqual(opened, [url]);
      assert.strictEqual(page.url, page.ownUrl);
      assert.strictEqual(page.title, 'own');
    });

    test('window.open of a javascript:, file: or custom-scheme address opens nothing and asks nothing', () => withNamedWindow(handed, 'schemes', async ({ win, dir, opened, extraWindows }) => {
      const refused = ['javascript:void 0', pathToFileURL(path.join(dir, 'next.html')).href, 'omega-unregistered-scheme://open'];
      const handles = await win.webContents.executeJavaScript(`${JSON.stringify(refused)}.map((url) => window.open(url) === null)`, true);

      // An https open after the three is the marker: once it is recorded,
      // the guard has already judged every address before it.
      const marker = `${OUTSIDE}/marker`;
      await win.webContents.executeJavaScript(`window.open(${JSON.stringify(marker)}); true`, true);
      await waitFor(() => opened.length > 0);

      return { handles, marker, opened, extra: extraWindows().length };
    }), ({ handles, marker, opened, extra }) => {
      assert.deepStrictEqual(handles, [true, true, true]);
      assert.deepStrictEqual(opened, [marker]);
      assert.strictEqual(extra, 0);
    });

    test('window.open of a mailto: address opens no window and asks the system once', () => withNamedWindow(handed, 'mailto-open', async ({ win, opened, extraWindows }) => {
      const handle = await win.webContents.executeJavaScript(`window.open(${JSON.stringify(MAILTO)}) === null`, true);

      await waitFor(() => opened.length > 0);
      return { handle, opened, extra: extraWindows().length };
    }), ({ handle, opened, extra }) => {
      assert.strictEqual(handle, true, 'window.open was denied in the page');
      assert.deepStrictEqual(opened, [MAILTO]);
      assert.strictEqual(extra, 0);
    });

    test('a plain mailto: link leaves the window on its own view and asks the system once', () => withNamedWindow(handed, 'mailto-plain', async ({ win, dir, opened }) => {
      await clickLink(win, MAILTO);

      await waitFor(() => opened.length > 0);
      return { opened, page: await pageFacts(win, dir) };
    }), ({ opened, page }) => {
      assert.deepStrictEqual(opened, [MAILTO]);
      assert.strictEqual(page.url, page.ownUrl);
      assert.strictEqual(page.title, 'own');
    });

    // A folder beside the app's own whose name starts the same is the sharpest
    // miss: a prefix check on the path would let it through.
    test('a plain link to a file: address outside the app\'s own files leaves the window on its own view and asks nothing', () => withNamedWindow(handed, 'outside-file', async ({ win, dir, opened }) => {
      const sibling = path.join(require('electron').app.getAppPath(), 'dist2');
      const page = path.join(sibling, `page-${process.pid}.html`);
      fs.mkdirSync(sibling, { recursive: true });
      fs.writeFileSync(page, '<!doctype html><title>away</title>');
      try {
        const url = pathToFileURL(page).href;
        const judged = navigationJudged(waitFor, win, url);
        await clickLink(win, url);
        await judged();

        return { page: await pageFacts(win, dir), opened };
      } finally {
        fs.rmSync(page, { force: true });
        if (fs.readdirSync(sibling).length === 0) fs.rmdirSync(sibling);
      }
    }), ({ page, opened }) => {
      assert.strictEqual(page.url, page.ownUrl);
      assert.strictEqual(page.title, 'own');
      assert.deepStrictEqual(opened, []);
    });

    test('a plain link to the folder holding the app\'s own files leaves the window on its own view', () => withNamedWindow(handed, 'own-folder', async ({ win, dir, opened }) => {
      const url = `${pathToFileURL(path.dirname(viewsDir())).href}/`;
      const judged = navigationJudged(waitFor, win, url);
      await clickLink(win, url);
      await judged();

      return { page: await pageFacts(win, dir), opened };
    }), ({ page, opened }) => {
      assert.strictEqual(page.url, page.ownUrl);
      assert.strictEqual(page.title, 'own');
      assert.deepStrictEqual(opened, []);
    });

    test('a reload, and a move to another of the app\'s own files, go through', () => withNamedWindow(handed, 'own', async ({ win, dir, opened }) => {
      await win.webContents.executeJavaScript('window.beforeReload = true');
      const reloaded = nextLoad(waitFor, win);
      await win.webContents.executeJavaScript('setTimeout(() => location.reload()); true');
      await reloaded();
      const reloadedTitle = await win.webContents.executeJavaScript('window.beforeReload === undefined && document.title');

      const moved = nextLoad(waitFor, win);
      await win.webContents.executeJavaScript('setTimeout(() => document.getElementById(\'next\').click()); true', true);
      await moved();
      return { reloadedTitle, page: await pageFacts(win, dir, 'next.html'), opened };
    }), ({ reloadedTitle, page, opened }) => {
      assert.strictEqual(reloadedTitle, 'own');
      assert.strictEqual(page.url, page.ownUrl);
      assert.strictEqual(page.title, 'next');
      assert.deepStrictEqual(opened, []);
    });

    // A named window denies every window.open; a raw one keeps Electron's own
    // default, so the same about:blank open makes a window there.
    test('a raw BrowserWindow a consumer made gets no guard: its window.open makes a window', () => withNamedWindow(handed, 'raw', async ({ opened, extraWindows }) => {
      const { BrowserWindow } = require('electron');
      const raw = new BrowserWindow({ show: false });
      await raw.loadURL('about:blank');

      const handle = await raw.webContents.executeJavaScript('window.open(\'about:blank\') !== null', true);

      await waitFor(() => extraWindows().length === 2);
      return { handle, opened };
    }), ({ handle, opened }) => {
      assert.strictEqual(handle, true, 'window.open answered a window');
      assert.deepStrictEqual(opened, []);
    });
  });

  // An app of its own: these say where the brand's website stands, which the app reads off its one config.
  inApp('main', ({ test, after, waitFor, omega }) => {
    const handed = { omega, waitFor };
    after(removeViewsDir);

    // The way back from the website's /signin, where a window is sent when the app's session changes.
    test('a window that shows the brand\'s website moves within that website, and asks the system browser nothing', () => withWebsite(handed, 'site', async ({ win, site, opened }) => {
      const url = `${site}/account?tab=billing`;
      await win.loadURL(`${site}/signin?authSignout=true`);

      const moved = nextLoad(waitFor, win);
      await clickLink(win, url);
      await moved();
      return { url, shown: win.webContents.getURL(), opened };
    }), ({ url, shown, opened }) => {
      assert.strictEqual(shown, url);
      assert.deepStrictEqual(opened, []);
    });

    for (const [at, [move, { under, from, to }]] of Object.entries(WAYS_OUT).entries()) {
      test(`a plain link from ${move} leaves the window where it is and asks the system browser once`, () => withWebsite(handed, `way-out-${at}`, async ({ win, opened, ...site }) => {
        if (from) await win.loadURL(from(site));
        const [before, url] = [win.webContents.getURL(), to(site)];
        await clickLink(win, url);

        await waitFor(() => opened.length > 0);
        return { before, after: win.webContents.getURL(), url, opened };
      }, { under }), ({ before, after: shown, url, opened }) => {
        assert.deepStrictEqual(opened, [url]);
        assert.strictEqual(shown, before);
      });
    }

    // An address of the server that redirects to `url`.
    const redirect = (page, url) => `${page}?to=${encodeURIComponent(url)}`;

    test('a page of the website that redirects to another site leaves the window where it is, and that site opens in the system browser once', () => withWebsite(handed, 'redirect-out', async ({ win, site, opened }) => {
      const url = `${OUTSIDE}/after-a-redirect`;
      await win.loadURL(`${site}/pricing`);
      await clickLink(win, redirect(`${site}/go`, url));

      await waitFor(() => opened.length > 0);
      return { shown: win.webContents.getURL(), stays: `${site}/pricing`, url, opened };
    }), ({ shown, stays, url, opened }) => {
      assert.deepStrictEqual(opened, [url]);
      assert.strictEqual(shown, stays);
    });

    test('a page of the website that redirects within it, by two steps, is followed in the window', () => withWebsite(handed, 'redirect-in', async ({ win, site, opened }) => {
      const url = `${site}/account`;
      await win.loadURL(`${site}/pricing`);

      const moved = nextLoad(waitFor, win);
      await clickLink(win, redirect(`${site}/first`, redirect(`${site}/second`, url)));
      await moved();
      return { url, shown: win.webContents.getURL(), opened };
    }, { under: '/repo' }), ({ url, shown, opened }) => {
      assert.strictEqual(shown, url);
      assert.deepStrictEqual(opened, []);
    });

    // What a brand's main.js loads itself is its own order, wherever that site sends it.
    test('another site that main loads in the window may redirect as it likes', () => withWebsite(handed, 'redirect-elsewhere', async ({ win, host, opened }) => {
      const url = `${host}/their-page`;
      await win.loadURL(redirect(`${host}/their-link`, url));
      return { url, shown: win.webContents.getURL(), opened };
    }, { under: '/repo' }), ({ url, shown, opened }) => {
      assert.strictEqual(shown, url);
      assert.deepStrictEqual(opened, []);
    });
  });
});
