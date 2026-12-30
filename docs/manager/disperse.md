# The disperse service: the keys go to GitHub

- A deploy builds on GitHub's computer, which has no `.env`. So the keys a target needs stand in the brand's source repo, as its Actions secrets.
- `disperse` sends them, and deletes the ones there that omega sends for no target. It runs right after `ai`, the last service that asks for a key or makes one, so a key typed or made anywhere in a walk goes out in that same walk.
- Each deploy sends its target's keys too, before it starts the build ([deploys.md](../shared/deploys.md)). This service brings a brand up to date with no deploy.

## What it reconciles

One operation, `secrets`, once for each target of a framework:

- It takes the target's composed `.env`, the brand's lines over its company's, and sets each key as a secret of `<brand.id>-omega`. The one function that does it is `publishTargetSecrets` (`@omega.js/devkit/target-secrets`), which every deploy's precheck calls too.
- **A target that still owes a key sends nothing, and the step warns with each key's name.** Half a set of signing keys makes a build nobody can install. The run goes on and ends with 0, and the deploy of that target refuses until the key is there.
- **Any other refusal is an error**, such as a signing file whose path leads out of its folder.
- **A key GitHub refuses is an error too**, with the target, the key and `gh`'s own reason. The other keys of that target are sent.
- Either way the next target is still tried. No line holds a value.
- A custom target is passed over: omega does not know which keys it needs.
- A dry run names the keys it would send, and sends none.

### The old keys at GitHub

- Once every target has been tried, the old keys go, all in one change that names each.
- **Every Actions secret of the repo that omega sends for no target is deleted, one you set by hand too.** What stays, and when nothing is deleted: [deploys.md](../shared/deploys.md#what-github-keeps-of-your-keys).
- A key that this computer lacks and something still needs stays. The step warns, naming each with the `gh secret delete` line.
- When GitHub refused a key above, nothing is deleted: the old one may be what the deploys still work by.
- A dry run plans the change. A refused delete ends the command with 1, as any refused change does.

## When it does nothing

- With no `repo.owner` in the config: there is no repo to send to.
- With `gh` not signed in: a run with no terminal skips it, and the summary names `GH_TOKEN`. In a terminal it is an error ([repo.md](repo.md#credentials)).
- When the source repo is not on GitHub, because the [`repo`](repo.md) service was refused, or when this checkout has no remote there: one line says so.
- During `omega dev`: its walk is local work alone.

To send the keys alone: `npx omega manage --service=disperse`. With `--dry-run` it names what it would send and delete.

## What it never carries

- **The config**: every target reads `config/omega.json5` itself.
- **A target's `.env`**: each verb works it out from the brand's and the company's as it starts.
- **Signing files**: they are read where they are, in `.omega/certificates/apple/`, the brand's own first and then its company's. A copy in a target could go stale, and a build would sign with it without a word.
  - The folder, its two levels and who writes it: [certificates.md](certificates.md). Where each file is kept: its row of [the env schema](../shared/config.md#what-a-row-says-of-a-file-a-sign-in-or-a-permission).
  - What `validate-certs` judges: [the desktop guide's signing section](../desktop/index.md).
  - What refuses to ship unsigned: [deploys.md](../shared/deploys.md).
