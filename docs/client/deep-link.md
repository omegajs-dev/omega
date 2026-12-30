# Deep Links

- A deep link is a link that opens your app at one place, such as `mybrand://user/profile/42`.
- Every target takes its links through one listener, `createDeepLink()` in `src/modules/deep-link.js`, and hands them to one event: `omega.deepLink.on()`.
- `omega.deepLink` lives in the desktop app's main process and in the extension's background worker.
- A target adds only its **roads**, the ways a link reaches it: [docs/desktop/deep-link.md](../desktop/deep-link.md) and [docs/extension/auth.md](../extension/auth.md#links-into-the-extension). The routes, the `ctx`, the order and the wait below are the same everywhere.
- The website has none: a link to it opens the page it names, and the browser does that.

## The API

```js
omega.deepLink.on(pattern, handler)    // add a route; answers a function that takes it out again
omega.deepLink.off(pattern, handler)   // take a route out
omega.deepLink.dispatch(url)           // hand out a link by hand (a tray click, a test)
omega.deepLink.getColdStartUrl()       // the first link that came in before the app was ready, or null
omega.deepLink.getHandlers()           // the routes there are, omega's own included
```

- `on()` throws on an empty pattern and on a handler that is no function.

## Which links count

- Only a link of the app's own reaches a route:

| A link | Counts when | Its route |
|---|---|---|
| `mybrand://user/profile/42` | its type is `brand.id`, or one the brand lists under `protocols` (desktop) | what follows the `//`: `user/profile/42` |
| `mailto:ada@example.com` | the brand lists `mailto` under `protocols` (desktop) | what follows the colon: `ada@example.com` |
| `https://mybrand.com/token` | its host is the host of `brand.url` | the page's path: `token` |

- In a development or a test build of an extension the local website takes the place of `brand.url`.
- The host is compared by name alone, without its port.
- A site can stand under a path of its host, such as `https://acme.github.io/acme-web`. The route of a page leaves that path out, so `https://acme.github.io/acme-web/token` is `token` too.
- Any other link is dropped, and so is one whose address cannot be decoded. The desktop app writes one line in the log for it.

## Patterns

```
'auth/token'             // that route exactly
'user/profile/:id'       // a named part, in ctx.params.id
'org/:slug/repo/:repo'   // as many as you like
'*'                      // any link that no other route fits
```

## The ctx

```js
omega.deepLink.on('user/profile/:id', (ctx) => {
  ctx.url       // 'mybrand://user/profile/42?ref=tray', the whole link
  ctx.scheme    // 'mybrand'
  ctx.route     // 'user/profile/42'
  ctx.pattern   // 'user/profile/:id'
  ctx.params    // { id: '42' }
  ctx.query     // { ref: 'tray' }
  ctx.source    // 'cold-start', 'warm-start' or 'manual'
  ctx.handled   // set it to true and no other route gets this link
});
```

- `ctx.source` means the same on every target:

| Source | The link came |
|---|---|
| `cold-start` | before the app was ready, whatever road brought it |
| `warm-start` | after that |
| `manual` | from `dispatch()` |

- A road adds what it knows beside the link:

| Target | Added |
|---|---|
| Desktop | `ctx.argv` and `ctx.cwd`: the start line and the folder of the launch that brought the link |
| Extension | `ctx.tab`, `{ id }`: the tab the page loaded in |

## The order

- For each link the routes that fit run in this order:
  1. the brand's, in the order they were added;
  2. omega's own;
  3. `*`, and only when nothing else fits.
- A route that sets `ctx.handled = true` stops the ones behind it. That is how a brand takes over one of omega's own.
- A route that throws is logged, and the next one still runs.
- omega's own routes:

| Route | Target | What it does |
|---|---|---|
| `auth/token` | desktop | takes the answer of a sign-in ([docs/desktop/auth.md](../desktop/auth.md)) |
| `app/show` | desktop | shows the window named in `?window=`, or `main` |
| `app/quit` | desktop | quits the app through `omega.quit()` |
| `token` | extension | takes the answer of a sign-in, on the website's `/token` page ([docs/extension/auth.md](../extension/auth.md)) |

## When a link is handed out

- No link comes too early. A road hands it over the moment it arrives, even before the app has called `omega.initialize()`, and it is held.
- Once the parts a route may need are up, omega lets the links out in the order they came. On both targets that is the moment the account is known: who is signed in and what their account holds, or that nobody is. So a route reads the right `omega.auth.user`.
- Nothing else of the app waits for that. With a backend that does not answer it takes ten seconds at most.
- They go out one turn after that. So a route you add in the `.then()` of `initialize()` is there in time, also one that takes over one of omega's own.
- `dispatch()` before the app is ready waits like any other link.
- What becomes of a link that no route takes depends on the target:

| Target | What happens |
|---|---|
| Desktop | The link waits, and one line in the log says so. After each `on()` omega looks again, one turn later. |
| Extension | It is let go: nothing is kept and nothing is logged, since a person visits many pages that are no link to the extension. `getColdStartUrl()` is always null there. |

- The one turn is there so all the routes you add in one go are in place: a `*` never takes a link that a better route beside it fits.
- A waiting link goes out once. A second route for it, added later, does not get it again.
- The log names a link up to its `?` or `#` alone, since what follows can be a sign-in token. `shownLink()` in `src/modules/shown-link.js` is the one home of that.

## What reaches each app, and how it is proved

- A test starts a link where the system hands it to the app. That the system does hand it over is the one thing a test cannot show, so those rows need a real machine.

| Target | Closed and open | Proved by a test | On a real machine |
|---|---|---|---|
| Mac, direct download | yes | Electron's own `open-url`, sent into the built app before, during and after its start | that macOS opens the app for the link |
| Mac App Store | omega makes no such app yet | | |
| Windows installer | yes | the built app, started for real with the link on its start line, then a second time while it runs | that Windows starts the app from its registry |
| Linux `deb` and `snap` | yes | the same launches | that the installed `.desktop` file starts the app |
| Linux `AppImage` | no | | an AppImage installs nothing, so the computer never learns its link type |
| Extension in Chrome | yes, asleep and awake | a real Chrome: a page of the brand's host wakes a stopped worker | |
| Extension in Edge and Firefox | yes | Edge runs the same build; no test drives Firefox | one sign-in by hand |

- Every target plays the same list of trips, `LINK_TRIPS` in `@omega.js/devkit/test/link-trips` ([docs/devkit/index.md](../devkit/index.md#test-modules-srctest)). The client plays them in `test/runtime/links/deep-link.test.js`, on one road in memory.

## Building it into a target

```js
import { createDeepLink } from '@omega.js/client/modules/deep-link.js';

const deepLink = createDeepLink({
  accepts: () => ({ schemes: ['mybrand'], host: 'mybrand.com', path: '' }),
  keep: true,
  onHandOut: ({ source }) => {},
  logger,
});
```

- `accepts()` answers the app's link types, the host of its website and the path the site stands under (`''` at the root). It is asked when a link is handed out, so the config may still be unread when the link comes in.
- `keep` says whether a link that no route takes waits for one. It is off unless given.
- `onHandOut({ source })` is called ahead of a link's routes. The desktop app brings its window up there.
- `take(url, from)` is what a road calls. `url` may be a function, asked when the link is handed out, and `from` joins the `ctx`.
- `builtin(pattern, handler)` adds one of omega's own routes, and `ready()` lets the links out.
