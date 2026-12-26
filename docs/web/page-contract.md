# The page paint contract

What every page owes a visitor in its first frame, and what it may make them
wait for. Ratified by Ian on 2026-08-27
([#637](https://github.com/omegajs-dev/omega/issues/637)) after the checkout
page held its prices behind a cold backend.

The rules are five. They apply to every page in `packages/web/core/js/pages/`
and to every consumer page built on this framework.

## 1. Static content paints immediately

A page never hides its DOM waiting for auth. Everything the build already knows
goes on screen in the first frame: copy, prices from the payment config, plan
tiles, buttons, forms.

Redirects are not the page's job. The global auth policy owns them
(`packages/web/core/js/core/auth.js`): a visitor in the wrong state is sent
elsewhere before the page code runs. A page that hides itself "in case" is
hiding from a visitor who is allowed to be there.

That listener also owns the MID-SESSION case: it redirects the moment
@omega.js/client's session probe signs a dead session out, so a revoked,
disabled or deleted account leaves an `authenticated` page for sign-in with no
reload ([the session probe](../client/index.md#the-session-probe-omegaauthprobesession),
[#798](https://github.com/omegajs-dev/omega/issues/798)).

- It runs at each change of the account, in the middle of a visit too. An admin whose role is taken away leaves the admin page at once.
- What is asked once for each person is asked at their first account on the page alone: the question about notifications, and the check for an account left over from a sign-up that could not be undone.
- An account that could not be read (`stale`, [client/modules.md](../client/modules.md#an-account-that-cannot-be-read)) sends nobody away for a missing role, and deletes nobody: both wait for one that was read. The backend refuses an admin page's data by itself.

## 2. User data arrives through bindings

Anything that depends on the signed-in user renders through
`data-omega-bind`, with a skeleton on the element until it fills. The client
fills the `auth`, `usage`, `config` and `device` roots on every page when auth
settles (`packages/client/src/modules/auth.js`). Page code does not repeat that
work.

Page code awaits auth for exactly one reason: to make a request that needs the
user. Never to decide whether to draw something.

- The picture, the name and the email of the person this browser knows are there in the first frame, from the copy it keeps, and the bindings correct them in place ([the early script](../client/bindings.md#the-early-script)).
- The page follows the account, so the bindings fill again at each change of it. A page that draws from the account in code does so in `omega.auth.listen()`, which is called at each change too.
- A change never writes over what a person has typed. A form fills from the account while nobody has touched it, and for a new person; else its text stays until it is saved. The account page is the worked example (`core/js/pages/dashboard/account/sections/profile.js`).
- **One person can follow another with nobody signed in between.** A sign-in link opened in another tab does that. The worked examples are `modules/orders.js` and `modules/sessions.js` of the account page, with the sections that read them. Code that keeps something of a person:
  - keeps whose it is;
  - takes it off the page at once for the next one;
  - draws no answer that was asked for somebody else.

## 3. An answer the visitor acts on resolves ONCE

Trial eligibility, the current plan, the price actually being charged: the
visitor decides with these, so they must never flip from one answer to another
while being read.

The spot holding such an answer keeps its skeleton until the answer lands, and
then renders once. The rest of the page is already painted around it. Only the
spot waits.

The bindings root key is the unit of deferral. `bindings.update()` filters by
the top-level keys it was handed, so a spot that must wait belongs to a root
the early paint does not publish
([docs/client/bindings.md](../client/bindings.md)).
Checkout is the worked example: its build-config half publishes `checkout`, and
the money line and trial spot live under `order`, written once when eligibility
answers.

- Who is signed in is not one of these answers: it may be shown early and corrected. Where a person acts on it, the action waits for the landed state, as the pay buttons of the checkout and the "Allow" question of `/token` do.

## 4. Every wait has a deadline and a named fallback

A network wait behind user-visible copy gets a timeout, a constant that names
it, and a fallback state that is a decision rather than an accident. The
fallback is logged as a warning when it fires.

Pick the fallback that keeps the page's promises.

- The payment confirmation page waits 30 seconds from the moment it opens for the account to carry the purchase (`VERIFY_TIMEOUT_MS`). It follows the account and asks nothing again. Then it points the buyer at support. An account that could not be read confirms no purchase.
- `/agree` waits 15 seconds to hear who is signed in (`ACCOUNT_TIMEOUT_MS`), since both of its forms act for that person. Then it says that it could not check and offers to load again. The wait goes on behind it, so a slow answer still opens the forms.

Checkout's trial check has THREE answers, not two: yes, no, and unknown. A
check that timed out or failed is unknown, and the page splits that answer in
two (Ian 2026-08-27). What it SHOWS stays conservative: no trial quoted, the
full amount due today, because rule 3 never shows a price the server has not
confirmed. What it ASKS FOR in the intent payload is the trial anyway, because
the intent route re-checks eligibility against the buyer's own order history and
silently downgrades anyone who does not qualify. Asking costs a non-qualifying
buyer nothing; not asking would cost a qualifying one their offer over a slow
network. A visitor is never quoted a price they are not charged, and never
loses an offer to a timeout.

## 5. Forms gate their submit control

Every form uses FormManager
(`@omega.js/client/modules/form-manager.js`), a class the page builds once per
form with the instance it received. When a form must not be submitted
until an async answer is in, the page registers a gate per answer before it
calls `ready()`:

```javascript
const formManager = new FormManager(omega, '#checkout-form');
formManager.addGate('eligibility');
formManager.addGate('recaptcha');
formManager.ready();          // held: the form stays `initializing`
...
formManager.resolveGate('recaptcha');
formManager.resolveGate('eligibility');   // the last one arms the form
```

The submit controls stay disabled while a gate is open. The rest of the form
stays live, so the visitor can still read it and change their choices. Both
calls fail loudly on a mistake: a gate added after the form armed throws, and so
does resolving a name that opened no gate (a typo would otherwise leave the form
gated forever).

## The page-loading flag

`<html data-page-loading="true">` is part of the page's contract with its
consumer code. The root layout (`core/_layouts/core/root.html`) ships every
page with it set, and the global module's last step (`core/js/core/complete.js`,
after the theme script) removes it once the document has loaded, at the next
frame, so it is never set on a page a visitor can use. While it is set, every
`.btn` button and `.btn-action` is disabled: `_utilities.scss` draws them in
Bootstrap's disabled look, and `core/_includes/core/body.html` swallows their
clicks, so nothing runs before the page modules that answer it. The
lazy-loader (`core/js/core/lazy-loading.js`) reads the same flag to skip the
entrance animation on anything already in the first viewport. A consumer page
never sets or clears it; it reads it, the way these three do.

## Reading a page against the contract

Four questions, in order:

1. Does anything in the first frame wait on a promise? If yes, does it need the
   user, or was the answer already in the build config?
2. Is any element hidden pending auth that the auth policy already protects?
3. Can any user-visible value be written twice with two different answers?
4. Does every wait behind visible copy have a deadline and a named fallback?

## Related

- [docs/web/index.md](index.md) — the web framework guide
- [docs/client/index.md](../client/index.md) — the runtime that fills the bindings
- [docs/client/bindings.md](../client/bindings.md) — `data-omega-bind`, skeletons, root-key update filtering
