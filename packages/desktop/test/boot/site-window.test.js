// A window of the booted app that shows the brand's website holds a session of its own, so it
// follows the app's: a sign-in sends it through the website's /signin with the token, a sign-out
// through the one that signs out, and either comes back to the window's page. The website is a
// local server, so what is read is the address each real window ends on. Two ends are stood in:
// the browser on the developer's screen (`shell.openExternal`), and Google's answers to main.

const assert = require('node:assert/strict');
const { describe, inApp } = require('@omega.js/desktop/test');

// An address in its parts, as the website reads it.
const read = (address) => {
  const { origin, pathname, searchParams } = new URL(address);
  return { page: `${origin}${pathname}`, query: Object.fromEntries(searchParams) };
};

describe('a window that shows the website', () => {
  inApp('boot', ({ test, before, after, waitFor, omega, frameworkDistRoot, require }) => {
    const opened = [];   // every address main handed the system browser
    const servers = [];
    let trips = null;
    let website = null;
    let elsewhere = null;

    // One of devkit's test helpers, by its name
    const devkit = (name) => require(require('path').join(frameworkDistRoot, 'vendor', 'devkit', 'test', `${name}.js`));

    // A site with a page at every path
    const serve = async () => {
      const server = require('http').createServer((request, response) => {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end('<!doctype html><title>a page</title>');
      });
      servers.push(server);
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      return `http://127.0.0.1:${server.address().port}`;
    };

    before(async () => {
      trips = devkit('sign-in-trips');
      website = await serve();
      elsewhere = await serve();
      omega.config.dev = { origin: website };
      require('electron').shell.openExternal = async (address) => { opened.push(address); };
    });
    after(() => Promise.all(servers.map((server) => new Promise((resolve) => {
      server.closeAllConnections();
      server.close(resolve);
    }))));

    /**
     * Run `fn` with the app signed in as A. `open(address)` answers a window of the case's own on that
     * page, `signInAsB()` signs the app in as B by a sign-in of its own, and `leaves(win, page)` waits
     * until that window has gone on from its page and answers where it went.
     */
    async function signedInAsA(fn) {
      const { BrowserWindow } = require('electron');
      const { auth } = omega;
      const { _firebaseAuth, _firebaseModule } = auth;
      const person = (uid) => ({ uid, email: `${uid}@brand.test`, displayName: null, photoURL: null, emailVerified: true, providerData: [] });
      const wins = [];
      auth._firebaseAuth = devkit('staged-session').stagedSession(person('uid-a'));
      auth._firebaseModule = {
        async signInWithCustomToken(session) {
          session.currentUser = person('uid-b');
          return { user: session.currentUser };
        },
        async signOut(session) { session.currentUser = null; },
      };

      try {
        return await fn({
          async open(address) {
            const win = new BrowserWindow({ show: false });
            wins.push(win);
            await win.loadURL(address);
            return win;
          },
          async signInAsB() {
            await auth.signIn();
            await auth.finishSignIn(trips.answerOf(opened.at(-1), { token: 'token-of-b' }));
          },
          leaves: (win, page) => waitFor(() => !win.webContents.isLoading() && win.webContents.getURL() !== page && win.webContents.getURL()),
        });
      } finally {
        wins.forEach((win) => win.destroy());
        Object.assign(auth, { _firebaseAuth, _firebaseModule });
      }
    }

    test('it goes through /signin with the token of the app\'s new session, and its page as returnUrl', async () => {
      return signedInAsA(async ({ open, signInAsB, leaves }) => {
        const page = `${website}/pricing?plan=pro`;
        const win = await open(page);
        await signInAsB();
        return { website, page, went: await leaves(win, page) };
      });
    }, ({ website, page, went }) => assert.deepStrictEqual(read(went), {
      page: `${website}/signin`, query: { authCustomToken: 'token-of-b', returnUrl: page },
    }));

    test('it goes through /signin?authSignout=true once the app is signed out, with its page as returnUrl', async () => {
      return signedInAsA(async ({ open, leaves }) => {
        const page = `${website}/account`;
        const win = await open(page);
        await omega.auth.signOut();
        return { website, page, went: await leaves(win, page) };
      });
    }, ({ website, page, went }) => assert.deepStrictEqual(read(went), {
      page: `${website}/signin`, query: { authSignout: 'true', returnUrl: page },
    }));

    test('on the sign-in page already, it hands on the returnUrl that page has', async () => {
      return signedInAsA(async ({ open, signInAsB, leaves }) => {
        const target = `${website}/account?tab=billing`;
        const page = `${website}/signin?returnUrl=${encodeURIComponent(target)}`;
        const win = await open(page);
        await signInAsB();
        return { website, target, went: await leaves(win, page) };
      });
    }, ({ website, target, went }) => assert.deepStrictEqual(read(went), {
      page: `${website}/signin`, query: { authCustomToken: 'token-of-b', returnUrl: target },
    }));

    test('a window on another site and one on the app\'s own files stay where they are', async () => {
      return signedInAsA(async ({ open, signInAsB, leaves }) => {
        const page = `${website}/pricing`;
        const file = require('url').pathToFileURL(require('path').join(frameworkDistRoot, 'index.js')).href;
        const others = [await open(`${elsewhere}/pricing`), await open(file)];
        const before = others.map((win) => win.webContents.getURL());
        const win = await open(page);

        await signInAsB();
        await leaves(win, page);
        return { before, after: others.map((other) => (other.webContents.isLoading() ? 'on its way elsewhere' : other.webContents.getURL())) };
      });
    }, ({ before, after }) => assert.deepStrictEqual(after, before));
  });
});
