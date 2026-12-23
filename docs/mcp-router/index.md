# @omega.js/mcp-router

The one MCP endpoint an omega session pays for. A single stdio MCP server that proxies many upstream MCP servers, serves their tool schemas from a disk cache, and spawns an upstream's child process only when a tool call actually needs it.

**Published package, latched private** until the publish proving checkpoint ([docs/shared/publishing.md](../shared/publishing.md)). Provenance: the engine graduated from a personal dotfiles checkout ([#75](https://github.com/omegajs-dev/omega/issues/75)) and was depersonalized on the way in — no absolute paths in a config, bare `npx`/`node` commands, `OMEGA_*` env names. A bare `node`/`npm`/`npx` is resolved at spawn time to the absolute binary beside the router's own node (`process.execPath`); PATH is only the fallback when no sibling exists.

## Why a router at all

An MCP client loads every declared server eagerly: each one's full tool schema enters the context window before the session does anything, and each one's process starts whether or not it is used. Four browser-shaped servers is a four-figure token bill per session, paid up front, mostly for tools nobody calls.

The router collapses that to one declaration:

- **Tool lists come from a cache.** Each upstream's schemas live in its `config.json`, so listing tools costs no processes.
- **Children are lazy.** Nothing spawns until a `<upstream>__<tool>` call arrives; concurrent cold calls share ONE in-flight spawn, and a cold spawn is bounded by a timeout (30s) so a child that never finishes the handshake fails that one call instead of wedging the upstream for the session. `router__refresh_upstream`'s one-shot spawn runs on the same timeout, on the connect AND on the tools/list read after it (so a stalled read fails on the router's budget instead of the SDK's 60s default), and terminates its child on any failure. `omega-mcp refresh` runs that one-shot through the SAME helper, so both refresh surfaces carry the same timeouts and the same cleanup rather than two copies that drift.
- **Visibility is per session.** `on-demand` upstreams stay out of the tool list until a session enables them, and a session's enable/disable never touches disk.

## Architecture

```
client ──stdio──> router ──┬──> chrome-devtools           (npx chrome-devtools-mcp, isolated)
                           ├──> chrome-devtools-electron  (npx chrome-devtools-mcp, attaches to $OMEGA_CDP_PORT)
                           ├──> chrome-devtools-extension (node dist/launch-cft.js)
                           ├──> omega-extension           (node dist/launch-omega-extension.js)
                           └──> …your overlay upstreams
```

The package RUNS from `dist/`: its prepare copies `src/` there and vendors the devkit modules the code requires (`chrome`, `env-file`, `omega-home`, `process-tree`, `stop-signals`, `write-json`) into `dist/vendor/`, the frameworks' prepare guard and vendor hook, so the published tarball ships `bin/`, `dist/` and `servers/` and never `src/`. The table names the sources.

| File | Concern |
|---|---|
| [src/router.js](../../packages/mcp-router/src/router.js) | The MCP server: the layered registry at startup, per-session state, lazy spawn + dedup, the idle sweep, the meta-tools, `<upstream>__<tool>` dispatch, SIGKILL grace on shutdown |
| [src/cli.js](../../packages/mcp-router/src/cli.js) | `omega-mcp` — list/enable/disable/add/remove/refresh, all writing the overlay |
| [src/lib/oneshot.js](../../packages/mcp-router/src/lib/oneshot.js) | The connect timeout every spawn runs under, and the one-shot spawn-connect-list-close both refresh surfaces share, plus the user's `MCP_ROUTER_SPAWN_TIMEOUT_MS` setting for it |
| [src/lib/kill-tree.js](../../packages/mcp-router/src/lib/kill-tree.js) | `captureTree(pid)` (the child and every descendant with its command line, deepest first and the root last, from devkit's one process-table read) and `sameProcess(captured, rows)`, the check a captured pid passes before it is forced |
| [src/lib/registry.js](../../packages/mcp-router/src/lib/registry.js) | The layered registry: bundled + overlay, merged by the one config merge, the overlay-only write path |
| [src/lib/env.js](../../packages/mcp-router/src/lib/env.js) | `.env` loading, `${NAME}` / `${NAME:-default}` interpolation including the reserved `${MCP_ROUTER_ROOT}`, and the bare `node`/`npm`/`npx` bin resolution every spawn shape goes through |
| [src/lib/paths.js](../../packages/mcp-router/src/lib/paths.js) | Where the layers are, plus the two `MCP_ROUTER_*` settings that move them |
| [src/launch-cft.js](../../packages/mcp-router/src/launch-cft.js) | Execs the MCP server against the Chrome devkit names ([which Chrome](../devkit/index.md#which-chrome)), or exits 1 saying why there is none |
| [src/launch-omega-extension.js](../../packages/mcp-router/src/launch-omega-extension.js) | Runs the extension MCP server this package ships, beside it at `servers/omega-extension/index.js` |
| [servers/omega-extension/](../../packages/mcp-router/servers/omega-extension/) | That server: the MCP-to-WebSocket bridge to the OMEGA Companion extension, its tool list, and the upstream's bundled `config.json` |

Everything the router says goes to **stderr** (stdout is the MCP wire), through ONE sink: `src/lib/log.js`, whose `createLog(<module>)` stamps every line `[@omega.js/mcp-router:<module>] <level>: …`. The bundled omega-extension server writes through the same sink.

## An upstream's lifecycle

A child exists only while it is earning its keep ([#779](https://github.com/omegajs-dev/omega/issues/779)).

- **It starts on a call**, never at startup — the lazy spawn above.
- **It is closed once it goes quiet.** An unref'd sweep closes any upstream whose child is spawned, has no call in flight, and has not been called for **15 minutes** (`MCP_ROUTER_IDLE_MS` is the user's setting for it, and the sweep cadence is a quarter of the limit, floored at a second, so a shorter limit is checked more often). A call IN FLIGHT is never closed under: a long tool call looks idle by the clock the whole time it runs, so an in-flight counter, not the clock, is what protects it. The upstream stays ACTIVE for the session — the next call spawns a fresh child through the unchanged lazy path, and `router__list_upstreams` carries the `pid` and `idle_ms` that show which state it is in. Before this, a child lived until the router got a signal: a session left open for a day held its browser open for the day, at 2.5 cores.
- **Closing takes the whole tree.** The transport pid is often only the ROOT of one (`npx` starts npm, which starts the real server, which starts a browser), and closing it reparents everything below to init, where nothing can find it again.
  - So the WHOLE tree, the child included, is captured BEFORE the close, each pid with its command line (`captureTree`, deepest first, through devkit's `process-tree`). One level would not do it: the middle of a tree exits with its root and takes the browser below it out of every walk.
  - After the 2s grace one fresh table is read, and a captured pid is forced (SIGKILL) only when `sameProcess` finds its live row still showing the captured command. A pid that is gone, or that the OS has handed to another program, is stepped over without a signal.
  - With no process table to read (a failed `ps`, or Windows, which has none) the capture is empty and the router forces nothing after the grace, saying so in one warning line. The MCP SDK's own transport close still takes the root: it ends stdin, then sends SIGTERM, then SIGKILL. Nothing forces what the root started.
  - The grace is a fire-and-forget unref'd timer for the sweep and for `router__disable_upstream`; on the way out it is AWAITED (`killUpstream(name, { wait: true })`), because session end is the everyday close and an exit that beat its own grace left the browser running.
- **A call landing mid-close gets a fresh child, not an error.** The session slot is emptied when a close STARTS: a close runs for seconds against a child that will not go politely, and a call arriving in that window would otherwise be handed the closing client and fail for a close it never asked about.
- **The router goes when the host goes, and takes the trees with it.** Every signal in devkit's `STOP_SIGNALS` (SIGINT, SIGTERM and SIGHUP, so a closed terminal too) closes every upstream, waits the one grace out (they run concurrently) and exits; so does the server closing (`server.onclose`, the SDK's own seam), which an EOF on stdin now brings about — a host that exits without signalling used to leave the router and every child of it running, held open by the children's own handles.
- **That shutdown runs ONCE, whoever asks.** A host tears down by ending stdin, then SIGTERM a moment later, then SIGKILL: the signal lands mid-shutdown, and a second run would find the slots already emptied, await nothing, and exit over the top of the graces still to fire. The promise is memoized, so every trigger joins the run already going.
- **And it cannot outstay its welcome.** A 6s ceiling is armed before the closes are awaited, so a close that never settles cannot hold the router past the host's own SIGKILL window — where the exit stops being the router's to make.

## Meta-tools

| Tool | What it does |
|---|---|
| `router__list_upstreams` | Every upstream with `enabled_on_disk`, `default`, `locked`, `active_this_session`, `spawned`, `pid`, `idle_ms` (both null when no child is running), `tool_count`, `last_error` |
| `router__enable_upstream {name, env?}` | Activate for this session. `env` values are per-session vars for the child; passing them restarts a running child. Re-reads the LAYERED disk state first, so an `omega-mcp enable` from the shell lands without a router restart. A `locked` upstream is refused, with no override from inside a chat |
| `router__disable_upstream {name}` | Deactivate and stop the child. Disk untouched, env override cleared |
| `router__refresh_upstream {name}` | Spawn once, re-read the tool list, cache it **to the overlay**. Re-reads the LAYERED disk state first, so a command or args edited mid-session is what gets spawned. The one-shot spawn carries the same timeout as a cold spawn, on the connect and on the tools/list read after it, through the same helper `omega-mcp refresh` runs; any failure terminates the child before the error comes back and lands in `last_error`, which the next successful refresh clears |

A tool-list-changed notification follows each of them, so the client re-lists.

## Bundled upstreams

| Name | Command | Default | Notes |
|---|---|---|---|
| `chrome-devtools` | `npx -y chrome-devtools-mcp@1.4.0 --isolated --acceptInsecureCerts --usage-statistics=false` | auto | The session's private Chrome, throwaway profile |
| `chrome-devtools-electron` | `npx -y chrome-devtools-mcp@1.4.0 --browserUrl=http://127.0.0.1:${OMEGA_CDP_PORT:-9222} --usage-statistics=false` | auto | Attaches to a running omega desktop dev app. No shell: the router expands the `${NAME:-default}` itself, so the command still goes through bin resolution |
| `chrome-devtools-extension` | `node ${MCP_ROUTER_ROOT}/dist/launch-cft.js` | on-demand | Puppeteer's Chrome for Testing, or the one `CHROME_PATH` names, + the unpacked extension at `$OMEGA_EXTENSION_PATH`; 34 tools, hence on-demand |
| `omega-extension` | `node ${MCP_ROUTER_ROOT}/dist/launch-omega-extension.js` | auto | The OMEGA companion extension's automation bridge. Needs nothing installed: the server ships here ([#927](https://github.com/omegajs-dev/omega/issues/927)) |

Each ships with its tool schemas cached, so a fresh install lists tools without spawning anything.

`omega-extension` needs the extension itself at the other end of its socket, and that is the ONE thing to install: the OMEGA Companion on the Chrome Web Store for use, or, to develop it, `omega-omega/targets/extension/packaged/chrome/raw/` loaded unpacked at `chrome://extensions` (Developer mode on; `npx omega build --target=extension` at the `omega-omega` brand root writes it, and a brand still on a pre-[#867](https://github.com/omegajs-dev/omega/issues/867) framework writes `packaged/chromium/raw/` under the old browser vocabulary). The extension is the brand's own target, not the router's and not the manager's: whichever side holds the socket, the port is 9876 and `OMEGA_EXTENSION_PORT` moves the server half of it.

- `launch-cft.js` starts the Chrome devkit's one lookup names: `CHROME_PATH`, else the Chrome of a puppeteer found from the folder the router was started in, else the newest in puppeteer's download folder ([which Chrome](../devkit/index.md#which-chrome)). With none it fails loudly with the `npx puppeteer browsers install chrome` hint, never falling back to the user's own Chrome.
- chrome-devtools-mcp loads the unpacked extension with `--load-extension`, which Google's own Chrome ignores. So for this upstream `CHROME_PATH` names a Chromium or a Chrome for Testing, or is unset.

## Config layering

Bundled defaults inside the package, then the user's overlay at `~/.omega/mcp-router/servers/<name>/config.json`. The merge is the one config merge, **overlay-wins** ([docs/shared/config.md](../shared/config.md#merge-rules), [#1405](https://github.com/omegajs-dev/omega/issues/1405)): objects merge key by key, and every other value replaces.

- `{"enabled": false}` alone turns a bundled default off and keeps everything else.
- An object both layers carry (an `env` block) merges key by key; for today's flat bundled entries this reads exactly as a field-level merge.
- A partial entry re-points one field (`args`, `command`, `default`, `tools`).
- A full entry under a new name adds a private upstream.

**Every write lands in the overlay** — the CLI's enable/disable/add/remove/refresh and the router's `router__refresh_upstream` alike. The bundled dir is inside `node_modules` for a consumer, and nothing edits `node_modules`. `omega-mcp remove` on a bundled-only name refuses and points at `disable`; on a name that has both layers it drops your overrides and the default returns.

### Locking an upstream off

`{"locked": true}` in an overlay entry refuses the enable flip wherever it happens: `omega-mcp enable <name>` exits non-zero naming the field, `router__enable_upstream` returns the same refusal to the chat, and `omega-mcp add` over that name refuses as it does over any existing entry (it would write `enabled: true`). The one override is `omega-mcp enable <name> --force`, deliberately a shell-only escape hatch: a chat cannot force a locked upstream awake. The lock survives the forced flip, so the next enable refuses again.

Locking guards WAKING, not turning off: `omega-mcp disable` and `omega-mcp remove` stay open on a locked entry, and a schema `refresh` never touches `enabled`. `omega-mcp list` marks a locked upstream `[locked]` and `router__list_upstreams` carries `locked` per row.

Secrets live in `~/.omega/mcp-router/.env` and reach a command as `${NAME}`. `${NAME:-default}` runs the same lookups and takes the literal default when they all miss, which is how an upstream carries an optional value without a shell wrapper; other shell forms (`${VAR:+…}`) pass through untouched. `${MCP_ROUTER_ROOT}` is reserved for the package root and resolves before any lookup.

Four settings are the user's, read from the environment: `MCP_ROUTER_SERVERS_DIR` (overlay servers dir), `MCP_ROUTER_ENV_FILE` (the `.env`), `MCP_ROUTER_SPAWN_TIMEOUT_MS` (the spawn timeout, cold spawns and refresh alike, default 30000), and `MCP_ROUTER_IDLE_MS` (the idle-close limit, which the sweep cadence follows, default 900000).

- The overlay sits in the omega home, `<omega home>/mcp-router/` (`overlayRoot({ env })` in `src/lib/paths.js`), so `OMEGA_HOME` moves it whole, read on each call through devkit's `omegaHome()`; with no `OMEGA_HOME` it is `~/.omega/mcp-router/`. Each of the first two settings still wins over it for its own part.
- The first two are read from the `env` option (default `process.env`, [docs/shared/config.md § The `env` option](../shared/config.md#the-env-option)) of `overlayServersDir`, `envFile`, `loadEnvFile`, `interpolate`, `resolveSpawn`, `layers` with every registry call built on it, and the CLI's `run`.
- `resolveSpawn(upstream, overrideEnv, { env })`: the second argument is the session override, which beats the `.env` file and `env` alike.
- The two limits are read once from `process.env` as the router starts: it is a program of its own.

## Where the router comes from

The router launches from the plugin folder first, then from the open project. A machine whose `omega` marketplace points at a checkout of this monorepo loads the plugin from inside it, so it always finds the workspace router. The GitHub copy is a checkout with no install around it, so it finds the router the open brand installed (the manager depends on it; a normal published dependency, deliberately not vendored), and the brand's router moves with the brand's OMEGA. A folder with neither gets an empty tool list. Each session spawns its own router process from that one engine, reads the bundled defaults beside it, layers the user's `~/.omega/mcp-router/` overlay on top, and serves the merged list to that session alone. The `omega-extension` upstream resolves nothing at all any more: its server is a file inside this package, so it starts from wherever the router sits, with no other package installed anywhere.

## Plugin wiring

The omega Claude plugin declares **exactly one** MCP server, in [agent-plugins/claude/.mcp.json](../../agent-plugins/claude/.mcp.json):

```json
{ "mcpServers": { "mcp-router": { "type": "stdio", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/mcp-router-launch.js"] } } }
```

`${CLAUDE_PLUGIN_ROOT}` is substituted by Claude Code with the plugin's own directory, so the entry never addresses anything outside the plugin, which is what lets one declaration serve the local copy and the GitHub copy alike. [mcp-router-launch.js](../../agent-plugins/claude/mcp-router-launch.js) is the whole indirection. It `require.resolve`s `@omega.js/mcp-router/cli` (the bin, `bin/mcp-router.js`) from two places, in order:

| Order | Resolved from | Finds |
|---|---|---|
| 1 | the plugin folder (`__dirname`) | this workspace copy, when the machine's `omega` marketplace points at a checkout of this monorepo |
| 2 | the open project (the launcher's working directory, the session's project) | the router a brand installed, wherever npm hoisted it (the manager depends on it, which is why the router joined the publish set) |
| neither | | no router: the launcher itself answers `initialize` and `tools/list` with an empty tool list, prints one stderr line, and exits 0 when its input closes, so a folder with no brand shows no failed server |

The package's `exports` map is the siblings' shape: `.` (`dist/router.js`, what `main` names), `./cli` (that bin) and `./package.json`; any other path is refused, so the launcher reaches the bin only through `./cli`. Pinned by [test/launch/plugin.test.js](../../packages/mcp-router/test/launch/plugin.test.js) and [test/router/exports.test.js](../../packages/mcp-router/test/router/exports.test.js).

Both bins (`bin/mcp-router.js`, `bin/omega-mcp.js`) run from `dist/`, which is gitignored: a bare checkout of this monorepo has none until the monorepo's own `npm install` runs every workspace's prepare, which builds it, and the root `npm start` watch keeps it current from then on. The launcher checks the resolved package's `dist/router.js` before requiring the bin; when it is absent it runs nothing, writes the one stderr line `[@omega.js/mcp-router:launch] <pkg root> has no dist/. Run: npm run prepare --prefix <pkg root>` and exits 1, so the session's MCP log names the fix instead of a module-not-found stack. So a dev editing `src/` sees the change on the next session start with no publish while the watch runs, or after `npm run prepare --prefix packages/mcp-router`. The built copy carries the dependency self-bootstrap (`dist/ensure-deps.js`): when the router's own dependencies do not resolve beside an installed router, it runs one `npm install` in the package root before starting (stderr-only: stdout is the MCP wire), and every later launch is a silent no-op, so nobody installing the plugin runs an install step.

There are no other native MCP declarations anywhere in the plugin — anything else a user wants is an overlay entry. The usage pattern (session-owned Chrome, the safety rule about never quitting Chrome by app name, the electron and extension upstreams) is the plugin's `omega:browser` skill, [agent-plugins/claude/skills/browser/SKILL.md](../../agent-plugins/claude/skills/browser/SKILL.md).

## Tests

`npm test` in [packages/mcp-router](../../packages/mcp-router), on the kit's runner. The suite starts no upstream but its fixture servers and the extension server this package ships, that one on a free port of its own, and it shortens both timeouts through the user's own settings.

- **Config and CLI**: registry layering, env interpolation, a bundled-config sanity pass, and the CLI against fixture layer dirs, with a real fixture MCP server behind `refresh`.
- **The Chrome launcher**: fixture caches and a recorded spawn, since the real one opens a browser.
- **The extension launcher**: a real child. The shipped server answers it over MCP, its exit code is passed on, and a copy with no server beside it exits 1 naming the missing file.
- **`launch/plugin`**: one declared server, launched from inside the plugin. The launcher runs the workspace router from this monorepo, a brand's installed router from a brand and an empty tool list from neither; a router with no `dist/` prints the one prepare line and exits 1.
- **The router**: the real SDK client against a real router process over stdio, on the REAL bundled defaults plus a fixture overlay.
- **`router/spawn-timeout`**: a fixture upstream never finishes the handshake, and the next call spawns a fresh child.
- **`refresh/oneshot`**: the shared one-shot helper driven alone, over the real SDK client and one real fixture server per case. A healthy read, a command that does not exist, a handshake that never ends, a read that fails and one that stalls each leave no child behind.
- **The refresh through the router**, each on a fixture of its own:
  - `refresh/connect-timeout`: no handshake, and the one-shot child is gone when the error comes back;
  - `refresh/cleanup`: the tools/list read fails, the child is terminated, the failure lands in `last_error`, and a later successful refresh clears it;
  - `refresh/read-timeout`: that read stalls, and the refresh answers on the router's budget, not the SDK's default.
- **`router/idle-close`**: a fixture child goes away on its own, the next call is answered from a NEW pid, and a sweep that runs while a call is in flight closes nothing.
- **`router/kill-tree`**: each depth of the tree kill. The helper against a real shell-built tree, a fixture whose orphaned grandchild is gone once `router__disable_upstream` has answered, and a two-deep one whose middle level dies with the root, leaving a leaf only a whole-tree capture ever named.
- **`router/host-gone`**: the router over a raw stdio pipe, since the SDK client's own close would kill it and prove nothing.
  - Its stdin ends, and the router exits with its child, that child's grandchild and a two-deep fixture's leaf all gone.
  - Then the host's real teardown (EOF, SIGTERM a second later): the signal joins the shutdown already running instead of exiting over its graces.

## Noted gaps

- **`npx -y @omega.js/mcp-router` does not resolve from the public registry yet.** The package is latched private with the rest of the publishables, which is why the plugin's `.mcp.json` launches through `${CLAUDE_PLUGIN_ROOT}` and node resolution instead of npx (an npx entry 404s from any project cwd — omegajs-dev/omega#77). Whether the entry ever moves to npx is a call for the publish checkpoint ([docs/shared/publishing.md](../shared/publishing.md)) — node resolution already works in both eras, so nothing forces the move.
- **The `omega-extension` upstream is only half a product without the extension.** The bridge ships here and starts anywhere, but the tools answer only once the OMEGA Companion is connected: from the Chrome Web Store, or loaded unpacked out of `omega-omega/targets/extension/packaged/chrome/raw/` (above). The store listing does not exist yet, so today the unpacked load is the only way in. Until [#927](https://github.com/omegajs-dev/omega/issues/927) the server lived in `@omega.js/manager`'s `extension/` tree, which that package never publishes: the upstream could not start on any install but a monorepo checkout, and the sibling-package fallback hid it here.
