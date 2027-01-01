# Module Quick Reference

## Storage (`storage.js`)

- **Class**: `Storage`
- **Key Methods**: `get(path, default)`, `set(path, value)`, `remove(path)`, `clear()`
- **Session**: Same methods under `.session` namespace
- **Storage Key**: `_manager` in localStorage

## Auth (`auth.js`)

- **Class**: `Auth`, an `AccountHolder` ([below](#the-account-a-target-holds-accountholder))
- **Key Properties**: `user` (the current `User`, never null), `state` (the newest landed `{ user, denied, stale, saved, termsRequired }`, or null before the first), `settled` (resolves when the first state lands)
- **Key Methods**: `listen(options, callback)`, whose options may be left out, `getUser()`, `signIn()`, `signOut()`, `reload()`, `signInWithEmailAndPassword()`, `signInWithCustomToken()`, `sessionUser()`, `getIdToken()`, `probeSession()`, `resume()`, `sendActivity()`, `settleTerms()`, `setSignInWaiting()`
- **Bindings**: Updates the `auth` and `usage` context at each change of the account
- **`signIn()` and `signOut()`** mean the whole app on every target ([below](#sign-in-and-sign-out-by-one-name))
- **`sessionUser(uid)`**: the Firebase user, once Firebase has restored the saved session, or `null` with nobody signed in. Its account may not have been read yet, so code that asks about the person takes [`getUser()`](#getuser-the-person-once). Right after a page load it takes a moment, so `getIdToken()`, `probeSession()`, `reload()` and `omega.request()` all ask it
  - With a `uid` it rejects when somebody else is signed in, with the code `person-changed` ([whom a call goes out as](#whom-a-call-goes-out-as)). With none it compares nobody
- **`getIdToken(forceRefresh, uid)`**: the token of the person the page holds, or `null` when nobody is signed in. It rejects with `person-changed` when somebody else is signed in, and with Firebase's error when it could make none
  - `uid` names the person who pressed, for a call after a wait: the page can hold somebody else by then. A page that holds nobody gets the token of whoever is signed in
- **`probeSession()`** ([#798](https://github.com/omegajs-dev/omega/issues/798)): the forced token refresh the client runs at a moment of doubt (tab visible, network back, a 401). Resolves `'signed-out' | 'alive' | 'gone' | 'unknown'`; only a verdict on the session (expired or revoked, disabled, deleted) signs the user out, every other error keeps them, and probes coalesce to one in flight. Full contract: [docs/client/index.md](index.md)
- **Listener state**: `callback({ user, denied, stale, saved, termsRequired }, last)`, `last` the state this listener heard before
  - `saved` is true for the copy this browser keeps, before the server has answered ([below](#the-saved-account-first))
  - `user` builds from the empty schema shape when the doc is not written yet, a NORMAL pending state
  - `denied` is true only when Firestore rules refused the read; web signs out on it
  - `stale` is true when the account could not be read: `user` is then the last one known ([below](#an-account-that-cannot-be-read))
  - `termsRequired` is true once the backend has said that this person has not agreed to the terms; web leads them to `/agree`
- **Usage Resolution**: `_resolveUsage(user)` merges `user.usage` (Firestore) with the EFFECTIVE limits of `user.plan` to produce the `usage` bindings key. Both halves are config (the `features` catalog says what a feature is and whether it is counted, the product's `features` map says what the tier promises), and the arithmetic is `@omega.js/account`'s, the same module @omega.js/backend's gate reads ([#647](https://github.com/omegajs-dev/omega/issues/647)). Per feature: `{ monthly, daily, total, limit, left, override, day: { limit, used, left } }`, with a per-user `usage.overrides.<feature>` winning over the plan's number

### auth.user

`auth.user` is a `User` from `@omega.js/account`, the same class @omega.js/backend builds as `ctx.user`, so a document resolved here is identical to one resolved there. Signed out, it is a `User` with `authenticated` false and `plan` basic, never null.

```javascript
const { user } = omega.auth;
// Stored document as own fields: user.auth.uid, user.subscription.status, user.roles.admin
// Getters: authenticated, uid, email, plan, active, trialing, cancelling, everPaid, charged, agreed
// From the sign-in: user.profile.{ displayName, photoURL, emailVerified }
```

- **The name and the picture**: a signed-in person always has both, by one rule on every surface, `resolveProfile(identity)` in `packages/account/src/profile.js`. This section is the rule's one home:

| | First | Then | Last |
|---|---|---|---|
| `profile.displayName` | the sign-in's own | a linked provider's (`providerData`) | the part of the email before the `@`, else `User` |
| `profile.photoURL` | the sign-in's own | a linked provider's | a drawn picture |

- **The drawn picture** holds the first letters of the first two words of the name, on one of twelve light colors picked from the `uid`. So it is the same picture on every page, browser and app
- With no `uid` there is no person, and both are `null`: a signed-out page, and a backend request that came with an API key
- On the backend a sign-in is known by its token, which names no linked providers, so a picture that only a provider has is the drawn one in `ctx.user`
- Neither value is stored: `toJSON()` leaves the profile out
- `agreed`: the person agreed to the terms (`consent.legal.status` is `'granted'`), and true for a service's own account
- `plan`: Effective plan ID the user has access to RIGHT NOW (`'basic'` if cancelled/suspended)
- `active`: User has active access (active, trialing, or cancelling: all mean the user can use the product)
- `trialing`: In an active trial (status `'active'` + `trial.claimed` + unexpired `trial.expires`)
- `cancelling`: Cancellation pending (status `'active'` + `cancellation.pending` + NOT trialing)
- `everPaid`: A payment start date exists
- `charged`: A payment service will still take money for the plan: it runs, a trial included, or its payment failed. False for one that is cancelled with time left, given by hand, or `basic`
- `toJSON()`: the stored document alone, never the getters or the profile
- `owner` is a stored field: the person's own uid, as [every document of theirs](../backend/firestore.md#the-fields-every-document-shares) has it. Ask `uid` for who is signed in, never `owner`
- A brand's own top-level keys ride through: the account schema's root is passthrough, so a key the brand stores on `users/{uid}` (`notes`) lands on `auth.user` as stored, on every surface (`ctx.user` on the backend, desktop main, the extension background). A stored key named like a `User` property (a getter, `toJSON`, `profile`; `User.RESERVED_KEYS` lists them) throws, naming the key; the framework rules refuse a client write of one. Any OTHER key the brand adds is client-writable: the framework rules let a signed-in user write their own `users/{uid}` document, so a brand key that must not be forged by its owner (a credit balance, a flag the backend trusts) needs the brand's own `match /users/{uid}` block in its Firestore rules to tighten the match (the rules compiler ANDs it onto the framework's), or a backend route to write it

### The account a target holds (`AccountHolder`)

- **One class holds the signed-in account on every target**: `AccountHolder`, in `packages/account/src/account-holder.js`. This `Auth`, desktop's main `omega.auth` and the extension background's `omega.auth` each are one, so `user`, `state`, `settled`, `getUser()` and `listen()` mean the same in all three
- **The account follows the record.** A plan bought, cancelled or refunded somewhere else reaches an open page, an app and an extension with no reload and no click. So does a role, a name or a field of the brand's own. A brand writes no code for it

| Where | Where its account comes from |
|---|---|
| a web page, a desktop window, an extension page | Firestore's own listener on `users/{uid}`, from the sign-in to the sign-out. Each open page has one, and each change of the record is one read for it |
| desktop's main process | its own read over the backend, at each start and sign-in, then what its windows tell it ([desktop/auth.md](../desktop/auth.md#the-account-in-main)) |
| the extension's background | its own read over the backend, at each start of the worker and each sign-in, then what an open page tells it ([extension/auth.md](../extension/auth.md#the-account-in-the-background)) |

- `state` is `null` until it is known who is signed in and what their account holds. With nobody signed in, the signed-out `User` lands then. Before that a listener hears [the saved account](#the-saved-account-first) at most, and never "signed out"
  - On a page of a brand with no Firebase it lands inside `omega.initialize()`. So `settled` resolves there too, and the `auth` and `usage` bindings fill
  - A listener set before `omega.initialize()` hears the same as one set after it, on every target
- **Who hears which change.** Each record is compared with the last one as it was read:

| What changed | `omega.auth.user` and the bindings | Listeners |
|---|---|---|
| another person, or nobody | yes | yes |
| the rules refuse the read, or allow it again (`denied`) | yes | yes |
| the account can no longer be read, or can again (`stale`) | yes | yes |
| anything in the record but the counters | yes | yes, once |
| the counters alone: `usage`, `activity` and `metadata` | yes | no |
| nothing | no | no |

- The counters are what omega writes by itself, at each counted use and each visit. A page shows them through the `usage` bindings. So a listener that calls the backend never starts itself again through the use it was counted for
- **`omega.auth.listen(callback)` is called at each change of the account, not only at a sign-in.** It answers the function that ends it. One registered after a state already landed catches up with it once, after `listen()` has returned
- **`last`, the second argument, is the state this one listener heard before**, `null` at its first call. So `last?.user.uid !== user.uid` says that it is another person, or nobody, and one listener covers a sign-in, a sign-out, a switch and a new plan. The rule for a page, with an example: [page-contract.md](../web/page-contract.md#what-a-page-draws-in-code)
  - A change of the counters alone calls nobody, so it is never a `last`
  - A listener that a newer state overtakes before its catch-up hears only the newer one, with `last` as `null`
- There is no `once`: `listen({ once: true }, callback)` throws and names `getUser()`
- **A listener never writes to the record it is told about**, or it calls itself
- Every consumer of one landed change holds the SAME `User` instance, which is also `omega.auth.user`. An answer for an older sign-in never lands ([#196](https://github.com/omegajs-dev/omega/issues/196))
- **`reload()`** reads the account anew and tells every listener, changed or not, for a page with a "Try again" button. It waits for the restored session and resolves with the landed state. Nothing needs it after a save or a purchase, since the record is followed

#### The saved account first

- **At a start a listener hears the account twice: the saved one, then the server's.** The saved one is [the copy](#the-saved-copy) this browser or app keeps. It comes as soon as Firebase has named the person, so what is drawn of them waits for no answer of the server

| | The saved account | The server's |
|---|---|---|
| `listen(callback)` | at once, `saved: true` | always, `saved: false`, also when it equals the saved one |
| `listen({ saved: false }, callback)` | never | always |
| the `auth` and `usage` bindings | at once, `auth.saved` is true | always, `auth.saved` is false |
| `omega.auth.user`, `state`, `settled`, `getUser()` | never | always |

- **A listener that draws takes both. One that acts is set with `{ saved: false }`**: it sends, pays, deletes, leads away, or tells another service who is here. The rule for a page: [page-contract.md](../web/page-contract.md#what-a-page-draws-in-code)
- **Draw from the `user` the listener is handed.** `omega.auth.user` is the last account the server told of. While another person's record is on its way it is still the one before on a page, and the signed-out one in desktop's main process and the extension's background
- The saved person is a `User`. A paid plan in it counts until its renewal date, as in [a stale account](#an-account-that-cannot-be-read), and it may do no more than a kept plan may
- `last` works as for any state: the saved person first, then the same person again. A listener with `{ saved: false }` never has a saved state as its `last`
- It is told once for each sign-in, and to a listener that is set later too, as long as the server's account is not there
- Somebody who comes back before the other person's record has landed is told again at once
- With no answer from the server the last known account lands after it, `stale: true` and `saved: false`

#### `getUser()`: the person, once

- `await omega.auth.getUser()` answers the `User`, the signed-out one with nobody signed in. It is for one question, such as before a request that loads something of theirs. Whatever is drawn listens, and a press takes `omega.auth.user` ([why](#whom-a-call-goes-out-as))
- It waits while a sign-in is on its way to land, one that begins meanwhile included. So right after a sign-in it answers the new person, and between two people never "nobody"
- It never rejects. On a page whose start failed it never answers; `omega.ready` rejects and says why
- `omega.auth.settled` waits for the first landed state alone, and `omega.auth.user` waits for nothing. So after an `await` ask `(await omega.auth.getUser()).uid` whether the person is still the same, never `omega.auth.user`

#### Sign-in and sign-out by one name

| Call | Website | Desktop window, extension page | Desktop main, extension background |
|---|---|---|---|
| `omega.auth.signIn()` | opens `/signin`, which leads back to this whole address | has main or the background open the website | opens the website |
| `omega.auth.signOut()` | ends the browser's session | signs the whole app out, through main or the background | signs the app out, every window and page with it |

- `signIn()` answers the address it opened, and rejects when it could open none. `signOut()` answers nothing, and rejects with the error
- **`signInWithCustomToken()` and `signInWithEmailAndPassword()` wait for a sign-out that still runs**, one that fails included, so the person they sign in stays
- The classes `.omega-signin` and `.omega-signout` run the two, on a website's pages too
- In a window and on an extension's page the session of the page itself ends a moment after `signOut()` has settled, on the app's word. No call signs out one window alone

#### Whom the log names

- Each target writes one line at each change of person: `Signed in: uid=<id>`, `Signed out: uid=<id>`, or `Nobody is signed in` at a start with nobody. Every line up to the next one is that person's ([logging.md](../shared/logging.md#whose-line-it-is))

### An account that cannot be read

- With no connection, or no answer, a person keeps the last account omega read for them, and the state says `stale: true`. A paying person never turns Basic because of a bad network

| What was read | What lands |
|---|---|
| the record | the account. No record yet is normal right after a sign-up, and lands as an empty one |
| the rules refused | the sign-in alone, with `denied: true` |
| no answer | the account that is here for this person, else the saved copy of it, else the sign-in alone, with `stale: true` |

- With the sign-in alone `plan` reads `basic`, which is no answer. Code about to take something away asks `stale` first
- The listeners are called once when the connection goes, and once more when the account has been read again. Markup says it with `@show auth.stale` ([bindings.md](bindings.md#auth-paths-automatically-populated-by-omegajsclient)); omega shows no message of its own
- **A paid plan in a stale account counts until its renewal date.** After it `plan` is `basic`, and `active`, `trialing` and `cancelling` are false, until the next good read. `everPaid` stays
  - The date is `renewalDate(subscription)` in `packages/account/src/subscription.js`: `subscription.expires`, or the end of a claimed trial (`subscription.trial.expires`) where that is later
  - A paid plan with no date at all counts until the next good read
  - The listeners and the bindings hear it at the date itself, on a page that is open then
  - An account that was read goes by its `status` alone: a renewal can reach the record hours after the date
- **A kept plan decides only what the page or the app does by itself**, since a person can change what their own browser keeps. Hold a paid thing back in your backend, and use the plan on the page to show or hide:

| A kept plan may | It may not |
|---|---|
| hide ads | open a route, a file or a record: the backend reads the record itself at each request |
| show a menu, a page or a setting | raise a limit the backend counts |
| set a limit the app itself keeps, such as 30 minutes for one task | reach desktop's main process or the extension's background: each keeps its own last one |

### The saved copy

- Each place that holds an account keeps a copy of it, made by `savedAccount(user)` in `packages/account/src/saved-account.js`: `{ user: { authenticated, uid, email, profile: { displayName, photoURL }, ...the whole record } }`, or `null` with nobody signed in
- **The secrets are left out.** `$secret` in the account's schema alone names them: `api.privateKey`, and every key called `token` under `connections`. Each reads `null`, and its key is there
  - So a secret that reads `null` in a saved or a stale account says nothing of whether the person has one: only an account that was read does
  - omega cannot know a secret in a field of the brand's own, so that one is saved with the rest. Keep such a value in a record only your backend reads
- `plan`, `active` and the other getters are not in it. They are worked out as it is read, so a plan whose date has passed reads `basic`

| Where | It is kept in |
|---|---|
| a page and a window | `auth` in `omega.storage` |
| desktop's main process | the app's store, key `auth` ([desktop/storage.md](../desktop/storage.md#the-keys-main-keeps-for-itself)) |
| the extension's background | the worker's own IndexedDB, key `auth` |

| When | What is written |
|---|---|
| Firebase names somebody who is not the saved person | the first four parts at once, before the record is read: a page left right then has saved the right person already |
| a good read, or a change the listeners hear | all of it |
| a read the rules refused | the first four, so the record is gone |
| a read with no answer | nothing |
| a sign-out | `null` |

- Its readers are the listeners and the bindings at each start ([above](#the-saved-account-first)), a start that cannot read the account, the early script of every web page ([bindings.md](bindings.md#the-early-script)), and the error reports, which name the person before the account has landed
- A copy that holds no record is told to no listener, since Basic would be a guess. Nor is the smaller copy of an older omega, but its plan still counts when the account cannot be read
- A copy that cannot be written holds nobody up and shows no message: the last one that was written stays. A new account's is about 2,700 characters, and a browser gives a site about 5 MB
- A value of Firestore's own kind in a brand's field, a reference or a timestamp, comes back from it as plain data

### The activity request (`activity.js`)

- After a sign-in and after a sign-up a browser tells the backend about the person it holds, in one request: `POST /omega/user/activity`. `Auth` hands every landed state to it, so a web page, a desktop window and an extension page send by the same rule
- **It goes out** at the first landed account of a person, when it says they have not agreed or are not finished, or when the backend has not heard of them since they signed in, or for a day. Once per account and page load: one a listener sends first is the page's own
- **It carries** the page's context, and the token at hand (`freshToken: false`) with `keepalive`, so a closed tab loses nothing. Until the account is finished it also carries the ticks of its sign-up (`consent.<uid>` in `omega.storage`), the attribution and the answer about tracking
- **It answers** `{ agreed }`. After a no the listeners hear the account once more, with `state.termsRequired` true, until a record says "agreed" or another person signs in. The finished record reaches the page by itself. Only a no from the backend sets it, never time, a missing record or a failed read
- **Nothing waits for it.** When it fails nobody is signed out or sent away, and the next page load sends it again
- It is silent when the account read was denied, on a page whose policy is `unauthenticated` (the next page sends it), and on one whose policy is `disabled`
- **`omega.auth.sendActivity({ consent })`** sends it now, with ticks of the caller's own: `{ source, legal: { granted, text }, marketing: { granted, text } }`. The `/agree` page calls it. It rejects with the request's error
- **`omega.auth.settleTerms()`** answers whether the person has agreed: at once when the record says so, else once the backend has answered this page's request. It waits for a sign-in that is on its way, and answers for that person. `/token` and `/agree` wait on it
- **A brand with no backend sends none.** Each build says whether the brand declares a backend target, as `omega.config.backend`
  - The ticks of a sign-up stay in the browser, under the person's uid. They go out on a later visit, once the brand has a backend
  - Nobody is led to `/agree`, since only a backend can say no, and `settleTerms()` answers `true` at once

## Sign-in of an app (`sign-in.js`)

- **Exports**: `createSignIn({ site, open, returnUrl, store, signIn, waits, logger })`
- The ONE way an app signs in through its brand's website, on every target. The desktop's main process and the extension's background build one each, where their session lives
- **An app finishes only a sign-in it started itself.** A one-time value goes out with the request and has to come back with the answer, within one hour
- The website does not run on it. It is the page that answers, so it has nothing to bring back

| Function | What it does |
|---|---|
| `start()` | Makes the value, or takes the one that still waits, gives it an hour, saves it and opens the website. Answers the address it opened, and rejects when it could open none |
| `finish(url)` | Takes in an address that may hold an answer, and says whether it signed somebody in. It never rejects |
| `cancel()` | Forgets the value, so an answer that comes later is refused |
| `waiting()` | Says whether a sign-in can still be answered |

- **What `finish()` makes of an address**:
  - with no `authToken` in it, it is no answer, and nothing happens;
  - a wrong, a used or a late value is refused with one line in the log, and what waits goes on waiting;
  - the right value is forgotten first, then its token signs the person in
- "Sign in" pressed twice keeps the value, so whichever page the person finishes signs in
- There is no timer. The hour is looked at when an answer comes in, so it holds for an app that was closed and for a background that was asleep
- Another browser on the computer may answer. The value counts, never the browser, and the app signs in as the person of that browser
- No line of the log holds the token or the value

**What a target hands it**

| Option | Desktop (main) | Extension (background) |
|---|---|---|
| `site()`: the website's address | `omega.getWebsiteUrl()` | `omega.getWebsiteUrl()` |
| `open(url)`: opens a page for the person | the system browser | a new tab |
| `returnUrl()`: the app's own address for the answer | `<brand.id>://auth/token`. In development, a server on `127.0.0.1` | none: the answer stays in the address of `/token` |
| `store`: `get(key)` and `set(key, value)`, answered at once or later | `omega.storage` | an IndexedDB of its own (`lib/worker-store.js`) |
| `signIn(token)`: signs in, or throws | `omega.auth.signInWithCustomToken()` | the same |
| `waits(value)`: told when a wait begins and ends | tells every window | tells every page |

- A new target writes `open` and the way its answer comes back. The rest it has anyway
- **The addresses**: it opens `<site>/signin?returnUrl=<the whole /token address>`. The value is `state` where the answer will be: in the app's own address, or in `/token`'s
- **What it saves** is `{ state, expires }`, under `signIn`. The value opens nothing by itself, so it needs no vault
  - Whoever can write it makes the app take an answer, so a store that other pages reach closes the key to them, as the desktop's does ([desktop/storage.md](../desktop/storage.md#the-keys-main-keeps-for-itself))
- **While a sign-in waits and nobody is signed in, the app says so** in one line that stays: "You're not signed in yet. Finish on the website, or press Sign in again."
  - Every window and page shows it, also one that opens later. It goes with the next sign-in, and closing it ends nothing
  - Main or background tells each page through `omega.auth.setSignInWaiting(value)`
- One list of trips proves every target: `SIGN_IN_TRIPS` ([devkit](../devkit/index.md#test-modules-srctest)). How each target runs it: [desktop/auth.md](../desktop/auth.md#signing-in), [extension/auth.md](../extension/auth.md#sign-in-flow)

## How a person signs in (`sign-in-method.js`)

- **Exports**: `signInMethod(user)`
- The word for how a Firebase user signs in: `email` for a password, else the id of the first provider the account lists, such as `google.com`. It is `undefined` for an account that names none
- An app signs in with a token, so only the account itself can say it. The `login` event of an extension and of a desktop app takes the word from here, and so does the backend's `sign_up` ([analytics.md](../shared/analytics.md#identity-is-not-an-event))

## An account that is turned off (`disabled-account.js`)

- **Exports**: `ACCOUNT_DISABLED`, the sentence for a person whose account is turned off: `This account has been disabled. Please contact support.`
- It lives once, in `@omega.js/account`, whose copy this package carries, so a page and [the backend's refusal](../backend/common-operations.md#an-account-that-is-turned-off) say the same words
- **Read by** the sign-in pages of @omega.js/web, for Firebase's code `auth/user-disabled`: after a password, after another service's popup, and back from another service's page

## Forms (`form-manager.js`, `field-error.js`, `form-focus.js`, `file-accept.js`, `form-secrets.js`, `form-fields.js`)

- **Class**: `FormManager`, one per form: `new FormManager(omega, '#my-form', options)`. How a page holds its submit button back: [page-contract.md](../web/page-contract.md#5-forms-gate-their-submit-control)
- **Every form uses it, on every target.** A website's page, a desktop window and an extension's page import it alike: `import { FormManager } from '@omega.js/client/modules/form-manager.js'`
  - A brand installs nothing for that and never lists `@omega.js/client`: each build takes the client from omega's own folder, whether omega comes from npm or from a folder on your computer
  - The `.js` stands in the path of every module of the client
- **`warnOnUnsavedChanges`**, on by default, asks before a person leaves a form they typed in. A form nobody touched, or that was sent, asks nothing
  - On a website, and on an extension's page in a tab, the browser asks in its own words
  - In a desktop app the window asks: "Leave without saving?" ([windows.md](../desktop/windows.md#a-form-somebody-typed-in))
  - A form that leads away with what was typed calls `setDirty(false)` first, or turns the option off
  - A `submit` handler that throws saved nothing, and one that answers `false` saved nothing either, such as a "send a test" button. The words stay, the form can be sent, and the page still asks
- **A form fills itself from the page's address**, each parameter in the field of that name: `/contact?email=...` fills `email`. The parameters of ads and campaigns are left alone
  - A group of checkboxes is filled from an address that names it once for each ticked box
  - A parameter that names no field, or names a file field, changes nothing, so a broken link never holds a form
- **A handler gets the fields nested**: `user.email` is `{ user: { email } }`, and a group of checkboxes is one object of booleans. `fieldsByName(data)` of `form-fields.js` answers them by field name again
- **On a dev build it logs each change and each submit**, for whoever builds the form. In every line it prints, `setData()` included, `[hidden]` stands for the value of a secret field, and an empty one stays empty
  - A field is secret by the last part of its name (`password`, `token`, `secret` and the like), or because it began as a password field. The eye button changes nothing of that
  - What a handler of your own prints is yours: it gets the real values
  - A production build has none of these lines
- **A form is emptied when somebody signs in who is not the last person this page has seen**, before the bindings and the listeners fill it. The values go, and the field errors, the "unsaved" mark and the end of a form that was sent with them
  - A visitor's words stay for whoever signs in. A person's own stay through a new plan, a sign-out and their own return
  - Words typed after somebody signed out go too when another person signs in: the page cannot tell whose they are
  - A form that a gate holds, or that waits for its data, stays held. One that is being sent ends ready for the next person, and its answer marks no field
  - Emptying a form fires its `reset` event. A page that draws something beside its fields clears that there. A page that edits a record in the form loads it again there, or closes its dialog and lets go of the record's id
  - The `reset` can come with [the saved account](#the-saved-account-first), so what loads a record on it asks `await omega.auth.getUser()` first
- **`reset()`** does the same by hand. It also opens a form again that had ended "submitted", its button in its own words
  - It opens one that is being sent, too. The answer to that submit still shows its notice, and changes nothing of the form any more
- **`destroy()`** ends all of it, for a form that leaves the page for good
- **A wrong field is said to a screen reader too.** Its error stands under it, the field gets `aria-invalid="true"`, and the error's text joins its `aria-describedby`. What the page wrote there stays
  - A group of radios gets the description alone, since a single radio may not carry `aria-invalid`
  - All of it goes when the person changes the field, and at the next submit
  - A `submit` handler refuses values with `throwFieldErrors({ field: message })`. It throws, and the fields are marked as the submit ends. A handler that catches that error throws it on, or no field is marked
- **The keyboard focus stays in the form.** The controls are disabled while it is sent, which takes the focus away. After that it goes:
  - to the first refused field, whether the form's own check refused it or the `submit` handler (`throwFieldErrors()`);
  - else back to what had it;
  - on a form that takes no second submit (`allowResubmit: false`), to a line with its `submittedText` that is not drawn.
  - A `submit` handler that hides the form, or takes it off the page, calls `formManager.moveFocus($element)` with what took its place
  - A focus the person has moved since stays where it is

### What a field asks for

- **Every field a person types or chooses in says what it asks for**, in its `autocomplete`, with a word of the [HTML standard](https://html.spec.whatwg.org/multipage/form-control-infrastructure.html#autofill). With no word the browser guesses from the field's name and label. So it can offer an admin their own address on a form about somebody else

| The field asks for | It says |
|---|---|
| the visitor's own name, address, company, birthday, phone | the standard's word: `given-name`, `email`, `organization`, `bday`, `tel-national` and the rest |
| the account to sign in to | `username`, also where that is an email address |
| the password of that account | `current-password` |
| a new password, for oneself or for somebody else | `new-password` |
| somebody else's data, a search, a discount code, any other date or choice, free words | `off` |

- **A form whose fields all ask for nothing says `off` once**, on the `<form>`. The standard gives each field in it that word
- **A password field says one of its two words itself.** `off`, its own or its form's, is only a request, and a browser may still offer a saved password on it
  - A key that no browser should keep says `off` all the same, as on the page that asks for the backend's admin key
- `on` says nothing: it leaves the guess to the browser
- A street in one line is `address-line1`. `street-address` is for a `textarea`, a `select` or a hidden field
- **An id, a path or a list of addresses also says `autocapitalize="none" spellcheck="false"`**, so a phone gives it no capital letter and the browser no red line. A discount code says `autocapitalize="characters" spellcheck="false"`. On the `<form>` both reach every field in it
- A checkbox, a radio button, a slider, a color, a file, a hidden and a read-only field need no word
- A test holds the html of omega's own pages to these words (`packages/web/test/pages/forms-guard.test.js`). It reads no page of a brand, and sees no field that a script draws: give such a field's form the `off`

## Bindings (`bindings.js`)

- **Class**: `Bindings`
- **Key Methods**: `update(data)`, `getContext()`, `clear()`
- **HTML Attr**: `data-omega-bind`
- **Actions**: `@text`, `@value`, `@show`, `@hide`, `@attr`, `@style`
- **Deep reference**: [bindings.md](bindings.md) — comma syntax, condition operators, state paths, skeleton loaders, root-key filtering

## Request (`request.js`) — harmonized API fetch

- **Instance API**: `await omega.request('/omega/user/token', { method: 'POST', body: {} })`
- **Options**, beside what `fetch` takes (`method`, `headers`, `keepalive`, ...):

| Option | What it does |
|---|---|
| `method` | GET unless given, POST when there is a `body` |
| `body` | An object is sent as JSON; a string, form data and other raw bodies go as they are |
| `auth: false` | Sends no Bearer token, for a public route |
| `uid` | Names the person the call is for, on a press that waits before it calls ([below](#whom-a-call-goes-out-as)) |
| `freshToken: false` | Sends the token at hand, where a call otherwise gets a fresh one. It saves a round trip to the Auth server |
| `output: 'complete'` | Answers `{ status, ok, headers, data, properties }` in place of the body alone |
| `tries` | How many attempts a lost connection or a 5xx gets, 1 unless given |
| `timeout` | How many milliseconds each try may take. The first try's time includes the sign-in token |
| `signal` | The caller's cancel. It counts from the first moment of the call, and beside a `timeout`. The call rejects with the very reason it was aborted with, and nothing more is sent |
| `wakeup: true` | Below |

- **`wakeup: true`** ([#637](https://github.com/omegajs-dev/omega/issues/637)): a fire-and-forget GET that warms a cold backend and nothing else — `omega.request(WAKEUP_ROUTE, { wakeup: true })`, with `WAKEUP_ROUTE` exported by this module (the ONE route every surface pings, [#644](https://github.com/omegajs-dev/omega/issues/644)). It appends `wakeup=true` to the URL, mints no ID token, reads no response body, returns `undefined`, and RESOLVES rather than throwing when the network is down. @omega.js/backend's middleware answers a wakeup before it loads a route or authenticates, so every route is the same warm-up at the same price and none of them runs.
  - On a brand with no backend target no wakeup is sent.
- **Behavior**: leading-`/` paths resolve through `getApiUrl()`; absolute URLs pass through. A Firebase ID token rides as `Authorization: Bearer` when signed in.
- **A call that fails throws**, with a message a person can read and a `code` to test:

| `error.code` | What happened | Beside it |
|---|---|---|
| the HTTP status (a number) | The backend refused the call | `data` (the parsed body) and `properties` |
| `'timeout'` | The last try had no whole answer within `timeout`, or the sign-in token did not come in time. Then nothing was sent and there is no other try | the browser's own error as `cause` |
| `'network'` | No server was reached, or the answer stopped halfway | the browser's own error as `cause` |
| `'person-changed'` | Somebody else is signed in now than the one the call is for, so nothing was sent and nothing is tried again ([below](#whom-a-call-goes-out-as)) | nothing |

- An answer that is cut off in the middle fails; it never counts as an empty one
- A cancel throws the caller's own reason, with no `code` of omega's. It ends the wait for the token and the half second between two tries too, and no other try starts
- A mistake in the call (a bad address, header, method or option) throws the browser's error at once, with no `code` and no second try
- **omega-properties**: the backend assistant attaches this header (code, tag, usage current+limits, schema, additional) to every response; `omega.request()` parses it on success AND error, and merges server usage into the `usage` bindings key — `data-omega-bind` elements refresh automatically.
- **Standalone**: a context with no browser instance builds its own with `createRequest({ getApiUrl, getIdToken, hasBackend, onProperties, onUnauthorized })` from `@omega.js/client/modules/request.js`.
  - The extension background and desktop main each build their `omega.request()` on their own session this way, once per instance, and their token sync fetches through it.
  - Only `getApiUrl` and `getIdToken` are required. `hasBackend()` answers whether the brand runs a backend, which decides whether a wakeup is sent.
  - `getIdToken(force, uid)` gets the call's own `uid`. When it rejects with the code `person-changed` the call is not sent. With any other error it goes out with no token, unless the time limit or a cancel came first.
- **401 probes the session** ([#798](https://github.com/omegajs-dev/omega/issues/798)): a 401 on a request that asked for auth calls the optional `onUnauthorized` dep (the instance passes `omega.auth.probeSession()`) without awaiting it and swallowing its rejection, then throws the caller's error unchanged. `auth: false` requests and every other status never call it.

### Whom a call goes out as

- **A page sends a call as the person whose account it holds, or it sends nothing.** Somebody else can sign in while the page is open, in another tab say. Firebase tells the page at once, and their account lands a moment later. In between the page still shows the one before, so a press must not act for the next

| The page holds | Signed in now | The call |
|---|---|---|
| nothing yet, since it is starting | anybody, or nobody | goes out, once the saved session is back |
| nobody | Bob | goes out as Bob |
| Ada | Ada | goes out as Ada |
| Ada | Bob | is refused with `person-changed`, and nothing is sent |
| Ada | nobody | goes out with no token |
| anybody | anybody | goes out with `auth: false` or `wakeup: true`, since it carries nobody |

- **Whom the page holds is `omega.auth.user`**, the last account the server told of. A [saved account](#the-saved-account-first) that is on screen already does not count
- The error reads "Somebody else is signed in now, so nothing was sent. Check who is signed in and try again." A page can show it as it is. The next person's account then lands by itself
  - Code that asks for this error takes its code from the module: `import { PERSON_CHANGED } from '@omega.js/client/modules/request.js'`
- **A press that waits before its call names the person who pressed.** The next person can land during a dialog or a captcha, and the page holds them by then. So the handler takes the `uid` first, before any wait:

```javascript
form.on('submit', async ({ data }) => {
  // Who pressed: somebody else can sign in while the dialog stands
  const { uid } = omega.auth.user;
  const size = await askForSize();

  await omega.request('/orders', { method: 'POST', uid, body: { ...data, size } });
});
```

- A press that calls at once needs no `uid`: the page's own person is taken at the call
- **A press never asks `getUser()` first.** That waits for the next person, and the call would go out as them. One that must know whether anybody is signed in takes the `uid`, asks then, and hands the `uid` to the call. `getUser()` comes first for a load alone, which is for whoever is here: the saved account of the next person comes before the server's, and a load that starts then is refused
- **Code that talks to Firebase itself takes the session from `await omega.auth.sessionUser(uid)`**, never from `omega.firebaseAuth.currentUser`, and asks for it again after a long wait such as a popup
- **Desktop's main process and the extension's background show nobody**, so they compare only a `uid` that a call names. A window or a page that has them call for it sends its person's `uid` along ([desktop](../desktop/auth.md#a-window-that-has-main-call-for-it), [extension](../extension/auth.md#a-page-that-has-the-background-call-for-it))

## Device (`device.js`) — local device stats

- **Class**: `Device` (`omega.device`)
- **Key Methods**: `getUsageDuration(unit)`, `getSessionDuration(unit)`, `getInstalledDate()`, `getSessionCount()`, `getBindingData()`, `reset()`
- **Storage**: localStorage (web) or extension storage, key `omega_device`
- **Bindings**: seeds the `device` key on initialize (installed / session / version / duration) — distinct from the server-derived `usage` key (see [bindings.md](bindings.md))

## Firestore (`firestore.js`)

- **Class**: `Firestore`
- **Key Methods**: `doc(path)`, `collection(path)`
- **Doc Methods**: `.get()`, `.set()`, `.update()`, `.delete()`, `.onSnapshot()`
- **Query Methods**: `.where()`, `.orderBy()`, `.limit()`, `.startAt()`, `.startAfter()`, `.endAt()`, `.get()`, `.onSnapshot()`
  - `.startAt()` begins at its value and `.startAfter()` at the next one. Both take values of the fields the query is ordered by, never a document of `omega.firestore`
  - To turn pages by id: `.orderBy('__name__').limit(20).startAfter(lastId)`
- **`.onSnapshot(callback, errorCallback, options)`** follows a document or a query, and answers the function that stops it. `options` is Firestore's own, and the snapshot carries Firestore's `metadata`: with `{ includeMetadataChanges: true }` it also tells when the connection goes (`metadata.fromCache`) and comes back
  - A Firestore that does not load reaches the error callback too. An error ends the listener for good, as Firestore's own does
- **A record nobody listens to is forgotten**, so a page that must have it with no connection keeps an `onSnapshot()` listener on it, or handles the error of `.get()`
- **Instance**: the first read awaits `omega.loadFirebaseFirestore()`, the one Firestore instance (emulator already connected on a local stack); there is no second `getFirestore` path. Code that needs the raw instance (the admin pages' count queries) awaits the same loader. See [architecture.md § What boot loads](architecture.md#what-boot-loads-and-what-waits-for-first-use)

## Background jobs (`jobs.js`)

- **Class**: `Jobs`, reached as `omega.jobs`: a page's side of the backend's [background jobs](../backend/background-jobs.md#on-the-page), where each call is explained. A website, a desktop window and an extension's page have it, over `omega.firestore`.
- **Key Methods**: `watch(name, callback, errorCallback)` answers `{ start(data), stop() }`; `writeOut(id, callback, errorCallback)` and `follow(id, callback, errorCallback)` each answer the function that stops it
- Each callback gets `{ id, status, progress, result, error }`

| Helper | What it does |
|---|---|
| `background-job.js` | What the backend and the page both know of a job: the collection, the 3 seconds between two parts, `readValue()` and `shownJob()` |
| `write-out.js` | `createWriter(show)`: a value that comes in parts, its texts handed over bit by bit |

## Notifications (`notifications.js`)

- **Class**: `Notifications`
- **Key Methods**: `ask()`, `isAsking()`, `isOn()`, `isSupported()`, `isSubscribed()`, `subscribe()`, `requestPermission()`, `unsubscribe()`, `getToken()`, `onMessage()`, `syncSubscription()`
- **`ask()`**: a page's own question. It asks each time it is called, at a moment the browser shows it ([below](#when-a-person-is-asked)). It answers nothing and never rejects: a failure is one warning in the log. Two calls at once are one question
  - `ask({ automatic: true })` is how omega itself asks: at most once in 7 days
- **`subscribe()`**: for a button that says so. It asks at once, saves the subscription and answers `{ subscribed, token }`, or rejects. The switch on the account page calls it
- **`isAsking()`**: true while the browser's question stands. The exit popup reads it: the question takes the pointer and the focus off the page, and nobody leaves by that
- **`isOn()`**: whether the brand asks for notifications at all, `client.pushNotifications.enabled` (on by default). Every ask reads it there, a brand's own included, so no caller checks it first
  - With them off, `subscribe()` answers `{ subscribed: false, token: null }`, `requestPermission()` and `syncSubscription()` answer `false`, and `ask()` does nothing. The browser asks nothing, no error is thrown, and the messaging SDK is not loaded
- **`isSupported()`**: synchronous. True when the browser has Notification, a service worker and the Push API, and Firebase is configured (`omega.firebaseApp`). It never loads the messaging SDK
- **`getToken()`**: this browser's token, or `null` until the person has allowed notifications, and on a page with no service worker. It never asks
- **`syncSubscription()`**: ties the subscription of a browser that allowed notifications to whoever is signed in, and never asks. A website runs it once for each person a page meets
- **Messaging instance**: every method that needs it awaits `omega.loadFirebaseMessaging()`, once per page. A question comes before it, so a person who says no loads no SDK
- **Storage**: Saves to localStorage and Firestore
  - The record in Firestore, `notifications/<token>`, holds the person's answer about tracking as `trackingConsent`. The backend counts the subscription by it and by the answer on the account ([analytics.md](../shared/analytics.md#consent))
- **VAPID key**: read from `config.cloud.messaging.vapidKey`, omega.json5's one home for it. Public by design.

### When a person is asked

- **omega asks by itself** in these moments, and in no other:
  - 60 seconds after the first click on a page, for a signed-in person as for a visitor. Who clicks nothing is asked nothing.
  - At once on the first calm page after a sign-up, on the first calm page after a sign-in, and on a receipt once the purchase is confirmed.
- **Never twice in 7 days by itself**, whichever of these moments comes. The rest counts for the browser, signed in or not, and it starts with every question somebody could see, a page's own and a pressed button's included.
- **A brand's page asks** with one call, `omega.notifications.ask()`. It waits for no rest, so call it where something happened, never as each page opens.
- **A person who asks for it** with a button is asked at that press: `subscribe()`, as the switch on the account page calls it.
- **A page with something waiting asks nothing by itself**, and the next calm page does. It says so with `autoRequest: 0` in its frontmatter ([the lines](../web/frontmatter.md#a-page-that-asks-nothing-about-notifications)).
- **Two settings** say how, under `client.pushNotifications.config`. Each is a number of milliseconds, or a sum in a string (`'1000 * 60'`):

| Setting | Default | What it says |
|---|---|---|
| `autoRequest` | `1000 * 60` | The wait after the first click on a page. `0`: no question comes by itself, the one after a sign-in included. A confirmed receipt still asks, and so does a page's own `ask()` |
| `timeout` | `1000 * 60 * 60 * 24 * 7` | The rest before omega asks the same browser again by itself. The last question's time is `pushNotifications.timestamp` in `omega.storage` |

- **What `ask()` reads**, in this order:
  1. Notifications are off, unsupported or blocked, or the page has no service worker: it does nothing.
  2. They are allowed: it subscribes with no question, whatever the rest says.
  3. The question is an automatic one, and this browser was asked within `timeout`: it does nothing.
  4. Else it waits for a moment the browser shows a question, reads all this again, and asks.
- **The moment.** Chrome and its relatives show a question at any time. Firefox and Safari, old ones too, show one only within a click, so there it comes at the next click.
  - A click on a link, or anywhere in a form, is passed over. The wait goes on to the next one, and `ask()` stays pending meanwhile. A key, or a click before the call, never counts.
  - A button whose own listener calls `ask()` asks at that click. A link, a control in a form and a click trigger (`omega.triggers`) do not: there `ask()` waits for the next click, and `subscribe()` asks at once.
- **After a sign-in.** Pressing a button of the sign-in or sign-up form leaves a mark in the tab, and the next calm page asks and takes it off ([web/libs.md](../web/libs.md#the-question-after-a-sign-in)). Somebody who signed in for an app or for another program is not asked.
- **A desktop window and an extension page ask nothing**, since they register no service worker. A desktop window that shows the brand's website is the website, and follows its rules.

## ServiceWorker (`service-worker.js`)

- **Class**: `ServiceWorker`
- **Key Methods**: `isSupported()`, `register()`, `ready()`, `postMessage()`, `onMessage()`, `getState()`, `unregisterAll()`
- **`registered`**: a promise of the page's registration, or of `null` where the page registers none or it failed. The boot never waits for the worker, so code that needs the registration awaits this. It says nothing about an active worker: `ready()` does
- **Registration policy**: `serviceWorker.enabled` (default true) registers at
  scope `/` with `updateViaCache: 'none'` on every init — dev included (the
  worker is how push/caching get tested locally, and same-scope registration
  is what replaces a DIFFERENT project's worker left on the same localhost
  port). `enabled: false` calls `unregisterAll()` instead — the origin is
  swept clean, never left to a stale foreign worker.
- **Under a URL-path mount** ([#360](https://github.com/omegajs-dev/omega/issues/360)):
  when the page carries the web build's `<html data-omega-path-prefix>` stamp,
  `register()` mounts the script and the scope under it
  (`/workkit/service-worker.js` at scope `/workkit/` — the only scope a script
  served from there can claim) and appends the prefix to the script URL as
  `?omega-path-prefix=…`, which is how the worker (no document, no stamp) learns
  the mount for the URLs it builds. No stamp means the domain root and an
  unchanged registration.

## Path prefix (`path-prefix.js`)

- **Exports**: `pathPrefix()`
- The base path this page is mounted under (#355), read off the web build's
  `<html data-omega-path-prefix>` stamp — `''` at the domain root,
  `'/workkit'`-shaped otherwise. The client's mirror of the web package's
  runtime helper (`core/js/libs/path-prefix.js`); nothing imports across the
  package boundary.
- **Read by**: the ServiceWorker registration above ([#360](https://github.com/omegajs-dev/omega/issues/360))
  and the instance's refresh-new-version poll, which fetches the build manifest
  at `<prefix>/build.json` ([#364](https://github.com/omegajs-dev/omega/issues/364))
  — root-relative, that poll 404s forever under a path mount.

## Slugify (`slugify.js`)

- **Exports**: `slugify(input)`
- The ONE slugifier of the stack: lowercase, apostrophes (straight and
  typographic) deleted, every run of anything but `a-z0-9` turned into one `-`,
  and `-` trimmed off both ends, so "Beginner's Guides" is `beginners-guides`.
- **Read by**: @omega.js/template-kit's `omega_slugify` filter, @omega.js/web's
  admin post editor, @omega.js/web's `src/sections.js` (a showcase demo
  variant's slug, `demo` when the label slugs to nothing), @omega.js/manager's
  devlog (`src/devlog/lib/generate-post.js`, a generated post's slug), and
  @omega.js/backend's `omega.utilities.slugify`
  (`packages/backend/src/omega/services/utilities.js`, the URL and the image
  filenames of `/admin/posts`, the newsletter's article CTA), so a slug the editor fills in and one
  a build renders agree.

## Shuffle (`shuffle.js`)

- **Exports**: `shuffle(list)`
- The ONE shuffle of the stack. It answers a new list in a random order that is even: each item has the same chance at each place. The given list stays as it is.
- **Read by** the backend's articles, for their feeds and links, @omega.js/web's sample of a collection in development, and the reasons on the account page's dialogs.

## Text case (`text-case.js`)

- The ONE home of the casing rules that turn an id or a word into text or a key. Each refuses anything but a string with a `TypeError` that names itself, so an absent value fails where it is passed.

| Rule | What it does | Example |
|---|---|---|
| `upperFirst` | the first character up, the rest as written | `iOS` is `IOS` |
| `titleCase` | every word between spaces: the first character up, the rest down | `growth-hacks` is `Growth-hacks` |
| `humanize` | every run of whitespace, `_` and `-` is one break, then `titleCase` | `work__life--balance` is `Work Life Balance` |
| `kebabTitle` | every `-` is a space, each word's first character up, the rest as written | `API-reference` is `API Reference` |
| `sentenceCase` | words split at separators and camelCase humps, all down, the first character up | `maxStoredMessages` is `Max stored messages` |
| `camelCase` | a `-` before a lowercase letter or a digit goes, and that character goes up | `signed-dir` is `signedDir` |

- **Read by** @omega.js/web, @omega.js/backend, @omega.js/manager, @omega.js/template-kit and this package. `@omega.js/devkit`'s argv parse keeps a twin of `camelCase`, since the bin dispatcher loads no client module, and its test pins the two equal.

## Payment (`payment.js`)

- **Class**: `Payment`, reached as `omega.payment`: the brand's prices and plans, read off the config the build hands the page. No call goes out.

| Member | What it answers |
|---|---|
| `omega.payment.currency` | what the brand sells in, an ISO 4217 code: `USD` unless the brand names another |
| `omega.payment.products` | everything it sells, hidden and archived products too, `[]` for a brand that sells nothing |
| `omega.payment.product('pro')` | one of them, `null` for an id nobody sells |
| `omega.payment.unitAmount(product, 'monthly')` | one price of it, a [whole number in the smallest unit](../shared/config.md#amounts-of-money), 0 included. The key is a cadence, or `once` for a one-time product |
| `omega.payment.formatPrice(unitAmount, { currency, isShort })` | a price as a person reads it, `$9.99` |

- **The one line that writes a price**, in either place:

```
In a page's code:  omega.payment.formatPrice(999)
In a template:     {{ 999 | omega_money: resolved.config.payment.currency }}
```

- Both write `$9.99`. A template leaves the cents out of a whole amount, `$10`, and the call does so with `{ isShort: true }`.
- **A past order, a refund and a plan somebody has name their own currency**: `omega.payment.formatPrice(999, { currency: 'EUR' })` is `€9.99`. In capital or small letters, and with none, or `null`, the brand's own.
- An amount that is no number gives an empty text, and a part of a unit, `9.5` say, throws.
- **`product(id)` can be `null`**, so write `omega.payment.product(id)?.features` where the id may be an old one.
- **`unitAmount()` throws `Product "<id>" has no "<key>" price`** when there is none, so a missing price never reads as free.
- **Before the page has started it throws** `omega.payment: this page has not started, so wait for omega.ready first`. A page's module runs after the start. Code that runs as its file loads awaits `omega.ready`.
- Who has it: every page of a website, a desktop window, and an extension's popup, options page, side panel and other pages. An app's main process, an extension's background and its content scripts have none.

## Amounts of money (`amounts.js`)

- A sum of money is a `unitAmount`, a whole number in the smallest unit of its currency ([the rule](../shared/config.md#amounts-of-money)). These four take one in, give one out, and take a code off one.

| Function | What it answers | Example |
|---|---|---|
| `currencyDigits(currency)` | how many digits a currency has behind the point, 0 or 2 | `USD` is 2, `JPY` is 0 |
| `toUnitAmount(decimal, currency)` | a decimal, a number or a text, as a whole number | `9.99` in USD is `999` |
| `toDecimal(unitAmount, currency)` | a whole number as the text a service with decimals wants | `999` in USD is `'9.99'`, `1000` in JPY is `'1000'` |
| `afterDiscount(unitAmount, discount)` | what a code leaves, never below 0, half a cent rounded up. `discount` is `{ percent }`, `{ unitAmount }` or `null`, and one with `valid: false` takes nothing off | `1999` with 50 per cent is `1000` |

- **`toUnitAmount()` never rounds.** It throws on a value that is no number, or has more digits than the currency: `"9.999" is no amount in USD`. `toDecimal()` throws on a part of a unit.
- Both this module and `price-text.js` hand on `@omega.js/config/amounts`, the one home. So a page, a build and the backend work out one sum to the same cent.
- **An event of your own takes a decimal**, `Number(toDecimal(unitAmount, currency))` ([why](../shared/analytics.md#the-unit-of-money)).

## Prices as text (`price-text.js`)

- The ONE place a price becomes text, in the browser and in a build. Every price takes the English form, whatever the visitor's language.

| Function | What it answers | Example |
|---|---|---|
| `priceText(unitAmount, currency)` | the amount with no sign, its cents only when it has some | `750` in USD is `7.50`, `1000` is `10`, `199000` is `1,990` |
| `moneyText(unitAmount, currency, { isShort })` | the amount with its currency's sign. `isShort` leaves the cents out of a whole amount, as a price card does | `1000` in EUR is `€10.00`, short `€10` |
| `discountText(discount, currency)` | what a discount takes off. `discount` is `{ percent }` or `{ unitAmount }` | `{ percent: 20 }` is `20%`, `{ unitAmount: 1000 }` in EUR is `€10.00` |
| `currencySign(currency)` | the sign alone, for a card that draws it in a part of its own | `€`, `$`, `CHF` |

- `currency` is an ISO 4217 code, in capital or small letters. One that is no three-letter code throws, and so does a part of a unit, `9.5` say.
- An amount that is no number gives an empty text.
- **A page writes a price with [`omega.payment.formatPrice()`](#payment-paymentjs)**, which answers with `moneyText()` and knows the brand's currency. No page imports `moneyText()` itself.
- **Read by** @omega.js/web's pages and its pricing composer, and by the filters [`omega_price`, `omega_money` and `omega_currency_sign`](../web/template-kit.md#prices).
- What a price comes to per month is `pricePerMonth(unitAmount, cadence)` of `payment-cadences.js`, rounded up to the smallest unit. What a yearly price saves is `annualSavingsPercent(unitAmount)` beside it ([shared/config.md](../shared/config.md#the-price-of-a-product)).

## JSON in a script (`script-json.js`)

- **Exports**: `scriptJson(value, indent = 0)`
- The ONE way a value is written into a page's script. It answers the value as JSON with every `<` as `\u003c`, so no value can end the script or open a comment in it, and it reads there exactly as it was. A missing value is `null`.
- **Read by** the filters [`omega_jsonify` and `omega_json_escape`](../web/template-kit.md#a-value-in-a-script), @omega.js/web's production build, and the [vert document](../web/ads-system.md).

## The visitor's answer (`tracking-consent.js`)

- The one rule for everything that needs the visitor's yes: Google's ads and the [recordings of visits](../shared/monitoring.md#recorded-visits). `category` is `'analytics'` or `'marketing'`.

| Function | What it does |
|---|---|
| `allowsTracking(omega, category)` | Whether the answer in effect right now allows it |
| `onTrackingAnswer(omega, category, listener)` | Calls `listener(true or false)` at each later answer. It answers the function that ends the listening |

- A website keeps the answer, on its instance: `omega.getTrackingConsent()` and `omega.onTrackingConsentChange(listener)`. A website page with no record to ask is a no.
- An app and an extension have no banner, so nobody is asked there, the answer is yes, and no later one comes.
- What each category covers: [shared/analytics.md § Consent](../shared/analytics.md#consent).

## Addresses (`site-page.js`, `loopback.js`, `page-of.js`, `shown-link.js`)

- **`websiteUrl(context, writer, environment, options)`**: the website of the run an app is in, behind the desktop's and the extension's `getWebsiteUrl()`. It is the local site in development and in testing, `brand.url` in production, and throws where neither is known
- **`sitePage(site, route)`**: the address of a page on a website, whatever path the site stands under: `/signin` on `https://acme.github.io/acme-web` is `https://acme.github.io/acme-web/signin`. With no site it throws, naming `brand.url`
- **`siteRoute(site, address)`**: the other way round: the route of an address on that site, `null` for one anywhere else. `routeUnder(sitePath, pathname)` is the same for a path alone
- **`isLoopback(url)`**: whether a parsed address is one on this computer: `localhost`, `127.0.0.1` or `[::1]`, at any port. Its three readers are the client's own check of a return address (`isValidRedirectUrl`), the website's `/token` page, and the desktop's gate on remote content (`src/utils/secure-remote-url.js`)
- **`pageOf(route)`**: the page a route leads to, whatever the language of the copy: `/es/terms/` is `/terms`. The website's auth pages read it, and the extension's sign-in route
- **`shownLink(text)`**: a link as a log may name it, up to its `?` or `#`, since what follows can be a sign-in token. Any other text comes back unchanged

## Deep links (`deep-link.js`)

- `createDeepLink()`: the ONE listener for the links that open an app, behind the desktop's and the extension background's `omega.deepLink`. Its routes, the `ctx`, the order and the wait: [deep-link.md](deep-link.md).

## Coded error (`error-with-code.js`)

- **Exports**: `errorWithCode(message, code)`
- The ONE builder of an Error carrying a `code`: an HTTP status, or a named code a caller matches on (`request.js`'s `'timeout'` and `'network'`).
- It imports nothing, and what a caller adds besides the code (`request.js` sets `properties` and `data`) stays at the caller.
- **Read by**:
  - this package's `request.js`: every refused API call;
  - @omega.js/backend's runtime and test library;
  - @omega.js/manager's `src/lib/google-auth.js` (the headless consent error) and `src/lib/automation-client.js` (a failed extension command);
  - @omega.js/web's `core/js/libs/auth/oauth.js`: a development page's simulated error.

## Site path (`site-path.js`)

- **Exports**: `isSitePath(value)`
- The ONE home of the return-path rule: true only for a string that starts with a
  single `/` and carries no `//`, no backslash and no whitespace (a query and a
  hash are fine), so an absolute URL, `//host`, `/\host` and `javascript:` are all out.
- **Read by**: @omega.js/backend's connections route, which refuses a `returnUrl`
  that fails it (the 400 words the rule as `RETURN_PATH_RULE`), @omega.js/backend's
  test redirect route (`src/omega/routes/test/redirect/get.js`), which refuses a
  `url` that fails it, and @omega.js/web's connections callback, which runs it
  again before handing the value to `location`.

## Sentry (`sentry.js`)

- **Class**: `Sentry` (`omega.sentry`)
- **Key Methods**: `schedule(config)`, `init(config)`, `captureException(error, context)`
- **Gate**: `schedule()` first asks `@omega.js/monitoring`'s one gate, `resolveConfig`, with `@omega.js/monitoring/browser`'s `readGates(omega)` off the page's `config.environment`. A page has no force switch: [monitoring.md § The switches](../shared/monitoring.md#the-switches)
- **Turned down**: a development or testing page imports no SDK, logs the gate's reason once, and lets go of the buffer as a failed load does
- **Start**: `initialize()` calls `schedule()` when Sentry is on and never awaits the SDK. `schedule()` installs the early-error buffer (`@omega.js/monitoring/browser`'s `installEarlyErrorBuffer`), then hands `init()` to `dom.js`'s `whenSettled`, with a timer standing in where `requestIdleCallback` is missing. A test drives the window's `requestIdleCallback` (or its `load` event). The sequence and its timings: [monitoring.md § When Sentry starts](../shared/monitoring.md#when-sentry-starts)
- **Replay**: when `init()` has initialized the SDK it captures every buffered entry through `Sentry.captureException` (so `beforeSend`'s filters apply), stops the buffer's listeners and empties it: each early error is captured once. A buffered `error` or `unhandledrejection` rides the SDK's own global-handler mechanism (`handled: false`, `auto.browser.global_handlers.onerror` / `.onunhandledrejection`); a buffered `captureException()` call keeps its own context
- **Before init**: `captureException()` pushes `{ type: 'capture', error, context }` to the buffer instead of dropping it; with Sentry off (no buffer) it logs and returns null
- **Failed load**: when `init()` rejects (the SDK import failed), the buffer's listeners stop and it empties for good, and `captureException()` stops pushing
- **Filtering**: Blocks Lighthouse, Selenium/Puppeteer; a page outside production never gets this far (the Gate above)
- **Recorded visits**: once the SDK has started, `init()` adds the recorder while the visitor allows analytics, at once or at a later yes. A no stops it until the next page. What is recorded and what is hidden: [monitoring.md § Recorded visits](../shared/monitoring.md#recorded-visits)

## DOM (`dom.js`)

- **Exports**: `pageDocument()`, `loadScript(options)`, `ready()`, `whenParsed(fn, options)`, `whenSettled(fn, options)`, `replaceChildren(el, ...nodes)`
- **`pageDocument()`**: the global `document`, or null where there is none (a worker, Node). The ONE home of that default
- **`replaceChildren(el, ...nodes)`**: the ONE way browser code swaps an element's children. It calls the native `replaceChildren` where the browser has it, else clears `innerHTML` and appends, because the native method is newer than the browser floor ([devkit](../devkit/index.md)'s `NEWER_BROWSER_APIS`). Every other site calls this helper (motion's marquee, verts' promo, web's dev palette and the verts test page)
- **`whenParsed(fn, { doc })`** (also `omega.dom.whenParsed`): the ONE wait for a parsed page, and `ready()` is its promise form
  - It runs `fn` at once when `doc` (the page's `document` unless given) has its root element and is past `loading`, else once at `doc`'s `DOMContentLoaded`, and returns nothing
  - The icon renderer, motion, desktop's preload (theme applier, title bar stamp) and renderer binders (tooltips, verts), and extension's vert binder all wait through it
- **`whenSettled(fn, { timeout, fallbackDelay, doc })`**: the ONE scheduler for work kept out of the first-paint window (the motion dotfield, the Sentry SDK). Once `doc` is complete (no `doc` counts as complete), or at the window's `load`, or after a 10 s ceiling when `load` never fires, it asks `requestIdleCallback` with `timeout`; where that is missing it runs `fn` after `fallbackDelay` ms, or at once when none is given
- **loadScript Options**: src, async, defer, crossorigin, integrity, timeout, retries

## Utilities (`utilities.js`)

- **Exports**: `clipboardCopy()`, `escapeHTML()`, `sanitizeURL()`, `renderMarkdown()`, `showNotification()`, `getPlatform()`, `getBrowser()`, `getRuntime()`, `isMobile()`, `getDevice()`, `getContext()`
- **clipboardCopy(input)**: copies a string or an element's value/text; the returned promise REJECTS when the clipboard refuses (denied permission, blurred document) — the legacy lane reads `execCommand`'s return, so no lane reports a failed copy as success ([#726](https://github.com/omegajs-dev/omega/issues/726)).
- **escapeHTML(input)**: walks strings, arrays and objects recursively; escapes `& < > " '` (quotes too, so an escaped value is safe inside an attribute). Non-strings pass through.
- **sanitizeURL(url)**: returns the URL unchanged when it resolves to `http:`/`https:`, `''` for every other scheme (`javascript:`, `data:`, …).
- **showNotification(message, options)**: puts a line at the top of the page and answers its element. It goes after `timeout` milliseconds, 5000 unless given. One with `timeout: 0` stays until the person closes it or the caller removes the element.
  - A screen reader reads it out: at once for the types `danger` and `warning`, in its turn for the rest.
  - An `Error` as the message shows its text, as `danger` unless `type` says otherwise.

### renderMarkdown(text)

Untrusted text as safe markup — an escape-first mini renderer for API answers and user-supplied prose (ported from the workkit tower's issue dialog). It composes the two helpers above rather than owning escaping: the source is escaped ONCE up front and every rule then works on that escaped string, so no rule can resurrect a `<script>` that is already `&lt;script&gt;`.

- **Grammar**: `#`–`######` headings, fenced blocks (```` ``` ````), inline code, `-`/`*` bullet and `1.`/`1)` numbered lists, `**bold**`, `*italic*`, and `[label](href)` links. Anything else renders as the text it was — it is not a markdown engine.
- **Links**: `sanitizeURL` gives the scheme verdict and the href must additionally be absolute `http(s)` — a `javascript:`/`data:`/relative href leaves the bracket text as text, never an anchor. Built anchors are stashed behind a NUL sentinel while the emphasis rules run, so an href holding asterisks survives untouched. Anchors carry `target="_blank" rel="noopener"`.
- **Output shape**: headings render three levels down (`#` → `<h4 class="h6 mt-3 mb-2">`, floored at `h6`) so a rendered fragment never competes with its host page's title; fenced blocks render `<pre class="p-2 rounded"><code>` (Bootstrap utilities, same idiom as `showNotification`).
- **Edges**: empty/whitespace/`null` input returns `''` (the caller says what empty means); an unterminated fence still renders its content.

## Live Page (`live-page.js`) — the self-refreshing page primitives

- **Exports**: `loading(message)`, `swap(host, markup)`, `createFeedPoller(options)`
- **Pattern**: transport-free standalone module with the deps-injected seam `request` uses: the page boots it and hands it a fetcher, and it never reaches the instance. Ported from the workkit tower's page runtime.
- **`swap($host, markup)`**: writes `innerHTML` ONLY when the markup differs from what swap itself last wrote (a WeakMap keyed by the element), so an unchanged section keeps its DOM, focus, scroll position and open `details` across a poll. The comparison never reads `host.innerHTML` back — the browser re-serializes what it parses, so a read-back never matches the string that produced it and every tick would count as a change. Returns `true` when it wrote, which is what post-draw work (charts, listeners) hangs off.
- **`loading(message)`**: the spinner line a section shows while its feed has never answered — a first paint says which read it is waiting on instead of drawing an empty region. The message is escaped through `utilities.escapeHTML`.
- **`createFeedPoller({ feeds, fetcher, onChange })`**: `feeds` is the declared table (`{ name: { path, every, fresh? } }`, where `fresh` is the cache-bypass path a user-triggered refresh uses); `fetcher` is an `omega.request`-shaped function (resolves with the body, throws an `Error` carrying `.code`), so a page passes `omega.request` and a context with no browser instance passes its own `createRequest(...)`; `onChange` fires at every state transition (a read starting, a read landing) and is where the page repaints.
- **Poller surface**: `state` (`{ feeds, pending, stamp }`), `read(name, fresh)`, `readAll(fresh)`, `staleFeeds()`, `start()` (first pass, then arms one interval per feed; idempotent), `stop()` (also lets go of the visibility listener).
- **Hidden-tab pause**: the cadence stops while the page is hidden (a covered tab) and resumes with one immediate read on return. A visible-but-unfocused window keeps polling, and a context with no `document` (the extension service worker) keeps its cadence. There is no option for it.
- **Feed result shape**: `{ ok, data, status, reason }`. `status` is the thrown error's `.code`: an HTTP status, or `'timeout'` or `'network'` when no whole answer came, and null for an error with no code. `reason` is its message.
- **Keep-last-good**: a refresh that fails does NOT clear the page — the last good result stays in `state.feeds[name]` with a `stale` key naming why the refresh missed. A feed that has never answered simply carries its own latest failure. `staleFeeds()` returns `[{ name, reason }]` for both cases, which is what a chrome bar's "N feeds unavailable" chip draws from.
- **`state.pending`**: how many reads are in flight — a refresh is visible while it happens and the page under it keeps showing the data it already has.

## Verts (`verts.js`) — adblock-safe ad engine

- **Class**: `Verts` (+ `VertUnit` per mounted house unit, `PromoUnit` per mounted promo, both of `vert-units.js` and handed out here)
- **The page**: `new Verts(omega)`, `new VertUnit(omega, $el, options)` and `new PromoUnit(omega, $el, options, emit)` take no document: each reads the instance's own, `omega.doc`
- **Key Methods**: `render($el, options)` (the full ladder), `renderHouse($el, options)` (fallback lane directly — the desktop/extension lane), `mount($el, options?)` (lazy IntersectionObserver arm from `data-omega-vert*` attributes, idempotent), `bind(root?)` (auto-mount every `[data-omega-vert]`), `resolveSource(source?)`
- **`unmount($el)`** ends one slot: its live unit, a run of the ladder still under way, and its wait for the view or for a yes. The element is empty after it, and can be mounted again
- **Google's script waits for the visitor's yes to marketing** ([above](#the-visitors-answer-tracking-consentjs)). Until then the slot shows an own ad, or omega's promotion. A later yes fills it with no reload, once it is near the view ([the steps](../web/ads-system.md))
- **The ladder** (docs/web/ads-system.md, monorepo): AdSense when `advertising.providers.adsense.client` is configured and the type is a provider type — script-load failure of `adsbygoogle.js` IS the adblock detector (no bait divs, no poll); fill awaited via a MutationObserver on `data-ad-status` + timeout; `unfilled`/timeout/blocked → the `advertising.fallback` lane (`'inhouse'`) → no-fill collapse (`display: none` + `omega-vert:no-fill`)
- **House lane**: sandboxed iframe → `<source>/omega/verts/serve` (`parent`, `tags`, `vertId`, `height`, `theme`, cache-buster); origin-validated postMessage vocabulary `omega-vert:set-dimensions` / `omega-vert:click`; HOST-owned lifecycle — rotation timer (`rotateInterval`, off by default), staleness recovery (`visibilitychange`/`online` → reload when stale), fill timer
- **Source resolution** (`advertising.providers.inhouse.source`): `'self'` → `getApiUrl()`, `'company'` → `config.company.url` through the api derivation (`getApiUrl(null, companyUrl)`, which hands the company's url the resolved `company.cloud.config.projectId`, so a company on a default Pages host answers its project's `omega_api` functions address; a company with no project id there, or any other url on a default Pages host, throws naming `cloud.config.projectId` and the source resolves to nothing, with a warning), full URL → verbatim
- **Element vocabulary**: `data-omega-vert` (type: `display`/`in-article`/`in-feed`/`multiplex`/`house`), `data-omega-vert-size` (preset or px), `data-omega-vert-id`, `data-omega-vert-tags` — the web `verts/unit` section and the phase-4 desktop/extension binding share it
- **Events**: `omega-vert:fill` / `omega-vert:no-fill` / `omega-vert:click` / `omega-vert:reload` bubble from the host (+ `onFill`/`onNoFill`/`onClick`/`onReload` callbacks)

## Features (`features.js`) — the features contract in the browser

- **Shape**: a plain re-export, not a class — `import { resolveFeatures } from '@omega.js/client/modules/features.js'`
- **Exposes**: `isCountedFeature`, `isPacedFeature`, `featureMirrors`, `featureOverride`, `featureCounters`, `currentUsage`, `leftovers`, `isOfPeriod`, `productFeatureValue`, `daysInMonth`, `dayShare`, `nextReset`, `periodStart`, `resolveFeature`, `resolveFeatures`
- **A count is of the day and the month of its last use** ([the rule](../backend/usage-rate-limiting.md#two-counters-and-the-days-share)), and each of these reads it that way, now or at the moment handed in:
  - `featureCounters(account, id, now)` answers one feature's `{ monthly, daily, total }`, and `currentUsage(account, now)` the account's whole `usage`, its overrides as they stand. A page that shows the numbers itself takes them from one of the two.
  - `leftovers(counters, now)` names which of `'monthly'` and `'daily'` are old. `isOfPeriod(counters, period, now)` says whether the last use was in this `'day'` or `'month'`, and `periodStart(period, now)` when that one began.
- **Why it exists**: the derivations live ONCE, in `@omega.js/account` — the same module @omega.js/backend's `consume` gate reads — so the number that refuses a request and the number a usage card draws can never be two different numbers. `@omega.js/account` is a private package a consumer's install never resolves by name, and this package's dist carries it vendored, so this module is the DOOR a frontend goes through. Same idiom as `analytics.js` fronting `@omega.js/analytics` ([#647](https://github.com/omegajs-dev/omega/issues/647))
- **The catalog is config**, not a module export: `omega.config.features`, which the embedding framework's build bridges in beside `omega.config.payment`
- **`resolveFeature(id, { catalog, product, account, now })`** returns everything a surface needs to speak about one feature: `{ id, name, icon, definition, counted, paced, mirror, value, limit, planLimit, override, used, left, total, day: { limit, used, left } }`. `-1` is the unlimited sentinel wherever a limit or a remainder can appear
- **Callers**: the account page's billing panel (plan bullets and usage cards); `auth.js`'s `_resolveUsage` reaches the same functions directly

## Subscription (`subscription.js`)

- **Exports**: `resolveSubscription(account)`, what a stored account's plan comes to: `{ plan, active, trialing, cancelling, everPaid }`. And `FREE_PLAN`, the free plan as a subscription's `product` holds it: `{ id: 'basic', name: 'Basic' }`.
- `plan` is the plan that counts: `basic` for one that has ended, whatever plan the record names.
- The signed-in person's own is on [`omega.auth.user`](#authuser). This is for a record of somebody else, such as the one an admin's page has read:

  ```js
  import { resolveSubscription } from '@omega.js/client/modules/subscription.js';

  const { plan } = resolveSubscription(record);
  ```

- **Read by** the edit form of the admin's users page, and `FREE_PLAN` by the account page's billing. Both live once, in `@omega.js/account`: `omega.auth.user` goes by the rule too, and the backend writes that plan.

## Stamp (`stamp.js`)

- **Shape**: a plain re-export of `@omega.js/account`'s `stamp`, reached as `import { stamp } from '@omega.js/client/modules/stamp.js'`, the same door as [features.js](#features-featuresjs--the-features-contract-in-the-browser).
- **`stamp(moment)`** returns the pair every stored date is, `{ timestamp, timestampUNIX }`: an ISO text and a UNIX second, both naming one whole second, rounded down.
- **`moment`** is a UNIX second (a number), a Date or an ISO text: a date alone (midnight UTC) or a date and time with its offset. `stamp()` with no argument is now.
- **Anything else throws** ``stamp: unreadable moment <value>``, a day that does not exist (`2027-02-31`), `null` and an explicit `undefined` included, so a missing field is never stored as now.
- **Callers**: every place omega stores a date, on the website, in the client and in the backend. The manager imports it from `@omega.js/account/stamp`.

## Merge (`merge.js`)

- **Shape**: a plain re-export of `@omega.js/config`'s `mergeValue(base, over)`, the one merge rule ([shared/config.md](../shared/config.md)), reached as `import { mergeValue } from '@omega.js/client/modules/merge.js'`. A page takes it from here because a published install has no `@omega.js/config` to import from.
- **Caller**: the website's exit popup, whose `show(overrides)` lays the overrides over the configured content.

## Switches (`switches.js`)

- **Shape**: a plain re-export of `@omega.js/config`'s `onUnlessOff(path)`, the one on/off rule of a config switch ([shared/config.md](../shared/config.md#the-env-schema-srcenv-schemajs--581)), reached as `import { onUnlessOff } from '@omega.js/client/modules/switches.js'`. A page takes it from here for the reason [merge.js](#merge-mergejs) gives.
- **`onUnlessOff(path)`** returns a function of the config: on, unless the path or any section above it is `false`.
- **Callers**, all in @omega.js/web: the core `main.js` (the cookie banner and the auth module), the contact page (the form's switch) and the account page's connection cards.

## Logger (`logger.js`)

- **Exports**: `createLogger(module)`, the client's binding of the one runtime logger, printing `[@omega.js/client:<module>]` ([shared/logging.md](../shared/logging.md#the-two-surfaces)). It is the default export too.
- `runtimeLogger(packageName)` is that factory passed on for the web's core js, which ships as source and has no `@omega.js/config` to import from.

## The look of a page (`appearance.js`)

- The ONE rule for a light or a dark page, which a website, a desktop app and an extension all run. The page's `<html>` carries `data-bs-theme`, `light` or `dark`, and every style reads that mark.

| Export | What it is |
|---|---|
| `APPEARANCES` | `['dark', 'light', 'system']`: what a person or a brand can name, in the order `omega.appearance.cycle()` goes through them |
| `pickAppearance(chosen, named)` | The choice: what the person chose, else what the brand named, else `system`. A word that is no mode counts as none |
| `followAppearance(win, mode, painted)` | Marks the page now, and again at each change of the computer's setting. It answers a function that paints now |

- `mode` is a function that answers one of the three words. It is asked at every paint, so a choice made later counts.
  - A `mode` that answers nothing leaves the page alone: no mark is written and `painted` does not run.
- `painted` is optional and runs after each paint. The mark is written only when it changes, so whoever watches it hears each change once.
- **Where the words come from**:
  - **A website**: the visitor's saved choice, else the page's `theme.appearance`. The head runs the rule before the first paint. `omega.appearance` runs it again once the main script is there, and its `clear()` shows the brand's own look at once.
  - **An extension**: `theme.appearance` alone, since it keeps no choice of a person ([extension/themes.md](../extension/themes.md#-themeappearance-)).
  - **A desktop app**: its main process picks, and a page asks the computer alone ([desktop/themes.md](../desktop/themes.md#how-it-propagates)).
- @omega.js/web prints the source of all three into every page's head (`appearanceRule`), so the two functions read `APPEARANCES` and nothing else from outside themselves.

## Motion (`motion.js`)

- **Exports**: `createMotion()`, `parseCountTarget(text)`, `formatCount(target, value)`, `prefersReducedMotion()` (whether the person asked for less motion, the one question for it)
- **Pattern**: transport-free factory like icon-renderer: the base class builds one as `omega.motion` (`createMotion()`), and `@omega.js/web` adopts its first-paint engine in its place (`core/js/core/motion.js`)
- **Engine surface**: `start(doc?)` (idempotent scan + IntersectionObserver + MutationObserver + scroll watcher), `stop()`, `scan(root)` for manually rendered roots
- **Attribute contract** (styled by the embedding framework's motion stylesheet): `data-omega-reveal[="up|fade|left|right|scale"]`, `data-omega-reveal-stagger`, `data-omega-countup`, `data-omega-rotate`, `data-omega-marquee` (+ `.omega-marquee__track` — the set is cloned until half the track covers the container; attr value = px/s), `data-omega-scroll-watch`, `data-omega-segmented` (gliding `.omega-segmented__thumb` under the checked/`.active` segment), `data-omega-dotfield` (canvas dot grid: traveling wave + drifting rainbow tint + window-tracked pointer glow; attr value = px spacing)
- **Resilience**: no-JS pages render visible (the hiding styles are gated on an inline `html[data-omega-motion]` stamp); `prefers-reduced-motion` renders final states with no animation; missing observers (exotic embeds) degrade to instant reveal
