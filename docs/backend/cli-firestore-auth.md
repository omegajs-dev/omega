# CLI: Firestore & Auth Commands

Quick commands for reading/writing Firestore and managing Auth users directly from the terminal. Works in any @omega.js/backend consumer project (production needs the service-account chain; the emulator needs nothing).

**Which stack a subcommand hits** ([#51](https://github.com/omegajs-dev/omega/issues/51)): EVERY subcommand — reads and writes alike — targets the **emulator by default** and reaches live only with an explicit `--production`. One rule, no exceptions; `--emulator` is accepted but just names the default. Every command prints the stack it hit — the `Target: <projectId> (<stack>)` header, and again in the success line (`Document written to emulator: …`). The rule lives in one place: `src/cli/utils/target.js`.

**Run every command of this page inside the backend target.** At a brand root it takes `--target=<name>`: `npx omega firestore:get users/abc123 --target=backend`.

For log commands, see [docs/backend/cli-logs.md](cli-logs.md).

## Firestore Commands

```bash
npx omega firestore:get <path>                          # Read a document (emulator; --production for live)
npx omega firestore:set <path> '<json>'                 # Write/merge a document (emulator; --production for live)
npx omega firestore:set <path> '<json>' --no-merge      # Overwrite a document entirely
npx omega firestore:query <collection>                  # Query a collection (default limit 25)
  --where "field==value"                              #   Filter (repeatable for AND)
  --orderBy "field:desc"                              #   Sort
  --limit N                                           #   Limit results
npx omega firestore:delete <path>                       # Delete a document (emulator; --production prompts for confirmation)
```

- **`get` and `query` print a time, a place, a link, bytes and a vector as the raw database routes answer them** ([the form](firestore.md#a-time-a-place-and-a-link-as-json)). `set` reads the same form.
- So a document that `get` printed keeps each kind when `set` writes it back. The document is what stands under `data`.
- `set` writes nothing when the values of one of the five do not fit it. The error names the field: `Unreadable <type> at <the field's path>`.
- `--where` compares a text, a number, `true`, `false` or `null`. It cannot ask for a time, a place or a link.

## Auth Commands

```bash
npx omega auth:get <uid-or-email>                       # Get user by UID or email (emulator; --production for live)
npx omega auth:list [--limit N] [--page-token T]        # List users (emulator; --production for live)
npx omega auth:delete <uid-or-email>                    # Delete user (emulator; --production prompts for confirmation)
npx omega auth:set-claims <uid-or-email> '<json>'       # Set custom claims (emulator; --production for live)
npx omega auth:token <uid-or-email>                     # Mint a custom token + one-click sign-in URL (QA)
```

### `auth:token` — log in as anyone (QA)

Mints a custom token for the user and prints a URL the auth pages consume
directly (`/signin?authCustomToken=…&returnUrl=…`) — open it and the
browser IS that user. Like every subcommand it targets the
**emulator by default**; pass `--production` deliberately.

| Flag | Description |
|------|-------------|
| `--url <base>` | Website base URL for the printed link (default `http://localhost:4000`) |
| `--return <path>` | `returnUrl` after sign-in (default `/dashboard/account`) |
| `--production` | Mint against production instead of the emulator |

## Shared Flags

| Flag | Description |
|------|-------------|
| `--production` | Target the live stack instead of the emulator (every subcommand) |
| `--emulator` | Accepted for muscle memory — the emulator is already the default |
| `--yes` | Approve the question a `--production` delete asks; with no terminal and no `--yes` the delete is refused ([Questions and --yes](../devkit/index.md#questions-and---yes)) |
| `--raw` | Compact JSON output (for piping to `jq` etc.) |

## Examples

```bash
# Read a user document from the emulator (the default)
npx omega firestore:get users/abc123

# Read a user document from production (deliberate)
npx omega firestore:get users/abc123 --production

# Write to the emulator (the default)
npx omega firestore:set users/test123 '{"name":"Test User"}'

# Write to production (deliberate)
npx omega firestore:set users/abc123 '{"name":"Real User"}' --production

# Query with filters
npx omega firestore:query users --where "subscription.status==active" --limit 10

# Look up auth user by email
npx omega auth:get user@example.com

# Set admin claims
npx omega auth:set-claims user@example.com '{"admin":true}'

# One-click sign-in URL for a seeded persona (emulator)
npx omega auth:token _test.admin@playground.omegajs.dev --return /account

# Delete from the emulator (the default — no confirmation needed)
npx omega firestore:delete users/test123
```
