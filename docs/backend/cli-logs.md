# CLI: Logs Commands

Fetch or stream Cloud Function logs from Google Cloud Logging. Requires `gcloud` CLI installed and authenticated.

- **The project is the config's `cloud.config.projectId`**, else the one of the Firebase key (the target root, then the brand's `.omega/secrets/`), else the one in `.firebaserc`, else `GCLOUD_PROJECT`.
  - A `demo-` project lives on this computer alone, and so does `demo-project`, the answer when nothing names one. `logs` then says so, names where a project is set, and asks Google nothing.
- `resolveProjectId` in `src/cli/utils/project-id.js` answers it for the scaffold, `logs`, `serve`, and `auth:*` and `firestore:*` on the emulator.
- **An error ends the command with exit code 1**: no `gcloud`, no live project, a refused call or an unknown subcommand. A search that finds nothing and a tail you stop end with 0.

> Run every command of this page inside the backend target. At a brand root it takes `--target=<name>`: `npx omega logs:read --target=backend`.

## Commands

```bash
npx omega logs:read                                     # Read last 1h of logs (default: 300 entries, newest first)
npx omega logs:read --fn omega_api                         # Filter by function name
npx omega logs:read --fn omega_api --severity ERROR        # Filter by severity (DEBUG, INFO, WARNING, ERROR, CRITICAL)
npx omega logs:read --since 2d --limit 100              # Custom time range and limit
npx omega logs:read --search "72.134.242.25"            # Search the messages for a text (an IP, a uid, an error)
npx omega logs:read --fn omega_authBeforeCreate --search "<uid>" --since 7d  # Combined filters
npx omega logs:read --order asc                         # Oldest first (default: desc/newest first)
npx omega logs:read --filter 'jsonPayload.level="error"'  # Raw gcloud filter passthrough
npx omega logs:tail                                     # Stream live logs
npx omega logs:tail --fn omega_paymentsWebhookOnWrite      # Stream filtered live logs
```

- Both commands save what they read to `dist/production.log`, one entry of raw JSON per line (overwritten on each run).
- **One copy of a function serves many requests at once**, so the lines of several mix. Each line of a request carries that request's id.

**Cloud Logs vs Local Logs:** These commands query **production** Google Cloud Logging. For **local/dev** logs, read `dist/dev.log` (from `npx omega serve`) or `dist/emulator.log` (from `npx omega emulator` and `npx omega test`) directly: they are plain text files, not gcloud ([logging.md](logging.md#log-files)).

## Following one person

- A line names a person by user id, never by address or name ([logging.md](../shared/logging.md#whose-line-it-is)). So two searches tell what happened to somebody:

```bash
npx omega logs:read --since 7d --search "<uid>"         # every line about that person
npx omega logs:read --since 7d --search "<request id>"  # one request, from its first line
```

- The first finds their requests, their sign-up, payments and mails, the scheduled jobs, and what an admin did to them.
- The second takes the request's id from a line of the first. It also shows the lines from before the sign-in, which name nobody.

## Flags

| Flag | Description | Default | Commands |
|------|-------------|---------|----------|
| `--fn <name>` | Filter by Cloud Function name (see table below) | all | both |
| `--severity <level>` | Minimum severity: `DEBUG`, `INFO`, `WARNING`, `ERROR`, `CRITICAL` | all | both |
| `--search <text>` | Search each line's message for a text (an IP, a uid, an error), in a plain line and in a structured one | none | both |
| `--filter <expr>` | Raw gcloud logging filter expression (appended to built-in filters) | none | both |
| `--since <duration>` | Time range (`30m`, `1h`, `2d`, `1w`) | `1h` | read only |
| `--limit <n>` | Max entries | `300` | read only |
| `--order <dir>` | Sort order: `asc` (oldest first) or `desc` (newest first) | `desc` | read only |
| `--interval <sec>` | Polling interval in seconds | `5` | tail only |
| `--raw` | Output raw JSON | false | both |

## `--fn` Function Name Reference

- The `--fn` flag uses the **deployed Cloud Function name**, not the route path. Google's logs name a function in small letters with dashes (`omega-api`); omega turns the name you type into that one, and a raw `--filter` takes it as `resource.labels.service_name`.

**@omega.js/backend built-in functions (always deployed):**

| Function name | Type | Description |
|---------------|------|-------------|
| `omega_api` | HTTPS | Main API router: the framework's routes (GET/POST/PUT/DELETE), those of the brand's company and the MCP endpoint; a consumer route rides its own function |
| `omega_authBeforeCreate` | Auth blocking | Before user creation: disposable email blocking, IP rate limiting, consumer hooks |
| `omega_authBeforeSignIn` | Auth blocking | Before sign-in: the consumer hook and nothing else |
| `omega_authOnCreate` | Auth event | After user creation: the account's base record |
| `omega_authOnDelete` | Auth event | After user deletion: the mailing lists, the referrer's list, the conversion, the `on-delete` hook. Then it starts the job of the deletion |
| `omega_usersSignupOnWrite` | Firestore trigger | The slow work of a finished sign-up: name, referral, lists, conversion, mails, the `on-signup` hook |
| `omega_usersDeletionOnWrite` | Firestore trigger | Deletes all that is stored for [a deleted account](personal-data.md#how-the-deletion-runs) |
| `omega_backgroundJobOnWrite` | Firestore trigger | Runs a [background job](background-jobs.md) of the brand's, and omega's own `data-copy` |
| `omega_paymentsWebhookOnWrite` | Firestore trigger | Processes payment webhooks |
| `omega_paymentsDisputeOnWrite` | Firestore trigger | Processes payment disputes |
| `omega_notificationsOnWrite` | Firestore trigger | Sends push notifications |
| `omega_cronDaily` | Scheduled | Daily cron (midnight UTC) |
| `omega_cronFrequent` | Scheduled | Frequent cron (every 10 min) |

**Consumer-defined functions** use the export name from `src/index.js` (e.g., `omega.functions.items = ...` → `--fn items`).

**Quick lookup — which function to query:**
- API route errors → `--fn omega_api`
- Signup/auth blocked → `--fn omega_authBeforeCreate`
- Sign-in issues → `--fn omega_authBeforeSignIn`
- User doc not created → `--fn omega_authOnCreate`
- No welcome mail, no referral, not on the mailing list → `--fn omega_usersSignupOnWrite`
- A deleted account that left something → `--fn omega_usersDeletionOnWrite`, with `--search <uid>` ([its lines](personal-data.md#what-the-log-says))
- A background job that failed or never ended → `--fn omega_backgroundJobOnWrite`, with `--search <the job's id>`
- A data request that stays pending → `--fn omega_cronDaily` for its start, `--fn omega_backgroundJobOnWrite` for the copy, each with `--search <uid>`
- An account that still waits to be deleted → `--fn omega_cronDaily`, with `--search <uid>` ([what the night does](personal-data.md#the-night-it-runs))
- Payment not processing → `--fn omega_paymentsWebhookOnWrite`
- Cron job issues → `--fn omega_cronDaily` or `--fn omega_cronFrequent`
