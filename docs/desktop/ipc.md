# IPC

Typed channel bus for main ↔ renderer communication. All @omega.js/desktop features register their channels through this single layer rather than calling `ipcMain.handle` directly, so you have one place to look and one place to instrument.

## Main-process API

```js
omega.ipc.handle(channel, async (payload, evt) => result)   // request/response
omega.ipc.unhandle(channel)
omega.ipc.invoke(channel, payload)                          // call locally (also what renderer triggers)
omega.ipc.on(channel, (payload, evt) => void)               // one-way subscribe (renderer → main)
omega.ipc.off(channel, fn)
omega.ipc.broadcast(channel, payload, isFor?)               // → all BrowserWindows and added pages, or those `isFor({ webContents })` answers true for
omega.ipc.addPage(webContents)                              // a page in a view hears what every window hears
omega.ipc.send(webContents, channel, payload)               // → one renderer
omega.ipc.hasHandler(channel)
omega.ipc.listenerCount(channel)
```

## Renderer-process API (via preload contextBridge)

```js
await window.desktop.ipc.invoke(channel, payload)   // → Promise<result>
const off = window.desktop.ipc.on(channel, (payload) => { ... });
window.desktop.ipc.send(channel, payload);          // fire-and-forget
```

## A page in a view

- `broadcast()` reaches every `BrowserWindow` by itself. A page in a `WebContentsView` is in no list of windows, so it hears nothing until it joins with `omega.ipc.addPage(view.webContents)`. It leaves by itself when it is closed.
- A page that joined hears of sign-ins too, and is handed a token only by the rule every window follows: the app's own files or the brand's website ([auth.md](auth.md#signing-in)). The [DEV panel](dev-palette.md) joins this way.
- Add your own pages alone, never one with somebody else's site in it.

## Channel naming

framework-internal channels are prefixed `desktop:` (e.g. `desktop:storage:get`, `desktop:storage:change`). Consumers are free to use any namespace.

## Validation

- `handle()` throws if `channel` is empty/non-string or `handler` is non-function.
- `handle()` throws on duplicate registration. Call `unhandle()` first if you need to swap.
- `invoke()` rejects with a clear message if no handler is registered for the channel.
- A handler that throws makes `invoke()` reject. In main that is the handler's own error, and in a renderer it is another one ([below](#what-a-renderer-hears-of-an-error)).

## What a renderer hears of an error

- Electron hands a renderer the message alone, behind words of its own: `Error invoking remote method 'notes:create': Error: Sign in to save notes.` A `code`, or any other field of the error, does not come along.
- **A window that shows the message, or tells one error from another, gets it as a value.** The handler catches the error and answers what the window needs:

```js
// main
omega.ipc.handle('notes:create', async ({ text, uid }) => {
  try {
    return { note: await omega.request('/notes', { method: 'POST', uid, body: { text } }) };
  } catch (error) {
    return { error: { code: error.code, message: error.message } };
  }
});

// renderer
const { note, error } = await window.desktop.ipc.invoke('notes:create', { text, uid });

if (error) {
  omega.utilities.showNotification(error.message, { type: 'danger' });
}
```

- Why this call names a `uid`: [auth.md](auth.md#a-window-that-has-main-call-for-it).

## Zero-trust payloads

Registration is validated for you (above) — payload CONTENT is not. Treat every payload reaching a `handle()` / `on()` callback as untrusted input: renderers can be compromised, and apps that embed remote web content (e.g. external pages in `WebContentsView`s) expose the IPC surface to code you don't control.

- **Validate shape and values before acting** — types match, IDs are well-formed, enums are from the expected set, paths resolve inside the expected roots.
- **Gate any URL arriving via IPC** through `sanitize-url.js` before `shell.openExternal` / `loadURL` (the zero-trust URL rule — see [common-mistakes.md](common-mistakes.md)).
- **Never feed raw payload values** into filesystem paths, shell commands, or `webContents.executeJavaScript`.
- **Judge the page that asks.** Every page with the preload reaches your handlers, one of another site in a web view included.
  - omega's own messages for the store, the device, the analytics status and the sign-in answer two kinds of page alone: the app's own files (its `dist`) and the brand's website.
  - A handler of yours judges nothing by itself. Check `evt.senderFrame.url` before you hand over anything private.

## Boot order

`ipc` initializes **before** `storage` so that storage (and every other feature) can register handlers via `ipc.handle`. This is the canonical pattern: don't touch `ipcMain` directly.

## Example

```js
// main
omega.ipc.handle('user:get-token', async (payload) => {
  const token = await fetchToken(payload.userId);
  return { token };
});

// renderer
const { token } = await window.desktop.ipc.invoke('user:get-token', { userId: 'abc' });
```
