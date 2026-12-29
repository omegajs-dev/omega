# The testing service — health checks after the walk

The `testing` service runs LAST: per-target health checks after every other service has had
its pass. Local checks read the repo; live checks fetch the deployed brand. A dry run never
touches the network — every live check prints a "would" line instead.

## What it checks

| Target | Checks |
|---|---|
| `web` | `package.json`, `dist/index.html`, the installed framework version vs npm latest, and a homepage fetch. Once the homepage is live, a brand with a brandmark, its own or its company's (`assets/logo/brandmark.svg`, which the web build derives these from), also gets `/favicon.ico` and `/assets/images/brand/brandmark.png` fetched; a miss fails naming the URL. |
| `backend` | `package.json`, `firebase.json`, the staged `dist/` build output, the installed framework version vs npm latest, and API health + the deployed version (skipped for a shared Firebase project). |
| every target | `package.json`, and the framework version when declared. |
| repo-level (once) | A clean working tree, and the latest GitHub Actions run (only with a `repo` block naming `repo.owner`). |

- **An API that turns everybody away fails its health check**, with the reason and the commands, on a computer with no deploy record too. The backend's 403 `Not at this address` says that its [edge key](edge.md#the-edge-key) did not come along.
  - Behind Cloudflare the key is not sent: `npx omega manage`, then `npx omega deploy`.
  - With a DNS record that is not behind Cloudflare: `npx omega manage --service=cloud`, which puts it there or says what else to do.
- **`<target>: visitor addresses`** runs once the API of a backend answers, for a brand on a domain of its own that gets [an edge key](edge.md#the-edge-key).
  - It passes when Cloudflare and the live backend hold the same key, and warns with the commands to run when they do not.
  - It is a note while the API's DNS record is not behind Cloudflare, whether the live backend holds a key or none: the key waits for that.
  - It asks as an admin, with the `OMEGA_ADMIN_KEY` of the brand's `.env`. A backend that does not tell is a note too.

Results roll up honestly: any failed check makes the service an error, any warning makes it
warned. The output shape matches omega-manager's testing service, so the run summary's
drill-down works unchanged.

## Config

No config of its own; it reads the brand's targets, `repo.owner`, and
`cloud.shared`.

## How the manager's own suites run

- No case of the service's suites leaves the machine. Two things come in through `options`, since what they reach is live ([Allowed stand-ins](../shared/testing.md#allowed-stand-ins)):
  - `fetch` takes the brand's own addresses to a real local HTTP server (`test/lib/live-site.js`). A network failure there is a really dropped connection, and the retries wait their real time;
  - `exec` stands in for `npm view`, `gh` and `git`.
- **What a visitor gets after each step around the edge key** is walked on the real steps, by `test/lib/edge-walk.js`. The zone is kept in memory, and the live backend is a server on this machine.
  - `throughCloudflare(answer)` of `test/lib/live-site.js` marks an answer as one that came through Cloudflare.
- **The services that keep records in Firebase run on real emulators.** Chat, forms, email, server, directory, the brand account, the image pipeline's MrLogo case and the migrations each boot Firestore and Auth once per suite file (`startEmulator` from `@omega.js/devkit/test/firebase-emulator`).
  - Every case takes a Firebase project of its own there (`test/lib/emulator-projects.js`), and production's own clients run from a service account file on.
  - Google's token exchange has no emulator, so the helper answers it.
  - Each such suite declares `{ skip: needs('firebase', 'java') }` on its `describe`, so on a machine with no firebase CLI or JVM the file fails, naming the missing tool (a cloud session skips instead).
- **Which stand-in for a signed-in tool**: `test/lib/fake-gh.js` and `fake-claude.js` where the code reads one account or machine over several commands, and devkit's `recordTools` ([devkit/index.md](../devkit/index.md#test-modules-srctest)) where the case sets single commands' answers or checks the words, env or stdin each was sent.

## Gotchas

- **A custom-mode backend has no `firebase.json`** to demand
  ([#584](https://github.com/omegajs-dev/omega/issues/584)): that is the one Firebase-only
  check, noted with its reason instead of failed. The staged `dist/` check still runs — a
  custom backend builds like any other.
- **Not ported from omega-manager**: the `build.json` check (a UJM artifact — `@omega.js/web`
  has no build manifest) and the stash check (nothing stashes in the new update service).
  GitHub Actions is repo-level here, because a brand is one repo.
