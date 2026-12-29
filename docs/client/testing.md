# Testing

- @omega.js/client's suites run on the kit's runner (`workkit test`), one process per file.
- **A case that touches the browser runs the real client in a real Chrome page of its own**, and checks in Node. No suite builds a `window`, a `document` or an element.
- How a page case is written is [testing.md § A page case](../shared/testing.md#a-page-case), and what a suite may replace is [§ Allowed stand-ins](../shared/testing.md#allowed-stand-ins). The suite shape and the pipeline the package sits in are in the same file.

## Running tests

```bash
npm test                              # every suite under test/, dist/ built first when it is behind
npm test -- test/runtime/*            # one folder
npm test -- test/runtime/storage.test.js   # one file
npm test -- --filter=<text>           # only the cases whose name holds the text
node test/runtime/storage.test.js     # one file, run on its own
```

- `npm test` builds `dist/` first when that is behind its source, since some suites read it ([how](../shared/local-dev.md#building-what-is-behind-with-no-verb)). Then the kit's runner goes over `test/`.
- The run prints to the terminal and writes no log file. A file run on its own with `node` runs its cases right there.
- Where Chrome is not installed, the page cases skip with that reason, and so does every later case of the same file. So a file's plain Node cases sit above its page cases.
- The suites on the Firebase emulators declare the firebase CLI and a JVM with the kit's `needs`, so where one is missing the file fails, naming it (a cloud session skips instead).

## The layout

| File | What it is |
|---|---|
| `test/**/*.test.js` | The suites, in folders named for what they test ([the rule](../shared/testing.md#mirrored-suite-shape)), checking through `node:assert/strict` |
| `test/lib/door.js` | The door every page suite requires at its top, and no other: devkit's own words, plus `casePage`, `clientPage`, `PAGE_CONFIG` and `SRC` (the package's `src/`) |
| `test/lib/page-omega.js` | The one `Omega` a page holds, not yet initialized. A `call` is handed it as `omega` |
| `test/lib/emulator.js` | `startFirebase(name)`: devkit's `startFirebase` on the suite's own `demo-omega-client-<name>` project and the client's rules, plus its page binding: `config`, the quiet `PAGE_CONFIG` under devkit's emulator `config`, and `page()` |
| `test/lib/push-page.js` | `pushPage(options)`: a page that can push, its worker registered and the browser's question answered by devkit's stand-in. `openPushPage` does not wait for the worker, `clickBrowser` opens it as Firefox and Safari have it, and `pushService` stands in for Google's push service |
| `test/lib/page/*.js` | Page modules: what a suite's cases share inside the page, loaded by name |

- A suite with nothing in it for a browser takes `@omega.js/devkit/test` and stays on Node: the pure modules, the source pins, and `runtime/request`, which asks a real server on a loopback port.

## A page with the client in it

```js
const assert = require('node:assert/strict');
const { describe, test, clientPage, PAGE_CONFIG } = require('../lib/door.js');

describe('storage', () => {
  test('a value comes back from the path it was set at', async () => {
    const { call } = await clientPage({ config: PAGE_CONFIG });
    const value = await call(({ omega }) => {
      omega.storage.set('user.profile.name', 'John Doe');
      return omega.storage.get('user.profile.name');
    });
    assert.strictEqual(value, 'John Doe');
  });
});
```

- **`clientPage({ config, modules, stubs, ...casePage options })`** opens the case's page with the client loaded, and calls `omega.initialize(config)` when a config is named. It answers what `casePage` answers.
- **`PAGE_CONFIG`** turns off every service that starts requests or timers of its own. A case spreads it and names what it needs: `{ ...PAGE_CONFIG, environment: 'production' }`.
  - Its brand has a backend. A case about a brand with none says `backend: false`, and one about push notifications turns `pushNotifications` on.
- Every page starts with empty storage and cookies, and closes when its case ends, so no hook clears or disposes anything.
- An error a case raises in its page on purpose needs the page's own `preventDefault()` on it, since one outside a `call` fails the case.

## A signed-in page

```js
const { describe, before, after, needs } = require('../lib/door.js');
const { startFirebase } = require('../lib/emulator.js');

describe('the signed-in account', { skip: needs('firebase', 'java') }, () => {
  let firebase;
  before(async () => { firebase = await startFirebase('my-suite'); });
  after(() => firebase?.stop());
  // firebase.account({ doc }), firebase.page({ modules, routes })
});
```

- The emulators, the accounts, the hand-on routes and the client `config` on their ports are devkit's `startFirebase` ([docs/devkit/index.md](../devkit/index.md#test-modules-srctest)), the one home every package's Firebase SDK suites boot on.
- `account({ doc })` signs up an account of the case's own, with its `users/{uid}` document. `seed`, `disable` and `remove` change what the server holds, and `read` answers a document as it stands.
- The `doc` is laid over a settled one, a person who signed up, agreed to the terms and has just been seen (devkit's `settledDoc`), so the page has nothing to tell the backend by itself. `doc: null` writes none at all.
- `page(options)` answers the page's own `POST /omega/user/activity` that the person has agreed. A case about that request names the route itself.
- `page(options)` is a `clientPage` booted on these emulators: the real Firebase SDK runs in it, and each of its calls is handed on from Node.
- A route the case names takes that one call's place, for an answer the emulator never gives (a server fault, an expired token). Its key is one of devkit's (`TOKEN`, `LOOKUP`, `LISTEN`), from `@omega.js/devkit/test/firebase-emulator`.
- `refuse(uid, refused)` makes the rules deny a person's document from then on, or allow it again. `account({ refused: true })` starts that way.
- `returning(account)` is the page of a visitor who comes back with a saved session, the client loaded and not booted.
- `restoring(t, account)` is that page booted, while Firebase still waits for the Auth server's answer about the session. The case lets it through with `answer()`.
- `connection()`, from the same file, takes the page's connection to Firestore away (`drop()`) and gives it back (`restore()`): name its `route` for `LISTEN`.
- In the page, `test/lib/page/auth.js` watches the listener on the account: `readsOf(omega)` records each read it lands, and `holdReads(omega)` holds them until `release()`.

## See also

- [docs/devkit/index.md](../devkit/index.md#test-modules-srctest): the door `@omega.js/devkit/test` and the modules `casePage` is built on
- [docs/shared/testing.md](../shared/testing.md): the tiered pipeline
