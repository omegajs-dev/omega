# Defaults System

- `src/defaults/` is the starter template that @omega.js/extension copies into consumer projects on the first verb they run (`ensureTarget()`).
- It mirrors a "fresh @omega.js/extension project": manifest, views, components, config, .gitignore, etc.

## How it works

1. During @omega.js/extension's own build (`prepare-package`), files in `src/defaults/` are copied to `dist/defaults/`.
2. On every consumer verb, the `gulp defaults` task scaffolds files from `dist/defaults/` into the consumer's project root — dispatch runs through the shared devkit defaults engine (`applyDefaults`, vendored into `dist/vendor/devkit/`).
3. File behavior (overwrite, skip, template, rename, merge) is controlled by `FILE_MAP` in [src/gulp/tasks/defaults.js](../../packages/extension/src/gulp/tasks/defaults.js) — minimatch patterns, last-match-wins.

## FILE_MAP rules

```js
const FILE_MAP = {
  'src/**/*':            { overwrite: false },      // never overwrite user code
  'hooks/**/*':          { overwrite: false },      // never overwrite hooks
  '_.gitignore':         { mergeLines: true },      // marker-section merge (rename is an engine built-in)
  'test/README.md':      { mergeLines: true },      // generated doc: Default from the source, the project's notes under Custom
  'config/omega.json5':  { overwrite: true, merge: true },  // JSON5 defaults merge
};
```

- **`.nvmrc` is not in the tree.**
  - In a standalone project `ensureTarget()` writes it, and `devEngines.runtime` in `package.json`, from the config's `node.toolchain`.
  - A brand target gets neither: its brand root carries both.
  - The publish workflow's `NODE_VERSION` (`{{ versions.node }}`) renders from the same key.
- **Two kinds of file render at scaffold time**, through the `template` rule with this run's values:
  - the workflow files take `{{ versions.node }}` and `{{ githubSecrets }}`, in the brand root's composed copy too;
  - `config/messages.json` takes `{{ extension.name }}` and `{{ extension.description }}`, once: after that the file is the project's.
  - `config/description.md` keeps its `{{ brand.name }}` in the project. The package task resolves it at build time, so the store listing follows a later change of the config.
- **`AGENTS.md` is not in the tree.** After the engine runs, devkit's one AGENTS.md builder gives a standalone project root the same file a brand root carries and keeps a brand target free of one ([agent-docs.md](../shared/agent-docs.md#maintenance)).

## Rule types

| Rule | Behavior |
|---|---|
| `overwrite: false` | Never replace if the file exists in the project. Default for `src/**`. |
| `overwrite: true` | Always overwrite — for files @omega.js/extension owns (writes are skipped when byte-identical). |
| `skip: bool\|function` | Never process — `(item) => boolean` for dynamic decisions. |
| `template: data` | Render `{{ key.path }}` tokens with `data` (tolerant — unknown keys survive). |
| `merge: true` | JSON5 defaults merge — consumer values and consumer-only keys survive, framework template provides shape. |
| `mergeLines: true` | OMEGA marker-section merge (`Default Values` framework-owned / `Custom Values` consumer-owned). |
| `name`/`path: function` | Rename / re-destination on copy. |

Engine built-ins (no rule needed): `_.foo` → `.foo` renames, `.gitkeep` creates the directory without copying the file, `.DS_Store` never copies, archive dirs (non-final `_x` segments) never ship, and every write is skipped when the content is unchanged.

## Brand monorepos

When the target sits inside a brand monorepo (`{brand}/targets/{target}` — the `@omega.js/config` seed mode), `scaffoldDefaults` adjusts the map: the local-layer `config/omega.json5` is skipped (the brand root's `targets.*` is the home), per-target docs retire to the brand root, and **`.github/**` never scaffolds**. GitHub executes workflows from the REPO ROOT's `.github/workflows/` only, so a per-target copy is dead on arrival — no CI build, no store publish, silently ([#265](https://github.com/omegajs-dev/omega/issues/265)).

Instead, setup composes the framework's workflow into the brand root as `.github/workflows/<target>-<workflow>.yml` (`extension-publish.yml`) via the shared devkit `ci-workflows` module:

- every `run:` step that follows its job's `actions/checkout` is scoped to the target (a per-step `working-directory: targets/extension`), while `uses:` actions still run at the repo root, which is what checkout wants. Per step, not a workflow-level `defaults.run.working-directory`: that also scopes the steps running BEFORE the checkout (the git config step), where the target dir does not exist yet — the job dies on step 1;
- an action's inputs ignore `working-directory:` entirely, so the path-bearing ones on post-checkout `uses:` steps are rewritten to the target dir from an explicit per-action table (`actions/cache`/`upload-artifact`/`download-artifact` `path`), as are `hashFiles()` patterns, which glob from the workspace root wherever they sit. The extension template uses none of them today: it carries only checkout and setup-node, so its composed file differs from the template by the `working-directory:` lines alone;
- each target gets its own concurrency group, so one target's deploy never cancels another's;
- the file is regenerated from the template on every setup — a rerun updates that one file and can never duplicate a job;
- a target-level copy left by a standalone scaffold is deleted by its first line, `# GENERATED by the omega standalone scaffold. Do not edit.` (devkit's `STANDALONE_MARK`, which every standalone workflow carries), even when edited by hand; a copy with no mark is KEPT with a warning that it carries no omega mark, naming the composed file to compare it against.

Scoping is by working directory, not a `paths:` trigger filter: OMEGA workflows carry no push triggers by design (deliberate deploys), and a path filter on a dispatch-only workflow filters nothing. `omega deploy` dispatches the composed name in a brand, the plain `publish.yml` standalone.

## Why the underscore prefix?

Files like `_.gitignore` are stored with a `_` prefix in `src/defaults/` so they don't interfere with @omega.js/extension's own development and so npm's tarball filter doesn't drop them. The engine strips the leading `_` on copy.

## Adding a new default

1. Drop the file under `src/defaults/<path-where-it-goes-in-the-consumer>`
2. If it needs special handling, add an entry to `FILE_MAP` in [tasks/defaults.js](../../packages/extension/src/gulp/tasks/defaults.js)
3. Run `npm run prepare` to refresh @omega.js/extension's `dist/`
4. Verify in a fresh consumer project: `mkdir test-consumer && cd test-consumer && npm i ../@omega.js/extension && npx omega build`

## Why this exists

- Consumers shouldn't have to hand-author boilerplate (manifest, sample views, sample SCSS, sample background.js, .gitignore). The defaults system seeds a working extension on the first verb. Same idea as `create-react-app` or `vite create`, just integrated with @omega.js/extension's CLI.

When @omega.js/extension ships a framework improvement (e.g. a better default popup template), bumping @omega.js/extension in a consumer + running any verb again pulls the improvements WITHOUT overwriting user changes (because most `src/**` entries are `overwrite: false`).

## See also

- [cli.md](cli.md) — every verb's `ensureTarget()` invokes the defaults task
- [build-system.md](build-system.md) — gulp tasks pipeline
