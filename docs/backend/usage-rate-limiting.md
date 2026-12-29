# Usage & Rate Limiting

## The one call

```js
export default async ({ ctx }) => {
  const left = await ctx.usage.consume('saves');   // throws a 429 over limit

  // ... do the work the user paid for
  return ctx.respond({ saved: true, left: left.left });
};
```

`consume` checks both counters, refuses with a 429 that names WHICH one hit, else counts, writes, and returns what is left. There is no "validate then increment then update" dance to get half right — every hand-rolled gate that used to live in a route existed because there was one.

## What a feature IS lives in config, once

A feature is defined ONCE, in the top-level `features` catalog, and each product names only its VALUE ([docs/shared/config.md](../shared/config.md)):

```json5
{
  features: {
    saves:   { name: 'Saves', icon: 'feather', definition: 'Notes you can save.',
               usage: { pace: 'daily', mirror: ['teams'] } },
    support: { name: 'Priority support', icon: 'headset' },
  },
  payment: {
    products: [
      { id: 'basic',   name: 'Basic',   features: { saves: 100 } },
      { id: 'premium', name: 'Premium', features: { saves: -1, support: true } },
    ],
  },
}
```

- A `usage` block makes the entry **counted** (metered per user). An entry without one is a **perk** and is never counted — `consume('support')` is a 500, not a silent gate.
- A counted feature's product value is its **monthly limit**, as a number. `-1` is unlimited. `false` (or absent) means the tier does not include it, which reads as a limit of `0`: every call refuses.
- A perk's value is `true` / `false` / a string.
- The validator fails a number on a perk and a perk value on a counted feature, so a plan can never advertise a meter nothing enforces.

## Two counters, and the day's share

Every counted feature carries two counters per user: **month** and **day**.

| Field | What it is |
|---|---|
| `monthly` | The count of the UTC month of the last use |
| `daily` | The count of the UTC day of the last use |
| `total` | All-time count, never resets |
| `last` | `{ timestamp, timestampUNIX }` of the last use: it says which month and day the two counts are of |

- **A count is worth 0 once the day or the month of its last use is over**, whether the nightly job came by or not. So every limit starts anew for everybody, one typed in a brand's code included.
- All of omega reads the numbers that way: the limit check, `read()`, `usage.current` in the `omega-properties` header, the account page and the [`usage` bindings](../client/bindings.md#usage-paths-server-usage--auto-populated-by-omegajsclient).
- **The stored number itself can be old**, until the next use or the nightly job. Code that reads `users/{uid}.usage` by hand looks at `last` too, or asks `ctx.usage.read(feature)`, whose `used` is right for a typed limit as well.
- A count with no date in `last` stands as it is until the job clears it: nobody can tell of when it is. omega writes the date with each use.

The day's share is `ceil(monthly limit / days in this month)`, so a quota of 100 in a 31-day month allows 4 a day and can never be burned on day one. **Unused day share expires at midnight** — it never rolls forward.

Pacing by day is the **default**. `usage: { pace: false }` on the catalog entry opts a feature out to a plain monthly counter (`day.limit` reads `-1`, and the day never refuses).

**Either counter full refuses.** `consume` checks the MONTH first, since a spent month is not "try again tomorrow":

| State | The 429 says |
|---|---|
| Month spent | `You have used all 100 of your Saves this month (100/100). Upgrade your plan for more.` |
| Day's share spent, month has room | `You have used today's Saves (4/4 of the 100 on your plan this month). Try again tomorrow.` |

### Many requests at once

- **Every use is counted.** A write tells Firestore to add its number to the stored count, so requests sent at once cannot write over each other. It holds for a plan's feature, for a limit of omega's own and for a visitor.
- **A limit can be passed for a moment.** Each request is checked against the numbers it read. Those under way at the same moment can pass the limit together, by as many uses as are under way. The next one is refused.
- **An answer shows the numbers its own request read, plus its own uses.** That is what `consume()` returns and what `usage.current` in the `omega-properties` header holds. The next request shows all of them.
- **A counter that cannot be read is an error, never "nothing used".** The request ends with [the 503 of a failed lookup](common-operations.md#when-the-caller-cannot-be-looked-up), and nothing is counted.
- **The first use of a day clears old numbers before it counts.** Each record it is stored on is read once more, and a number of a day or a month that is over is set to 0. Of many requests at once one clears, and all are counted.
  - That is one read more for each such record, once a day for each feature. Every later use of the day is one write.
  - A record several accounts share, such as a team's, is looked at by the first use of the day of each account.
- A write that fails ends the request with a 500 and stores no use. An old number may already be set to 0 by then.

## Per-user overrides

`user.usage.overrides.<feature>` is a number that **wins over the plan's**: extra credits granted to one account, not a second pricing tier. The day's share derives from the effective number, so an override of 300 on a 31-day month allows 10 a day rather than the plan's 4.

`usage` is a framework field the Firestore rules deny every client ([templates/firestore.framework.rules](../../packages/backend/templates/firestore.framework.rules)), so an override can only ever be server-written — which is what makes it trustworthy as a limit. The reset cron never touches it.

## The API

`ctx.usage` is attached to every route by the request pipeline. Attaching is **synchronous and I/O-free**: the counter resolves the account on the first `consume`/`read`, so a route that never counts pays nothing.

| Method | What it does |
|---|---|
| `consume(feature, amount = 1, options?)` | async — check, count, write. Throws a 429 over limit; returns `{ used, left, day: { used, left } }` |
| `read(feature)` | async — the same numbers plus `limit`, `planLimit`, `override`, `day.limit`, without counting |
| `forKey(key)` | A SEPARATE counter for an anonymous key (see below) |
| `forUser(uid)` | A SEPARATE counter for another account, `users/{uid}` (see below) |
| `limits()` / `counters()` | What the counter already KNOWS — the `omega-properties` header's `usage.limits` / `usage.current`; empty until it has resolved |
| `getProduct(id?)` | The account's resolved product |
| `addWhitelistKeys(keys)` | API keys that never get refused (they still count) |

`options.limit` is for the counters that are **not plan features**: a signup gate per network address is a security control with its own declared config key (`targets.backend.auth.signup.maxPerIpPerDay`), not a tier anybody buys. An explicit limit supplies the definition the catalog would have, so the catalog lookup and the product read are skipped and the counter is a plain period counter with no day share. The framework's own anti-abuse gates use it: signup-by-IP, `marketing/contacts`, `marketing/email-preferences`, `user/confirm-address`.

- On an account such a limit is for a month, and starts anew on the UTC 1st for everybody. Nothing has to be listed or declared for it.
- **A negative `amount` gives uses back**, and is never refused.
- **A [background job](background-jobs.md#starting-one) counts its use by itself**: `feature` at its start counts it, and a job that fails gives it back, once. After midnight UTC a use given back counts for the new day.

Every derivation — the effective limit, the day share, what is left — lives in `@omega.js/account`'s features module, the SAME one the browser's account page reads through `@omega.js/client/modules/features.js`. The number that refuses a request and the number a usage card draws can never be two different numbers.

## Anonymous counting is explicit

```js
await ctx.usage.forKey(ctx.request.geolocation.ip).consume('marketing-subscribe', 1, { limit: 5 });
```

`forKey` returns a **separate** counter bound to that key, writing to `usage/{key}` (or a local temp store when `unauthenticatedMode: 'local'`). Passing a key can never silently move a signed-in user's own counters into the anonymous store, which is exactly what the old `options.key` did.

- **Count a visitor by `ctx.request.geolocation.ip`**, the address the platform names for the request ([the edge key](../manager/edge.md#the-edge-key)). A brand's code reads no address header itself.
- **An address is counted by its network.** `forKey()` counts an IPv6 address by its first 64 bits and an IPv4 one whole, so the people of one home network are one caller. Any other key counts as it is written.
- **Keyed counters are day-only in practice**: the nightly job deletes the visitors' records, so an anonymous monthly limit cannot exist.
- A visitor's record belongs to nobody, so it holds `owner: null` beside its counters ([the fields every document shares](firestore.md#the-fields-every-document-shares)). No counter is read from that field.

### The day's number for all visitors together

- **Everybody who is not signed in has a number of uses for each day**, all visitors and all features together: `targets.backend.usage.signedOut.maxPerDay`, 2,000 by default. A day is a UTC day.
- **A busy site writes the number it wants to pay for** in its config. It is a whole number from 1 up.

```json5
targets: {
  backend: {
    type: 'backend',
    usage: { signedOut: { maxPerDay: 10000 } },
  },
},
```

- It counts the uses of a catalog feature on a `forKey()` counter. A visitor's own limit comes first.
- **A counter with a `limit` of its own is outside it**, and so is every account.
- When the number is reached, a visitor gets a 429: `Today's uses for visitors who are not signed in are all taken. Sign in to go on, or try again tomorrow.` Whoever is signed in goes on.
- A page or a route that answers in words of its own shows the error's message, so the visitor reads that signing in helps.
- **The first refusal of a day is one error report** for the brand. It names the number and its key.
- The count stands in one record for each day, `usage/signed-out-<YYYY-MM-DD>` with `{ owner: null, daily, told }`, so a new day starts by itself. It is written in one batch with the visitor's own counter.

**`ctx.usage` refuses a signed-out caller.** `consume`/`read` on a request with no uid throws `usage: no signed-in account to count against; use usage.forKey(<key>) for anonymous callers`. It does not fall back to the anonymous store: routing there silently would be the very bug `forKey` exists to remove, and counting on the user doc would write `users/null` — one document every anonymous caller on earth would share.

## Counting against another account

```js
await ctx.usage.forUser(sellerUid).consume('reviews');   // the seller's plan, the seller's month
```

- `forUser(uid)` is for a paid feature that runs for one account inside a request made by another: a buyer submits a post and the seller's AI reviewer reads it, so the seller's plan decides whether it runs and the use counts against the seller.
- It returns a **separate** counter bound to `users/{uid}`, and everything above works on it the same way: that account's plan, its per-user override, the month and day checks, its mirrors.
- The whitelist is checked against that account's own API key, so a whitelisted caller gets no free uses on someone else's counter.
- Like `forKey`, the call is synchronous and does no I/O; the account is read once, on the first `consume`/`read`. A missing or non-string uid throws at once.
- A uid with no document throws a **404**, `usage: no account at users/<uid>`, and writes nothing: the counter never heals or creates an account. A route that wants to skip a missing account catches it. An account that cannot be read throws the 503.
- **The caller's roles are not checked.** The call works for any caller, a signed-out one included, so the route decides who may charge whom.
- **Take the uid from a record the route trusts** (the post's seller, the team's owner), never from the request body: `forUser` lets its caller spend that account's quota.
- The `omega-properties` header and analytics keep reporting the caller's own counter (`ctx.usage`), never a `forUser` one.

## Mirrors are declared in the catalog

- `usage: { mirror: ['teams'] }` on a catalog entry says a feature's uses also land on every document the account owns of that kind, resolved from `user.owns.teams` (a framework field, server-written like `usage`).
- `consume` adds the uses to the user doc and every mirror in ONE batch, so they count together or not at all:

```
users/{uid}          ← usage.saves: monthly, daily and total + 1, last
teams/{teamId}       ← the same
```

- It writes **that feature's counters only**, never the whole usage object. A record that `owns` names twice is written once.
- **A use changes only records that are there, and makes none.** A team that `owns` names and that has no document gets none, and the account and the other teams get theirs. An account that is deleted while a job of its person's still runs stays gone, and the use is no error.
- **A mirror record counts the uses since the account owns it.** One it comes to own in the middle of a month lacks the uses before that. From the next month on it shows the account's month.
- There is no call-site mirror API: nothing to re-derive per route.

## Reset schedule

| Target | Frequency | What happens |
|---|---|---|
| Local storage | Daily | Cleared entirely |
| `usage` collection (the visitors' records, and the totals of the days before) | Daily | Deleted. The total of the day that has begun stays |
| User doc `usage.<feature>.daily` | Daily | Reset to 0 |
| User doc `usage.<feature>.monthly` | Monthly (UTC 1st) | Reset to 0 |
| Mirror record, `daily` and `monthly` of the features that mirror there | With the accounts | Reset to 0 |
| User doc `usage.<feature>.total` and `last`, `usage.overrides` | Never | Untouched: a reset is not a revoke |

- The daily cron (`events/cron/daily/reset-usage.js`) runs at midnight UTC, and performs a single write per record.
- **No limit of an account waits for it**: [the date of the last use decides](#two-counters-and-the-days-share). It keeps the stored numbers right for a page or a brand's code that reads the record itself.
- It writes 0 on each number by its own path. So a use or an extra credit that lands while it runs stays: the use in the total, and in the month too on every day but the 1st.
- A count used since midnight UTC stays, since it is of the new day, and on the 1st of the new month. The job writes nothing on a record whose every count is of the new day.

The account page's usage cards show when each counter next resets ("Day resets 5:00 PM", "Month resets Nov 1"): these same UTC boundaries, read from `nextReset(period)` in `@omega.js/account`'s features module and shown in the viewer's local time.

**On an account, which stored counters the cron clears is a question of SHAPE, not of catalog membership:**

- The cron FINDS an account by the counted features of the catalog alone, since a Firestore query has to name a field path.
- Once found, every counter-shaped key under `usage` is cleared, but one used since midnight. So a counter run against an explicit limit, which has no catalog entry, is cleared with the rest.
- An account that holds nothing but such a counter is not found. The stored number stays until its next use, and counts for nothing once its month is over.
- **A mirror record loses only the features that mirror there.** Numbers a brand keeps beside them stay.
