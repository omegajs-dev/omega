# Model Context Protocol (MCP)

@omega.js/backend includes a built-in MCP server that exposes @omega.js/backend routes as tools for Claude Chat, Claude Code, Claude Desktop, and other MCP clients. The MCP layer is a thin wrapper over the existing @omega.js/backend API: every tool maps to a route, and authentication goes through the same request pipeline.

## Architecture

Two transport modes:
- **Stdio** (local): `npx omega mcp` — for Claude Code / Claude Desktop
- **Streamable HTTP** (remote): `POST /omega/mcp` — for Claude Chat / Claude Desktop custom connectors (stateless, Firebase Functions compatible)

## Roles

Every tool has a `role` that controls who can see and call it:

| Role | Who sees it | Tool count | Examples |
|------|-------------|------------|---------|
| `admin` | Admin key connections only | 29 | `firestore_read`, `send_email`, `cancel_subscription` |
| `user` | Authenticated users + admins | 2 | `get_user`, `get_subscription` |
| `public` | Everyone (after OAuth) | 2 | `health_check`, `get_post` |

Admin sees ALL tools. User sees `user` + `public`. Unauthenticated connections get a 401 that triggers the OAuth flow — there is no unauthenticated tool access. Defense-in-depth: even if someone calls an admin tool by name, the underlying @omega.js/backend route still rejects.

Over HTTP the connection's role is its caller's, resolved ONCE per request through `Context.authenticate()`: the admin key, or an account whose doc carries `roles.admin`, is `admin`; any other account's `api.privateKey` is `user`; a token that matches no account is `public`.

- **A caller that cannot be looked up gets a 503, never the tools of a visitor** ([the rule](common-operations.md#when-the-caller-cannot-be-looked-up)). It is a JSON-RPC error (`-32603`) that says to try again.
- **An account that is turned off gets a 401 in the same form**, `This account has been disabled. Please contact support.` ([the rule](common-operations.md#an-account-that-is-turned-off)). It is a line of the log and no error report. Every other error there is a 500.
- The admin key is looked up as an API key too, so an admin connection gets the 503 as well while the database fails.
- The token exchange below answers `server_error` with a 503 when the account cannot be read. A sign-in that is not good gets `invalid_grant` with a 401, and so does one of an account that is turned off: no key is given or made.
- Each such server fault reaches the error reports once.

## Available Tools (33)

| Tool | Role | Route | Description |
|------|------|-------|-------------|
| `firestore_read` | admin | `GET /omega/admin/firestore` | Read a Firestore document by path |
| `firestore_write` | admin | `POST /omega/admin/firestore` | Write/merge a Firestore document. `merge: false` replaces it whole, and `before` with it [loses nothing newer](firestore.md#the-raw-database-routes) |
| `firestore_delete` | admin | `DELETE /omega/admin/firestore` | Delete a Firestore document, never an account's |
| `firestore_query` | admin | `POST /omega/admin/firestore/query` | Query a collection with where/orderBy/limit |
| `send_email` | admin | `POST /omega/admin/emails` | Send transactional email via SendGrid |
| `send_notification` | admin | `POST /omega/admin/notifications` | Send push notification via FCM |
| `get_user` | user | `GET /omega/user` | Get authenticated user info |
| `get_subscription` | user | `GET /omega/user/subscription` | Get subscription info for a user |
| `sync_users` | admin | `POST /omega/admin/users/sync` | Sync user data across systems |
| `list_users` | admin | `GET /omega/admin/users` | List users newest-first with the Auth join (providers, verified, disabled, last sign-in), page by page, or read one by `uid` or `email`, its record without its secrets |
| `update_user` | admin | `PUT /omega/admin/users` | [Change a user's](common-operations.md#change-an-account) plan, the day it ends or their roles, or turn their account off and on. Off and `basic` are refused while a payment service still charges them |
| `list_campaigns` | admin | `GET /omega/marketing/campaigns` | List marketing campaigns |
| `create_campaign` | admin | `POST /omega/marketing/campaigns` | Create a marketing campaign |
| `get_stats` | admin | `GET /omega/admin/stats` | Get system statistics |
| `list_orders` | admin | `GET /omega/payments/orders` | List every order newest-first, page by page, or read one by `id` |
| `cancel_subscription` | admin | `POST /omega/payments/cancel` | [Cancel the plan](payment-system.md#post-paymentscancel) of the user whose `uid` it gets. A paid one runs to its last day, a trial and one whose payment failed end at once |
| `refund_payment` | admin | `POST /omega/payments/refund` | Process a refund |
| `get_payment_portal` | admin | `POST /omega/payments/portal` | Generate Stripe billing portal link |
| `update_campaign` | admin | `PUT /omega/marketing/campaigns` | Update a pending campaign |
| `delete_campaign` | admin | `DELETE /omega/marketing/campaigns` | Delete a pending campaign |
| `get_contact` | admin | `GET /omega/marketing/contacts` | Whether an address is on the mailing lists |
| `create_contact` | admin | `POST /omega/marketing/contacts` | Add a marketing contact |
| `delete_contact` | admin | `DELETE /omega/marketing/contacts` | Remove a marketing contact |
| `run_cron` | admin | `POST /omega/admin/cron/run` | Trigger one of the framework's cron jobs by ID, such as `daily/reset-usage` |
| `list_posts` | admin | `GET /omega/admin/posts` | List the blog posts newest-first, page by page, or read one by `path` |
| `create_post` | admin | `POST /omega/admin/posts` | Create a blog post, its pictures stored beside it. An address a post has already is [refused](admin-post-route.md#one-address-one-post) |
| `update_post` | admin | `PUT /omega/admin/posts` | [Change a blog post](admin-post-route.md#editing-a-post): each field that is sent, its pictures included. Its address stays |
| `delete_post` | admin | `DELETE /omega/admin/posts` | Delete a blog post and its pictures, by its file's path |
| `get_post` | public | `GET /omega/content/posts` | Fetch a post's markdown + frontmatter by URL (pairs with `update_post`) |
| `create_backup` | admin | `POST /omega/admin/backups` | Create a Firestore backup, in production alone |
| `run_hook` | admin | `POST /omega/admin/hooks/run` | Run one hook or cron job by path, the brand's own over the framework's |
| `generate_uuid` | admin | `POST /omega/uuids` | Generate a UUID |
| `health_check` | public | `GET /omega/health` | Check server health |

- `run_cron` and `run_hook` (`POST /omega/admin/cron/run`, `POST /omega/admin/hooks/run`) load the named job or hook through the one handler loader: a file that is there but fails to load, or is still in the CommonJS form, fails the call loudly naming the file. A name no file has answers a 404, `Hook not found` or `Cron job not found`.
- An absolute path, or one that climbs out of its folder, answers a 400 saying so on both, and runs nothing.
- `run_cron` runs the framework's jobs alone: a whole schedule (`daily`, `frequent`), which runs the brand's own jobs after the framework's, or one job in it (`daily/reset-usage`, `frequent/marketing-campaigns`). A brand's one job runs through `run_hook`.
- `run_hook` runs the brand target's file at that path when it holds one (at the target's root, then under `hooks/`), else the framework's under its `events/`.

## Tool Annotations

Every tool has MCP annotations that control how Claude Desktop categorizes and displays it:

| Field | Purpose |
|-------|---------|
| `title` | Human-readable display name (e.g. "Get authenticated user info" instead of `get_user`) |
| `readOnlyHint` | `true` → "Read-only tools" category in Claude Desktop |
| `destructiveHint` | `true` → marked as destructive (cancel, refund) |
| `idempotentHint` | `true` → safe to retry (firestore_write with merge) |
| `openWorldHint` | `true` → touches external systems (email, notifications) |

Consumer tools can set all the same annotations — they're passed through automatically.

## Authentication

### OAuth Flow (HTTP transport — Claude Desktop / Claude Chat)

1. Client sends `POST /omega/mcp` with no auth → 401 with `WWW-Authenticate` header
2. Client discovers `/.well-known/oauth-protected-resource` → finds authorization server
3. Client discovers `/.well-known/oauth-authorization-server` → gets endpoints
4. Client registers via `POST /omega/mcp/register` (RFC 7591 Dynamic Client Registration)
5. Client opens browser to `/omega/mcp/authorize`
   - If `client_id` matches admin key → auto-redirects (admin access)
   - Otherwise → redirects to consumer's website (`/token?redirect_uri=...&state=...&mcp=true`)
6. User signs in on their familiar site, agrees to the terms if they have not yet, and the page asks one question: the host of `redirect_uri`, never a name the client gave itself, wants to use this account. It asks every time.
   - "Allow" sends the browser back with `code={idToken}&state={state}`. No token is made before it.
   - "Cancel" sends it back with `error=access_denied&state={state}`
   - "Use another account" signs out and leads back to the same question
7. The page shows an error and no question for a `redirect_uri` that is neither `https` nor this computer itself (`localhost`, `127.0.0.1`, `[::1]`), which is the MCP standard's own rule, and inside another page's frame
8. Client exchanges code: `POST /omega/mcp/token` → @omega.js/backend verifies ID token, returns `api.privateKey` as `access_token`
9. Client uses the API key for all future MCP requests as `Authorization: Bearer {key}`

The consumer auth URL is resolved from `omega.getWebsiteUrl()` (auto-resolves localhost in dev, production domain otherwise), or overridden via `mcp.authUrl` in `config/omega.json5`.

### Admin (Stdio)

```bash
npx omega mcp    # Reads OMEGA_ADMIN_KEY from the .env cascade (the target's, then the brand's), staged into dist/.env: sees all 33 tools
```

### User (Stdio)

```bash
npx omega mcp --token <api-key>    # User-level — sees 4 tools (2 user + 2 public)
```

## Consumer MCP Tools

Consumer projects expose custom MCP tools via a single `src/mcp.js` file, which `omega build` stages to `dist/mcp.js` where both transports load it. Tools are automatically discovered and merged with the built-in tools.

- `mcp.js` is an ES module whose default export is the tools array.
- A CommonJS `mcp.js` (`module.exports = [...]`), or one whose default export is not an array, is refused by name, `<file> must be an ES module with one default export (export default [ ... ])`, and the load throws rather than answering an empty tool list.
- An `mcp.js` that fails to load (a leftover top-level `require(` beside `export default [` throws `require is not defined`) throws too, `[@omega.js/backend:mcp] <file> failed to load: <cause>`, the cause kept. Over HTTP a refused or broken `mcp.js` answers the request with a 500, a JSON-RPC error (`-32603`) carrying that message.
- No consumer tools are served when the backend has no cwd, when `mcp.js` is missing, or when a tool lacks `name` or `description`, or lacks both `path` and `handler` (that file's whole list is dropped, logged with `console.error`).
- No top-level `await`: the file is loaded by `require()`, which refuses an async module.

```js
// src/mcp.js
export default [
  // Route delegation — points at an existing route (works on stdio + HTTP)
  {
    name: 'get_sponsorship',
    description: 'Get sponsorship details by ID',
    role: 'user',
    method: 'GET',
    path: '/sponsorship',
    annotations: { title: 'Get sponsorship details', readOnlyHint: true },
    // No inputSchema: the tool offers what src/schemas/sponsorship/get.js declares
  },

  // Handler mode — runs code directly (HTTP transport only)
  {
    name: 'my_sponsorships',
    description: 'Count the caller\'s sponsorships created in the past N days',
    role: 'user',
    annotations: { title: 'Count my sponsorships', readOnlyHint: true },
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'number', description: 'Days to look back', default: 30 },
      },
    },
    handler: async ({ ctx, omega, user, params }) => {
      // No route stands behind a handler tool to refuse a signed-out caller, so it is its own gate
      if (!user.authenticated) {
        throw new Error('Sign in to count your sponsorships');
      }

      const cutoff = Date.now() - (params.days || 30) * 86400000;
      const snapshot = await omega.firebase.admin.firestore()
        .collection('sponsorships')
        .where('owner', '==', user.uid)
        .where('metadata.created.timestampUNIX', '>=', Math.floor(cutoff / 1000))
        .get();

      ctx.log(`my_sponsorships: ${snapshot.size} for ${user.uid}`);

      return { total: snapshot.size };
    },
  },
];
```

A route tool's `path` is the HTTP path AS SERVED, and the client prefixes nothing: `/sponsorship` for a consumer route, `/omega/admin/firestore` for a built-in. A consumer route is not on `omega_api`, so it needs its own function (`omega.routes.run('sponsorship', { req, res })`) and its own hosting rewrite ([routes.md](routes.md#functions-entry-point-srcindexjs)) before a tool can reach it.

- **A route tool's inputs are its route schema's**, read when the file loads, the same on both transports ([schemas.md](schemas.md#as-an-mcp-tools-inputs)).
- The schema's name is the path less its leading slash: `/notes` reads `notes`, `/agents/chat` reads `agents/chat`. The file is `src/schemas/<name>/<method>.js`, else `src/schemas/<name>/index.js`.
- A path under `/omega/` or `/omega_api/` is a framework route and reads the framework's schemas, whatever your own folder holds.
  - `/omega/company/<path>` is the one exception: it is [a route of your company](../manager/company.md#the-address), reads the company's schema `<path>`, and needs no function or rewrite of yours.
- A route served at another address than its schema's name says so with `schema`, the pipeline option's own name: `path: '/items/export', schema: 'items'`.
- The tool offers what a signed-out caller with an empty request is asked for. Put each field's `description` in the schema file. A field read from the path (`path: true`) or forced (`value`) is never offered.
- The stdio server never boots the backend. A schema may call `omega.utilities.randomId()` there, but one that reads `omega.config` outside a function default is refused.
- Each of these stops the load, naming the tool:
  - a `path` beside an `inputSchema`: `Consumer tool "<name>" types its own inputSchema: a route tool's inputs are its route schema's`;
  - a `path` beside a `handler`: `Consumer tool "<name>" names both a path and a handler: give it one`;
  - a route with no schema file, or one that fails to load: `Consumer tool "<name>" cannot read its route's schema: <cause>`. A route that runs with `{ validate: false }` still needs a schema file for its tool.

**Rules:**
- Consumer tools with the same name as a built-in tool override it
- Every tool needs `name`, `description`, and one of `path` (route delegation) and `handler` (direct execution), never both
- A `path` starts with `/`; one without it refuses to load, naming the tool
- `role` defaults to `admin` if not specified
- Handler-based tools only work on the HTTP transport (they return an error on stdio)
- A handler tool runs with the request's `Context` as `ctx` and the resolved caller as `user` (a `User`, signed out when the token matches no account), outside the route pipeline (no schema, no `ctx.respond`): it executes directly with `{ ctx, omega, user, params }` and its return value is the tool's answer. The admin key is an admin caller with no account behind it (`user.roles.admin` true, `user.uid` null)
- A handler tool that throws answers an error naming the tool, and a server fault goes to the error reports, as a route's does. A 4xx is not reported
- `annotations` and `outputSchema` are passed through on every tool, and `inputSchema` on a handler tool, which has no route to read it from

## HTTPS Local Development

`npx omega serve` AND `npx omega emulator` front the public port with an HTTPS proxy (the classic `https://localhost:5002` — firebase serves internally on 5443). This enables Claude Desktop to connect locally since it requires HTTPS.

- Certificates are auto-generated via mkcert into `.temp/certs/`
- `getApiUrl()` returns `https://localhost:5002` when the HTTPS proxy is active
- Disable with `--no-https` to fall back to plain HTTP (the emulator an `omega test` run auto-starts is always plain — the harness talks http)
- Install mkcert: `brew install mkcert && mkcert -install` on macOS — the CLI prints the line for the host it is running on (choco/scoop on Windows, apt on Linux)
- The cert + proxy machinery is the shared `@omega.js/devkit/local-https` module (vendored at prepare time) — the same engine behind web's `omega dev` HTTPS

## Hosting Rewrites

The target checks `npx omega test` runs automatically add the required Firebase Hosting rewrite for MCP OAuth (on a list of hosting sites where none carries it, it stops and names the rewrite instead):

```json
{
  "source": "{/omega,/omega/**,/mcp,/mcp/**,/.well-known/oauth-protected-resource,/.well-known/oauth-authorization-server,/authorize,/token,/register}",
  "function": "omega_api"
}
```

## Claude Desktop Configuration

1. Go to Settings → Integrations → Add Custom Integration
2. **URL:** `https://api.yourdomain.com/omega/mcp` (production) or `https://localhost:5002/omega/mcp` (local dev with HTTPS proxy)
3. For admin access: set **OAuth Client ID** to your `OMEGA_ADMIN_KEY`
4. For user access: leave Client ID empty — the OAuth flow redirects to the consumer's website for sign-in

## Claude Code Configuration

Add to `.claude/settings.json`:

```json
{
  "mcpServers": {
    "@omega.js/backend": {
      "command": "npx",
      "args": ["omega", "mcp"],
      "cwd": "/path/to/consumer-project"
    }
  }
}
```

## Key Files

| Purpose | File |
|---------|------|
| Tool definitions (roles + annotations), one file per concern | `src/mcp/tools/` (`firestore.js`, `messaging.js`, `users.js`, `marketing.js`, `payments.js`, `posts.js`, `operations.js`), assembled by `src/mcp/tools/index.js` |
| Shared utilities (auth, filtering, consumer loading, a tool's inputs from its route schema) | `src/mcp/utils.js` |
| HTTP handler (discovery, the caller's role, the protocol) | `src/mcp/handler.js` |
| OAuth authorize, token, and client registration | `src/mcp/oauth.js` |
| Tool call (handler tools in-process, route tools over HTTP) | `src/mcp/call-tool.js` |
| Stdio server | `src/mcp/index.js` |
| HTTP client | `src/mcp/client.js` |
| CLI command | `src/cli/commands/mcp.js` |
| HTTPS proxy for local dev | `@omega.js/devkit/local-https` (wired in `src/cli/commands/serve.js` + `emulator.js`) |
| MCP route interception | `src/omega/router.js` (`dispatch`, `resolveMcpRoutePath`) |
| Hosting rewrites setup | `src/cli/commands/setup-tests/hosting-rewrites.js` |

## Adding New Tools

### Built-in tools (in @omega.js/backend itself)

- Add a tool definition to its concern's file in `src/mcp/tools/` with `name`, `description`, `role`, `method`, `path` and `annotations`, and no `inputSchema`.
  - The concern files: `firestore.js` (documents), `messaging.js` (email, push), `users.js` (accounts, subscriptions), `marketing.js` (campaigns, contacts), `payments.js` (cancel, refund, portal), `posts.js` (blog posts), `operations.js` (stats, cron, backup, hooks, UUID, health).
  - `src/mcp/tools/index.js` assembles them into the one list both transports serve, through `withRouteInputs()` from `src/mcp/utils.js`.
  - A module a definition reads is required at the top of its file.
- Every built-in tool's `inputSchema` is its route schema's declaration, converted by `routeInputSchema(tool)` from the tool's `method` and `path`, so it offers every field the route takes, each with its `description`, and nothing else ([schemas.md](schemas.md#as-an-mcp-tools-inputs)).
  - A built-in tool that types its own `inputSchema` throws at assembly, naming the tool; a field the tool should offer goes into the route's schema file, with its `description`.
  - A GET tool's arguments ride the query string, so a field it offers is one a query string carries: a string, a number or a boolean.
- The `path` is the route as served, `/omega/<route>` (e.g. `/omega/admin/firestore`), and the HTTP client calls it untouched.

### Consumer tools (in a consumer project)

- Add an entry to `src/mcp.js`: `path` + `method` for route delegation (works on both transports), or `handler` for direct execution (HTTP only).
- The `path` is the route as served (`/notes`), and the route behind it needs its own function and hosting rewrite. `omega_api` serves only the framework's routes and those of [the brand's company](../manager/company.md#the-address).
- A route tool types no `inputSchema`: it offers its route schema's fields, so each field's `description` goes in `src/schemas/`. A handler tool types its own ([above](#consumer-mcp-tools)).
- The other MCP fields (`annotations`, `outputSchema`) are passed through automatically.
