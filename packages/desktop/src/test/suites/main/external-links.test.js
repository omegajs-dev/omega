// Main-process tests for the outside-link guard on every window the framework
// makes: an http(s) or mailto: address goes to the system, never into the app, and
// nothing else gets out. Pages are driven from main through executeJavaScript;
// only shell.openExternal is swapped, for a recorder, so nothing leaves the machine.

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const defineCases = require('@omega.js/devkit/test/define-cases');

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

// Run `fn` with a named window on its own staged view, every shell.openExternal
// call recorded, and every window and view the case made removed after it.
async function withNamedWindow(ctx, label, fn) {
  const electron = require('electron');
  const name = `external-links-${process.pid}-${label}`;
  const dir = stageView(name);
  const opened = [];
  const original = electron.shell.openExternal;
  const before = new Set(electron.BrowserWindow.getAllWindows());
  electron.shell.openExternal = async (url) => { opened.push(url); };
  try {
    const win = await ctx.omega.windows.create(name);
    await ctx.waitFor(() => !win.webContents.isLoading() && win.webContents.getURL().endsWith('/index.html'));
    const extraWindows = () => electron.BrowserWindow.getAllWindows().filter((each) => !before.has(each) && each !== win);
    return await fn({ win, dir, opened, extraWindows });
  } finally {
    electron.shell.openExternal = original;
    for (const each of electron.BrowserWindow.getAllWindows()) {
      if (!before.has(each) && !each.isDestroyed()) each.destroy();
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Arm a watch for the window's next finished load; the function it returns
// waits for that load under the shared deadline.
function nextLoad(ctx, win) {
  let loaded = false;
  win.webContents.once('did-finish-load', () => { loaded = true; });
  return () => ctx.waitFor(() => loaded);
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
function navigationJudged(ctx, win, url) {
  let judged = false;
  const onNavigate = (event) => { if (event.url === url) judged = true; };
  win.webContents.on('will-navigate', onNavigate);
  return () => ctx.waitFor(() => judged && !win.webContents.isLoading())
    .finally(() => win.webContents.off('will-navigate', onNavigate));
}

module.exports = defineCases({
  type: 'group',
  layer: 'main',
  description: 'outside links in a named window open in the system browser (main)',
  cleanup: () => {
    // The staged folders go only when no other run still holds a view there.
    for (const dir of [viewsDir(), path.dirname(viewsDir())]) {
      if (fs.existsSync(dir) && fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
    }
  },
  tests: [
    {
      name: 'window.open of an https address opens no window and asks the system browser once',
      run: (ctx) => withNamedWindow(ctx, 'open', async ({ win, opened, extraWindows }) => {
        const url = `${OUTSIDE}/open`;
        const handle = await win.webContents.executeJavaScript(`window.open(${JSON.stringify(url)}) === null`, true);

        await ctx.waitFor(() => opened.length > 0);
        ctx.expect(handle, 'window.open was denied in the page').toBe(true);
        ctx.expect(opened).toEqual([url]);
        ctx.expect(extraWindows()).toEqual([]);
      }),
    },
    {
      name: 'a target="_blank" link to an https address opens no window and asks the system browser once',
      run: (ctx) => withNamedWindow(ctx, 'blank', async ({ win, opened, extraWindows }) => {
        const url = `${OUTSIDE}/blank`;
        await clickLink(win, url, '_blank');

        await ctx.waitFor(() => opened.length > 0);
        ctx.expect(opened).toEqual([url]);
        ctx.expect(extraWindows()).toEqual([]);
      }),
    },
    {
      name: 'a plain link to an https address leaves the window on its own view and asks the system browser once',
      run: (ctx) => withNamedWindow(ctx, 'plain', async ({ win, dir, opened }) => {
        const url = `${OUTSIDE}/plain`;
        await clickLink(win, url);

        await ctx.waitFor(() => opened.length > 0);
        ctx.expect(opened).toEqual([url]);
        ctx.expect(win.webContents.getURL()).toBe(pathToFileURL(path.join(dir, 'index.html')).href);
        ctx.expect(await win.webContents.executeJavaScript('document.title')).toBe('own');
      }),
    },
    {
      name: 'window.open of a javascript:, file: or custom-scheme address opens nothing and asks nothing',
      run: (ctx) => withNamedWindow(ctx, 'schemes', async ({ win, dir, opened, extraWindows }) => {
        const refused = ['javascript:void 0', pathToFileURL(path.join(dir, 'next.html')).href, 'omega-unregistered-scheme://open'];
        const handles = await win.webContents.executeJavaScript(`${JSON.stringify(refused)}.map((url) => window.open(url) === null)`, true);

        // An https open after the three is the marker: once it is recorded,
        // the guard has already judged every address before it.
        const marker = `${OUTSIDE}/marker`;
        await win.webContents.executeJavaScript(`window.open(${JSON.stringify(marker)}); true`, true);
        await ctx.waitFor(() => opened.length > 0);

        ctx.expect(handles).toEqual([true, true, true]);
        ctx.expect(opened).toEqual([marker]);
        ctx.expect(extraWindows()).toEqual([]);
      }),
    },
    {
      name: 'window.open of a mailto: address opens no window and asks the system once',
      run: (ctx) => withNamedWindow(ctx, 'mailto-open', async ({ win, opened, extraWindows }) => {
        const handle = await win.webContents.executeJavaScript(`window.open(${JSON.stringify(MAILTO)}) === null`, true);

        await ctx.waitFor(() => opened.length > 0);
        ctx.expect(handle, 'window.open was denied in the page').toBe(true);
        ctx.expect(opened).toEqual([MAILTO]);
        ctx.expect(extraWindows()).toEqual([]);
      }),
    },
    {
      name: 'a plain mailto: link leaves the window on its own view and asks the system once',
      run: (ctx) => withNamedWindow(ctx, 'mailto-plain', async ({ win, dir, opened }) => {
        await clickLink(win, MAILTO);

        await ctx.waitFor(() => opened.length > 0);
        ctx.expect(opened).toEqual([MAILTO]);
        ctx.expect(win.webContents.getURL()).toBe(pathToFileURL(path.join(dir, 'index.html')).href);
        ctx.expect(await win.webContents.executeJavaScript('document.title')).toBe('own');
      }),
    },
    {
      // A folder beside the app's own whose name starts the same is the sharpest
      // miss: a prefix check on the path would let it through.
      name: 'a plain link to a file: address outside the app\'s own files leaves the window on its own view and asks nothing',
      run: (ctx) => withNamedWindow(ctx, 'outside-file', async ({ win, dir, opened }) => {
        const sibling = path.join(require('electron').app.getAppPath(), 'dist2');
        const page = path.join(sibling, `page-${process.pid}.html`);
        fs.mkdirSync(sibling, { recursive: true });
        fs.writeFileSync(page, '<!doctype html><title>away</title>');
        try {
          const url = pathToFileURL(page).href;
          const judged = navigationJudged(ctx, win, url);
          await clickLink(win, url);
          await judged();

          ctx.expect(win.webContents.getURL()).toBe(pathToFileURL(path.join(dir, 'index.html')).href);
          ctx.expect(await win.webContents.executeJavaScript('document.title')).toBe('own');
          ctx.expect(opened).toEqual([]);
        } finally {
          fs.rmSync(page, { force: true });
          if (fs.readdirSync(sibling).length === 0) fs.rmdirSync(sibling);
        }
      }),
    },
    {
      name: 'a reload, and a move to another of the app\'s own files, go through',
      run: (ctx) => withNamedWindow(ctx, 'own', async ({ win, dir, opened }) => {
        await win.webContents.executeJavaScript('window.beforeReload = true');
        const reloaded = nextLoad(ctx, win);
        await win.webContents.executeJavaScript('setTimeout(() => location.reload()); true');
        await reloaded();
        ctx.expect(await win.webContents.executeJavaScript('window.beforeReload === undefined && document.title')).toBe('own');

        const moved = nextLoad(ctx, win);
        await win.webContents.executeJavaScript('setTimeout(() => document.getElementById(\'next\').click()); true', true);
        await moved();
        ctx.expect(win.webContents.getURL()).toBe(pathToFileURL(path.join(dir, 'next.html')).href);
        ctx.expect(await win.webContents.executeJavaScript('document.title')).toBe('next');
        ctx.expect(opened).toEqual([]);
      }),
    },
    {
      // A named window denies every window.open; a raw one keeps Electron's own
      // default, so the same about:blank open makes a window there.
      name: 'a raw BrowserWindow a consumer made gets no guard: its window.open makes a window',
      run: (ctx) => withNamedWindow(ctx, 'raw', async ({ opened, extraWindows }) => {
        const { BrowserWindow } = require('electron');
        const raw = new BrowserWindow({ show: false });
        await raw.loadURL('about:blank');

        const handle = await raw.webContents.executeJavaScript('window.open(\'about:blank\') !== null', true);

        ctx.expect(handle, 'window.open answered a window').toBe(true);
        await ctx.waitFor(() => extraWindows().length === 2);
        ctx.expect(opened).toEqual([]);
      }),
    },
  ],
});
