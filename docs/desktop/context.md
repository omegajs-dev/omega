# Context

Runtime info block. Mirrors @omega.js/backend's `assistant.request.{geolocation,client}` shape so @omega.js/desktop apps + sister projects (@omega.js/backend, UJM, @omega.js/client) all reference the same property paths when reading user info.

Populated asynchronously during `omega.initialize()`.

## Shape

```js
omega.context.geolocation = {
  ip:      '203.0.113.42',     // async-fetched via ipify
  country: null,               // future enhancement
  region:  null,
  city:    null,
};

omega.context.client = {
  userAgent: 'Mozilla/5.0 ...',  // app.userAgentFallback
  locale:    'en-US',            // app.getLocale()
  platform:  'darwin',           // os.platform()
  arch:      'arm64',            // os.arch()
  mobile:    false,              // always false on @omega.js/desktop (desktop framework)
};

omega.context.session = {
  id:        '<uuid>',           // fresh per launch (crypto.randomUUID)
  startTime: '2026-05-08T...',   // ISO at boot
  deviceId:  '<uuid or MAC>',    // stable per-machine
};

omega.context.app = {
  version:     '1.2.3',          // omega.getVersion()
  environment: 'production',     // omega.getEnvironment()
  isPackaged:  true,             // app.isPackaged
};
```

## Device ID resolution

The walk itself is the shared one — `@omega.js/analytics`' `deriveDeviceId({ get, set, seed })`, the same call `@omega.js/client` makes on a page ([#396](https://github.com/omegajs-dev/omega/issues/396)). What this module supplies is desktop's own world: electron-store, and the MAC as the seed. Order:

1. **Storage** — already persisted from a prior boot. Wins so we're stable across NIC swaps / VPN changes.
2. **First non-internal MAC** from `os.networkInterfaces()`, the injected seed. Stable on a stable rig, and it hands a reinstalled app the id it had before its storage was wiped.
3. **A generated UUID** — the shared derivation's floor. Persisted on first launch.

Once resolved on first launch it never changes. This is the input to `analytics._clientId = uuidv5(deviceId, projectIdNamespace)`, and it is desktop's alone: a browser on the same machine derives its own id from its own localStorage.

## Geolocation

`geolocation.ip` is fetched in the background via `https://api.ipify.org?format=json`. Cached to `storage.context.geolocation` so the next launch has last-known-good values even if offline. The `country/region/city` fields are reserved for a future enrichment provider.

Failure mode: a failed ipify fetch leaves the previous cached value untouched. The app keeps working with last-known-good.

## API

```js
omega.context.geolocation.ip            // direct read
omega.context.session.deviceId          // direct read
const snap = omega.context.toJSON();    // structured-cloneable snapshot
```

Renderer:

```js
const snap = await window.desktop.context.get();
console.log(snap.session.deviceId);
```

- `window.desktop.context.get()` is refused to a page that is neither the app's own nor the website's, since the answer holds the device's id and network address ([ipc.md](ipc.md#zero-trust-payloads)).

## Why the @omega.js/backend shape

Sister projects (@omega.js/backend, @omega.js/client, UJM) all reference paths like `assistant.request.geolocation.country` and `assistant.request.client.userAgent`. @omega.js/desktop matches the leaf names so consumer code can write logic that works across all four runtimes:

```js
const country = omega.context.geolocation.country
             || assistant.request.geolocation.country  // @omega.js/backend
             || omega.context.geolocation.country;
```

## Tests

- `test/main/runtime/context.test.js`: session shape, deviceId stability across re-init, the injected seed + persistence of the shared derivation, client info, IPC handler, JSON-roundtrippability.
