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
- It never runs at a [saved account](../client/modules.md#the-saved-account-first), since it leads people away: nobody is sent off, and no pixel is told who is here, before the server has answered.
- What runs once for each person runs at their first account on the page alone:
  - the check for an account left over from a sign-up that could not be undone;
  - on a page they stay on, notifications. A browser that allowed them is tied to the person. Somebody who just signed in is asked, and nobody else is at that moment ([when a person is asked](../client/modules.md#when-a-person-is-asked)).
- An account that could not be read (`stale`, [client/modules.md](../client/modules.md#an-account-that-cannot-be-read)) sends nobody away for a missing role, and deletes nobody: both wait for one that was read. The backend refuses an admin page's data by itself.

## 2. User data arrives through bindings

Anything that depends on the signed-in user renders through
`data-omega-bind`, with a skeleton on the element until it fills. The client
fills the `auth`, `usage`, `config` and `device` roots on every page, the saved
account first (`packages/client/src/modules/auth.js`). Page code does not repeat that
work.

- Page code asks who is signed in for two reasons alone. One is a request that loads something of the person: `await omega.auth.getUser()` first. The other is something of theirs that no binding can draw ([below](#what-a-page-draws-in-code)). It never holds static content back for it. A press waits for nobody ([below](#what-a-press-sends)).
- The picture, the name and the email of the person this browser knows are there in the first frame, from the copy it keeps, and the bindings correct them in place ([the early script](../client/bindings.md#the-early-script)). The plan, the roles and the usage follow from the same copy, once Firebase has named the person.
- The page follows the account, so the bindings fill again at each change of it: a sign-in, a sign-out, a switch to another person, a new plan.
- A change never writes over what a person has typed. A form fills from the account while nobody has touched it, and for a new person; else its text stays until it is saved. The account page is the worked example (`core/js/pages/dashboard/account/sections/profile.js`).
- `FormManager` empties a form when somebody else signs in ([client/modules.md](../client/modules.md#forms-form-managerjs-field-errorjs-form-focusjs-file-acceptjs-form-secretsjs-form-fieldsjs)). So a page never does that itself.

### What a page draws in code

- A page that draws something of a person in code does so in one `omega.auth.listen()` that stays:
  1. Draw from the `user` the listener is handed, each time: the [saved account](../client/modules.md#the-saved-account-first) first, then the server's.
  2. `last?.user.uid !== user.uid` is another person, or nobody. What was kept for the last one goes, and their own is asked for.
  3. After an `await`, never compare with `omega.auth.user`. While another person signs in it is still the one before, and the page can show the new one's saved account already. Ask `(await omega.auth.getUser()).uid`.
- Before such a listener calls the backend, it asks `await omega.auth.getUser()` who is here, for a load as well. The saved account of the next person comes while the page still holds the last one, and a call made then is refused ([why](../client/modules.md#whom-a-call-goes-out-as)). The same goes for a load on a form's `reset`.
- Before it acts for the person in another way, such as to pay or to lead away, it asks the same.
- A listener that only acts is set with `omega.auth.listen({ saved: false }, callback)`, as the page guard, the checkout and `/token` do.
- One person can follow another with nobody signed in between: a sign-in link opened in another tab does that.
- A field outside a form is emptied in the same listener, when the person is another one: only the fields of a `FormManager` form are emptied by themselves.
  - What a visitor typed may stay for whoever signs in, as in a `FormManager` form

```javascript
omega.auth.listen(async ({ user }, last) => {
  // The same person again, from the server now or with a new plan: their list stays
  if (last?.user.uid === user.uid) {
    return;
  }

  // The last person's list goes at once. That there are no notes is for an answer to say
  $list.replaceChildren();
  $empty.hidden = true;

  if (!user.authenticated) {
    return;
  }

  // Whom the server says is here. The saved account comes before that, and a call made then is refused
  const { uid } = await omega.auth.getUser();
  const { notes } = await omega.request('/notes');

  // Somebody else can have signed in meanwhile
  if ((await omega.auth.getUser()).uid === uid) {
    drawNotes(notes);
  }
});
```

- **The account page opens with the saved account.** Each section carries `inert` until the server's is there: what it holds can be seen, and nothing in it pressed or typed in, since a save would write old values over newer ones. The menu beside the sections works.
  - A section's `onShow()` runs once the server's account is there, and only while that section is on screen.
  - A section that fails as it starts or draws is reported by its name, and stops neither the others nor the page.
  - With no connection the sections open on the last known account, and the API key's field says "Loading..." until the record has been read.

### What a press sends

- A press goes out as the person the page shows, or not at all: with somebody else signed in by then, `omega.request()` sends nothing and says why ([the rule](../client/modules.md#whom-a-call-goes-out-as)).
- A handler that waits before its call, for a dialog or a captcha, takes `omega.auth.user.uid` before that wait and hands it on as `uid`. It never asks `getUser()` first, which would make the press the next person's.
- The refusal goes where the page shows its other errors. A form of the form manager says it by itself, and the next person's account then lands and draws as always.
- A page with a line of its own for a failure shows it at once for the code `person-changed`, while `omega.auth.user.uid` is still the one who pressed. For every other failure it asks `isStillHere(uid)`, which waits for the next person.
- A page that takes something down for good at the press, as `/token` takes its question, puts it back after such a refusal. It asks `await omega.auth.getUser()` who is here and asks them anew. The listener may stay silent, since the same person can have come back.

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

- Who is signed in is not one of these answers: it may be shown early and corrected. Nor is a plan that is only shown: it may come from the saved account and be corrected like the name. Where a person acts on either, the action waits for the server's account, as the pay buttons of the checkout and the "Allow" question of `/token` do.
- Another person, or a new plan, is a new question: its spot is drawn again. The checkout alone loads again at another person, since its price may not change under the reader's eyes.

## 4. Every wait has a deadline and a named fallback

A network wait behind user-visible copy gets a timeout, a constant that names
it, and a fallback state that is a decision rather than an accident. The
fallback is logged as a warning when it fires.

Pick the fallback that keeps the page's promises.

- The payment confirmation page waits 30 seconds from the moment it opens for the account to carry the purchase (`VERIFY_TIMEOUT_MS`). It follows the account and asks nothing again. Then it points the buyer at support. A saved account, or one that could not be read, confirms no purchase.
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

- **Each form says in its markup that it waits**: `<form data-form-state="initializing" onsubmit="return false">`. Its buttons are held before the script is there, and a test fails for a form of omega's own pages without the mark.
  - A form the browser may send by itself until then, such as the search box of the top bar, leaves the `onsubmit` out.
- A handler that fails throws. The form then shows the error and keeps what was typed.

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
