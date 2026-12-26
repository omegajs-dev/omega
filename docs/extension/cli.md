# CLI

`npx omega <command>`: bins `omega`, `omg`, `mgr` (all the same context-aware dispatcher; the per-framework `omega-extension` bin is gone, [#877](https://github.com/omegajs-dev/omega/issues/877)).

## Commands

| Command | Aliases | Purpose |
|---|---|---|
| `build` | `-b`, `--build` | Production build: clean, then the gulp `build` task with `OMEGA_BUILD_MODE=true` set in-process. The verb OWNS the pipeline — the synced `build` project script is the thin `omega build` alias, so the verb never shells back to it ([#81](https://github.com/omegajs-dev/omega/issues/81)) |
| `clean` | `-c`, `--clean` | Empty `dist/`, `packaged/` and `.temp/` |
| `install` | `-i`, `i`, `--install` | Install peer deps (gulp, etc.) |
| `deploy` | `-d`, `--deploy` | Dispatch the extension's CI publish workflow — `publish.yml` standalone, the composed `<target>-publish.yml` inside a brand monorepo ([defaults.md](defaults.md#brand-monorepos); see docs/shared/deploys.md in the Omega repo) |
| `test` | `-t`, `--test` | Run the target's own test suites; `--scope=framework` runs the framework's shipped suites against it, `--scope=all` both. A path or quoted glob, read from the folder the command runs in, picks files; `--filter` matches test names; `--extended` enables real-external-API tests. See [test-framework.md](test-framework.md). |
| `update` | `-u`, `--update` | Dependency freshness (installed/wanted/latest + patch/minor/major, a release your own npm would refuse as too new QUARANTINED). A bare run installs the non-breaking non-quarantined set, through npu, else Socket Firewall, else plain npm with one warning; `--dry-run` installs nothing and names what a real run would; `--major` opts into breaking; `--force-fresh` passes your npm's wait for one run. `file:` specs skipped. Shared devkit implementation: see docs/shared/updates.md in the Omega repo. |
| `version` | `-v`, `--version` | Print @omega.js/extension, Node, peer-dep versions |
| `help` | `-h`, `--help` | Command listing (router built-in, generated from this table's live aliases) |

## Entry point

[bin/omega](../../packages/extension/bin/omega): the devkit `omega-bin` dispatcher, which runs [src/cli-run.js](../../packages/extension/src/cli-run.js), the argv shim (`@omega.js/devkit/argv`) that loads [src/cli.js](../../packages/extension/src/cli.js).

[src/cli.js](../../packages/extension/src/cli.js) owns only the alias table and the commands directory — dispatch (positional/flag alias resolution, command loading, error surfacing) is the shared devkit router (`createCliRouter`, vendored into `dist/vendor/devkit/cli-router.js` at prepare time). The returned Main class exposes the resolved dispatch table as `Main.config` for structure tests.

## Adding a new command

1. Create `src/commands/<name>.js` exporting `async function (options) { /* ... */ }`
2. Add to the `aliases` table in [src/cli.js](../../packages/extension/src/cli.js):
   ```js
   aliases: {
     clean:   ['-c', '--clean'],
     deploy:  ['-d', '--deploy'],
     <name>:  ['-x', '--<name>'],
   },
   ```
3. Optionally add to `projectScripts` in [package.json](../../packages/extension/package.json) so consumers get a wrapper npm script from the scaffold every verb runs.
4. Document under this page.

## Command options

The argv parse (devkit's `parseArgv`) reads `--foo bar` and `--foo=bar` into `options.foo`. Positional args go into `options._[]`. Each command reads what it needs:

```js
// src/commands/test.js
module.exports = async function ({ env = process.env, ...options }) {
  // `--scope`, `--filter` and the paths, by devkit's one opening of a test run; null once it printed a refusal
  const asked = openTestRun(options, { root: cwd, logger, place: selfTest ? 'package' : 'target', pool: POOL, extendedLines: EXTENDED_MODE_LINES, env });
  if (asked === null) return exitFlushed(1);
  const { scope, paths, filter } = asked;
  // ...
  exitFlushed(await runScopes({ scope, own: selfTest, targetRoot, frameworkRoot: PACKAGE_ROOT, paths, filter, pool: POOL, env, log, prepare }));
};
```

## Env var conventions

Commands read `OMEGA_`-prefixed env vars for behavior switches (one exception: `TEST_EXTENDED_MODE` is deliberately unprefixed, the SAME name across all OMEGA frameworks):

| Env | Used by | Purpose |
|---|---|---|
| `OMEGA_BUILD_MODE=true` | gulp tasks | Production build mode |
| `OMEGA_IS_PUBLISH=true` | gulp/package | Also publish to extension stores after packaging |
| `OMEGA_LOG_FILE` | gulp + test runners | Override the stdout/stderr tee path, or `false` to disable (see [logging.md](logging.md)) |
| `TEST_EXTENDED_MODE=true` | test runners | Run tests that hit REAL external services (`--extended` is the CLI shorthand; see [test-framework.md](test-framework.md)) |
| `OMEGA_TEST_BOOT_PROJECT` | test/boot | Override project root for boot tests |
| `OMEGA_TEST_BOOT_DIR` | test/boot | Override extension dir directly |
| `OMEGA_LIVERELOAD_PORT` | gulp/serve | WebSocket port (default 35729) |

## See also

- [build-system.md](build-system.md) — `gulp` is what most CLI commands ultimately invoke
- [test-framework.md](test-framework.md) — `npx omega test` command surface
- [defaults.md](defaults.md) — every verb's `ensureTarget()` invokes the defaults task
