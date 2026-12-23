# Dependency updates (`omega update`)

One shared implementation (`@omega.js/devkit/update`) behind every framework's `omega update` verb, thin wiring in web/desktop/extension (router commands), backend (colon-style command class), and the manager (brand-root fan-out). Semantics mirror Ian's `npu out` (node-power-user): report every dependency, install the safe set, and never trust a brand-new release.

`omega update` acts by default, like `omega deploy`: a bare run prints the report, then installs. `omega update --dry-run` prints the same report and installs nothing.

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
| Status | `QUARANTINED` when the newest release this run may take, or Latest, is younger than `--min-age` days (default **7**), is not already installed and is not on the allowlist. `QUARANTINED, takes <version>` names the release the run installs all the same |

Only rows needing attention print; a fully-current tree reports one line. Rows sort prod-first.

**The registry is the one npm is set to**: `npm_config_registry` in the environment, else `registry.npmjs.org`. npm hands a registry set in an `.npmrc` down under that name to everything it starts, `npx omega update` and an npm script included, so a private registry needs no setting of omega's own. The read is the package's whole document, since npm's short form carries no publish dates.

**Quarantine (supply-chain caution, npu's `--min-age` semantics):** a release published < 7 days ago may be a compromised publish, so it is flagged and **excluded from the install**. `--min-age N` changes the window; `--min-age 0` or `--force-fresh` disables it for every package in the run.

- When the newest release the run may take is too young, the run takes the highest older one that is newer than the installed copy. With none, the package is held.
- One function, `pickTarget`, makes that pick, so the report, a dry run and an install give the same answer.

**The allowlist:** one list names the packages the quarantine never holds, `QUARANTINE_EXEMPT` in `packages/devkit/src/update.js`, and it is the only place a package is named as exempt. An entry is an exact package name or a `<scope>/*` pattern; today it holds `@omega.js/*` and `workkit-core`, the test runner the framework packages depend on. An exempt package is never `QUARANTINED` in the report and never held at install, whatever its age, while every other package keeps the hold in the same run. One helper, `isHeld`, is the age rule: the report row and the install selection both call it. The report's legend names the exempt set. Unpublished packages (the pre-publish `@omega.js/*` set) report `not on the registry (unpublished?)` instead of a version row.

**`file:`/`link:`/git specs are SKIPPED** with a dim note: they have no registry story. In the local era every brand's `@omega.js/*` dep is a `file:` spec, so the verb never touches the linked frameworks.

## Installing (a bare run)

- Default tier is **non-breaking**: each dep rides to its highest non-breaking version, and what is held is listed.
- **What breaks** has one rule, `isBreaking`: the first number that is not 0 moved. So 1.4 to 2.0, 0.16 to 0.18 and 0.0.1 to 0.0.2 all break. In the `@omega.js/*` family only a new first number does, since `omega update` is that family's one mover (below).
- **Breaking releases are never auto-applied**: they are listed as held; `--major` opts in explicitly, up to the registry's `latest` tag.
- **A dependency is written back in the shape its manifest held**: an exact pin stays exact, `~` stays `~`, `^` stays `^`. Any other shape (`1.x`, `>=1.2.0`, `*`) takes npm's own prefix.
- Installs run through **`npu install`** when npu is on the machine (Socket supply-chain firewall); otherwise plain `npm install` with a loud warning. npm applies a save flag to a whole command, so each group (dev deps take `--save-dev`) and each shape installs in its own pass.

## The lock refresh waits too

- A lock that omega writes takes no release younger than the 7 days either, except one on the allowlist, so a dependency of a dependency cannot land minutes after its publish.
- `releaseAgeFlags()` in `packages/devkit/src/update.js` turns the window and the allowlist into npm's flags: `--before=<7 days ago>`, then one `--min-release-age-exclude=` per entry.
- `omega i local` and `omega i live` pass them to their install and to the lock refresh ([local-dev.md](local-dev.md)), and a deploy's pack step to its lock refresh ([deploys.md](deploys.md#the-pack-step)).
- A version the lock already names stays, whatever its age.
- npm before 11.17 ignores the exclude list, so its install fails in the week after a release of an exempt package, naming the package and the date.
- A brand that took a young release with `--force-fresh` and is linked cannot deploy until that release has aged: the pack step starts with no lock, and npm names the package. The way out is `omega i live`, since an unlinked brand ships its own lock.
- A first install, `omega update`'s own installs and the manager's brand-root `npm install` pass no such flag.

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

The family is on the quarantine allowlist (`QUARANTINE_EXEMPT`, above), so a
brand moves to a family release the day it ships, without `--force-fresh`, and
a third-party dependency in the same run stays held until it has aged.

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
- One failing package never stops the rest, and any failure exits 1. A stop ends the run.
- Inside a package the verb refuses, naming `npx omega update --target=<package>` at the root.

## Testing

- The devkit suite (`packages/devkit/test/commands/update.test.js`) reads a real registry on a loopback port, `startRegistry` from `@omega.js/devkit/test/loopback-registry`, set through `env` as npm's own is. `install/npm-registry.test.js` beside it proves an `.npmrc` through a real `npm run`.
- Its publish dates are set relative to now, so the age rule runs on the real clock.
- The install is recorded (`execFn`, `hasNpu`), since a real one takes minutes and the network. One case runs real npm, against tarballs the loopback registry serves, and holds the pin to its shape.
- The manager's fan-out test spawns fixture framework bins, and each framework's own test pins its wiring.
