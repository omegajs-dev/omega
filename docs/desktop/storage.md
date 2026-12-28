# Storage

Persistent KV store accessible from both main and renderer. Backed by [`electron-store`](https://github.com/sindresorhus/electron-store) under the hood.

## File location

```
macOS:   ~/Library/Application Support/<productName>/omega-storage.json
Windows: %APPDATA%/<productName>/omega-storage.json
Linux:   ~/.config/<productName>/omega-storage.json
```

## Main-process API (sync, direct disk-backed)

```js
omega.storage.get(key, defaultValue)   // any
omega.storage.set(key, value)
omega.storage.delete(key)
omega.storage.has(key)                 // boolean
omega.storage.clear()
omega.storage.onChange(key, fn)        // returns unsubscribe fn
omega.storage.getPath()                // absolute path to omega-storage.json
```

## Renderer-process API (async, proxied through preload + IPC)

```js
await window.desktop.storage.get(key, defaultValue)
await window.desktop.storage.set(key, value)
await window.desktop.storage.delete(key)
await window.desktop.storage.has(key)
await window.desktop.storage.clear()

const off = window.desktop.storage.onChange(key, ({ value, previous }) => { ... });
// pass '*' as key to receive all changes
off();
```

- The app's own pages (the files in its `dist`) and the brand's website use this store.
- A page of another site, one in a web view of yours included, is refused every call and hears of no change. The call rejects, and the log says why. A value such a page needs goes over a message of your own ([ipc.md](ipc.md#zero-trust-payloads)).

## Dot-notation paths

Keys support dot-notation for nested objects natively:

```js
omega.storage.set('window.main.bounds', { x: 10, y: 20, w: 800, h: 600 });
omega.storage.get('window.main.bounds.w');   // → 800
```

## Change broadcasts

Every `set` / `delete` / `clear` in main broadcasts a `desktop:storage:change` IPC event to every page that may use the store. The renderer's `window.desktop.storage.onChange` filters by key locally.

In main, `omega.storage.onChange(key, fn)` registers a callback fired with `(value, previous)`.

## The keys main keeps for itself

- Two keys are main's own:
  - `auth`: the copy of the account of the person signed in, which main's listeners hear first at a start, and which counts when the account cannot be read ([client/modules.md](../client/modules.md#the-saved-copy)). No token and no key is in it.
  - `signIn`: the one-time value of a sign-in that waits. It opens nothing by itself, but whoever could write it would make the app take an answer it never asked for ([client/modules.md](../client/modules.md#sign-in-of-an-app-sign-injs)).
- No window can read, change or hear of either, not even one that shows the app's own pages:

| A window's call | What it answers for one of the two, however the key is spelled |
|---|---|
| `get` | the default it was given |
| `has` | `false` |
| `set`, `delete` | an error that names the key |
| `clear` | every other key goes, these two stay |
| `onChange` | nothing: no change of them is told |

- A key that is no text is refused the same way.
- Main code of your own leaves both alone, and names a value of its own anything else.
- The page store of a window, `omega.storage`, has an `auth` of its own ([client/modules.md](../client/modules.md#the-saved-copy)). That is another store.

## Implementation notes

- Storage initialization is async: `omega.initialize()` `await`s it before any other lib boots, since features like `app-state` and `windows` rely on it.
- IPC handlers (`desktop:storage:get` etc.) are registered on the @omega.js/desktop `ipc` bus, not directly on `ipcMain`. See [ipc.md](ipc.md).
- The store uses `name: 'omega-storage'` (filename `omega-storage.json`). Don't reuse this name in a separate `electron-store` instance.
- `electron-store@11` is ESM-only. The bundler inlines it INTO `main.bundle.js` (the static-specifier `import()` in `lib/storage.js`) — consumers install NOTHING; packaged apps carry it inside the bundle with no runtime resolution. (It used to be a runtime import the bundler was told to ignore, which silently no-op'd storage in packaged consumers — @omega.js/desktop is a devDependency and never ships in the asar.)
