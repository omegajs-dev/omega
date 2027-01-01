# Architecture

## The `Omega` instance

The package's main export is ONE instance of the `Omega` class (`src/omega/index.js`, an EventEmitter); a consumer never writes `new`:

```javascript
const omega = require('@omega.js/backend');

omega.initialize({ /* options */ });

module.exports = omega.functions;
```

`initialize(options)` is synchronous (Firebase reads a functions entry's exports at module load) and returns the instance. It:
- loads the `.env` cascade and the composed config (`omega.config`, with `config.resolved`), and resolves the environment once
- initializes Firebase Admin (`omega.firebase.admin`, `omega.firebase.app`)
- builds `omega.storage()` and the instance's own logger (`omega.logger`)
- wires the built-in Cloud Functions into `omega.functions` (`omega_api`, the auth and Firestore triggers, the cron schedules), or starts the custom server

- **What is heavy loads late**, since every function boots this file and a slow start can lose a sign-up:
  - `omega.email`, `omega.ai` and `omega.push` are built on their first read, on the instance and on a `ctx`, and the library that draws mails with the first mail.
  - The request pipeline and the router load with the first request.
  - A Firestore trigger is declared as `omega.functions` is first read for it. The deploy and the emulator read them all, a running function its own alone.
  - Keep the top of a brand's own `src/index.js` as light: a library that one handler needs belongs in that handler.

- `omega.utilities` is there before `initialize()`: the instance builds it, so a schema's `omega.utilities.randomId()` works in a process that never boots, such as the stdio MCP server.

The option list and every member of the instance: [the guide](index.md#the-consumer-entry).

## `Context`

Every route, event and cron job runs with ONE `Context` (`src/omega/context.js`), the `ctx` its handler receives. It carries the tagged logger, the response door (`respond`, `redirect`, `report`), authentication, the parsed request (`ctx.request`, null outside HTTP), the validated input (`ctx.data`), and the request services, each built on first read: `ctx.user`, `ctx.usage`, `ctx.analytics`, `ctx.email`, `ctx.ai`, `ctx.push`, `ctx.metadata()`.

## Derived config values (`config.resolved.*`)

The composed config a consumer reads (`omega.config`, the same object every
route, hook and cron job reaches through `omega`) carries a `resolved` group of values the FRAMEWORK derives at
boot ([#290](https://github.com/omegajs-dev/omega/issues/290)). A brand target cannot
require `@omega.js/config` — it is a private package, vendored into the framework's dist
— so a brand that needed a derived value used to re-implement the derivation and drift
from the real merge rules. The framework runs the recipe once; brands read the answer.

| Path | What it is |
|---|---|
| `config.resolved.github` | The brand's SOURCE repo, or `null` when the config names no org |
| `config.resolved.github.slug` | That repo as an `owner/name` slug |
| `config.resolved.github.owner` | The same answer's owner (GitHub org or user) |
| `config.resolved.github.name` | The same answer's bare repo name |

The GitHub value is the brand's SOURCE repo, `<brand.id>-omega` under the one
`repo: { provider, owner }` block ([#883](https://github.com/omegajs-dev/omega/issues/883)).
No repo name is configurable anywhere: the per-target `github` override, the top-level
`github` block and the `repo.providers.*` keys are all retired, and a config still
carrying one fails validation. `null` is the honest answer for a brand that declares no
org, and the CMS routes answer "GitHub repo not configured" off exactly that.

Every derivation lives in `@omega.js/config` (`sourceRepo()` here), never a second copy.
`src/omega/helpers/resolved-config.js` only names the group and the values in it; new
derived values join there as real brand needs surface, each with a test pinning it to the
config package's own function.

## Dual-Mode Support

- @omega.js/backend supports two deployment modes, picked by the target's own `projectType` in the brand's config and read by `initialize()`, so a consumer's `src/index.js` is the same in both. An explicit `projectType` option overrides it.
- A brand may have one backend of each kind ([config.md](../shared/config.md#a-brand-with-both-kinds)).
- **Firebase Functions** (`projectType: 'firebase'`, the default): Cloud Functions v2 with Firebase triggers. What omega sets for each: [routes.md](routes.md#what-omega-sets-for-every-function)
- **Custom Server** (`projectType: 'custom'`): the same routes, schemas, request pipeline and
  services (the framework's routes under `/omega/`, a company's under `/omega/company/`, a consumer's at their own path), served by the Express app on the env's `PORT` (`src/omega/server.js`,
  `omega.server`) for a container host. `firebase-functions` is never loaded
  (`omega.firebase.functions` is `null`); `firebase-admin` still is. The Firebase-only CLI verbs (`deploy`, `dev`, `serve`, `emulator`) refuse and
  name their replacement lane — `src/cli/utils/project-type.js` is the one home of that list.

## Services

A route never constructs a service: it reads it off `ctx` or `omega`. Each service is one class, `class X { constructor(owner) }` (`src/omega/services/`): a process service takes `omega` and is built once, a request service takes `ctx` and is built on its first read.

```javascript
omega.utilities                  // Firestore/Auth iteration, a list's page (listDocs()), one record or a 404, randomId(), slugify(), sanitize(), trim()
omega.storage({ name })          // A named local JSON store (lowdb)
omega.email / ctx.email          // Transactional and marketing email
omega.ai / ctx.ai                // OpenAI and Anthropic
omega.push / ctx.push            // Notifications to the brand's phone apps, straight at Apple
ctx.user                         // The caller, a User from @omega.js/account
ctx.usage                        // The counted-feature gate
ctx.analytics                    // GA4 events as the caller
ctx.jobs                         // Starts a background job, for work over 60 seconds (background-jobs.md)
ctx.metadata(metadata, document) // A document's metadata block
ctx.data                         // The input, validated by services/settings.js
```

### Notifications to a phone app

- `ctx.push.send(message)`, and `omega.push.send(message)` outside a request, send to the brand's own phone apps through Apple. The message, the options and the answers are the desktop app's: [desktop/push.md](../desktop/push.md#sending).
- A browser is another road: `notification.send()`, through Google.
- **The apps** are those `certificates.providers.apple.apps` lists whose `pushFrom` names `backend` ([certificates.md](../manager/certificates.md#the-apps-a-brand-lists)).
- **The key** comes out of the backend's own env. Each build and each deploy puts it there from the kept file, so nobody types it ([certificates.md](../manager/certificates.md#who-gets-the-key)).
- With no key a send throws nothing, and each answer's `reason` says it: `no production push key in this backend (APPLE_PUSH_KEY_PRODUCTION)`. With a value nobody can read it is `the production push key in this backend is not readable (APPLE_PUSH_KEY_PRODUCTION)`.
- Every request of one process sends with one signature, since Apple refuses new ones that come too often.

```javascript
export default async ({ ctx }) => {
  const [answer] = await ctx.push.send({
    device: ctx.data.device,
    payload: { aps: { alert: 'Your order is ready' } },
  });

  // refused: 'device' says this phone is gone, so its token can be deleted
  return ctx.respond({ sent: answer.ok, gone: answer.refused === 'device' });
};
```
