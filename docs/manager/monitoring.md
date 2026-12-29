# The monitoring service — one Sentry project per target

The `monitoring` service (Sentry provider) creates one error-monitoring project per
target, a custom one too, and lands each project's DSN in the brand's
config. It has no cross-service dependencies: its own API, its own token.

The cross-framework error-reporting contract — the doctrine, the switches, the release tags,
the capture seams — is [monitoring.md](../shared/monitoring.md); this file is what the manage
walk provisions.

## What it reconciles

- **`projects`** — resolves the org (config wins, else the token's one visible org, written
  back to `monitoring.providers.sentry.org`) and the team, then ensures one project per
  target. With the team refused, no project is made.
  - The brand's team is made even when each of its projects exists under another team.
  - Teams and projects are asked for by their slugs, so each is found however many the account holds.
- **`dsn`** — each project's client-key DSN written to
  `targets.<name>.monitoring.providers.sentry.dsn`
  ([#425](https://github.com/omegajs-dev/omega/issues/425)) through the comment-preserving
  writeback. DSNs are PUBLIC by design and schema-pinned, so config is their home; only the
  auth token is a secret. The resolved value always wins — a hand-set stale DSN is drift and
  gets patched — and a converged rerun leaves the file byte-identical.

## One team per brand, one project per target

- **The company is one Sentry organization, each brand a team in it, and each target a project of that team.** They are the three levels of Google Analytics: account, property, stream.

| | Slug | Name |
|---|---|---|
| The brand's team | `acme` | `Acme (acme.com)`, or `Acme` with no address |
| A project | `acme-web`, the brand's id and the target's name | `Acme - Website`, `- Backend`, `- Desktop App`, `- Browser Extension`, `- Mobile App` |
| A custom target's project | `acme-api` | `Acme - api`, the target's own name |

- **The names are the ones Google Analytics gets**, from one place (`src/lib/target-titles.js`), and each run corrects a name that differs. The slug never changes, so a project keeps its address and nothing that reports to it stops.
- Sentry's own pages and mails show the slug nearly everywhere, and the name on a few.
- Sentry takes 50 signs for a project's name and 64 for a team's. A long brand name is cut there, and stays whole in Google Analytics.
- **A custom target's project is of the kind `other`**, since omega does not know what runs there. Its DSN stands under that target in the config, for the target's own code to read.
- A shared team for all brands would put their projects into one long list, and one project per brand would mix the errors of its website and its backend under the same alerts.

## Config

| Key | Meaning |
|---|---|
| `monitoring.enabled: false` (or `monitoring: false`) | Skip. |
| `monitoring.providers.sentry` | The monitor is a KEY under `providers`: no entry means none chosen and the service skips. Any other key is "not a known monitor". |
| `monitoring.providers.sentry.org` | The Sentry org — resolved and written back when absent. |
| `targets.<name>.monitoring.providers.sentry.dsn` | Where each DSN lands. |

**Credential**: `SENTRY_AUTH_TOKEN`, a PERSONAL auth token. The question names every scope it needs, off [the key's row](../shared/config.md#what-a-row-says-of-a-file-a-sign-in-or-a-permission).

- The token is saved for every brand of the company ([company.md](company.md#where-an-answer-is-saved)). The organization stays in the brand that gave it, because naming it at the company would pick Sentry for each one.

## Gotchas

- **Sentry's "organization tokens" cannot create teams or projects.** They are CI-scoped; only
  a personal token works here, which is why the setup hint spells the scope list out.
- **A project with no active client key** cannot yield a DSN. The operation says to create one
  and rerun — closing that with an API call (`createProjectKey`) is a separate enhancement, not
  a wait: there is nothing to poll for.
