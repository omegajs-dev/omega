# The DEV panel

- In development a desktop app has the yellow DEV tab, on the right edge of its main window. Its panel says who is signed in and on which plan, and holds tools of your own.
- It is there with nothing to set. A production build holds none of it, and a test run shows none.
- It is the small one that every target but the website has, an extension's pages too ([extension/index.md](../extension/index.md#the-dev-tab)). The test accounts are in the website's own DEV tab alone ([local-dev.md](../shared/local-dev.md)).

## What it does

| In the panel | What happens |
|---|---|
| Signed in as | the address and the plan of who is signed in now, or "Signed out" |
| Switch account | opens the local website's sign-in in your browser |
| Sign out | signs the whole app out |
| your own sections | [below](#sections-of-your-own) |

- **To be another account, or on another plan**: press "Switch account", pick an account in the website's own DEV tab, and press "Allow". Main and every window are that account then.
- `npm start` at the brand root starts the website and the backend this needs.
- "Switch account" is the app's own sign-in, the one `.omega-signin` starts ([auth.md](auth.md#signing-in)). An app needs no switch of its own for this.
- Main and its windows talk to the local emulator in a development run, never to the live project ([auth.md](auth.md#firebase-bundled)).
- Escape or the cross closes it.
- The app's menu has its developer tools.

## Sections of your own

- Put them in `src/integrations/dev-palette/index.js`, beside your `tray` and `menu`. `registerDevSection` is the call a page of the website makes:

```js
import { registerDevSection } from '__main_assets__/js/core/dev-sections.js';
import omega from '@omega.js/desktop/renderer';

registerDevSection('cache', {
  title: 'Cache',
  buildNode: (doc) => {
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'omega-devbar__btn';
    button.textContent = 'Clear the cache';
    button.addEventListener('click', () => omega.desktop.ipc.invoke('cache:clear'));
    return button;
  },
});
```

- The file registers as it loads. It exports nothing, unlike the tray's and the menu's.
- It runs in the panel's page, not in main. It reaches the app through `omega.desktop.ipc`, as any page does ([ipc.md](ipc.md)).
- `appliesTo: () => boolean` leaves a section out when it does not apply. Reusing the id `auth` adds to "Signed in as".
- It is built in a development build alone and never packaged, so nothing in it reaches a user.

## Where it is

- The panel is a page of its own, in a view on top of the main window. So an app whose window shows its content in views above its page has it too. Each view the app adds later goes below it.
- Closed, the view is as small as the tab, so every click beside it is the app's. Open, it is as wide as the panel and as high as the window, and follows the window's size.
- Only the window named `main` has it.
- A notice shows at the foot of the open panel.

## Implementation notes

- The core is @omega.js/web's `core/js/core/dev-palette-core.js`, with `dev-palette-styles.js` and `dev-sections.js` beside it. The build of this package and of the extension's copies the three in, as it does the app shell (`omega.vendorAssets`).
  - `createDevPalette(omega, { buildAccount, sections, styles })`: every option may be left out, and an app hands in its `styles` alone, CSS after the core's.
  - `buildAccount(panel)` answers what stands under "Switch account". Left out, it is a button with the class `omega-signin`, so it runs the target's own trigger. The website hands in its test accounts (`dev-accounts.js`).
  - `sections` are the target's own, each `{ id, title, buildNode, last }`, and `last: true` puts one below the registered ones.
- `lib/dev-palette.js` is main's half: `attach(win)` puts the view on a window, and the window manager calls it for `main`.
- Its page joins the windows with `omega.ipc.addPage()` ([ipc.md](ipc.md#a-page-in-a-view)), which is how it hears of a sign-in and a sign-out.
- One message, `desktop:dev-palette:open`, `{ open }`: main gives the view the size of the panel, or of the tab. It is taken from the panel's own page alone, and any other page that sends it is refused.
- `dev-palette` is a view name of omega's: a development build writes `dist/views/dev-palette/`. Give a view of yours another name.
- Every line of main's half sits in a `@dev-only` block, which a production build cuts out. The packager leaves the panel's built page and script out too, with your own sections ([build-system.md](build-system.md)).

## Testing

- `test/main/windows/dev-palette.test.js`: the view, its place, its message, "Switch account", and the panel as the app signs in and out. `test/build/bundle/dev-palette.test.js`: what a development build has and a production build has not.
- [test/e2e/desktop-auth.serial.test.js](../../test/e2e/desktop-auth.serial.test.js), in root `npm test`: "Switch account" in a real app, an account picked in the real website's DEV tab, and main, the window and the panel on its plan.
- By hand on a new system: click the tab and the panel's buttons where the window's drag strip or its own buttons are near.
