# Dependency updates (`omega update`)

One shared implementation (`@omega.js/devkit/update`) behind every framework's `omega update` verb, thin wiring in web/desktop/extension (router commands), backend (colon-style command class), and the manager (brand-root fan-out). Semantics mirror Ian's `npu out` (node-power-user): report every dependency, install the safe set, and take no release your own npm would refuse as too new.

`omega update` acts by default, like `omega deploy`: a bare run prints the report, then installs. `omega update --dry-run` prints the same report, installs nothing, and ends on what a real run would take: `⊘ Dry run: would install <name>@<version>, ...`, or `Nothing to install.`

## The report (every run)

For each dependency of the target's `package.json` (prod + dev, grouped):

| Column | Meaning |
|---|---|
| Current | the base version in `package.json` (`^1.2.3` → `1.2.3`) |
| Installed | the physical `node_modules` copy (nearest, climbing — npm hoists in brand monorepos) |
| Wanted | highest published version satisfying the range (npm-outdated semantics) |
| Latest | the registry `dist-tags.latest` |
| Bump | `patch` / `minor` / `major`, from Current to Latest. `major` is any [breaking release](#installing-a-bare-run), so a 0.x minor counts |
| Released | Latest's publish date + age in days |
| Status | `QUARANTINED` when your npm [would refuse](#your-npm-decides-the-wait) the newest release this run may take, or Latest, and that release is not already installed. `QUARANTINED, takes <version>` names the release the run installs all the same |

Only rows needing attention print; a fully-current tree reports one line. Rows sort prod-first.

**The registry is the one npm is set to**: `npm_config_registry` in the environment, else `registry.npmjs.org`. npm hands a registry set in an `.npmrc` down under that name to everything it starts, `npx omega update` and an npm script included, so a private registry needs no setting of omega's own. The read is the package's whole document, since npm's short form carries no publish dates.

- An unpublished package reports `not on the registry (unpublished?)` instead of a version row.

**`file:`/`link:`/git specs are SKIPPED** with a dim note: they have no registry story. In the local era every brand's `@omega.js/*` dep is a `file:` spec, so the verb never touches the linked frameworks.

## Installing (a bare run)

- Default tier is **non-breaking**: each dep rides to its highest non-breaking version, and what is held is listed.
- **What breaks** has one rule, `isBreaking`: the first number that is not 0 moved. So 1.4 to 2.0, 0.16 to 0.18 and 0.0.1 to 0.0.2 all break. In the `@omega.js/*` family only a new first number does, since `omega update` is that family's one mover (below).
- **Breaking releases are never auto-applied**: they are listed as held; `--major` opts in explicitly, up to the registry's `latest` tag.
- **A dependency is written back in the shape its manifest held**: an exact pin stays exact, `~` stays `~`, `^` stays `^`. Any other shape (`1.x`, `>=1.2.0`, `*`) takes npm's own prefix.
- npm applies a save flag to a whole command, so each group (dev deps take `--save-dev`) and each shape installs in its own pass.

### One way for every install

- Every install omega runs on a computer starts through one function, `installWords` in `@omega.js/devkit/safe-install`, which takes the first tool it finds:

| On the computer | How the install starts | What checks it |
|---|---|---|
| npu | `npu install` | Socket Firewall, which npu runs itself, and npu's own wait of 7 days |
| `sfw` (Socket Firewall), no npu | `sfw npm install` | Socket Firewall: a package known to be harmful is blocked |
| Neither | `npm install` | Nothing. One warning says so |

- That covers `omega update`, `omega i local` and `omega i live`, `omega onboard`, the installs of `omega manage`, the lock of a deploy's [pack step](deploys.md#the-pack-step), and a package omega needs beside it, such as Electron.
- A run on GitHub installs with `sfw npm ci`, and omega's MCP router installs with plain npm at its first start, before any package is there to load.

## Your npm decides the wait

- A brand-new release may be a compromised one, so npm can be told to wait some days before it takes one. Omega sets no wait of its own. It asks your npm from the brand root, before each report, and holds what that npm would refuse.
- **Two npm settings make the wait**, written in your own `~/.npmrc`, in the brand's `.npmrc` or in npm's file for the whole machine:
  - `min-release-age`: how many days a release waits. npm 11.10 is the first to hold it. An age of 0 is no wait.
  - `min-release-age-exclude`: the packages that skip the wait. npm 11.17 is the first to read it. Omega matches an exact name or a `<scope>/*`, and holds a package that only another pattern names.
- npm's `before`, a date, holds every release published after it. With both a date and an age set, omega reads the date. npm goes by the one from the stronger source, a brand's `.npmrc` over your own, so the two can differ.
- **With npu on the machine, npu is asked**, since it does the install. It adds 7 days of its own, so a release can read `QUARANTINED` with nothing in your npm settings.
- With no wait set, nothing is held, and the `Released` column still names each release's age.
- When the newest release the run may take is held, the run takes the highest older one that is newer than the installed copy. With none, the package stays.
- One function, `isHeld`, is the rule, and one, `pickTarget`, makes the pick, so the report, a dry run and an install give the same answer.
- **`--force-fresh` passes the wait for one run**: omega asks nothing, holds nothing, and ends each install in `--min-release-age=0`.
- A question npm fails stops the run with npm's own message, before any install.
- Every other install omega runs passes no age either: npm, or npu, reads its settings there by itself. So with npu on the computer `omega i live` waits too, on the day of a release: `min-release-age-exclude[]=@omega.js/*` in your own `~/.npmrc` lets omega's packages through, with npm 11.17 or later.
- A version the lock already names stays, whatever its age. So a linked brand that locked a young release of its own can deploy.

## The @omega.js family is pinned, and `omega update` is its ONE mover ([#794](https://github.com/omegajs-dev/omega/issues/794))

Every `@omega.js/*` spec the manager writes into a brand is an EXACT pin, never a
caret: `"@omega.js/manager": "0.50.0"` at the brand root, `"@omega.js/<framework>":
"0.50.0"` in each target, all at the manager's own version (the family ships
lockstep — [publishing.md](publishing.md)). A caret would let one target float
ahead alone on somebody's `npm update`, which is how a brand ends up serving two
copies of `@omega.js/client` and validating one omega.json5 with two validators.

Pinned, the only thing that moves a brand is `omega update` at the brand
ROOT (`--dry-run` reports and installs nothing), and it moves every target — and
the root's own manager pin — together. The install writes an `@omega.js/*` dep with
`--save-exact` by name, so the mover never un-pins what it just moved, and a
family range somebody typed by hand heals to the exact pin. Every other
dependency keeps the shape it had ([above](#installing-a-bare-run)).

- A brand moves to a family release the day it ships, unless [your npm waits](#your-npm-decides-the-wait). With `@omega.js/*` on its `min-release-age-exclude` list, the family moves that day and everything else still waits.
- **Every other command only says that a newer omega is out**, on all four targets, and installs nothing: `omega 0.58.0 is out, and this target has 0.57.0. To move every target: npx omega update at the project's root.` For a breaking release the command in it is `npx omega update --major`.
  - `omega deploy` says it as the first step of its precheck, and goes on with the version that is there.
  - `omega dev` and `omega test` say it when the answer comes. They never wait for it, and a run that ends sooner says nothing.
  - A linked brand, a current one, and a release your npm would hold say nothing. The look asks npm what it holds only when something newer is out, and gives up after 10 seconds.
  - With no answer, `omega deploy` warns, since it needs the network anyway, and `omega dev` and `omega test` say nothing.

The manager's boot check enforces the other half: a brand whose installed
versions have drifted is refused before any service or dev leg runs
([../manager/brand.md](../manager/brand.md)). The local era is untouched — a
`file:` spec has no registry story, so the verb skips it and the boot check
exempts it. `omega i live` (the publish-day flip back off `file:` specs) writes
the same exact pin ([local-dev.md](local-dev.md) § API surface).

## Brand root

`omega update` at a brand root (manager) fans out over the brand's targets, cp251's deploy fan-out shape: same target discovery, same `--target=<name>[,<name>]` picker ([#780](https://github.com/omegajs-dev/omega/issues/780)), every other flag forwarded verbatim, each target answering through its own framework's `update` verb. Unlike deploy, targets are **independent**: one failing target never blocks the rest (any failure still exits 1). The brand-root shell `package.json` rides the walk as its LAST leg ([#794](https://github.com/omegajs-dev/omega/issues/794)), scoped to the one `@omega.js/*` dependency it carries (`@omega.js/manager`) and run in-process through the same devkit implementation (there is no framework bin at the root to spawn; it would dispatch straight back into this command). A brand's own root tooling is never touched, and a picked run (`--target=`) skips the root, because the picker names targets. Without that leg a manager-behind brand could never heal itself: the boot check would refuse every verb, and the fix it names would move every target except the one that was wrong.

**The by-hand steps.** After the "Update summary", a real install that moved the root's `@omega.js/manager` pin names the entries of the breaking-changes register ([breaking-changes.md](breaking-changes.md)) the brand crossed. An entry is due when its heading date is on or after the day the version the brand moved FROM was published, read from the registry `time` map the report already holds; the same day counts, since naming an entry already applied costs one line. The block reads the register from disk after the install, so it is the new version's copy:

```
By-hand steps since 0.54.1 (2):
  <date>: <title>
  <date>: <title>
Each entry's step is in: <brandRoot>/node_modules/@omega.js/manager/docs/shared/breaking-changes.md
```

Entries print newest first, each title without its issue link. When the old version's publish day is unknown, the block is one line, `By-hand steps for every shape OMEGA changed since <from>: <file>`. A dry run, a run that did not move the manager pin, or a move with no due entry prints no block. The parse, the block and the register path `omega migrate` also ends on live in the manager's `src/lib/breaking-changes.js`.

## Monorepo root

- `npx omega update` at the omega monorepo root updates omega's own packages: every workspace package under `packages/`, then the root's own `package.json`. No package has an `update` script; each one runs `runUpdate` in process on its folder, with the same flags.
- `--target=<name>[,<name>]` picks packages, by folder or by full name, and skips the root. A name that is no package is refused before anything runs.
- A dependency that is itself a package of the monorepo gets no lookup and no row.
- Every package installs from the one root, so npm is asked [what it holds](#your-npm-decides-the-wait) once for them all. A question it fails ends the run before the first package.
- One failing package never stops the rest, and any failure exits 1. A stop ends the run.
- Inside a package the verb refuses, naming `npx omega update --target=<package>` at the root.

## Testing

- The devkit suite (`packages/devkit/test/commands/update.test.js`) reads a real registry on a loopback port, `startRegistry` from `@omega.js/devkit/test/loopback-registry`, set through `env` as npm's own is. `install/npm-registry.test.js` beside it proves an `.npmrc` through a real `npm run`.
- Its publish dates are set relative to now, and a run is handed what npm holds (`hold`), so no setting of the machine reaches a case.
- The install is recorded (`execFn`, with the `route` it goes: `npu`, `sfw` or `npm`), since a real one takes minutes and the network. The cases named `through real npm` run one, against tarballs the loopback registry serves and on a user file of their own.
- A case whose npm has to read a `min-release-age-exclude` list skips on one older than 11.17, naming the version.
- The manager's fan-out test spawns fixture framework bins, and each framework's own test pins its wiring.
