# Breaking changes — legacy → OMEGA

- The register of every contract that changed SHAPE between a legacy framework and its OMEGA successor, with the by-hand migration step for each. Read it once per legacy brand: work down the sections that apply and the brand lands on the new contracts in one pass.
- **Old shapes move by hand, from this file** ([#142](https://github.com/omegajs-dev/omega/issues/142), [#1388](https://github.com/omegajs-dev/omega/issues/1388)):
  - Which old shapes `npx omega migrate` converts and which move by hand from this file is one rule, [rulings.md](rulings.md); the mapping tables in [config.md](config.md#migration--legacy-configs--omegajson5) cover the rest of a config, and what the verb's target legs write is checked against the notes here before you keep it.
  - Every `omega migrate` report ends on one line naming this file inside the installed manager, so the by-hand steps sit one path away from the run.
  - A brand-root `omega update` that moves the manager pin ends on the dated sections due since the version it moved from, by date and title, then this file's path ([updates.md](updates.md#brand-root)).
- **Boundaries.** What never got PORTED is [#78](https://github.com/omegajs-dev/omega/issues/78)'s gap tables, not this file. Converter TOOLING is [#40](https://github.com/omegajs-dev/omega/issues/40): these rows are its input, not its implementation. The legacy repos stay read-only reference (AGENTS.md HARD RULE 1): nothing here asks you to change them.
- **Each dated section opens with a line that says what to look for in a brand**, the first text under its heading. [The check after a commit of omega](local-dev.md#the-brands-on-this-computer-after-a-commit) reads it, and a test fails on a section without one:

| The line | When |
|---|---|
| ``- Look for: `old name`, `other old name`.`` | The old shape can be read in a file of the brand |
| `- Look for: by hand, every brand with a backend.` | No search finds it, such as a deploy order or a step at a service. The words say whom it is for |
| ``- Look for: `old name`; by hand, every brand that sells.`` | Both |
| `- Look for: nothing.` | No brand has to do anything. A section with a by-hand step may not say so |

- It is a bullet of its own and ends with a full stop. The words after "by hand," hold no backtick.
- A name has four characters or more and is searched as it stands, its capitals too. One that the new shape holds as well would never be gone: write `omega.isTesting`, never `isTesting(`.
- No brand under `brands/` may still hold such a name: it changes in the same commit.

## 2026-12-30: an empty `matches` closes an extension to the others ([#1762](https://github.com/omegajs-dev/omega/issues/1762))

- Look for: by hand, every brand with an extension whose manifest says itself who may message it.
- **An extension with `externally_connectable: { matches: [] }` or `{ matches: null }` in its `src/manifest.json`, and no `ids`, takes no message from another extension in Chrome** ([the rule](../extension/build-system.md#manifest-compilation-rules)). The build left the empty list out, and Chrome lets every other extension message one that lacks the key.
- By hand, for one that other extensions should still reach: write `ids: ['*']` beside the empty `matches`, or the ids of those that may.
- By hand, for every other brand: nothing. No website could message such an extension, and none can now. The Firefox build is as it was.

## 2026-12-29: a person can take the deletion of their account back ([#1734](https://github.com/omegajs-dev/omega/issues/1734))

- Look for: `14 business days`; by hand, every brand with a backend.
- **Somebody who deletes their own account has 14 days to keep it** ([the wait](../backend/personal-data.md#the-wait)). It went at once. Asking for the deletion cancels an open data request at once, and a mail says when a copy of the data is ready. No page and no mail names a number of days.
- **By hand, for every brand with a backend**: deploy the backend, then the website right after it. Until the website follows, its page signs a person out and calls the account deleted, while it waits.
- **By hand, for a page or an app of your own that sends `DELETE /omega/user`** for the person signed in:
  - read `waiting` in the answer. When it is true the account waits, so do not sign out, and offer `DELETE /omega/user/deletion`, which keeps it;
  - say before the press that an open data request is cancelled at once.
- **By hand, for a brand with its own copy of the account page or of `/agree`**: include `frontend/auth/deletion-notice.html`. Hide your delete form while `auth.user.deletion.asked.timestampUNIX`, and on `/agree` the terms too.
- By hand, for code that has to delete an account at once: ask as an admin, with its `uid`.
- By hand, for a field of your own called `deletion` at the top of a person's record: rename it before the deploy. No browser can write that name any more, and omega reads it as its own.
- **By hand, for a text of your own**, on a privacy page or in a mail:
  - one that names a number of days or a day for a deletion or a data request, or says that an account goes at once: write that it can take up to the longest time the law allows;
  - one that says an open data request ends when the account is deleted: it ends as soon as the deletion is asked for.
- By hand, for a page of your own that offers the copy of the data: `POST /omega/user/data-request` can answer a 409 during the wait. Show its sentence.
- By hand, for a brand with people in Europe and a privacy page of its own: say that they can lodge a complaint with their local data protection authority.
- By hand, for a test of your own in which a finished person deletes their account and is gone: let an admin delete it, with the `uid`.

## 2026-12-29: a company shares backend code with its brands ([#1730](https://github.com/omegajs-dev/omega/issues/1730))

- Look for: by hand, every brand of a company whose backend holds a route, a hook or a job copied from another brand, and every brand with a server of its own.
- **A route, a schema, a hook or a background job in the company's folder runs on each of its brands** ([how](../manager/company.md#backend-code)). It had to be copied into every brand. A route of the company answers at `/omega/company/<path>`.
- **By hand, for a company that copied a route into its brands, in this order**:
  1. move the file and its schema to `company/targets/backend/src/` in the company's repo, `backend` being the target's name in the brands;
  2. in each brand, delete the copy, its function in `src/index.js` and its rewrite in `firebase.json`;
  3. delete that function at Google with `firebase functions:delete <name>`. A deploy on GitHub stops while it is there;
  4. deploy each brand, then call `/omega/company/<path>` wherever the old address was called.
- By hand, for a server of your own (`projectType: 'custom'`) with a route file in capital letters, such as `POST.js`: name it `post.js`. Any other spelling answers nothing now.
- The next `omega manage` builds each target of a brand with a company once more. By hand: nothing.
- By hand, for every other brand: nothing.

## 2026-12-29: prices and plans are one call on `omega.payment` ([#1737](https://github.com/omegajs-dev/omega/issues/1737))

- Look for: `getCurrency()`, `getProducts()`, `getProductById`, `getProductPrices`, `getProductFeatures`, `getProductLimits`, `getFeatureCatalog`, `getFeature(`, `getPaymentConfig`.
- **A page's code asks `omega.payment` for a price, a plan and the currency**, the same on a website, in a desktop window and on an extension's page ([each call](../client/modules.md#payment-paymentjs)). Nine functions of the website's `payment-config.js` are gone for it.
- **By hand, for code of your own that imports one of them**: take the new name. A build stops on each old one that is left and names the file.

| Before, from `__main_assets__/js/libs/payment-config.js` | Now |
|---|---|
| `getCurrency()` | `omega.payment.currency` |
| `getProducts()` | `omega.payment.products` |
| `getProductById(id)` | `omega.payment.product(id)` |
| `getProductPrices(id)` | `omega.payment.product(id).unitAmount`, or one price by `omega.payment.unitAmount(product, 'monthly')` |
| `getProductFeatures(id)` | `omega.payment.product(id).features` |
| `getProductLimits(id)` | the numbers in `omega.payment.product(id).features` |
| `getFeatureCatalog()`, `getFeature(id)` | `omega.config.features`, `omega.config.features[id]` |
| `getPaymentConfig()` | `omega.config.payment` |

- By hand, for an id that nobody may sell: write `omega.payment.product(id)?.features`. The product is `null` there, where the old functions answered an empty `{}`.
- By hand, for code of yours that runs as its file loads: put `await omega.ready` before the first call. On a page that has not started `omega.payment` throws, where the old functions answered `[]` and `USD`.

## 2026-12-29: every service works with the brand's bare domain ([#1726](https://github.com/omegajs-dev/omega/issues/1726))

- Look for: by hand, every brand whose address has a path, a port, capitals or letters outside English, or that omega cannot read.
- **Each service of `omega manage` works with `example.com`**, whether `brand.url` is `https://example.com/`, `https://example.com:8080` or `https://example.com/shop` ([the one reader](config.md#package-api-quick-reference)). Some kept the slash, the path or the port, and failed on it.
- **By hand, for a brand whose address has a path, a port, capitals or letters outside English**: run `npx omega manage`. What is made from the domain changes once:
  - an admin account's password that is made from `ACCOUNT_PASSWORD_SEED` is another one, and the run sets it. That signs the admin out everywhere;
  - a password hook of your own, `config/hooks/account/password.js`, gets the bare domain as `domain`;
  - a domain with letters outside English, such as `münchen.example`, is written as `xn--mnchen-3ya.example`: the zone at Cloudflare, the mail addresses and the brand's title at Google Analytics and Sentry;
  - a desktop app or an extension gets a second stream at Google Analytics, since the old one stands at another address. Deploy it afterwards, so it reports to the new one. The old figures stay in the old stream.
- **By hand, for an address omega cannot read**, with a space in it say: write it whole, `https://example.com`. The config fails on it now, in `brand.url`, a top-level `url` and each `targets.<name>.url`.
- By hand, for every other brand: nothing.

## 2026-12-29: a photo is made small when it is committed ([#1718](https://github.com/omegajs-dev/omega/issues/1718))

- Look for: by hand, every brand with git hooks of its own, or with files over 1 MB that it still changes.
- **Every photo of a website is made light when it is committed, and a commit with a file over 1 MB is stopped** ([what it does](pictures.md)). A git hook does both. The next `npm start` or `npm run manage` puts it into the brand, on each computer.
- By hand, for a brand with a `pre-commit` hook or a hooks folder of its own: call `npx omega shrink` in that hook, and stop the commit when it ends with 2 ([the line to write](pictures.md#a-hook-of-your-own)).
- By hand, for a brand that keeps changing larger files: write the limit it needs, `git: { maxFileMb: 6 }`. Sound and video belong in the brand's storage.
- By hand, for a photo whose exact bytes count: move it out of `src/assets/images/`, to a folder such as `src/assets/downloads/`.
- A photo that a phone saved lying down stands upright on the website, after the next build. By hand: nothing.
- By hand, for every other brand: nothing.

## 2026-12-29: every text is checked before any AI gets it ([#1724](https://github.com/omegajs-dev/omega/issues/1724))

- Look for: `moderate:`, `.moderation`; by hand, every brand whose backend asks an AI.
- **OpenAI's check reads what a person wrote before any AI gets it, Claude too** ([the check](../backend/ai-library.md#the-check-of-a-text)). A harmful text is refused with a 451, one that could not be checked with a 503. Only OpenAI's own requests were checked, and a check that failed let the text through.
- **By hand, for a brand that uses Claude**, with `ANTHROPIC_API_KEY` or a Claude Code sign-in: put `OPENAI_API_KEY` into the `.env` of the brand or its company, then deploy. A privacy text of your own that names the AI service names OpenAI too, which reads the texts for the check alone.
- By hand, for a call with `moderate: false`: take it out. The text is checked all the same.
- By hand, for code that reads `moderation` of an answer: take it out.
- By hand, for a page that shows an AI's answer: show the sentence of a 451 and of a 503.
- By hand, for a conversation that is kept: take out a turn that ended with a 451. Every turn is checked, so the whole chat is refused until that turn is gone.
- By hand, for a test of your own that stands in for `fetch`: answer `https://api.openai.com/v1/moderations` with `{ results: input.map(() => ({ flagged: false })) }`, `input` being the list in the body it was sent. A test on `provider: 'test'` changes nothing.
- By hand, for every other brand: nothing.

## 2026-12-29: GitHub keeps only the keys your `.env` gives ([#1727](https://github.com/omegajs-dev/omega/issues/1727))

- Look for: by hand, every brand with a repo at GitHub.
- **Each `omega manage` and each `omega deploy` deletes every Actions secret of the brand's repo that omega sends for no target, one you set by hand too** ([the rule](deploys.md#what-github-keeps-of-your-keys)). Such a key stayed there for good.
- **By hand, before the first of either**: run `npx omega manage --service=disperse --dry-run`. It names each secret that would go. Put the ones you need into the `.env`.
  - omega takes a key from the `.env` and the `.env.production` of the brand and of its company, from each target's own `.env`, and a signing file from `.omega/certificates/`.
- **By hand, for a second computer with half the `.env`**: copy the whole `.env` there first, and the company's. A run there deletes the other half, but for a key that something still needs.
- By hand, for a brand with no repo at GitHub: nothing.

## 2026-12-29: an account ends once nobody charges for it ([#1725](https://github.com/omegajs-dev/omega/issues/1725))

- Look for: `await deleteUser(`, `return deleteUser(`, `deleteUser(user)`, `deleteUser(auth.currentUser)`, `user.delete()`, `user?.delete()`, `currentUser.delete()`, `currentUser?.delete()`; by hand, every brand with a backend.
- **An account that a payment service still charges can be neither deleted nor turned off**, by its person, an admin or a command ([the checks](../backend/personal-data.md#when-an-account-may-end)). An open checkout holds a deletion too. Once the plan is cancelled nothing holds it, with time left on it or not.
- **By hand, for every brand with a backend, in this order**:
  1. deploy the backend, then the website;
  2. run `npx omega manage --service=cloud`. [Google's own delete](../manager/cloud.md#an-account-is-deleted-by-the-backend-alone) is off from then on. Before the new website is live, its old page could not take back an account that a sign-in with Google made by accident;
  3. on the users page press "Cancel plan" in each row that is turned off and has that action. Such a plan ran on from before, and nothing reports it;
  4. for somebody who was given the free plan by hand while they paid: end the old plan at the payment service.
- By hand, for a page or an app of your own that calls Firebase's `deleteUser()` or `user.delete()`: send `DELETE /omega/user` with `omega.request()`.
- By hand, for backend code of your own that deletes an account with Google's Admin SDK, `getAuth().deleteUser()`: it may stay, but it asks none of the checks. So cancel the plan first, or send `DELETE /omega/user`.
- **By hand, for code of your own that deletes accounts over the API**: take a 400 with the code `plan-running` or `checkout-open`, and a 503 when the payment service does not answer. Code that turns accounts off or gives the free plan can get `plan-running` and the 503.
- By hand, for a script with `npx omega auth:delete`: the backend has to run or be deployed, `OMEGA_ADMIN_KEY` has to be in the `.env`, `--production` takes `brand.url` or `--url`, and the person gets the mail ([how it goes](../backend/cli-firestore-auth.md#authdelete-an-account-ends-through-the-backend)).
- By hand, for a script that runs `auth:*`, `firestore:*` or `logs:*`: after an error they end with exit code 1, a user or a document that is not there included. It was 0.
- By hand, for a field of your own called `charged` at the top of a person's record: rename it before the deploy, since `User` has a fact of that name and fails on yours.
- **By hand, for a brand with its own copy of the account page**: take over `#delete-plan-notice`, the `@hide auth.user.charged` on the delete form, and the texts of the cancel form for `billing.cancelForm.suspended`.
  - Put `@show billing.cancelForm.paid` on its two paid texts, in place of `@hide billing.cancelForm.trial`.
  - An old copy still refuses a charged person, but promises a plan whose payment failed access to the end of its term.
- By hand, for a brand that took a payment service's key out of its `.env` while an order for a plan there is not marked as ended, or a payment event from there could not be booked: put it back. Until then the person of such an order or event can be neither deleted nor turned off.
- A plan whose payment failed ends at once when it is cancelled, where it was held to the end of its term. By hand: nothing.
- A website with no backend keeps an account that a sign-in with Google made by accident. By hand: nothing.

## 2026-12-29: a cookie signs nobody in ([#1728](https://github.com/omegajs-dev/omega/issues/1728))

- Look for: `__session`.
- **A request says who it is from by its `Authorization` header, or by a key in its body or address** ([the ways](../../packages/backend/README.md#authentication)). The backend looked for a cookie named `__session` too, which omega never set.
- **A `__session` cookie is ignored, not refused.** A request that carries only that cookie is a visitor's, even where its account is turned off: it was a 401. Beside the admin key the cookie names no user.
- By hand, for a brand whose own code reads cookies and signed people in to its API with one named `__session`: send the same token as `Authorization: Bearer <token>`.
- By hand, for every other brand: nothing.

## 2026-12-29: each backend runs by its own `projectType` ([#1563](https://github.com/omegajs-dev/omega/issues/1563))

- Look for: by hand, every brand with a Firebase backend and a server of its own.
- **A brand may have a Firebase backend and a server of its own** ([both kinds](config.md#a-brand-with-both-kinds)). omega read the setting of the first one and used it for both.
- By hand, for a brand with one backend or none: nothing.
- By hand, for a brand with a Firebase backend and a server of its own: put the two in any order. Look at the server's `start` and `deploy` in its `package.json`, since an earlier run may have written Firebase's over them.
- By hand, for a brand that listed the server first: a `start` or `deploy` of your own in the Firebase backend is omega's again after the next command.

## 2026-12-29: a test campaign goes to the brand's own address ([#1723](https://github.com/omegajs-dev/omega/issues/1723))

- Look for: `SEGMENTS }`, `SEGMENTS.`; by hand, every brand that sends campaigns or newsletters.
- **A test email campaign goes to `brand.contact.email` alone** ([test mode](../backend/marketing-campaigns.md#test-mode)). It went to the group `test_admin`, the same one for every brand. A test push goes to the devices of the admin who saved it, as before.
- **On a testing run it goes to a made-up address, so to nobody**, and `omega dev` is one. By hand, to see a test campaign in an inbox: send it from the live site. Send it again when the first one to a new address does not come.
- **By hand, for a brand that sends newsletters**:
  1. run `npx omega manage --service=newsletter` at a terminal. It makes the group `test_admin <address>` at Beehiiv through the browser. Until then a test newsletter fails and says so;
  2. delete the old `test_admin` at Beehiiv.
- By hand, for a test newsletter that should arrive: the address has to be a reader of the publication. An entry of [`account.admins`](../manager/account.md#config) with `marketing: true` makes it one.
- By hand, once no brand on the SendGrid account runs an older omega: delete `test_admin` there. omega neither reads nor changes it.
- **By hand, for a stored or repeating campaign that names `test_admin` among its segments**: take the name out, or set `test: true` on one that is a test. Its send through SendGrid is refused now, and with it the whole campaign, so nobody gets it.
- By hand, for code of your own that takes `SEGMENTS` from `@omega.js/backend/lib/email-constants`: call `segmentsOf(config)`, which answers the groups as the brand has them.

## 2026-12-29: an extension's pages and an open website follow the computer ([#1729](https://github.com/omegajs-dev/omega/issues/1729))

- Look for: `.js.bundle.js`, `setAttribute('data-bs-theme'`, `setAttribute("data-bs-theme"`; by hand, every brand with an extension, or with a script of its own that turns a page dark.
- **An extension that names no look is dark on a dark computer**, and an open page of it changes with the computer ([the rule](../client/modules.md#the-look-of-a-page-appearancejs)). Its popup, options page and side panel stayed light, in part or as a whole.
  - By hand, for one that should stay light: write `targets.extension.theme.appearance: "light"`.
- By hand, for an extension with a script of its own that sets `data-bs-theme`: take that out, omega sets it now.
- **A script in an extension's `src/assets/js/bundles/` is built as `<name>.bundle.js`**, where it was `<name>.js.bundle.js`. By hand, for a brand with one: change the path where a page or the manifest loads it.
  - By hand, for a file of yours called `appearance.js` there: give it another name, or it takes the place of omega's script for the look.
- An open page of a website follows the computer when the brand says `system` and the visitor chose nothing. By hand: nothing, also for a brand with its own copy of `core/_includes/core/head.html`.
- **By hand, for a website with a script of its own that sets `data-bs-theme`**: call `omega.appearance.set()` in its place, or name `theme.appearance` in the page's `config:` block. omega writes over such a mark when its main script starts, and again when the computer changes.
- `omega.appearance.clear()` shows the brand's own look at once, where it did at the next load. By hand: nothing.

## 2026-12-29: amounts are whole numbers, and a brand sells in its own currency ([#1715](https://github.com/omegajs-dev/omega/issues/1715), [#1712](https://github.com/omegajs-dev/omega/issues/1712))

- Look for: `lowestPrice`, `productPrice`, `invoicePrice`, `payment.price`, `product.prices`, `plan.prices`, `prices.monthly`, `prices.annually`, `prices.once`; by hand, every brand that sells something.
- **Every sum of money is a whole number in the smallest unit of its currency**, 999 for $9.99 ([the rule](config.md#amounts-of-money)). It was a decimal. Each has a new key too, so an old number is never read in the new unit.
- **`payment.currency` is what omega makes, charges, refunds, stores and reports in** ([what that means](../backend/payment-system.md#selling-in-another-currency)). omega made every price in US dollars, whatever stood there.
- **By hand, for every brand that sells something, in this order**:
  1. run `npx omega migrate`, read it, then run it with `--execute`. Until then every other omega command stops on the old key. A comment that stands on an old `prices` or `amount` line goes away with that line;
  2. give the brand's own pages and code the new names of the table below:
     - this finds most of the old ones: `grep -rnE "\.prices|payment\??\.price|(discount|refund|winback|alert)\??\.amount|lowestPrice|[pP]roductPrice|invoicePrice|\.shown.*\.(amount|billed)\b" targets`;
     - it misses each other `price` and `amount`, such as `order.amount`: look those up in the table;
  3. run `npx omega manage --service=payment --dry-run`. It should want to make and replace no price. One it names is a wrong number, so stop there;
  4. deploy the backend, then the website;
  5. right after it run `npx omega manage --migration`, read it, then run it with `--execute` ([what it turns](../manager/migrations.md#an-amount-of-money)). Until it ends, the account page shows no price and the list of orders no sums. Every charge, refund and cancel works meanwhile;
  6. run `npx omega manage --migration` again. It has nothing to change.
- The fifth step is one run with the one [that `owner` asks for](#2026-12-28-every-document-names-its-person-as-owner-1685), which also says who runs it on a shared Google project.
- **By hand, for a brand that wants another currency than US dollars**: do the six steps in dollars, then [change the currency](../manager/payment.md#to-change-the-currency). On Chargebee it has to be switched on first.
  - By hand, for a brand whose config names another one already: its prices were made in dollars, so the third step names each of them. Write `USD` to go on as you did.
- By hand, for a brand that names BHD, IQD, JOD, KWD, LYD, OMR, TND, ISK or UGX: choose another. The config no longer loads.

| Where your code meets one | Before | After |
|---|---|---|
| The config | `payment.products[].prices`, `payment.winback.amount` | `payment.products[].unitAmount`, `payment.winback.unitAmount` |
| `GET /omega/payments/discount`, `GET /omega/payments/orders`, `GET /omega/user/orders` | `amount` | `unitAmount` |
| `POST /omega/payments/winback`, `POST /omega/payments/refund` | `discount.amount`, `refund.amount` | `discount.unitAmount`, `refund.unitAmount` |
| `POST /omega/handler/post` | `invoicePrice: 70` | `invoiceUnitAmount: 7000` |
| The address of the page after a purchase | `amount=9.99` | `unitAmount=999` |
| `resolved.pricing` in a page | `lowestPrice`, a plan's `prices` and `shown.<side>.amount` and `.billed`, a one-time product's `price` | `lowestUnitAmount`, a plan's `unitAmount` and `shown.<side>.unitAmount` and `.billedUnitAmount`, a one-time product's `unitAmount` |
| A script of a page | `productPrice()`, and decimals from `getProductPrices()` | `omega.payment.unitAmount()`, and whole numbers |
| `payments.products.<id>` in a test | `price` | `unitAmount` |

- The fields of the stored records have [a table of their own](../manager/migrations.md#an-amount-of-money).
- **By hand, for a template of your own that prints a price: print it through `omega_money` or `omega_price`, with its currency behind it**, `{{ plan.shown.annually.unitAmount | omega_price: plan.currency }}` ([the filters](../web/template-kit.md#prices)). A price that is divided needs `| round` first.
- By hand, for an event of your own that says what something is worth: keep the decimal, `Number(toDecimal(unitAmount, currency))` ([why](analytics.md#the-unit-of-money)).
- By hand, for a product with a key of your own, or a misspelled one: take it out. The keys of a product are a closed list, and any other stops the load. A plan whose price stood under a wrong key was shown as free.
- An account shows what the payment service charges the person, from their next payment event on. It showed the config's price of today, also to somebody on an older one. By hand: nothing.
- A plan bought in another currency than the brand sells in cannot be changed for another one, and gets no flat save offer. By hand: nothing.
- A flat code, `WELCOME10OFF`, gets a new coupon at Stripe and Chargebee with its first use, since its id names the currency. The old one stays there, unused. By hand: nothing.
- A flat save offer loads as it is written, `payment.winback.unitAmount: 1000`. Beside omega's default of 50 per cent it failed the load, unless the config said `percent: null` too. By hand: nothing, and that `null` can go.
- The `currency` of a refund and of a dispute's match is in capital letters. By hand, for code of your own that compares one: turn it into capitals first.
  - `refund.currency` in the answer of `POST /omega/payments/refund` was in small letters at every payment service.
  - `match.currency` of a dispute was in small letters for Stripe, and a record from before keeps them.
  - `requests.refund` of an order names its currency for the first time.
- A dispute alert in another currency than the charge it names gives back what is left of that charge, where it took the alert's number for it. By hand: nothing.
- Half a cent is rounded up. So a sum with a code can change by one cent at PayPal and Coinbase. By hand: nothing.
- A receipt for a thing bought once names what was paid, where it named the list price. By hand: nothing.
- A new Google Analytics property reports in `payment.currency`. By hand, for one that should report in another: write `analytics.providers.google.currency`.
- The hidden search data of an app names `payment.currency` beside its price, where it named US dollars. By hand, for a `schema.software_application.price` in another currency: write its `price_currency`.

## 2026-12-28: a person's copy of their data is a file behind a link ([#1675](https://github.com/omegajs-dev/omega/issues/1675))

- Look for: by hand, every brand with a backend.
- **The copy a person asks for is made in the background, as one private file in the project's storage** ([how](../backend/personal-data.md#how-the-copy-is-made-kept-and-handed-out)). So it may be of any size. It was put together at the click and sent in one answer.
- **`GET /omega/user/data-request/download` answers `{ request, url }`**, a link that ends after 15 minutes, where it answered the data as `data`. By hand, for code of your own that reads `data`: fetch `url`.
- **By hand, for every brand with a backend, in this order**:
  1. run `npx omega manage`, which makes the storage bucket where the project has none;
  2. deploy the backend, then the website. Until the website follows, its download button ends in an error;
  3. before the next midnight UTC, set each request that is `completed` to `pending`. It has no file, and the next night makes one.
- For the third step: `POST /omega/admin/firestore/query` lists the documents of `data-requests`, and `POST /omega/admin/firestore` sets the `status` of one ([both](../backend/firestore.md#the-raw-database-routes)).
  - The first nightly run ends a `completed` request that names no date, or one first downloaded over 30 days ago, as `expired`. Setting an `expired` one to `pending` works too.
- By hand, for a brand whose `storage.rules` open more than single folders: keep `owner/` closed. A person's copy lies there.
- The 30 days count from the moment the copy is ready, and it holds the data as it was then. They counted from the request, 44 days in all. By hand: nothing.
- A mail that waits in `emails-queue` at the deploy keeps the whole account it was given until it is sent, so a copy made before that can hold the account's own API key. By hand: nothing.
- A stored mail, `emails/{id}`, names no blind copy: `request.bcc` is gone, and [the `emails` migration](../manager/migrations.md#the-registered-migrations) takes it out of the old ones. By hand, for code of your own that reads it there: keep a list of your own.

## 2026-12-28: a deleted account takes the person's documents with it ([#1649](https://github.com/omegajs-dev/omega/issues/1649))

- Look for: `dataRequest:`; by hand, every brand with a backend.
- **Deleting an account deletes every document whose `owner` is the person**, in your own collections too, with their files and their sessions ([what goes and what stays](../backend/personal-data.md#the-deletion)). Only the sign-in, the account's record and its sign-up job went before.
- **The config's `dataRequest` is gone**, and a config that holds it fails the load. The copy a person asks for follows the same search, so every collection is in it.
- **By hand, for every brand with a backend, in this order**:
  1. go through your own collections before the deploy. One whose documents another person or your books still need gets [`keep: true`](../backend/personal-data.md#an-exception) in `targets.backend.records`. One the person must not read gets `download: false`;
  2. run `npx omega migrate --execute`, which takes `dataRequest` out;
  3. deploy the backend, then the website;
  4. run the migrations [that `owner` asks for](#2026-12-28-every-document-names-its-person-as-owner-1685). A record from before is found only once it has its `owner`.
- By hand, for an entry of `dataRequest.queries` that asked for another field than `owner`: store the person as `owner`. One that left fields out with `redact` has no successor: the copy holds whole documents, or with `download: false` none of the collection.
- By hand, for a collection whose documents stand under the person's id, `profiles/<uid>` say: store `owner` in each.
- **By hand, for a `hooks/auth/on-delete.js`**: [it runs before the documents go](../backend/auth-hooks.md), where the account's record was gone by then. It may run twice, and its `user` may hold `uid` and `email` alone. A hook that deletes a person's documents can go.
- By hand, for code of your own that reads whose an order, a checkout, a payment event or a dispute is: take `null` too. Those of a deleted account stay with `owner: null`, and an entry of `affiliate.referrals` with `uid: null`.
- By hand, for code that reads the copy's file: `users` is a list with one record, where it was the record itself.
- By hand, for a brand with a collection called `users-deletions`: rename yours before the deploy. omega keeps its jobs there, and the deploy brings one function more, `omega_usersDeletionOnWrite`.
- `DELETE /omega/user/sessions` ends the sessions that a brand's own app wrote into `sessions/app`, `sessions/online` and the room asked for. `sessions` in its answer counts them all. It ended those of the room asked for and of `gatherings/online` ([that room is gone](#2026-12-28-every-document-names-its-person-as-owner-1685)). By hand: nothing.
- **A counted use changes only records that are there.** A team that `owns` names and that has no document got one without an `owner`. By hand, for a feature that mirrors its count: make a team's document before its first use.
- omega's mails to the brand about a dispute and a recovered payment leave no copy in `emails`. By hand, for code of your own that reads them there: they are in the brand's mailbox.
- omega leaves what an account deleted before this deploy left behind. By hand: nothing.

## 2026-12-28: every document names its person as `owner` ([#1685](https://github.com/omegajs-dev/omega/issues/1685))

- Look for: `match.uid`, `"gatherings"`, `'gatherings'`, `gatherings/online`; by hand, every brand with a backend.
- **`omega test` fails on a document with no `owner`, and on a field under another name than omega's** ([the fields](../backend/firestore.md#the-fields-every-document-shares)). An agent with the omega plugin cannot write such a name.
- **By hand, for every brand with a backend, in this order**:
  1. run `npx omega test`, and store in your code what its last lines ask for: the person's id as `owner`, or `null` for nobody;
  2. name a collection that belongs to nobody in the config, [with the reason](../backend/firestore.md#a-collection-that-belongs-to-nobody);
  3. deploy the backend, and commit the `database.rules.json` the run brings up to date. Deploy the website with it where a page of yours asks for a field you renamed;
  4. run `npx omega manage --migration` and read it, then run it again with `--execute`. Until then a search by `owner` misses omega's records from before;
  5. for a field you renamed: write the new one once on your own documents that are there.
- By hand, for a brand on its company's Google project (`cloud.shared: true`): the brand that owns the project runs the fourth step.
- omega's own records follow the rule. By hand, for code of your own that reads one of these: take the new name.

| Record | Before | After |
|---|---|---|
| A dispute, `payments-disputes/{id}` | `match.uid` | `owner` |
| A sent mail, `emails/{id}` | `created` | `metadata.created`, and `owner` beside it |
| A session, `sessions/<room>/<id>` in the Realtime Database | `uid` | `owner` |

- **By hand, for an app of your own that writes a session: name its user `owner`**, and ask for a list with `orderByChild('owner')`. From the backend's deploy on, the rules refuse a record that says `uid` alone.
  - An app from before omega says `uid`, so it counts as offline. "Sign out of all sessions" ends its sign-in within the hour, where it closed the app at once.
  - **omega's rules and routes know the tree `sessions` alone, where they knew `gatherings` too.** By hand, for an app of your own that writes there: write `sessions/<room>`, or a tree of its own with rules of your own. The name `gatherings` is free for one.
  - By hand, for a brand whose older app wrote sessions: empty `sessions` and the old `gatherings` once after that deploy, with `POST /omega/admin/database` and `document: null`. Those records hold an address, and no search finds them.
- No page writes `owner` on a person's own record, `users/{uid}`. By hand, for a field of your own with that name there: rename it before the deploy, since the migration writes over it.
- `omega.utilities.getDocumentWithOwnerUser()` reads the person from `owner` alone. By hand, for a call that sends the option `owner`: store the person under that name, and take the option out.
- By hand, once the migration is checked: delete its files on your computer. [It saves each mail there first](../manager/migrations.md#how-a-migration-writes).

## 2026-12-28: an account that is turned off is refused with its key too ([#1710](https://github.com/omegajs-dev/omega/issues/1710))

- Look for: by hand, every brand with a backend.
- **Every route answers the API key and the sign-in of an account that is turned off with a 401** ([what else refuses it](../backend/common-operations.md#an-account-that-is-turned-off)). Its key went on working, and its open pages for up to an hour.
- **By hand, for every brand with a backend: right after the backend's deploy run `npx omega manage --migration=users --execute` once.** It marks the accounts that are off already. Until then one that was turned off before still works with its key.
  - The run of all migrations [that `owner` asks for](#2026-12-28-every-document-names-its-person-as-owner-1685) does this too.
  - By hand, after you turn somebody off in Google's own console: run it again. omega's users page needs no such step.
- In the database rules an account that is turned off has no role, an admin's neither. That counts from the backend's next deploy. By hand: nothing.
- By hand, for code of your own that looks up a key or a person's record to let somebody in: refuse a record whose `auth.disabled` is `true`.

## 2026-12-28: a deployed API answers at one address ([#1693](https://github.com/omegajs-dev/omega/issues/1693))

- Look for: `cloudfunctions.net`, `.run.app`; by hand, every brand with a backend.
- **A deployed backend that holds the brand's edge key turns away every request that did not come through `api.<domain>`**, with a 403 that names the right address ([what it covers](../backend/routes.md#the-api-answers-at-one-address)). It answered at each address Google gives it. By hand, for a brand with no key: nothing.
- **By hand, for a brand with a key (`OMEGA_EDGE_KEY`), in this order**:
  1. call `https://api.<domain>` wherever your code has an address that ends in `cloudfunctions.net`, `.run.app`, `.web.app` or `.firebaseapp.com`. `npx omega build` names each one in the scripts and templates of a target; search the rest yourself, Markdown pages say;
  2. do the same for what you set up at a provider yourself: a webhook, an uptime check, an assistant. A webhook of omega's you delete there: the next step makes the right one;
  3. run `npx omega manage`, so that Cloudflare sends the key;
  4. run `npx omega deploy` at the brand's root.
- By hand, on a second computer whose `.env` lacks the key: run `npx omega manage` there before a deploy.
- By hand, for a function that a service can reach in no other way: give that one function `anyAddress: true`, with the reason in a comment.
- By hand, for a brand on a subdomain: give the Cloudflare token `Zone > SSL and Certificates > Edit` when a run names it.
- By hand, for a brand whose domain is not at Cloudflare, or is paused there: turn the edge service off, `edge.providers.cloudflare.enabled: false`, or [take the key away](../manager/edge.md#the-edge-key).
- A new brand gets its key once Cloudflare stands in front of its API, in the same `omega manage`. By hand: nothing.

## 2026-12-28: an address belongs to one post ([#1709](https://github.com/omegajs-dev/omega/issues/1709))

- Look for: by hand, every brand that publishes posts.
- **A second post with an address that a post has already is refused with a 409 that names the first** ([the rule](../backend/admin-post-route.md#one-address-one-post)). It was made, and every deploy after it failed with "Output conflict".
- By hand, for code of your own that sends a post again after a lost answer: send the same `id` both times, or read the 409. The answer then has `existed: true` and the words that are stored.
- **`omega build`, `omega test` and `omega deploy` stop on two files with one address**, a page's, a post's or another collection's. By hand, for an old Jekyll website, which showed one of two such posts: run `npx omega build --target=<website>`. It names them. Delete one, or give its file another name.
- A `url` with none of a to z and 0 to 9 in it is a 400. By hand, for a title in another script: send a `url` of your own.
- By hand, for a brand with its own copy of the editor's layout, `/admin/posts/editor`: take the button `#btn-edit-post` over.

## 2026-12-28: an edit of a post changes its pictures and its title ([#1694](https://github.com/omegajs-dev/omega/issues/1694))

- Look for: by hand, every brand that publishes posts.
- **`PUT /omega/admin/posts` changes each field that is sent**, the header picture, the title, the description, the author, the tags and the categories too ([what it takes](../backend/admin-post-route.md#editing-a-post)). It wrote the text alone.
- **By hand, for code of your own that sends a `title` with each edit: take it out, or send the post's own.** It only took a heading out of the text. Now it is the post's new title. Do it before this version is live.
- **An edit takes a picture that the post no longer shows out of the repo**, unless another post needs it. By hand, for a post whose picture should stay for another page: put that file elsewhere, under `src/assets/images/` say.
- A picture on another site in the new text is downloaded into the post, where its address stayed as typed. By hand: nothing.
- By hand, for code of your own that reads the answer's status: a post that somebody changed meanwhile is a 409, where it was a 500.
- **By hand, for every brand with a website that has admin pages: deploy the backend before the website, or with it.** The new editor shows fields that an old backend ignores.
- By hand, for a brand with its own copy of the editor's layout: give it the ids `editor-slug-group` and `editor-header-image-hint`, or an edit stops as it starts.
- By hand, for a theme of your own that prints `post.image` in a plain `<img>`: print it with `{% omega_image %}`, or a changed header picture loads at full size in every list.

## 2026-12-28: a save on the database page stores what the page shows ([#1711](https://github.com/omegajs-dev/omega/issues/1711))

- Look for: `._seconds`, `._latitude`; by hand, every brand with a backend.
- **"Save" on `/admin/firebase` replaces the whole document**, and only the one you opened: when somebody changed it meanwhile, nothing is saved and the page offers "Load it again". A field you deleted there stayed stored before.
- **By hand, for every brand with a backend: deploy it before the website, or with it.** Over an old backend the new page compares nothing, and stores a time as plain fields.
- **The two reads of `/omega/admin/firestore` answer a time, a place, a link, bytes and a vector in Google's own form** ([the five](../backend/firestore.md#a-time-a-place-and-a-link-as-json)). By hand, for code of your own that reads a time from one of them: take `seconds`, where it took `_seconds`.
- `npx omega firestore:get` and `firestore:query` print that form, and `firestore:set` reads it. By hand, for a script that reads what they print: take `seconds` and `latitude`, where it took `_seconds` and `_latitude`.
- A document sent back in that form keeps those kinds. A field with one of the five names in `type` and values that do not fit it is a 400. By hand: nothing.
- By hand, for a brand with its own copy of that page's layout: give it `#btn-reload-doc` and `#doc-changed`, or the page stops as it starts.
- A document that an earlier save left with a time as plain fields gets its time back with its next save on the page. By hand: nothing.

## 2026-12-28: two test runs of one backend stay apart ([#1713](https://github.com/omegajs-dev/omega/issues/1713))

- Look for: `firebase.resolved-test.json`, `test-emails.jsonl`, `test-mode.json`; by hand, every brand whose backend has ports of its own.
- **`omega test` joins the stack of `npm start` alone**, never one that another test run started ([two runs at once](../backend/test-framework.md#two-runs-at-once)). By hand, for a script of your own that starts a second `omega test` to look into the first one's database: start `npx omega emulator`, and let the tests join that.
- **Three files of a test run have the hub's port in their name**, `OMEGA_HUB_PORT`. By hand, for a script of your own that reads one: read the new name.

| Before | After |
|---|---|
| `firebase.resolved-test.json` | `firebase.resolved-test-<hub port>.json` |
| `.temp/test-emails.jsonl` | `.temp/test-emails-<hub port>.jsonl` |
| `.temp/test-mode.json` | `.temp/test-mode-<hub port>.json` |

- By hand, for the old three in a target's folder: delete them.
- By hand, for a backend whose `firebase.json` names ports of its own: write them in the config's `ports`. `omega test` puts the usual ones back in `firebase.json`.

## 2026-12-28: a background job for work over 60 seconds ([#1671](https://github.com/omegajs-dev/omega/issues/1671))

- Look for: by hand, every brand with a route that may take over 60 seconds, or with a collection called background-jobs.
- **The collection `background-jobs` is omega's** ([what stands in it](../backend/background-jobs.md)). It runs what is written there and removes it after 7 days. By hand, for a brand with a collection of that name: rename yours before the deploy.
- By hand, for a route of your own that may take longer than 60 seconds: [make it a job](../backend/background-jobs.md#starting-one). Firebase Hosting ends the request there, whatever its `timeoutSeconds` says.
- By hand, for a page that uses `omega.jobs`: deploy the backend before the website, or with it.
- The deploy brings one function more, `omega_backgroundJobOnWrite`. By hand: nothing.

## 2026-12-28: a placeholder in a prompt is filled once ([#1674](https://github.com/omegajs-dev/omega/issues/1674))

- Look for: by hand, every brand that fills the placeholders of an OpenAI message with settings.
- **What a person wrote goes to the AI to the letter**, a `{message}` in it too ([the rule](../backend/ai-library.md#prompt-forms-one-internal-shape)). OpenAI's message was filled a second time. By hand, for a message of your own whose setting holds another placeholder, `{ greeting: 'Hello {name}', name }` say: put the name in before you hand it over.

## 2026-12-28: no code calls a function by its raw address ([#1669](https://github.com/omegajs-dev/omega/issues/1669))

- Look for: `getFunctionsUrl`, `project.functionsUrl`, `OMEGA_FUNCTIONS_URL`, `cloudfunctions.net`, `.run.app`.
- **`omega.getFunctionsUrl()` is gone** on a website, in a desktop app, in an extension and on a backend, and with it `omega.project.functionsUrl` and the variable `OMEGA_FUNCTIONS_URL`. A call to a function's own address goes around Cloudflare ([the rule](../backend/environment-detection.md#never-a-functions-raw-address)).
- By hand, for a page or a backend that built an address with one of them: call `omega.request('/route')`, or `omega.getApiUrl()` on the backend. A function of your own at another address becomes a route.
- By hand, for code that calls another brand's function by its raw address: call `https://api.<its domain>`. An outside service that has no other address keeps it in the `.env`.
- `npx omega dev`, `build`, `test` and `deploy` of a target name each place by file and line. They warn and go on.
- An agent with the omega plugin cannot write such a call. By hand: nothing.

## 2026-12-28: an old brand's records are converted whole ([#1700](https://github.com/omegajs-dev/omega/issues/1700))

- Look for: `subscription.payment.processor`; by hand, every brand with accounts from the old backend.
- **A person keeps their plan, payment service, trial, extra limits, key and connected services** when `npx omega manage --migration` converts the old backend's records, in any order and one migration alone too ([what becomes of each](../manager/migrations.md#what-users-makes-of-an-old-subscription)). It lost some of them.
- **By hand, for a brand that still has to go live: follow [the order](../manager/migration.md#the-order-for-a-brand-with-accounts).** The old backend's functions that run by themselves go after omega's deploy and before the run with `--execute`.
- **By hand, for a brand that ran `users` and then `payment-provider` before this**: run `npx omega manage --migration` again. It names each paid plan with no payment service.
  - The service's name stands in the person's order. It is also in the file saved before that run, `.omega/migrations/users/<time>/<uid>.json`, under `before`. Write it to `subscription.payment.provider`.
- By hand, for a line about a cancelled plan with days left: look at the person before the run with `--execute`. The old backend wrote `cancelled` as a default from 2023-11-29 on.
- By hand, for a line about a field of your own, such as `profile` or `email`: rename it in your code, deploy, then once in the records. Until then omega refuses that person's whole account.
- By hand, for a feature that mirrors its count to other records: write the ids of the records people have already into their `owns.<kind>` too.
- By hand, once the brand is live and checked: delete `.omega/migrations/` on the computer that ran it. Its files hold people's records.
- By hand, for the playground: delete the old index on `subscription.payment.processor` in the Firebase console.

## 2026-12-28: Google's ads wait for a yes to marketing cookies ([#1716](https://github.com/omegajs-dev/omega/issues/1716))

- Look for: by hand, every brand that shows ads on its website.
- **A website asks Google for ads only while the visitor allows marketing** ([what a slot shows until then](../web/ads-system.md#googles-ads-wait-for-a-yes)). By hand: deploy the website.
- **By hand, for a brand with its own text in `client.consent.config.content`: name ads in it**, in `message` and in `panelIntro`. A yes counts only for what was asked, and omega's own text says "personalize ads".
- Cyprus, Ceuta and the parts of France outside Europe are asked first, as the rest of the EU is. No visitor who has answered is asked anew. By hand: nothing.
- By hand, for code of your own that calls `omega.verts.render()`: nothing. One that took a slot apart by hand calls `omega.verts.unmount($el)`.

## 2026-12-28: a recorded visit shows no text and no picture, and waits for a yes ([#1513](https://github.com/omegajs-dev/omega/issues/1513))

- Look for: by hand, every brand with Sentry.
- **Sentry records one visit in a hundred, with every text scrambled and every picture an empty box** ([what it hides](monitoring.md#what-a-recording-hides)). On a website it waits for the visitor's yes to analytics. By hand: deploy each target.
- **By hand, for every brand with Sentry: delete the older recordings in Sentry** if private words must not stay there. They show the page as it was.
- By hand, for a part of a page that is safe to show: mark it `data-sentry-unmask`, or `data-sentry-unblock` for a picture.
- By hand, for markup of your own: keep private data out of `data-` attributes, which are recorded as they are.
- By hand, for a page of your own that must never be recorded: set both rates to `0` in its `config:` block, as omega's `/token` does.
- By hand, for an extension in the Chrome Web Store that asks for no yes of its own: write `0` for both rates under its target if you fear for the listing.
- The next `omega manage` gives the Sentry team and projects readable names, and makes a project for a custom target ([the names](../manager/monitoring.md#one-team-per-brand-one-project-per-target)). No address changes. By hand: nothing.

## 2026-12-28: a price shows in the brand's own currency ([#1697](https://github.com/omegajs-dev/omega/issues/1697))

- Look for: `formatCurrency`; by hand, every brand with a page or a theme of its own that shows a price.
- **Every page writes the sign of `payment.currency`**, where the checkout, the pricing page and the price cards wrote a dollar sign ([where it shows](config.md#the-currency)). By hand, for a brand that sells in dollars and has no such page of its own: nothing.
- **`payment.currency` is three capital letters, and anything else fails the load**, an empty text too. By hand, for one in small letters: write `EUR`, not `eur`.
- **By hand, for a theme of your own with its own checkout page**: take the `$` away before `checkout.discount.amount` and `order.trial.discountAmount`. Each binding brings its sign.
- By hand, for a pricing page of your own that writes a `$`: print `{{ plan.currency | omega_currency_sign }}`, or the whole price with `omega_money` ([the filters](../web/template-kit.md#prices)).
- By hand, for plans you wrote by hand for `marketing/pricing-cards`: give each its `currency`, and a `unitAmount` and a `billedLine` on each side of `shown`. Without a currency the build stops.
- By hand, for code of your own that imports `formatCurrency` from the checkout's `state.js`: call [`omega.payment.formatPrice()`](../client/modules.md#payment-paymentjs) with the amount in the smallest unit, `999` for $9.99.
- What omega makes and charges is in that currency too: [the section above](#2026-12-29-amounts-are-whole-numbers-and-a-brand-sells-in-its-own-currency-1715-1712).

## 2026-12-28: a yearly plan shows its real price per month ([#1676](https://github.com/omegajs-dev/omega/issues/1676))

- Look for: by hand, every brand with a page or a theme of its own that shows a price.
- **$90 a year reads $7.50, where it read $7.** A share with no even cents is rounded up. The home page's cards say what is billed, "Billed $90 annually". By hand, for a brand with no template of its own for plans: nothing.
- **By hand, for a page or a theme of your own that prints what a card shows**, a plan's amount or a one-time product's price: print it through a filter, by [the section above](#2026-12-29-amounts-are-whole-numbers-and-a-brand-sells-in-its-own-currency-1715-1712).
- By hand, for a text of your own with a price, a limit or a trial typed in: [take it from the config](../web/frontmatter.md#your-plans-in-your-own-text).

## 2026-12-28: a value in a page's script never ends the script ([#1672](https://github.com/omegajs-dev/omega/issues/1672))

- Look for: by hand, every brand with a copy of omega's foot.html, or with a script in a template of its own.
- `omega_jsonify` and `omega_json_escape` write each `<` as a code, and an absent value prints nothing through the second one ([the rule](../web/template-kit.md#a-value-in-a-script)). A feed or a script reads the same value as before. By hand, for a template that uses either one: nothing.
- **By hand, for a brand with its own copy of `core/_includes/core/foot.html`**: take omega's filters on each value over. Without them a quote in a title still breaks its block of hidden search data.
- By hand, for a script of your own in a template that prints a value with no filter: print it through `omega_jsonify`.

## 2026-12-28: a dark page is dark from its first paint ([#1673](https://github.com/omegajs-dev/omega/issues/1673))

- Look for: by hand, every brand with a copy of omega's head.html.
- The script that marks a page dark or light stands in the head, where it was in the body. By hand, for a brand with no copy of either file: nothing.
- **By hand, for a brand with its own copy of `core/_includes/core/head.html`: take the script "Appearance" over.** Without it the mark stays `system` until the main script has run: until then the visitor's choice is ignored, and on a dark system no rule for the dark mark holds.
- By hand, for a brand with its own copy of `core/_includes/core/body.html`: nothing. The script then runs twice and does no harm, so the copy's one can go.
- By hand, for a theme that wrote its dark rules as "not light": nothing. Both ways work, and [the plain one](theming.md#what-a-theme-of-your-own-keeps-to) is enough.

## 2026-12-28: a call's time limit covers its sign-in token ([#1677](https://github.com/omegajs-dev/omega/issues/1677))

- Look for: by hand, every brand that gives a call to its backend a time limit.
- **The `timeout` of `omega.request()` counts from the call**, where it began once the sign-in token was there ([the options](../client/modules.md#request-requestjs--harmonized-api-fetch)). A later try has a limit of its own, as before. By hand, for a call of your own with a tight limit: allow for the token, a second or two.

## 2026-12-28: no throwaway folder is on the list of brands ([#1708](https://github.com/omegajs-dev/omega/issues/1708))

- Look for: by hand, every company that is kept in the temp folder.
- **A command in the computer's temp folder, or in one of omega's own packages, writes no line to `~/.omega/brands.json`** ([which folder gets one](../manager/company.md#where-the-company-is-the-machine-registry)). The next command in any brand takes out the lines such folders left. By hand: nothing.
- By hand, for a company you keep in the temp folder: set `OMEGA_HOME` to a folder in there too, or its brands do not find it.

## 2026-12-28: a test run changes no file of the code ([#1696](https://github.com/omegajs-dev/omega/issues/1696))

- Look for: by hand, every brand with a backend.
- **`firebase-debug.log` of a backend is in `targets/backend/logs/`**, where it was at the target's root ([which log is where](../backend/logging.md#the-debug-logs-of-firebase-tools)). By hand, for a script of your own that reads it: take `logs/firebase-debug.log`. The emulators' own logs, `firestore-debug.log` say, stay at the root.
- **`firebase.resolved.json` stays when the emulator has ended**, with the text of `firebase.json`. It was removed. By hand, for a script of your own that takes the file for a running emulator, or reads its ports: read `.temp/ports.json`, or `.temp/ports-test.json` for a test run.
- A backend target's `.gitignore` names `firebase.resolved*.json`, the file of a test run too. The next omega command writes it. By hand: commit it.

## 2026-12-28: a post made on a local website stays on this computer ([#1664](https://github.com/omegajs-dev/omega/issues/1664))

- Look for: by hand, every brand with code of its own that publishes posts or files.
- **A backend on your own computer never asks the brand's repo on GitHub for anything** ([what it does](../backend/admin-post-route.md#on-your-own-computer)). A post or a file saved there is kept in the website's ignored `.omega/local-content/`, and no build starts. By hand, for a brand with no code of its own for posts: nothing.
- **By hand, for code of your own that publishes through a local backend**, with `/omega/admin/posts` or `/omega/admin/repo/content`: call the deployed backend. The same goes for an assistant connected to a local one.
- Its answer says `local: true`, and has no `deployBranch` and no `deployDispatched`. By hand, for code of your own that reads one of the two: read `local` first.
- A local list of posts holds what is on this computer. By hand, for a post that is only on GitHub: pull it.
- **A `postPath` that holds `..` or `//`, has a part that is `.`, or has a slash at either end is a 400, on a deployed backend too.** By hand, for one in a call of your own or under `blog.content` in the config: write `guest`, not `guest/`.
- `/omega/admin/repo/content` refuses a path with a part that is `.`. By hand: write `src/_data/authors.json`, not `./src/_data/authors.json`.
- An edit of a post and a write of a file answer a failure of GitHub's with a 500 and its reason, as every other post route does, where they answered with GitHub's own code. By hand, for code of your own that reads that code: read the reason.

## 2026-12-28: every route is named by one rule ([#1662](https://github.com/omegajs-dev/omega/issues/1662))

- Look for: `admin/post'`, `content/post'`, `content/post?`, `marketing/campaign'`, `marketing/contact'`, `admin/email'`, `admin/notification'`, `general/email`, `general/uuid`, `admin/users/disable`, `action: 'tokenize'`, `action: 'refresh'`, `action=download`, `test/health`, `set_user_disabled`; by hand, every brand with a backend.
- **26 of omega's routes have another address** ([the rule](../backend/routes.md#how-a-route-is-named)), and an old address is a 404. Each path stands under `/omega`. What a route takes and answers is the same, but for what the table says.

| Before | After |
|---|---|
| `/admin/post` | `/admin/posts` |
| `/content/post` | `/content/posts` |
| `/marketing/campaign` | `/marketing/campaigns` |
| `/marketing/contact` | `/marketing/contacts` |
| `/admin/backup` | `/admin/backups` |
| `/admin/email` | `/admin/emails` |
| `/admin/notification` | `/admin/notifications` |
| `/general/email` | `/emails` |
| `/general/uuid` | `/uuids` |
| `/admin/cron` | `/admin/cron/run` |
| `/admin/hook` | `/admin/hooks/run` |
| `POST /admin/users/disable` | `PUT /admin/users`. `disabled` must be sent, `true` or `false`, and the answer is `{ success, user }` |
| `GET /user/connections` with `action=status` | `GET /user/connections` |
| `GET /user/connections` with `action=authorize`, or with none | `GET /user/connections/authorize` |
| `POST /user/connections` with `action: 'tokenize'`, or with none | `POST /user/connections` |
| `POST /user/connections` with `action: 'refresh'` | `POST /user/connections/refresh` |
| `GET /user/data-request` with `action=download` | `GET /user/data-request/download` |
| Any method on `/restart` | `POST /restart` alone. A `GET` is a 405 |
| `/test/health` | `/health` |

- **By hand, for every brand with a backend: deploy the backend and the website together, then run `npx omega manage`.** An old website, or an old `omega manage`, asks a new backend for addresses it does not have.
- By hand, for code of your own: search the brand's folder for `/omega/`, and write the new address.
- By hand, for a program outside the brand that calls your backend, such as one that publishes posts: change its addresses on the day of the deploy.
- By hand, for instructions of your own that name the tool `set_user_disabled`: write `update_user`, with `disabled`. The other tools keep their names.
- The backend's analytics events go by the new names, `admin/posts` for `admin/post`. By hand, for a report of your own that counts one: add the new name.
- A page that was open before the deploy asks for the old addresses until it is loaded again. By hand: nothing.
- Installed apps, the payment and mail services, the links in sent mails and the sites a person connects an account at call what they called. By hand: nothing.

## 2026-12-28: an admin changes a plan or a role through the backend ([#1665](https://github.com/omegajs-dev/omega/issues/1665))

- Look for: by hand, every brand with a backend.
- **No browser writes a person's plan, roles or another field omega keeps, an admin's neither** ([the fields](../backend/firestore.md#user-doc-keys-the-framework-owns)). omega's admin pages send each change to the backend, which checks it and logs who made it ([what it takes](../backend/common-operations.md#change-an-account)).
- **By hand, for every brand with a backend: deploy it before the website, or with it.** The new users page asks for a route that an old backend does not have.
- By hand, for a page of your own that writes such a field from an admin's browser: send the plan, its end or a role to `PUT /omega/admin/users`, and any other field to `POST /omega/admin/firestore`.
- By hand, for a page of your own that deletes something at or below `users/<uid>` from an admin's browser: send it to `DELETE /omega/user` for the whole account, or to `DELETE /omega/admin/firestore` for a document below it.
- **By hand, for a brand whose `firestore.rules` closes or narrows writes on `match /{document=**}`**: name `match /{collection}/{document=**}` there, with `allow create, update, delete: if <your condition>;`, or `if false;` to close them all.
  - A `write` on the first path closes and opens nothing, and the build says so ([the two blocks](../backend/index.md#firestore-rules-compiled-not-managed)).
- A plan given on the users page counts at once. By hand, for a person whose plan was given before and still reads as Basic: give it again.
- `POST /omega/admin/firestore` keeps what is sent under `metadata`, where it wrote over it. By hand: nothing.
- `POST` on `/omega/admin/firestore`, `/omega/admin/database` and `/omega/admin/repo/content` keeps each text as it was sent, where it cut the spaces and line ends around it. By hand, for a route of your own whose text must stay as typed: declare that field with `trim: false` ([how](../backend/sanitization.md#a-field-whose-text-stays-as-it-was-sent)).
- `POST /omega/admin/repo/content` writes a file that holds only spaces or line ends, where it answered 400. An empty `content` is still a 400. By hand: nothing.

## 2026-12-28: a new brand takes one manage and one deploy ([#1666](https://github.com/omegajs-dev/omega/issues/1666))

- Look for: by hand, every brand with a backend, or with a script that runs one step of the manage command.
- **By hand, for a brand with a backend: run `npx omega manage --service=cloud` once, before its next backend deploy.** That deploy stops while nothing clears the project's old images ([the store of the images](../manager/cloud.md#the-store-of-the-functions-images)).
- `.github/workflows/backend-deploy.yml` allows 60 minutes for a deploy. The next omega command writes it. By hand, for that file: commit it.
- **`omega manage` waits for Google, DNS and Cloudflare with no terminal too**, for up to 10 minutes on Google and 30 on DNS. By hand, for a script or an agent that ends it sooner: give it that time.
- The keys go to GitHub from the `disperse` service. By hand, for a script of your own that sends the keys with `--service=repo`: write `--service=disperse`.
- Email routing is a step of the `domain` service. By hand, for a script of your own that sets up email routing with `--service=edge`: write `--service=domain`.
  - By hand, for a brand whose domain is at Namecheap: add its two keys to the `.env`. Without them the whole `domain` service is skipped, email routing too.
- A key that only a target or a store needs is a warning, and `omega manage` ends well. The deploy or the publish that needs it still refuses. By hand: nothing.
- A deploy that runs on GitHub is recorded once its run ended well. The first one of a backend makes the admin accounts. By hand: nothing.

## 2026-12-28: a page sends a call as the person it shows, or not at all ([#1668](https://github.com/omegajs-dev/omega/issues/1668))

- Look for: `omega.firebaseAuth.currentUser`; by hand, every brand with code of its own that calls the backend.
- **When somebody else signs in over an open page, `omega.request()` and `omega.auth.getIdToken()` send nothing until their account is there** ([which call goes out](../client/modules.md#whom-a-call-goes-out-as)). They reject with the code `person-changed`, where the call went out as the new person. By hand, for a brand whose own pages do none of what follows: nothing.
- By hand, for code of your own that calls the backend from a listener that hears the saved account, or on a form's `reset`: ask `await omega.auth.getUser()` first ([the example](../web/page-contract.md#what-a-page-draws-in-code)).
- By hand, for a button of your own that waits before it calls, for a dialog say: take `omega.auth.user.uid` first, and call `omega.request(path, { uid })`.
- By hand, for a button of your own that asks `getUser()` before it calls: take `omega.auth.user.uid` first, wait for `getUser()` then, and hand the `uid` to the call. `getUser()` waits for the next person, and with no `uid` the call goes out as them.
- By hand, for code of your own that hands Firebase `omega.firebaseAuth.currentUser`: hand it `await omega.auth.sessionUser(uid)`.
- By hand, for a desktop window that has main call the backend, or an extension's page that has the background do it: send the person's `uid` along, and hand it to that call ([desktop](../desktop/auth.md#a-window-that-has-main-call-for-it), [extension](../extension/auth.md#a-page-that-has-the-background-call-for-it)).
- By hand, for code that writes words of its own for each `error.code`: show this error's message.

## 2026-12-28: the sheet of a page reads the theme and repeats none of it ([#1667](https://github.com/omegajs-dev/omega/issues/1667))

- Look for: by hand, every brand with a theme, or a stylesheet for one page or window.
- **`@use 'config' as *;` brings the theme's variables and mixins, and no rule** ([what a sheet can read](theming.md#what-a-pages-own-sheet-can-read)). It brought all of Bootstrap, after the theme. By hand, for a sheet of a page, a window or a view that only reads them: nothing. That page looks like your others from the next build on.
- **By hand, for a theme of your own that forwards `../bootstrap/config`, one copied from `_template` too**: add `@use '../bootstrap/rules';` to its `_theme.scss`, right under `@use 'config' as *;`. Without it the site has no Bootstrap, and the build warns.
- By hand, for a page's sheet that extends a class of Bootstrap, or uses its mixins `btn-close-white` or `carousel-dark`: move that rule to `main.scss`. In a page's sheet it stops the build.
  - The two mixins need `@use '../bootstrap/rules' as *;` there, below the line that loads `omega:main`.
- By hand, for a section's sheet that does the same: add `@use '../bootstrap/rules' as *;` to it.
- By hand, for a window's or a view's sheet that loads `omega-desktop`, `omega-extension` or `theme` to read a variable: load `config`.
- By hand, for a page that needs a value your `main.scss` sets: put your values into [one small file](theming.md#what-a-pages-own-sheet-can-read) that both sheets load.
- In classy, newsflash and neobrutalism the hint in an empty field is darker in light mode and lighter in dark mode. The gray for words is a step darker in light mode ([which is which](theming.md#fields-and-gray-words)). By hand: nothing.
  - In newsflash and neobrutalism a `$input-placeholder-color` of your own counts too. By hand, for one you do not want: delete it.
- In neobrutalism `.text-body`, `.bg-body-secondary` and `.bg-body-tertiary` have the theme's own colors. By hand, for the same in a theme copied from `_template`: copy the two `--bs-secondary-bg-rgb` lines of its `css/base/_root.scss`.

## 2026-12-28: every field of omega's forms says what it asks for ([#1661](https://github.com/omegajs-dev/omega/issues/1661))

- Look for: by hand, every brand with a form or a hero demo of its own.
- Each field on omega's own pages tells the browser what belongs in it, or that nothing does ([the words](../client/modules.md#what-a-field-asks-for)). By hand, for a brand with no form and no hero demo of its own: nothing.
- **A field of the hero's demo that names no word says `off`**, unless its type is `email`, `tel` or `url`. So a browser offers no name or company there by itself. By hand, for a field that asks for one: write its word, such as `organization`, as `demo.options.autocomplete`, or as `autocomplete` on its entry of `demo.options.fields`.
- By hand, for a form of your own, or a page of your own copied from omega's: give each field its word. On the account page the street is `address-line1`.

## 2026-12-27: a test run has ports of its own ([#1663](https://github.com/omegajs-dev/omega/issues/1663))

- Look for: by hand, every brand with a suite or a script that types a port, reads one or waits for one.
- **`omega test` starts its emulator 20,000 above the usual ports**: hosting on 25002, sign-in on 29099 ([how ports are picked](config.md#port-auto-allocation-n7)). `npm start` keeps the usual ones. By hand, for a suite of your own that types a port, `5002` say: read it from the run, as [`config.emulatorPorts.hosting`](../backend/test-framework.md#the-emulator-helpers).
- By hand, for an end-to-end suite of your own that opens the website at `https://localhost:4000`: take the harness's `siteUrl`.
- By hand, for a script of your own that starts omega for a test: set `OMEGA_TEST_PORTS=true` in its environment.
- By hand, for a script of your own that waits until ports are free before a run: delete it. Two runs at once each get their own.
- By hand, for a script of your own that reads `.temp/ports.json` of a stack a test started: read `.temp/ports-test.json`. The first is the one of `npm start` alone.
- By hand, for a build of your own against a stack a test started, an extension's say: set `OMEGA_TEST_PORTS=true` in its environment, or it bakes the usual ports.
- `omega serve` takes the port after hosting's too, for the functions. By hand, for a program of yours on that one: move it, or pick another `--port`.
- A port your config's `ports` section pins stays there in a test too. By hand: nothing.
- Update every brand on the computer. One on an older omega can still take a port in the seconds before another run opens it.

## 2026-12-27: every form runs on the form manager, and a desktop window asks before it goes ([#1598](https://github.com/omegajs-dev/omega/issues/1598))

- Look for: `hero-demo-form.js`, `@omega.js/client/modules/dom'`; by hand, every brand with a desktop app, an extension, a form of its own, a page at /search, or a page copied from omega's.
- **A desktop app and an extension build with omega's own copy of the client**, as a website does ([how to import it](../client/modules.md#forms-form-managerjs-field-errorjs-form-focusjs-file-acceptjs-form-secretsjs-form-fieldsjs)). By hand, for a brand that lists `@omega.js/client` to make such an import build: take it out.
- An import of the client past its `exports`, such as `@omega.js/client/modules/dom` with no `.js`, no longer builds on a website. By hand: write `modules/<name>.js`.
- **A desktop window with a form half filled in asks "Leave without saving?"** ([when, and what "Stay" does](../desktop/windows.md#a-form-somebody-typed-in)). By hand, for a form that turned `warnOnUnsavedChanges` off only so that its window closes: drop that line.
- **A `submit` handler of your own that answers `false` has saved nothing**: the words stay and the page still asks before it is left. By hand, for one that answers `false` after a save: answer nothing.
- The menu's Relaunch is a real quit now: `before-quit` and `will-quit` handlers run, and a window can call it off. By hand: nothing.
- **A desktop app's `before-quit` handler runs again when the quit goes on after its question**, and also for a quit that somebody calls off. By hand, for one that ends something for good: listen to `will-quit`, which comes only when every window has said yes ([how often each comes](../desktop/restart-manager.md#lifecycle-what-this-lib-does)).
- **omega's own top bar has no search box**, and one that names no address goes to `/blog`, where it was `/search`. By hand, for a brand with a page at `/search` that relied on the box:
  - ask for it in [a `topbar.json` of your own](theming.md#classy-v2-the-flagship-skin), with `search: { action: '/search' }`;
  - copy the `actions` of omega's own file into it: `core/_includes/backend/sections/topbar.json` in `@omega.js/web`.
- By hand, for a page of your own copied from omega's:
  - the account page needs the forms `#signin-link-form` and `#change-plan-form`, or those two dialogs do nothing;
  - `/admin/firebase` needs `#doc-edit-form`, `#btn-reload-doc` and `#doc-changed`, or the page stops as it starts.
- By hand, for markup of your own with the id `hero-demo-form` outside the `marketing/hero` section: start that form yourself. The section starts its own, in every theme.
- By hand, for a copy of classy's `_theme.js`: take out its two lines on `hero-demo-form.js`, which is gone.

## 2026-12-27: the words of the outline buttons can be read in both modes ([#1597](https://github.com/omegajs-dev/omega/issues/1597))

- Look for: by hand, every brand with a theme or button colors of its own.
- Some outline buttons have darker words in light mode and lighter ones in dark mode ([where the color comes from](theming.md#brandcolor--the-accent-ramps)). By hand, for a brand on one of omega's three themes: nothing.
  - In neobrutalism the words of the primary, dark, adaptive and adaptive-inverse ones change color under the mouse.
  - In newsflash and neobrutalism a toggle that is not selected changes its look under the mouse.
- By hand, for a theme of your own copied from `_template`: add `@import '../bootstrap/overrides/buttons-outline';` beside the `buttons-primary` import of its `_theme.scss`. Until then it keeps the old words.
- `$secondary`, `$success`, `$danger`, `$warning` and `$info` in a `with (...)` block color only the fill of an outline button under the mouse. By hand, to recolor its words and edge: re-value the token, `--omega-ink-muted`, `--omega-ok`, `--omega-danger`, `--omega-warn` or `--omega-chart-2`.
- By hand, for a stylesheet of your own that uses a Sass color function on classy's `$card-bg`: name a color there. `$card-bg` is a token now, and the build stops with an error.

## 2026-12-27: callers who are not signed in have a daily number together ([#1462](https://github.com/omegajs-dev/omega/issues/1462))

- Look for: by hand, every brand with a backend.
- By hand, for a brand that is live, at the brand root and in this order:
  1. `npx omega deploy --target=backend`;
  2. `npx omega manage`;
  3. `npx omega deploy --target=backend`.
- `.github/workflows/backend-deploy.yml` names the new key after the next omega command. By hand: commit it.
- By hand, for a busy site: write the uses all its visitors have together in one day in `targets.backend.usage.signedOut.maxPerDay` ([what counts](../backend/usage-rate-limiting.md#the-days-number-for-all-visitors-together)).
- The people of one home network count as one caller. By hand: nothing.
- By hand, for code that reads the caller's address from a header itself: take `ctx.request.geolocation.ip`.
- By hand, for a test of your own that plays several visitors: write each one's address in the `x-forwarded-for` header.
- By hand, for a route or a page that writes words of its own for a 429: show the error's message.

## 2026-12-27: omega makes the Apple push key and sends to a phone app ([#1596](https://github.com/omegajs-dev/omega/issues/1596))

- Look for: by hand, every brand with a phone app, a desktop app or a backend.
- By hand, for a brand with a phone app that gets notifications:
  - list the app in `config/omega.json5`, under `certificates.providers.apple.apps`, with its `push` ([the fields](../manager/certificates.md#the-apps-a-brand-lists));
  - run `npx omega manage --service certificates` in a terminal. It asks for a push key only when the company holds none;
  - deploy the backend, or build the desktop app again, whichever sends.
- By hand, for a push key you made before: put its `.p8` in the Downloads folder before that run. It is taken when Apple says it works.
- By hand, for code of your own that signs and sends to Apple: call [`omega.push.send()`](../desktop/push.md#sending) instead, and take the key out of its old place.
- By hand, for a script of your own that sends with the key: read its file from `pushKeys` of `npx omega status --json`.
- **A brand whose desktop target declares `app.appId` has that identifier registered**, where one made from the prefix and `brand.id` was. By hand, for such a brand:
  - run `npx omega manage --service certificates`. It makes the profiles for the declared identifier and replaces the files here;
  - if Apple says a name is taken, the step names the old profile to delete at Apple: delete it, then run again;
  - the old identifier stays at Apple. Delete it there when no app uses it.
- `.github/workflows/backend-deploy.yml` names the two push keys after the next omega command. By hand: commit it.

## 2026-12-27: every record can be read, listed and deleted over the API ([#1652](https://github.com/omegajs-dev/omega/issues/1652))

- Look for: `admin/users/list`; by hand, every brand with code of its own that calls omega's routes.
- Which record has which routes is [one table](../backend/routes.md#the-records-omega-keeps-and-their-routes). By hand, for a caller that went around omega for one: nothing, or take the route.
- **`GET /omega/admin/users/list` is `GET /omega/admin/users`**, and asks for an admin in development too. By hand:
  - deploy the website with the backend, or its page of accounts stays empty;
  - for a caller of your own: take the new address.
- `GET /omega/verts` and `GET /omega/marketing/campaign` answer 100 records at most. By hand, for a caller that read more at once: ask again with `startAfter` until `nextCursor` is `null` ([the shape](../backend/routes.md#the-shape-of-a-records-routes)).
- On both, `limit=0` is 1 record, where it was 100, and a `limit` that is no number is a 400. By hand: leave `limit` out to get 100.
- A `startAfter` that names no account is a 400 on the list of accounts, where the first page came again. By hand, for a caller that reads on to the end: stop at `nextCursor: null`.
- `PUT` and `DELETE /omega/marketing/contact` answer 401 with nobody signed in, where they said 403. By hand, for code that tests for 403 there: test for both.
- The 403 of most admin routes reads `Admin access required`. By hand, for code that compares the text: compare the status.
- `POST /omega/admin/repo/content` refuses a `path` that starts with `/` or holds `..` or `//`. By hand: send it from the website's folder, such as `src/_data/authors.json`.
- `POST /omega/admin/post` keeps a backslash in a title or a description, where it read `\"` as a quote ([what to send](../backend/admin-post-route.md#key-details)). By hand, for a caller that escapes quotes for itself: send the plain text.
- A post with text above its front matter is a 500 on read and edit: its file must open with the `---` line. By hand, for such a post: move that text under the front matter.

## 2026-12-27: every listener hears the saved account first ([#1623](https://github.com/omegajs-dev/omega/issues/1623))

- Look for: `if (isStillHere(`, `!isStillHere(`; by hand, every brand with a listener of its own for the signed-in person.
- **`omega.auth.listen()` calls you with the account the browser or the app saved, then with the server's** ([who hears what](../client/modules.md#the-saved-account-first)). By hand, for a listener that acts, such as one that sends, pays, deletes or leads away: `omega.auth.listen({ saved: false }, callback)`.
- By hand, for a listener that reads `omega.auth.user`: read the `user` it is handed.
- By hand, for a request inside a listener: before you draw its answer, ask `(await omega.auth.getUser()).uid` who is there, where you compared with `omega.auth.user.uid` ([the example](../web/page-contract.md#what-a-page-draws-in-code)).
- By hand, for a page that calls `isStillHere(uid)`: write `await isStillHere(uid)`. It answers a promise now, which is always true in an `if`.
- The bindings show the saved plan, roles and usage before the server has answered. By hand, for a part that must not: draw it in a listener set with `{ saved: false }`.
- A state has a new key, `saved`, and the bindings have `auth.saved`. By hand: nothing.
- **The browser keeps the whole account until the person signs out**, the API key and the tokens of connected services left out ([what is in it](../client/modules.md#the-saved-copy)). By hand, for a secret in a field of your own on the person's record: move it to a record that only your backend reads.
- The file a person gets for a data request no longer holds the tokens of their connected services. That covers a query of your own for `users/{uid}`. By hand: nothing.
- A click in the account page's menu counts one `user_section_view`, where it counted two. By hand, for a report on it: expect about half.

## 2026-12-27: a limit starts anew by the date of its last use ([#1647](https://github.com/omegajs-dev/omega/issues/1647))

- Look for: by hand, every brand that reads a usage number itself.
- A count is worth 0 once the day or the month of its last use is over ([how a count ages](../backend/usage-rate-limiting.md#two-counters-and-the-days-share)). A person who was refused for a month that is over can go on at the next try. By hand: nothing.
- The nightly job no longer looks for people by omega's own two limits, `email-preferences` and `confirm-address`, so their stored numbers can be old too.
- By hand, for backend code that reads a number under `users/{uid}.usage` itself: ask `ctx.usage.read(feature)`, or `ctx.usage.forUser(uid).read(feature)` for another account.
- By hand, for a page that reads one off the account: take it from the `usage` bindings, or from [`currentUsage(account)`](../client/modules.md#features-featuresjs--the-features-contract-in-the-browser).

## 2026-12-27: a dispute moves money only when the charge is certain ([#1646](https://github.com/omegajs-dev/omega/issues/1646))

- Look for: by hand, every brand that sells through Stripe.
- A Stripe dispute is about the charge its alert names, or about the only one that fits ([the rule](../backend/payment-system.md#disputes)). It took the first charge of the same amount and card, which could be another person's.
- When several fit, or Stripe cannot be read, nothing is refunded. By hand, for each mail with the subject `Dispute Alert: Failed`: look at that dispute in Stripe. The mail says why.
- A dispute saved before that named nobody stays as it is. By hand, for one you want to place: look its charge or its customer up in Stripe.

## 2026-12-27: a desktop app keeps a secret on its start line out of the log ([#1599](https://github.com/omegajs-dev/omega/issues/1599))

- Look for: by hand, every brand whose desktop app is started with a secret, or whose build hook reads the arguments.
- The log holds the arguments of every launch. By hand, for an app that is started with a secret: name its flag in `startup.privateFlags` and ship a new version ([how](../desktop/logging.md#private-start-flags)).
- What an earlier version wrote stays in the log of an app with `protocol.singleInstance: false`, which no launch empties. By hand, on a computer where it matters: delete `runtime.log` and `runtime.old.log` ([where they are](../desktop/logging.md#where-the-file-lives)).
- `omega launch` with arguments for the app reads the config, so an invalid one stops it. By hand: correct the key it names.
- `getArguments()` is gone from `@omega.js/desktop/build`. By hand, for a build hook that called it: read `process.argv`.

## 2026-12-26: a website asks about notifications at a calm moment, by itself once in 7 days ([#1641](https://github.com/omegajs-dev/omega/issues/1641))

- Look for: `omega.state.serviceWorker`; by hand, every brand that asks about notifications itself, or has a sign-in page or a checkout of its own.
- A signed-in person was asked as each page opened, until they answered. Now omega asks nobody by itself twice in 7 days, and its question comes 60 seconds after the first click on a page ([when a person is asked](../client/modules.md#when-a-person-is-asked)). By hand, for another rest: write `client.pushNotifications.config.timeout`.
- A page of your own asks with one call, `omega.notifications.ask()`, which waits for no rest. By hand, for code of your own that calls `subscribe()` as a page opens: take it out, or call `ask()` where something happened. Keep `subscribe()` behind a button that says so.
- `subscribe()` no longer prints its own error, and rejects as before. By hand, for code that counted on that line: print it in your `catch`.
- `omega.notifications.getToken()` never asks, and answers `null` until notifications are allowed. By hand, for code that counted on its question: call `subscribe()`.
- `omega.state` is gone: it held the page's service worker alone. By hand, for code that read `omega.state.serviceWorker`: await `omega.serviceWorker.registered`.
- `autoRequest: 0` also stops the question after a sign-in. By hand, for a brand that has it and wants that question: call `ask({ automatic: true })` on the page people land on, which keeps the 7 days.
- omega's sign-in pages, checkout and redirects ask nothing by themselves. By hand, for a sign-in page, a checkout or a launcher of your own: write [the quiet lines](../web/frontmatter.md#a-page-that-asks-nothing-about-notifications).
- A section of `client` that the brand turned off with a bare `false` stays off under a page's own lines about it, where any line turned it on. By hand, for a page that counted on that: add `enabled: true` ([the four sections](config.md#resolution)).
- The exit popup stays closed while the browser's question is open. By hand: nothing.

## 2026-12-26: one way to ask who is signed in, and pages that are ready for the next person ([#1617](https://github.com/omegajs-dev/omega/issues/1617), [#1616](https://github.com/omegajs-dev/omega/issues/1616), [#1593](https://github.com/omegajs-dev/omega/issues/1593))

- Look for: `listen({ once: true`, `getMainUser`, `await omega.signIn(`, `await omega.signOut(`, `pending-invites`; by hand, every brand with a form, a sign-in or a desktop window of its own, or a team that works in the admin pages.
- By hand, for code of your own on a page, in an app or in an extension, take the name on the right:

| You wrote | Write |
|---|---|
| `omega.auth.listen({ once: true }, callback)`, for one question such as a request | `await omega.auth.getUser()`, a promise of a `User`. The old call throws |
| the same, for anything that is drawn | `omega.auth.listen(callback)`, which hears every change |
| `omega.getMainUser()` in a desktop window, `answer.uid` and `answer.document` | `omega.auth.user`, or `await omega.auth.getUser()`: `user.uid`, `user.plan` |
| `omega.signIn()`, `omega.signOut()` | `omega.auth.signIn()`, `omega.auth.signOut()` |

- `omega.auth.signOut()` in a desktop window signs the whole app out, where it signed out that window alone. By hand: nothing takes its place, since no call signs out one window.
- `signOut()` answers nothing. By hand, for code that read `success` off it: await it, and catch a failure.
- `omega.auth.getUser()` is not web-manager's call of that name, which gave the Firebase user or `null` at once. By hand, for code that came over from it: await it, and test `user.authenticated`.
- `omega.auth.signIn()` and `.omega-signin` work on a website too. By hand, for a website with a `signin` trigger of its own: take it out. It replaces omega's, with a warning in the console.
- **A brand with no Firebase hears "signed out"** once `omega.initialize()` has run, no longer inside `listen()`. By hand:
  - code that counted on it at once listens as elsewhere;
  - code that asked `omega.auth.state` whether the brand has Firebase asks `omega.firebaseApp`, since the state is no longer `null` there.
- A listener gets the state it heard before as its second argument, `callback(state, last)`. By hand, for code that kept the last `uid` itself: it can use that ([the rule](../web/page-contract.md#what-a-page-draws-in-code)).
- **A `FormManager` form is emptied when somebody else signs in.** By hand, for a page that emptied it itself: take that out. For a page that draws something beside the fields: clear it at the form's `reset` event.
- `formManager.reset()` opens a form again that was sent, or is being sent from its own `submit` handler. By hand, for a page that counted on it staying closed: leave the call out. `resetOnSuccess: true` empties a form with `allowResubmit: false` and keeps it closed.
- `formManager.throwFieldErrors()` only throws, and the fields are marked as the submit ends. By hand, for a `submit` handler that caught that error and threw another one, or none: throw the same error on.
- `/admin/studio` asks for the admin role, as the other admin pages do. By hand: give the role to each person of your team who works there, on `/admin/users`.
- No admin page shows the chat. By hand: nothing.
- The account page's team part no longer fills a `#pending-invites` list, which no page of omega holds. Its "cancel" button never cancelled an invite. By hand, for a page of your own with that list: fill it in the page's own script.

## 2026-12-26: a log line names the person it is about ([#1194](https://github.com/omegajs-dev/omega/issues/1194))

- Look for: by hand, every brand with an alert on its logs, or with log lines of its own.
- A backend line has `uid=<id>` right after the id of its request, as soon as the person is known ([whose line it is](logging.md#whose-line-it-is)). A website, an app and an extension say who is signed in at each change. By hand: nothing.
- By hand, for an alert or a filter of your own that reads the front of a backend line: `uid=<id>` can stand before the colon.
- By hand, for a line of your own that prints an address or a name: print the user id, or nothing. In a backend `ctx.forUser(uid)` names another account than the caller ([how](../backend/index.md#context-ctx)).

## 2026-12-26: omega says which permission a key lacks ([#1523](https://github.com/omegajs-dev/omega/issues/1523))

- Look for: by hand, every brand.
- When a service refuses a call for a missing permission, `omega manage` names the key or the sign-in, the permission and where to add it ([how](../manager/index.md#when-a-key-or-a-sign-in-lacks-a-permission)).
- By hand: run `npx omega manage` once. Its summary names each permission that is missing, and under it the whole list of that key. Add them all in one go.
  - A Cloudflare token is best given its whole list, the "Edit" ones and "Cache Purge". One token then serves every brand of a company.
  - A Beehiiv key needs `identify:read` for the check. Without it the run warns once and goes on.
  - A Sentry token cannot be changed: make a new one. `team:read` is no longer needed.
- `web-analytics` without "Account Settings" fails its step, and the command exits 1, where it warned. By hand, for a brand that wants no Web Analytics: `edge.providers.cloudflare.webAnalytics.enabled: false`.
- A Google box left empty is noticed: the service that needs it asks for a new sign-in in a terminal. By hand: tick every box.

## 2026-12-26: a page, an app and `GET /omega/brand` hold no setup values ([#1580](https://github.com/omegajs-dev/omega/issues/1580))

- Look for: `omega.config.listings`; by hand, every brand with a desktop app, or with page code that reads the config.
- A page, an app and `GET /omega/brand` no longer hold the setup values of `analytics`, `captcha`, `company`, `listings`, `monitoring` and `payment` ([what they hold](config.md#the-browser-subset-one-client-flag-one-omega_build_json-one-buildjs-894-743)). `brand.contact.carbonCopy`, who gets a copy of each email, reaches neither.
- By hand, for page code that reads one: ask a route of the brand's own backend for it, or write the value under `client`.
- `omega.config.listings` is gone from an extension's pages, and `omega.config.app` holds `productName` alone. By hand:
  - a page that links to its store listing writes the address itself, or under `client`;
  - an app reads its version from `omega.getVersion()`.
- `GET /omega/brand` answers `brand`, `connections`, `payment` and `cloud`, and no `repo` and no `reviews`. By hand, for a program that reads one: put it in a route of your own.
- **A packaged desktop app held the whole config of the brand and its company**, the billing account and the admins' addresses among it, in files anyone can open. No key and no password was in it. The main process gets a page's sections now and the ones it reads itself.
  - By hand, for main-process code that reads another section of `omega.config`: write the value under `client`. A remote script that reads one gets nothing either.
  - By hand, for a desktop app that is out: ship a new version. The one that is installed still holds them.
- A page that turns off a whole section or one provider under its own `config:` is given it as off, where the site's own stood in. By hand: nothing.

## 2026-12-26: a mailing list is collected by itself, and omega's own mail to it has a switch ([#1568](https://github.com/omegajs-dev/omega/issues/1568))

- Look for: by hand, every brand with a backend.
- `marketing.newsletter.enabled` is on by default. It says that the Beehiiv list is collected and that a person can send to it. omega's four monthly sales and its weekly AI newsletter have a switch each, `recurring.enabled`, off by default ([the four switches](../backend/marketing-campaigns.md#what-omega-sends-by-itself)).
- By hand, for a brand that wants its sales or its AI newsletter to go on: write `recurring: { enabled: true }` under `marketing.campaigns` or `marketing.newsletter`. The brand's file or its company's will do. Do it before the next backend deploy.
- By hand, for a brand that wrote `marketing.newsletter.enabled: false` only to stop the AI newsletter: delete that line, so Beehiiv collects.
- By hand, for a brand that wants no Beehiiv: keep `false` there, or pick "Disable" when `omega manage` asks for the key. It asks each brand with a backend and no `BEEHIIV_API_KEY`.
- The sales a brand has already stay in its admin calendar and are skipped each month. By hand: delete them there. They do not come back.
- An account made before is not added to Beehiiv by this. It gets there with its next payment, or when its owner opts in again. By hand, for one account: `PUT /marketing/contact` with its `uid`, as an admin.
- **A campaign that names no list goes out through SendGrid alone**, where it went to every list that was on. By hand, for one that should reach Beehiiv: tick "Newsletter" in the admin calendar, or write `providers: ['campaigns', 'newsletter']`.
- With `marketing.prune.enabled: true` the monthly clean-up covers Beehiiv too, by Beehiiv's own numbers ([contact pruning](../backend/marketing-campaigns.md#contact-pruning)). By hand: nothing.
- The reminders for a cart left behind stay on. By hand, to stop them: write `payment.cartReminders.enabled: false`.

## 2026-12-26: the links of every mail carry the brand's `utm_` values ([#1621](https://github.com/omegajs-dev/omega/issues/1621))

- Look for: `feedback-request-email`, `amazon-100-giftcard-promo`; by hand, every brand with a report on its mails, or with a signed link in one.
- One config section, `utm`, sets the `utm_` values on the links of every mail or of one kind ([the section](../backend/email-system.md#utm-auto-tagging)). It turns them off too. A brand that writes nothing keeps its values, but for the ones below.
- By hand, for a report that filters on an old value: take the new one.

| Mail | It said | It says |
|---|---|---|
| The feedback mail | `utm_source=feedback-request-email`, `utm_campaign=amazon-100-giftcard-promo` | `utm_source=<the brand's id>`, `utm_campaign=engagement_feedback` |
| A newsletter written by hand | `utm_content=marketing` | `utm_content=newsletter` |

- omega's five built-in campaigns carry no values of their own. One a brand has already keeps the values stored in it, and those win over the config. By hand, to let the config reach it: open it in `/admin/calendar`, empty its utm fields and save.
- A mail your code hands over as a complete page (`html`) is tagged now, and so is a finished Beehiiv body (`contentHtml`). By hand, for one with a signed link: send it with `utm: false`.

## 2026-12-26: a key only `omega manage` reads stays on your computer ([#1580](https://github.com/omegajs-dev/omega/issues/1580))

- Look for: by hand, every brand with a backend or a desktop app, and every company.
- omega took a key it did not know for one of the brand's own, and sent it to every target. So eight keys that only `omega manage` read went out from the `.env` of a brand or its company. They landed in the secrets of the brand's GitHub repo and in the live backend's `.env`.
- Five have a row now and are sent nowhere: `MRLOGO_API_KEY`, `LOGO_API_ID_TOKEN`, `APPLE_KEYCHAIN_PASSWORD`, `DIRECTORY_SERVICE_ACCOUNT` and each `OMEGA_ACCOUNT_PASSWORD__<EMAIL>` ([what a row says](config.md#what-a-row-says-of-a-file-a-sign-in-or-a-permission)). `omega manage` reads them as before.
- Three did nothing and are gone: `SLAPFORM_API_KEY`, `CHATSY_API_KEY` and `REPLYIFY_API_KEY`. By hand: delete their lines first. A line that stays is still sent, as a key of the brand's own.
- By hand, for a brand or a company with one of the eight in its `.env`:
  1. Run `npx omega manage`, which [deletes the copy of each on GitHub](deploys.md#what-github-keeps-of-your-keys).
  2. Deploy the backend once, so its uploaded `.env` loses them.
  3. Change a password that was sent.
- `omega manage` no longer writes `.omega/secrets/google-oauth.json`, which nothing read. By hand: delete the file.
- **Seven names are omega's own now**: `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_REQUEST`, `APPLE_PRIVATE_KEY`, `APPLE_PROFILE`, `GOOGLE_SIGN_IN`, `FIREBASE_SIGN_IN` and `GCLOUD_SIGN_IN`. A key under one of them reaches no target any more. By hand, for code of your own that reads one, for Sign in with Apple say: give the key another name.
- The brand's Firebase key names the project where the config names none ([the order](../backend/cli-logs.md)). By hand: nothing, or write `cloud.config.projectId`.
- `WIN_TIMESTAMP_URL` has a row too, and goes to the desktop app alone. By hand, for a brand with a desktop app: commit `.github/workflows/desktop-build.yml`, which gains its line at the next omega command there.

## 2026-12-26: every use is counted, also when many requests come at once ([#1619](https://github.com/omegajs-dev/omega/issues/1619))

- Look for: by hand, every brand that writes a usage count itself.
- Requests of one person at the same moment were counted as one. Each counts now, on the account, its mirror records and a visitor's counter ([what a limit does then](../backend/usage-rate-limiting.md#many-requests-at-once)). By hand: nothing, unless a line below names you.
- By hand, for code that calls `ctx.usage.write(feature)` itself: hand it the number too, `ctx.usage.write(feature, amount)`. Without it the call ends in a 500.
- A mirror record is added to, and the daily and the monthly reset clear it, where each use wrote the account's numbers there. By hand: nothing.

## 2026-12-25: every backend function runs on Cloud Functions v2 ([#1533](https://github.com/omegajs-dev/omega/issues/1533))

- Look for: `.runWith(`, `.region(omega.`, `.pubsub.topic(`, `.pubsub.schedule(`, `.firestore.document(`, `.auth.user()`, `functions.auth.HttpsError`, `pubsub.trigger(`, `memory: '1GB'`; by hand, every brand with a backend.
- omega's functions keep their names and run on v2, on Node 24, with 512 MB of memory and a whole processor. Google does not move a function to v2 under its own name, so a live project's old ones are deleted once.
- By hand, for a project that is live on omega, in this order:
  1. `npx omega manage --service=cloud`, which turns on what v2 needs and grants [the rights](../manager/cloud.md#the-rights-a-functions-deploy-needs).
  2. `npx omega deploy --target=backend`. It stops, names each old function and prints the command that deletes them. Run that command.
  3. `npx omega deploy --target=backend` once more, whole and never with `--only functions`: hosting points at the old function until its own part is sent.
- From the delete until that deploy ends the project has no API and no sign-up. While Google's new accounts settle, the first deploy waits and tries again by itself, up to ten times.
- By hand, for each function your own `src/index.js` declares, take the form on the right ([how a brand writes one](../backend/routes.md#functions-entry-point-srcindexjs)):

| v1 | v2 |
|---|---|
| `functions.runWith({ memory: '256MB', timeoutSeconds: 60 }).region(...).https.onRequest(fn)` | `https.onRequest({ timeoutSeconds: 60 }, fn)` |
| `memory: '1GB'` | `memory: '1GiB'`. The old spelling is dropped without a word |
| `.pubsub.topic('x').onPublish((message, context) => ...)` | `pubsub.onMessagePublished('x', ({ message, context }) => ...)` |
| `.pubsub.schedule('*/15 * * * *').onRun((context) => ...)` | `scheduler.onSchedule('*/15 * * * *', ({ context }) => ...)` |
| `.firestore.document('x/{id}').onCreate((snapshot, context) => ...)` | `firestore.onDocumentCreated('x/{id}', ({ snapshot, context }) => ...)` |
| `.firestore.document('x/{id}').onWrite((change, context) => ...)` | `firestore.onDocumentWritten('x/{id}', ({ change, context }) => ...)` |
| `.auth.user().onCreate((user, context) => ...)` | `identity.onUserCreated(({ user, context }) => ...)` |
| `functions.auth.HttpsError` in an auth hook | `functions.https.HttpsError` |

- `https`, `pubsub` and the others are taken off `omega.firebase.functions`. A function left in the old form stops the backend as it loads, with `runWith is not a function` or the like.
- Never call `setGlobalOptions()`: it replaces what omega sets for every function, the account included.
- One copy of a function serves many requests at once. By hand: keep nothing of a request in a variable outside its handler, or give that function `concurrency: 1`.
- The functions run as the project's Firebase Admin account, and a deploy with no `service-account.json` stops. By hand, for code of your own that calls another Google API: grant that account the right there.
- By hand, for a brand with a task function of its own (`tasks.onTaskDispatched`): run `npx omega manage` once, so the account that deploys from GitHub gets the Cloud Tasks right.
- `targets.backend.node.runtime` is 24 by default. By hand, for a brand that wrote `22`: delete the line.
- By hand, on each computer that runs the emulators: install the Firebase CLI 15.34.1 or newer (`npm install -g firebase-tools`). An older one counts as missing. The newest one needs Java 25.
- `ctx.tmpdir`, where a request's uploads are, is gone once the request has answered. By hand, for a handler that works on after its answer: copy the file first.
- `context.eventId` of a scheduled run is the schedule's name, the same on every run. By hand, for a job that used it as a key: make one of the date.
- The region and the city of a caller come from Cloudflare alone, and omega reads no `x-appengine-*` header any more. By hand: nothing.
- By hand, for a raw `--filter` of `omega logs`: a function is `resource.type="cloud_run_revision"` with `service_name="omega-api"` there. `--fn omega_api` works as before.
- In a test, `pubsub.trigger(name)` is `await cron.run(name)`, which waits until the run has ended. By hand: rename it. `@google-cloud/pubsub` no longer comes with the backend.

## 2026-12-25: a new account is whole at once, and a person agrees to the terms first ([#1532](https://github.com/omegajs-dev/omega/issues/1532))

- Look for: `user/signup`; by hand, every brand with a backend.
- The backend writes an account's whole base record as soon as the account exists, and the browser adds its part once ([the steps](../backend/auth-hooks.md#the-steps-of-a-sign-up)).
- By hand, together with the backend's deploy: `npx omega manage --migration=users`, which shows what it would write, then the same with `--execute`. It marks every account that agreed as finished.
  - Without it an old account that lacks the mark gets a new account's mails at its next visit, and one with no word about the terms is asked for them.
- **A signed-in person who has not agreed to the terms is sent to `/agree`**, a page of omega's, and comes back after it ([who is sent there](../backend/consent.md#who-is-sent-to-the-terms-page)). By hand, for a brand with a page of its own at `/agree`: give it another address.
- `POST /omega/user/signup` is `POST /omega/user/activity`. It acts for the caller alone, so `uid` is no field of it, and answers `{ agreed }`. omega's pages send it by themselves. By hand: take a call of your own out, or rename it, in a test too.
- **`hooks/auth/on-create.js` can run twice for one account**, and runs before the person has agreed. By hand: write it so that a second run does no harm.
- **`hooks/auth/on-signup.js` is new**: it runs once the sign-up is done, with the finished record. By hand: move work there that waited for the referral, the attribution or the name.
- `hooks/auth/before-signin.js` runs with nothing written before it. The last activity is written by the page after the sign-in. By hand, for a hook that read it: read it elsewhere.
- By hand, for code of your own that makes accounts: call [`omega.createAccount({ kind, email, password })`](../backend/common-operations.md#make-an-account-from-code). An account made with `admin.auth().createUser()` counts as a person who has not agreed.
- `omega manage` has the deployed backend make a missing admin account. By hand: deploy the backend first. Each admin agrees to the terms at the first visit.
- The first sweep after the deploy starts payment events of the last 7 days again that were stuck, with the mails they owe. Older ones stay as they are, and the log counts them. By hand: nothing.
- By hand, for code of your own that imports `readPlatformCookies` from the website's `libs/analytics.js`: take it from `@omega.js/client/modules/attribution.js`.

## 2026-12-25: one way back after a sign-in, and one question for every program ([#1484](https://github.com/omegajs-dev/omega/issues/1484), [#1471](https://github.com/omegajs-dev/omega/issues/1471), [#1472](https://github.com/omegajs-dev/omega/issues/1472))

- Look for: `updateReturnUrl`; by hand, every brand with a sign-in link or a token page of its own.
- A link to `/signin` or `/signup` keeps the `returnUrl` it names, through a sign-up, a reset and Google too ([the way back](../web/libs.md#the-way-back-after-a-sign-in)). omega wrote the current page over it at the click. By hand, for a page that puts its own address back after that click: take that code out.
- A sign-in link that names nothing still leads back to the page it sits on, without the part after `#`. By hand, for a page that needs that part: put a `returnUrl` on the link.
- A link that signs somebody in by a token or a private key and names no `returnUrl` lands on the sign-in page's default, where it was `/dashboard/account`. By hand: add `returnUrl=/dashboard/account`.
- A `returnUrl` is followed only on this site's host, on one the config lists, or in the brand's own app. An address of another kind that only names this host is refused. By hand, for another site of yours: list its host in `client.validRedirectHosts`.
- **`/token` asks before it hands anything to a program**, every time: the desktop app, the extension and an OAuth program such as Claude. Nothing to do for omega's own page.
  - By hand, for a theme or a brand with its own copy of the page's layout: take the elements `token-ask`, `token-who`, `token-account`, `token-allow`, `token-cancel` and `token-switch` over from omega's.
  - An OAuth program's `redirect_uri` has to be `https`, or this computer itself. A "no" sends it `error=access_denied`.
- `updateReturnUrl` is gone from the website's `libs/auth/session-params.js`. By hand: take the call out. A page with the policy `unauthenticated` keeps the address for its tab by itself.

## 2026-12-25: an app finishes only a sign-in it started itself ([#1542](https://github.com/omegajs-dev/omega/issues/1542))

- Look for: `openAuthFlow`, `auth.openPage(`, `getAuthUrl`, `auth.handleToken(`, `desktop:auth:open-flow`, `omega.authFlow`, `authSourceTabId`; by hand, every brand with a desktop app or an extension.
- A desktop app and an extension sign in only with the answer of a sign-in they started within the last hour ([how](../client/modules.md#sign-in-of-an-app-sign-injs)). A link or a page with a token nobody asked for signs nobody in. By hand, for omega's own buttons: nothing.
- By hand, for code of your own in one of the two, take the name on the right:

| You wrote | Write |
|---|---|
| `omega.openAuthFlow()` in a desktop app's main process | `omega.auth.signIn()` |
| `omega.auth.openPage()` on an extension page | `omega.auth.signIn()`, which a desktop window has too |
| `omega.auth.openPage({ path })`, for another page of the website | `omega.extension.tabs.create({ url })` |
| `omega.getAuthUrl()`, and opened the address yourself | `omega.auth.signIn()`, which opens it. No app takes the answer of an address made another way |
| `omega.auth.handleToken(token)` in an `auth/token` route of your own | `omega.auth.finishSignIn(ctx.url)`, with the whole address |
| `omega.auth.handleToken(token)`, with a token your code got itself | `omega.auth.signInWithCustomToken(token)`. It answers the Firebase user and throws on a failure, where the old one answered `{ success }` |
| the channel `desktop:auth:open-flow` | `desktop:auth:sign-in` |

- `omega.authFlow` is gone, and `authSourceTabId` is no longer in the website's address. By hand, for code that reads one: take it out.
- An extension's "Sign in" opens the website's `/signin`, where it opened `/token`: somebody signed out sees the sign-in form first, not the sign-up form. By hand: nothing.
- `omega.auth.signOut()` on an extension page signs the whole extension out, through the background, and `.omega-signout` runs it. By hand: nothing.
- `omega.auth.signOut()` in an extension's background signs every open page out too, where it ended the background's own session alone. By hand, for background code that tells the pages itself: take that out.
- **A desktop window that shows your website follows the app's sign-in and sign-out** ([auth.md](../desktop/auth.md#a-window-that-shows-the-website)). By hand, for a brand that passes them on to such a window itself: take that code out.
- **A window of your own that shows neither the app's `dist` files nor the brand's website is handed no sign-in token.** By hand, for one that signed in that way: show one of the two in it.
- **A page of another site in a desktop window can no longer use the app's store or ask about the device** ([whose page may ask](../desktop/ipc.md#zero-trust-payloads)).
  - `window.desktop.storage`, `window.desktop.context.get()` and `window.desktop.analytics.getStatus()` refuse it.
  - By hand, for such a page that needs a value: read it in main and hand it over on a message of your own.
- The website and the apps can go live in any order. An installed app takes any token until its next release. By hand: ship it.
- No analytics provider runs on `/token`, so the page leaves your reports. By hand: nothing.

## 2026-12-25: the sign-in pages show what the brand has ([#1443](https://github.com/omegajs-dev/omega/issues/1443))

- Look for: `social_signin`, `social_signup`, `signin_methods`; by hand, every brand with a website.
- The brand's config says who can sign in how: `auth.providers`, with Google on and Facebook, X and GitHub off ([the setting](config.md#sign-in-providers-authproviders)).
- `social_signin`, `social_signup` and `signin_methods` are gone, and nothing reads them. By hand, for a page's data file that holds one: move it to `auth.providers` in `config/omega.json5`, and delete it there.
  - `social_signin: []` hid the Google button. It comes back until the config says `auth: { providers: { google: false } }`.
  - Only the four can be listed, and an entry's `icon` is gone: `logo` draws the button.
- **A page that says who may see it under a bare `auth:` fails its build**, since `auth` is a section of the config now. It got a warning, and was open to everybody. By hand: write it under `config.client.auth` ([frontmatter.md](../web/frontmatter.md#config--omegajson5-overridden-for-this-page)).
- `client.pushNotifications.enabled: false` turns every question about notifications off, the one after a sign-in and a payment too, and takes the push card off the account page.
  - `omega.notifications.subscribe()` answers `{ subscribed: false, token: null }` then, where it asked. By hand, for code of your own: no check of the setting is needed first.
  - By hand, for a brand that only meant the question that comes by itself: leave it on, and write `client.pushNotifications.config.autoRequest: 0`. That stops the one after a sign-in too, and a confirmed receipt still asks.
- A website whose brand declares no backend target calls none: no sign-up details, no wakeup, nobody led to `/agree`. By hand, for a website used alone whose backend lives in another repo: write `backend: { type: 'backend' }` under its `targets`.
- A brand with no logo has its name where the logo stands, and no broken image. By hand: nothing.
- `benefits_title` and `benefits_note` set the two fixed lines beside the sign-up form, in the page's data file. By hand: nothing.
- `omega manage` sets up Google sign-in only while a website of the brand has it on. By hand: nothing.
- A thing a company turns off and its brand turns on again has omega's defaults, its ids and names, where it had lost them. By hand: nothing.

## 2026-12-25: every page and app follows the account it holds ([#1514](https://github.com/omegajs-dev/omega/issues/1514), [#1097](https://github.com/omegajs-dev/omega/issues/1097), [#1096](https://github.com/omegajs-dev/omega/issues/1096))

- Look for: by hand, every brand with code of its own that reads the signed-in person or a Firestore record.
- A plan, a role or any other part of an account that changes elsewhere reaches an open page, an app and an extension by itself ([who hears which change](../client/modules.md#the-account-a-target-holds-accountholder)). By hand, for omega's own pages and the bindings: nothing.
- **`omega.auth.listen()` is called at each change of the account**, not only at a sign-in and a sign-out. By hand, for a listener of your own:
  - do what is for each person once by comparing `user.uid` with the last one, such as loading a list;
  - fill a form only while nobody has typed in it;
  - never write to `users/{uid}` from the listener without a check, or it calls itself.
- A change of the usage counters alone calls no listener. By hand, for a listener that draws them: read them through the `usage` bindings.
- `omega.auth.reload()` after a save, a purchase or a call to the backend is not needed. By hand: take it out, and a Firestore listener of your own on `users/{uid}` too. It stays for a "Try again" button.
- **A page forgets a Firestore record once nobody listens to it.** With no connection, `omega.firestore.doc(path).get()` fails for a record the page has read before, where it answered from memory. By hand, for a page that must have the record then: keep an `onSnapshot()` listener on it, or handle the error.
- `omega.auth.getIdToken()` answers `null` on a page where nobody is signed in, where it threw. By hand, for code that catches that error: test for `null`.
- In a desktop app's main process and an extension's background, `omega.auth.state` is `null` until the account is known, and no listener hears "signed out" before that. They said it first. By hand:
  - code that read `state.user` right after the start reads `omega.auth.user`, or listens;
  - a workaround for that first "signed out" goes.
- A desktop window and an extension page no longer wait for the app's own session before `omega.initialize()` resolves. By hand, for code that reads `omega.auth.user` right after it: use `omega.auth.listen()`.

## 2026-12-25: an account that cannot be read keeps its last known plan ([#1515](https://github.com/omegajs-dev/omega/issues/1515))

- Look for: by hand, every brand whose page or app holds back something paid.
- With no connection an account landed as an empty one, on Basic. It lands as the last one known, with `stale: true` ([the rule](../client/modules.md#an-account-that-cannot-be-read)). By hand: nothing, unless a line below names you.
- When the connection goes, `omega.auth.listen()` is called once with `stale: true`, and again when the account can be read.
- By hand, for code that takes something away from a person on `basic`: ask `stale` first. A person omega knows nothing of reads as `basic` too.
- A paid plan in a stale account counts until its renewal date. By hand, for a paid thing that only the page or the app holds back: let your backend decide it, since a person can change what their own browser keeps.
- By hand, for a note such as "You are offline": `data-omega-bind="@show auth.stale"`.

## 2026-12-25: a desktop app's main process reads its own account ([#1022](https://github.com/omegajs-dev/omega/issues/1022))

- Look for: by hand, every brand with a desktop app.
- Main knows who is signed in, and on which plan, right after a start and with no window open ([how](../desktop/auth.md#the-account-in-main)). By hand, for main code that worked around the missing account, by `_firebaseAuth` or a timer: take that out, and wait on `await omega.auth.settled`.
- **The key `auth` in the app's store is main's own.** No window can read it, change it or hear of it ([storage.md](../desktop/storage.md#the-keys-main-keeps-for-itself)). By hand, for an app that keeps a value of its own under `auth`: move it to another key in the same release, since the first start writes over it.
- The key `signIn` in the app's store is main's own too. By hand, for an app that keeps a value of its own there: move it to another key.
- A link that opens the app reaches its route once the account is there, ten seconds later at most. By hand: nothing.

## 2026-12-25: a development app and extension sign in to the local backend ([#1535](https://github.com/omegajs-dev/omega/issues/1535))

- Look for: by hand, every brand with a desktop app or an extension.
- The main process of a desktop app and the background of an extension signed in to the live project in development, while their pages used the local one. Both use the local one. A production build never does.
- So a development app or extension is signed out once. By hand: start the brand with `npm start` and sign in again. An installed app is not touched.
- A development extension opens the local website for a sign-in, the account page and the install page, where it opened `brand.url`, and hears of the local site's pages alone as links. By hand, for a brand with host permissions in place of `tabs`: add `tabs` to `permissions` in `src/manifest.json`, or no sign-in ends there.
- A desktop app and an extension's own pages have a small yellow DEV tab in development ([dev-palette.md](../desktop/dev-palette.md)). "Switch account" in it opens the local website, where the test accounts are. By hand, for an app with a switch of its own for test accounts or plans: take it out. Its other tools go in `src/integrations/dev-palette/index.js`.
- `dev-palette` is a view name of omega's. By hand, for a view of yours at `src/views/dev-palette/`: rename it.

## 2026-12-25: a linked brand's checks on GitHub install the packed omega ([#1408](https://github.com/omegajs-dev/omega/issues/1408))

- Look for: by hand, every brand linked to an omega folder whose suite runs on GitHub.
- For a brand linked to an omega folder whose suite runs on GitHub at each push. A brand on published omega does nothing.
- By hand, in one that uses workkit: run `npm start` or `npm run manage` once, then commit `.workkit/settings.json` ([the push checks](deploys.md#the-push-checks-of-a-linked-brand)).
- By hand, in one with git hooks of its own, a folder workkit saved in `workkit.hooksPath` included: run `npx omega snapshot` for each push, or call it in your own `pre-push`.
- By hand, in one without workkit: copy [the runner's command](deploys.md#on-the-runner) into your workflow ahead of `npm ci`, and run `npx omega snapshot` for each push.
- Each push to the brand's GitHub repo also sends the packed omega to its branch `omega-checks`, as the checkout stands. It holds what npm would publish and no secret. In a public repo everybody can read it.
- A deploy of a linked brand stops when a `package.json` or the lock file is saved while omega packs. By hand: run it again.

## 2026-12-25: a copied brand no longer takes the real one's place ([#1485](https://github.com/omegajs-dev/omega/issues/1485))

- Look for: by hand, every brand that was copied or moved on this computer, or that connects accounts.
- `~/.omega/brands.json` keeps the folder it names for as long as that folder holds the brand. A run in a copy says so and changes nothing ([a brand in two folders](../manager/company.md#a-brand-in-two-folders)).
- By hand, on a computer whose list names the wrong folder today: delete or rename that folder, or delete the brand's line in the file, then run any omega verb in the right one.
  - A line whose folder is in the computer's temp folder, or inside an `@omega.js` package such as `my-app`, goes by itself with the next command in any brand ([how](../manager/company.md#a-copy-in-the-temp-folder)). By hand: nothing.
- A company whose folder is gone from where the list names it prints one line. By hand: run any omega verb in the company's folder once.
- A Google sign-in with no `GOOGLE_CLIENT_ID` or `GOOGLE_CLIENT_SECRET` stops and names the folders it read, also while a saved sign-in is still good. By hand: put the key in the `.env` it names.
- Connecting an account, and refreshing one, answer 500 where the brand set no client id for that service. By hand: write `CONNECTIONS_<PROVIDER>_CLIENT_ID`.

## 2026-12-25: a backend goes live with the versions of the brand's lock ([#1529](https://github.com/omegajs-dev/omega/issues/1529))

- Look for: by hand, every brand with a backend.
- Every upload of a backend carries a `package-lock.json` with the versions your own names ([the pack step](deploys.md#the-pack-step)). A brand on published omega sent none, and Google's build picked each version itself.
- So the next backend deploy can move live packages to older versions than the ones that run there now: the ones you tested. By hand: nothing. For newer ones, run `npx omega update` and commit the lock.
- A linked brand's website, app and extension keep their locked versions on GitHub too.
- A deploy fails where npm cannot fit the lock to the upload. By hand: run `npm install` at the brand root and commit the lock.
- One yellow line names a package that goes live at another version than your lock names. By hand: the same.

## 2026-12-25: each target's Google Analytics secret has a name of its own on GitHub ([#1571](https://github.com/omegajs-dev/omega/issues/1571))

- Look for: `secrets.GOOGLE_ANALYTICS_SECRET }`; by hand, every brand with a backend, a desktop app or an extension.
- The backend, the desktop app and the extension saved theirs under one name, `GOOGLE_ANALYTICS_SECRET`, so each replaced the one before. They are saved as `GOOGLE_ANALYTICS_SECRET_BACKEND`, `_DESKTOP` and `_EXTENSION`, their names in the brand's `.env`.
- By hand, once: do not use `--no-secrets` on the next deploy of each of the three. That deploy sends the new secret and rewrites the workflow file.
- By hand: nothing for the old one. The next `omega manage` or `omega deploy` [deletes it](deploys.md#what-github-keeps-of-your-keys).
- By hand, for a workflow you wrote yourself that reads `secrets.GOOGLE_ANALYTICS_SECRET`: give it the name of its target.
- An app or an extension that is out there may carry another target's secret. By hand: ship a new version.

## 2026-12-25: no deploy updates omega, and every install goes one way ([#1575](https://github.com/omegajs-dev/omega/issues/1575), [#1584](https://github.com/omegajs-dev/omega/issues/1584))

- Look for: by hand, every brand with a desktop app or an extension.
- A deploy of a desktop app or an extension installed a newer omega in that one target first. No deploy does. It says that one is out and sends the version you have ([updates.md](updates.md#the-omegajs-family-is-pinned-and-omega-update-is-its-one-mover-794)).
- By hand, to move a brand: `npx omega update` at its root. It also mends a target such a deploy moved by itself, whose omega version has a `^` in front.
- `omega dev` and `omega test` say it too, on all four targets, where only a backend did.
- Every install of omega on a computer goes through npu where it is there, else through Socket Firewall, else through npm with a warning ([one way for every install](updates.md#one-way-for-every-install)).
  - By hand, with npu on the computer, for `omega i live` on the day of a release: write `min-release-age-exclude[]=@omega.js/*` in your own `~/.npmrc`, with npm 11.17 or later.

## 2026-12-25: `omega clean` of a backend empties `dist/` ([#1583](https://github.com/omegajs-dev/omega/issues/1583))

- Look for: `clean:npm`.
- It deleted `node_modules` and the lock file, emptied npm's cache for the whole computer and installed everything again. It touches nothing but the build output, like the other targets'.
- `clean:npm` is gone. By hand: write `clean` where a script says it, and run `npm ci` at the project's root for a fresh install.

## 2026-12-25: every dry run says `⊘ Dry run: would ...` ([#1576](https://github.com/omegajs-dev/omega/issues/1576))

- Look for: by hand, every brand with a script that reads what a dry run prints.
- The deploys, `omega update`, `omega purge`, `omega onboard` and `omega i` print the line `omega manage` prints. By hand, for a script that looks for `DRY RUN`: look for `Dry run: would`.
- `omega update --dry-run` ends on the releases a real run would install.

## 2026-12-25: three omega packages no longer bring libraries nothing used ([#1572](https://github.com/omegajs-dev/omega/issues/1572))

- Look for: by hand, every brand whose own code imports a library that its target does not list.
- By hand, for a target whose own code imports one of these: `npm install` it in that target.

| Package | No longer brings |
|---|---|
| `@omega.js/backend` | `@anthropic-ai/claude-agent-sdk`, `@google-cloud/firestore`, `hcaptcha` |
| `@omega.js/desktop` | `gulp-clean-css`, `gulp-rename`, `gulp-responsive-modern`, `gulp-sass`, `plist`, `ws` |
| `@omega.js/extension` | `wonderful-fetch`, `sharp` |
| `@omega.js/web` | `@11ty/eleventy-dev-server` |

- `firebase-admin` still brings `@google-cloud/firestore`.

## 2026-12-25: one listener takes every link into an app ([#1558](https://github.com/omegajs-dev/omega/issues/1558), [#1557](https://github.com/omegajs-dev/omega/issues/1557), [#1073](https://github.com/omegajs-dev/omega/issues/1073))

- Look for: by hand, every brand with a desktop app that takes links.
- A packaged Mac or Linux app lists its link type, `<brand.id>://`, by itself ([the link types](../desktop/deep-link.md#the-link-types)). An app that is installed already gets it with its next release. By hand, for a brand that wrote its own `brand.id` under `protocols`: take it out, or leave it.
- By hand, for an entry of `protocols` with no `schemes`: write them, such as `{ name: 'Mail', schemes: ['mailto'] }`. The config check refuses one without.
- A link waits until the app is ready and a route takes it ([deep-link.md](../client/deep-link.md)). By hand, for a route you add late: it can get a link that came in before it was there, so let it stand that.
- `ctx.source` is `cold-start` for every link that came in before the app was ready, and `manual` for one of `dispatch()`. By hand, for code that reads it: check it against that.
- A link brings the main window up on every system. By hand, for a brand that shows its window itself when a sign-in comes back: take that out.
- The extension has `omega.deepLink.on()` in its background too, and reads a sign-in only on the page `/token` of the website, a translated one included. Any page of the site counted before. By hand: nothing.
- An extension of a brand with no `cloud.config.apiKey` starts no Firebase. It logs one line and signs nobody in.

## 2026-12-25: a request that got no answer says so in plain words ([#1317](https://github.com/omegajs-dev/omega/issues/1317))

- Look for: by hand, every brand with code of its own for a request that fails.
- `omega.request()` throws omega's own error where it handed on the browser's: `error.code` is `'timeout'` or `'network'`, with a message a person can read and the browser's error as `cause` ([modules.md](../client/modules.md)).
- By hand, for code that tests `error.name === 'TimeoutError'`: test `error.code === 'timeout'`.
- An answer cut off halfway throws the same way. It gave `null`, as if the call had worked. By hand, for a page that shows an empty list on `null`: handle the error.

## 2026-12-25: a signed-in person's name and picture stand in the first frame ([#1539](https://github.com/omegajs-dev/omega/issues/1539))

- Look for: by hand, every brand with a copy of omega's head.html or foot.html, or with code that tests for an empty profile.
- By hand, for a brand with its own copy of `core/head.html`: take omega's new line with `identityPaint` over. One with its own `core/foot.html` drops the old script that read `_manager`.
- The first page after the update looks signed out until the main script has run, once per browser.
- `user.profile` of a signed-in person is never empty on the backend or in the extension's background. By hand, for code that tests for an empty name or picture there: test something else.
- A person with no picture gets one color for good, where it was picked at random.
- A form's reset puts a field bound with `@value` back to the bound value, not to the `value` written in the page.

## 2026-12-25: a backend's log names nobody by address ([#1585](https://github.com/omegajs-dev/omega/issues/1585))

- Look for: by hand, every brand whose backend has a webhook or log lines of its own.
- A normal log line gives a person's user id, and no address, name or phone number ([logging.md](logging.md#pii-and-secrets)). By hand, to see an address: set `OMEGA_DEBUG`. To find somebody in the log, search for the user id.
- By hand, for a webhook of your own: put `export const privateBody = true` in its route, so its lines hold the names of the fields alone.
- By hand, for log lines of your own code that print an address: print the user id.

## 2026-12-25: analytics names each sign-in alike, and counts push only with an answer ([#1542](https://github.com/omegajs-dev/omega/issues/1542), [#1585](https://github.com/omegajs-dev/omega/issues/1585))

- Look for: by hand, every brand with a report or an audience on how people sign in.
- The `method` of `login` and `sign_up` is `email` for a password, else the provider's id as it is, such as `google.com` ([who sends them](analytics.md#identity-is-not-an-event)).
  - The backend's `sign_up`, for Meta and TikTok, sent `google`. The `login` of a desktop app sent `unknown`, and that of an extension `firebase`.
  - By hand, for a report or an audience that filters on `method`: take the new word.
- `notification_subscribe` and `notification_unsubscribe` are sent only where the person answered about tracking and did not refuse ([the rule](analytics.md#consent)). They were sent for everybody, so these numbers drop. By hand: nothing.

## 2026-12-25: a link in an email keeps every value it carries ([#1569](https://github.com/omegajs-dev/omega/issues/1569), [#1586](https://github.com/omegajs-dev/omega/issues/1586), [#1570](https://github.com/omegajs-dev/omega/issues/1570))

- Look for: by hand, every brand that sends a signed link in a mail.
- A button or a link with two or more values arrived with the first one alone. A campaign's own `utm_` values reach the button and the footer too, not the text alone. By hand: nothing.
- omega adds `utm_` values to every link of a mail, so a signed link to a file breaks ([why](../backend/email-system.md#utm-auto-tagging)). By hand: send that mail with `utm: false`.
- An abandoned cart's mails name the product and its price, open that checkout, and promise no discount. By hand: nothing.
- A mail greets by a stored first name only when it is one: letters, spaces, apostrophes, hyphens and the dots of initials, up to 40 characters ([what counts](../backend/email-system.md#personalization)). Anything else, such as a web address or a digit, is greeted as a person with no name, and stays off the mailing lists. By hand: nothing.

## 2026-12-25: small fixes a brand may notice ([#1577](https://github.com/omegajs-dev/omega/issues/1577), [#1587](https://github.com/omegajs-dev/omega/issues/1587), [#1588](https://github.com/omegajs-dev/omega/issues/1588), [#1573](https://github.com/omegajs-dev/omega/issues/1573), [#1579](https://github.com/omegajs-dev/omega/issues/1579), [#1578](https://github.com/omegajs-dev/omega/issues/1578))

- Look for: by hand, every brand.
- **A database rule that stands twice is named.** Every verb of a backend warns, and `omega dev` and `omega test` stop it. By hand: take your own copy out of `database.rules.json`, or give it another name.
- **A linked brand runs its page tests**, with the Chrome driver of the omega folder. By hand, for a brand that added `puppeteer` to get them running: take it out, or leave it.
- **A typo in `config/link-exceptions.json5` no longer stops a deploy.** It warns, and checks no link. By hand: mend the file. `omega test` still fails on it.
- **A typo in a `section.json5` or `component.json5` fails the build** and names the file, where the section was drawn without its defaults. By hand: mend the file.
- **Some buttons get lighter under the mouse and when pressed**, where they got darker and their dark words were hard to read ([theming.md](theming.md)). By hand, for a brand with no `brand.color` that types its own `--omega-accent-hover` in `main.scss`: type `--omega-accent-fill-hover` and `--omega-accent-fill-active` too.
- **A brand with no logo gets a starter**, its first letter in its color, on its next `npm start`, `omega manage` or `omega deploy` ([the starter logo](../manager/assets.md#the-starter-logo)). By hand: commit `assets/logo/brandmark.svg`, or put the real logo there.
  - A brand whose company is not on this computer gets none, since the company may hold its logo. By hand: clone the company and run any omega verb in it once.
  - By hand, for a brand whose logo sits only inside a target: copy it to `assets/logo/brandmark.svg` first, or what that target lacks is made from the letter.
  - By hand, for a website that is live without a logo: deploy it once more. The check at the end of `omega manage` looks for its tab icon now.
- **`omega devlog` stops when GitHub gives no answer for a repo**, where it published an article without it. By hand: run it again.

## 2026-12-24: omega sets no wait for a new release ([#979](https://github.com/omegajs-dev/omega/issues/979))

- Look for: `--min-age`.
- `omega update` holds a release only where your own npm would refuse it ([updates.md](updates.md#your-npm-decides-the-wait)). It held each one for 7 days, omega's own packages and `workkit-core` aside.
- By hand, for anyone who wants a wait: write `min-release-age=7` in your own `~/.npmrc`, with npm 11.10 or later. A package that should skip it goes on `min-release-age-exclude`, which npm reads from 11.17 on.
- npu adds 7 days of its own, so with npu on the machine a young release is still held, omega's own now too unless that list names it.
- `--min-age` is gone, and does nothing when typed. By hand: write `min-release-age` in your npm settings. `--force-fresh` still passes the wait for one run.

## 2026-12-24: content needs no test, and a website's deploy names a dead link ([#1522](https://github.com/omegajs-dev/omega/issues/1522))

- Look for: by hand, every brand.
- omega writes a `.gitattributes` at the brand root. It marks the files that are content, such as posts and pictures: nobody writes a test for one, and a commit of them alone needs no test run ([testing.md](testing.md#what-needs-no-test-in-a-brand)).
- By hand: run `npm start` or `npx omega manage`, and commit the new file. That one commit still needs its test run. Until then `npx omega status` lists `.gitattributes` as missing and names `npx omega onboard`.
- The commit check reads the marks from workkit 0.126.0 on. By hand: update an older one.
- A website target in a brand gets no `.gitattributes` any more. An old copy stays as it is and does no harm. By hand, whenever it suits: move your own lines to the root file and delete the copy.
- A website used alone keeps the file at its own root. Where the old one had no markers, its line `translations/** linguist-generated=true` ends up under Custom. By hand: delete it, or leave it.
- A website's deploy warns of a link to a page that is not there, right before it publishes ([the link check](../web/test-framework.md#the-internal-link-check)). The site goes out all the same. `omega test` alone named one. By hand: fix the link, or excuse it in `config/link-exceptions.json5`.

## 2026-12-24: the monthly prune is off until a brand turns it on ([#1544](https://github.com/omegajs-dev/omega/issues/1544))

- Look for: by hand, every brand with a backend.
- `marketing.prune.enabled` is off by default, and only `true` turns it on ([marketing-campaigns.md](../backend/marketing-campaigns.md#contact-pruning)). `omega manage` took it as on, a running backend as off, and a `null` turned it on.
- By hand, to have the job: write `prune: { enabled: true }` under the shared `marketing`, in the brand or its company.
- By hand, for a brand that writes a switch of `marketing` under `targets.backend` alone: move the line up to the shared `marketing`, the only one `omega manage` reads.
- The switches of the newsletter: [the note on the two lists](#2026-12-26-a-mailing-list-is-collected-by-itself-and-omegas-own-mail-to-it-has-a-switch-1568).
- A running backend lays no sample config of omega's under the brand's any more, so a brand that names none of its own has:
  - no error reports sent to a sample Sentry address. By hand, for reports of your own: write `monitoring.providers.sentry.dsn`;
  - no Trustpilot review asked for after good feedback. By hand, to go on asking: write `reviews: { sites: ['trustpilot.com'] }`;
  - no sample plans, features or brand pictures. By hand, for code of your own that reads one: write it in the brand's config;
  - no `https://example.com` for its address. By hand: write `brand.url`;
  - no `support@example.com` for its contact. Its emails are refused, and its built-in sales end as `failed` and stay so. By hand: write `brand.contact.email`.

## 2026-12-24: a campaign whose email services are off says why ([#1545](https://github.com/omegajs-dev/omega/issues/1545))

- Look for: nothing.
- A recurring campaign whose services are all off, or have no key, skips its date and leaves no `failed` record in the history. It left one with an empty result.
- A one-time campaign still ends as `failed`, and now names the config line or the missing key ([marketing-campaigns.md](../backend/marketing-campaigns.md#a-campaign-whose-roles-are-off)). By hand: nothing.

## 2026-12-24: every email takes its color from `brand.color` ([#1546](https://github.com/omegajs-dev/omega/issues/1546))

- Look for: by hand, every brand that sends mail and names no color.
- The buttons and links of receipts, account mails and campaigns take `brand.color`, as the newsletter's do ([email-system.md](../backend/email-system.md#the-colors-of-an-email)). They were near black and blue. By hand: nothing.
- With no `brand.color`, or one that is no hex color, they turn to omega's `#5B5BFF`. By hand, to have your own: write `brand.color`.
- By hand, for a color in mail alone: write `targets.backend.brand.color`.

## 2026-12-24: a key goes only to a target that reads it ([#1547](https://github.com/omegajs-dev/omega/issues/1547))

- Look for: `HCAPTCHA_SECRET`; by hand, every brand with a backend.
- No backend is sent the `CLOUDFLARE_TOKEN`, omega no longer knows `HCAPTCHA_SECRET`, and no website's deploy sends or asks for `GOOGLE_ANALYTICS_SECRET_WEB` ([config.md](config.md#the-env-schema-srcenv-schemajs--581)).
- By hand, once, after your next backend deploy: make a new Cloudflare token, put it in the `.env` of the brand or its company, run `npx omega manage`, which sends it to the brand's source repo on GitHub, and then delete the old one at Cloudflare. The older versions of the backend that Google keeps still hold the old one.
  - Delete a `CLOUDFLARE_TOKEN` line in `targets/backend/.env` too: a target's own `.env` ships as it stands.
- By hand, for a brand with `HCAPTCHA_SECRET` in a `.env`: delete the line, which `npx omega migrate` names. omega no longer knows the name, so a filled one goes to every target.
- By hand, for backend code of your own that reads one of the two: give the key a name of its own, in `targets/backend/.env`.

## 2026-12-24: `omega manage` fails when a service refused a change ([#1548](https://github.com/omegajs-dev/omega/issues/1548), [#1554](https://github.com/omegajs-dev/omega/issues/1554))

- Look for: by hand, every brand.
- `omega manage` exits 1 when a service outside your repo refused a change, and goes on with the rest of the run, so one run shows all that was refused ([how a step changes a service](../manager/index.md#how-a-step-changes-an-outside-service)).
  - Some refusals stood under a green line, or were a warning that left the run green. So a run that ended green before may end red now, for a fault that was hidden.
  - It holds for every service: Google Cloud, Cloudflare, Apple, SendGrid, Beehiiv, the payment providers, Google Analytics, Search Console, GitHub, Sentry and the others.
- By hand: fix what the run names. Each line gives the service's own reason.
- What only waits for a person, such as a project without the paid plan or an inbox that has not confirmed, is a warning, and the run exits 0.
- `omega dev --full` stops its boot after a refused change. By hand: fix it, or boot with `npm start`, which does the local work alone.
- `omega manage --migration=<name> --execute` saves the copy of each document before it writes it. A document that changed since it was read is not written. By hand: run it again with the `--ids` it names.

## 2026-12-24: a missing picture fails `omega test`, and a website's deploy names it ([#1549](https://github.com/omegajs-dev/omega/issues/1549))

- Look for: by hand, every brand with a website.
- The link check reads pictures too, the late ones included ([what it reads](../web/test-framework.md#the-internal-link-check)). `omega test` fails on one that is not there, and a deploy warns of it and publishes. The check saw no picture that loads late, as a post's does.
- By hand, for the main picture of a post, one of three: put the file in the post's folder, name the file that is there (`post.image: "/assets/images/blog/post-12/cover.png"`), or say it has none (`post.image: false`).
- By hand, for a picture in the text of a page: put the file there, or correct its name.
- A post that names no picture gets the `.jpeg` or `.png` that is in its folder, where omega always asked for a `.jpg` ([template-kit.md](../web/template-kit.md#pictures-and-videos)). A post whose picture is a `.png` needs nothing.
- A picture `IMG_2.JPG` ships under that name, where the build wrote `IMG_2.jpg`. By hand, for a page that names it with small letters: write the address with the file's own capitals, or rename the file. `omega test` names each one, now on a Mac too.
- `max_width` on `{% omega_video %}` does nothing, since a video has one address. By hand: delete it.

## 2026-12-24: a newsletter campaign for a group is email only ([#1550](https://github.com/omegajs-dev/omega/issues/1550))

- Look for: nothing.
- A campaign sent through Beehiiv that names a group, to reach it or to leave it out, has no copy on the web ([marketing-campaigns.md](../backend/marketing-campaigns.md#campaign-types)). omega named the group in a field Beehiiv's page does not list, so such a campaign may have gone to every free reader.
- By hand: nothing. To have one on the web too, publish it at Beehiiv.

## 2026-12-24: every deploy refuses a bad config before anything else ([#1551](https://github.com/omegajs-dev/omega/issues/1551))

- Look for: by hand, every brand whose config omega refuses.
- A website, an extension, a desktop app and `omega release` refuse it before they write, send or push anything, as a backend does ([deploys.md](deploys.md#the-verb--omega-deploy-on-every-target)). Some sent the secrets first, or stopped only on GitHub.
- One refused target stops the whole deploy at a brand root, so no backend goes live ahead of it. By hand: fix each line it names, or deploy the others with `--target=`.
- A desktop command that only reads the config, such as `omega cdp quit`, refuses a bad one too. By hand: the same.
- A desktop config that writes a value the build makes itself, such as `environment` or `dev.ports`, used to build. It is refused now. By hand: delete the line.

## 2026-12-24: the mark on a checked box takes the color of the words on a button ([#1552](https://github.com/omegajs-dev/omega/issues/1552))

- Look for: `$form-check-input-checked-color`, `$form-check-input-indeterminate-color`, `$form-switch-checked-color`; by hand, every brand that draws its own check mark.
- The check mark, the dot of a radio button, the dash of a half-checked box and the knob of a switch are dark or white, whichever reads better on the brand's color ([theming.md](theming.md#brandcolor--the-accent-ramps)). They were always white. Nothing to do.
- A theme or a brand that passes `$form-check-input-checked-color`, `$form-check-input-indeterminate-color` or `$form-switch-checked-color` no longer colors the mark with it.
  - By hand: give `.form-check-input::before` a `background-color`, and a switch a `$form-switch-checked-bg-image` of its own.
- A brand that draws its own check with `background-image` on `.form-check-input:checked` now gets the ink mark on top of it. By hand: set `--bs-form-check-bg-image` to your picture, which then gives the mark its shape.
- In an extension, a close button in a light block on a dark page is no longer inverted. Nothing to do.

## 2026-12-24: the brand's color can be seen under the mouse and pressed ([#1553](https://github.com/omegajs-dev/omega/issues/1553))

- Look for: nothing.
- Some deep colors get lighter under the mouse, or when pressed, in dark mode, where they got darker. A few get darker in light mode ([theming.md](theming.md#brandcolor--the-accent-ramps)). The color at rest stays. Nothing to do.

## 2026-12-24: marketing email has one off switch, and a backend deploy stops on a refused config ([#1524](https://github.com/omegajs-dev/omega/issues/1524))

- Look for: by hand, every brand with a backend that turned marketing email off.
- `false` or `null` at `marketing`, `marketing.campaigns`, its `providers`, `providers.sendgrid` or `providers.sendgrid.groups` fails the config check ([config.md](config.md#validation)). The unsubscribe groups of every email are kept there, so with such a line account and payment emails failed too.
- By hand, for a brand that holds one of those lines: write `marketing.campaigns.enabled: false` in its place, then run `npx omega manage`, which writes the groups back.
- With that line and a SendGrid key, `omega manage` still sets up what account email needs: the domain, the branded links and the unsubscribe groups. It skipped SendGrid whole ([campaigns.md](../manager/campaigns.md#with-marketing-email-off)).
- A backend whose config the check refuses no longer deploys. It went live, and only its log named the lines. By hand: fix each line the deploy names.

## 2026-12-24: a shape filled with the brand's color reads `--omega-accent-fill` ([#1527](https://github.com/omegajs-dev/omega/issues/1527))

- Look for: by hand, every brand with a stylesheet or a theme of its own.
- `--omega-accent` is the shade that is drawn. A `brand.color` that cannot be seen on the page is moved, darker in light mode and lighter in dark mode. The brand's own color is `--omega-accent-fill` ([theming.md](theming.md#brandcolor--the-accent-ramps)). For any other color the two are one.
- By hand, for a brand whose own CSS fills a shape with `--omega-accent`: write `--omega-accent-fill`, or the shape gets the moved shade of a color that is moved.
  - The `-rgb`, `-hover` and `-active` tokens have a twin for the fill each, such as `--omega-accent-fill-hover`.
- By hand, for a sheet that sets `--omega-accent` on an element, not on `:root`: set `--omega-accent-fill` and `--omega-accent-fill-rgb` there too, or the filled shapes inside it keep the page's color.
- By hand, for a theme of your own that passes `$component-active-bg`: pass `$form-check-input-checked-bg-color` and `$form-check-input-indeterminate-bg-color` beside it, or its checked boxes keep the accent.
- By hand, for a theme of your own with a color for `.bg-primary`: give that rule two classes, such as `.card.bg-primary`. One class no longer wins.
- The words on a filled shape are picked by contrast, so some mid blues get white words where they had dark ones. Nothing to do.

## 2026-12-24: the newsletter takes its color from `brand.color` ([#1530](https://github.com/omegajs-dev/omega/issues/1530))

- Look for: by hand, every brand that sends a newsletter.
- A brand with a `brand.color` and no `marketing.newsletter.content.theme.primaryColor` gets its newsletter in that color: pictures, links and buttons. They were omega's purple ([marketing-campaigns.md](../backend/marketing-campaigns.md#the-newsletters-colors)).
- By hand: delete a `theme` that only repeats omega's purple. A backend used on its own got one in its `config/omega.json5`, and the written lines win.
- By hand, to keep the purple: write `primaryColor: '#5B5BFF'`.
- A written pale `primaryColor` now gets dark words on its button, where they were white. Nothing to do.
- With no color at all, the main color of the AI pictures becomes `#5B5BFF` (it was `#4B5BFF`) and the light one `#F6F7FB` (it was `#F4F6FA`), the two the text already used.
- The mark under each story of the `field-report` newsletter reads `// END DISPATCH //`. Nothing to do.

## 2026-12-24: `beehiiv: false` turns the newsletter off in the backend too ([#1531](https://github.com/omegajs-dev/omega/issues/1531))

- Look for: by hand, every brand that turned Beehiiv off.
- With `marketing.newsletter.providers.beehiiv: false` no issue is written, no AI call is made, and no contact goes to Beehiiv. The weekly job wrote and billed an issue, and its post then failed. `null` there does the same, and so does either one at `providers` ([config.md](config.md#one-provider-per-role)).
- By hand, for a brand that wrote `beehiiv: false` and pasted its issues itself: write `beehiiv: {}`. With no `BEEHIIV_API_KEY` the issue is still written, and its report is mailed for an upload by hand.
- Contacts added to Beehiiv before the switch stay there, a deleted account's and an unsubscribed one's included. By hand: remove them at Beehiiv.

## 2026-12-23: in the Realtime Database a user reaches only records of their own ([#1516](https://github.com/omegajs-dev/omega/issues/1516))

- Look for: by hand, every brand with a backend.
- In `sessions` a signed-in user reads, creates, changes and deletes a record whose `owner` they are, and no other. A caller who is not signed in is refused, and so is a write that leaves no owner in the record ([the rules](../backend/index.md#realtime-database-rules-omegas-block)).
- The rules count from the brand's next backend deploy. By hand: deploy the backend, and commit the `database.rules.json` the run brings up to date.
  - A brand on its company's Google project (`cloud.shared: true`) gets them with the deploy of the backend that owns that project.
- By hand, for an app of your own that writes one of these records: sign its user in first, and put their uid in the record's `owner`. Ask for a list by it, `orderByChild('owner').equalTo(<uid>)`.
- A record that names one user is refused to the next user of the same device until the first one, or the backend, removes it. By hand: delete the record before you sign its user out.
- By hand, for a brand that took `sessions` out of omega's block to write its own: take your copy out. The next verb puts omega's tree back, and one file cannot hold a name twice. Every verb names a rule that stands twice.
  - An agent may make that edit too: in a brand the plugin's guard hook refuses only one that touches omega's block.
- A file with no omega block keeps its own rules, and every verb warns about it. By hand: add the template's block, or delete the file so the next verb writes it.

## 2026-12-23: the brand's own order wins in every list ([#1521](https://github.com/omegajs-dev/omega/issues/1521))

- Look for: by hand, every brand of a company, and every brand that turned a provider off.
- The names a brand writes in a config section come after its company's, in the brand's own order ([config.md](config.md#merge-rules)). A name both write kept the company's place.
- So a brand that names one of the two providers its company names gets its own pick, where it could get the company's.
- What moves on a page, once, at the next build:
  - the footer's social icons, also in `llms.txt` and in the page's structured data;
  - the connections list of the account page;
  - the features on the pricing page, and which four of them a plan card on the account page shows;
  - the extension's store links in `llms.txt`.
- By hand, for a list whose order matters: write all its names in the brand's file, in the order you want. A name written alone, to change its value, moves to the end.
- `blog.providers.ghostii: false` and `translation.providers.claude: false` now do what they say: with no other name beside them, no blog post is written and nothing is translated. By hand, for a brand that wants the job on: delete the line.
- A provider set to `null` is never picked. By hand, for one you want: write `{}`.

## 2026-12-23: every theme takes its accent from the tokens, not from `$primary` ([#1490](https://github.com/omegajs-dev/omega/issues/1490))

- Look for: `omega-platform-rail`, `$primary: #`, `bootstrap/scss/bootstrap`; by hand, every brand with a theme or an accent color of its own.
- Links, checked boxes, active items, progress bars, sliders, focus rings, `bg-primary`, `text-primary` and `border-primary` read the `--omega-accent` tokens in every theme, and so do the primary buttons in all but newsflash and neobrutalism, and `brand.color` fills those ([theming.md](theming.md#brandcolor--the-accent-ramps)). Some took `$primary`.
- By hand, for a color set as `$primary` in a `main.scss`, or in the `_config.scss` of a theme of your own: write it at `brand.color`, or at `targets.<name>.brand.color` for one target alone. Without either, those controls show the theme's stock accent.
  - A theme copied from `_template` can keep its `$primary` as its own accent: copy the `--omega-accent` block of `_template/css/base/_root.scss`, and the `buttons-primary` import of its `_theme.scss`.
- By hand, for a theme of your own with its own Bootstrap: forward `../bootstrap/config` in its `_config.scss`, where it forwarded `../bootstrap/scss/bootstrap.scss`, and add `@use '../bootstrap/rules';` to its `_theme.scss`, under `@use 'config' as *;`. Until then its checked boxes, active items and slider handles keep `$primary`.
- By hand, for a sheet that re-values `--omega-accent`: set `--omega-accent-rgb` beside it, in each mode, to the same color as plain channels (`37, 99, 235`).
- The class `omega-platform-rail` is gone. By hand, for a page of your own that uses it: write a `.btn-group` of `btn btn-outline-adaptive` buttons, which has [that look](theming.md#sliders-and-button-groups) in classy.

## 2026-12-23: omega writes no default of its own into a brand's config ([#1508](https://github.com/omegajs-dev/omega/issues/1508))

- Look for: by hand, every brand of a company, and every website or extension that names no look.
- `omega manage` and `omega onboard` write none of omega's defaults into `config/omega.json5`. What a brand does not say comes from its company, and what the company does not say comes from omega ([config.md](config.md#defaults)).
- The lines earlier runs wrote stay, and win over the company's.
- By hand, for a brand of a company: run `npx omega manage` and delete each line it names ([company.md](../manager/company.md#lines-that-hide-a-company-answer)). To follow the company in everything, also delete every line that only repeats omega's default.
- An extension whose config names no look is built with `system`, where it was `dark`. By hand, for one that should stay dark: write `targets.extension.theme.appearance: "dark"`.
- A website whose config names a theme and no look is built with `system`, where the look was empty. By hand, for another one: write `theme.appearance`.

## 2026-12-23: an account answer is saved for the whole company ([#1509](https://github.com/omegajs-dev/omega/issues/1509))

- Look for: by hand, every brand of a company, and every brand that names two providers in one list.
- A new answer or key that every brand of a company shares goes to `company/config/omega.json5` or `company/.env` ([which ones](../manager/company.md#where-an-answer-is-saved)). It went to the brand that was asked. A brand's own line still wins.
- By hand, to share an answer a brand already holds: move the line to the company's file, then delete it in every brand that should follow it.
- A brand that names two providers in one list, neither of them `false` or `null`, gets the last one, where it got the first. By hand: keep the one you want ([config.md](config.md#one-provider-per-role)).
- A brand that names another provider than its company gets its own, where it got the company's. By hand, for one that relied on the company's: delete the brand's line.
- A Google project outside the organization its config names is asked about on each `omega manage`. By hand, to keep it outside: write `cloud.organizationId: false` in the brand.

## 2026-12-23: a signing file named in `.env` is found at the target, the brand or the company ([#1510](https://github.com/omegajs-dev/omega/issues/1510))

- Look for: by hand, every brand with a desktop app, or with a key of its own that holds a path.
- `CSC_LINK`, `CSC_INSTALLER_LINK` and `APPLE_API_KEY` take a relative path, looked for in the target, then the brand, then its company ([signing.md](../desktop/signing.md#a-file-with-another-name)).
- By hand, for one of the three that starts with `../`: write the full path. It is refused now.
- One of the three that names no file stops the send to GitHub, where the path itself was sent. By hand: fix the line, or delete it to use the shared folder.
- By hand, for a key of your own whose value is a path: it goes to GitHub as it is written, where the file's content was sent. Put the base64 in the key itself.
- A brand with `CSC_INSTALLER_LINK` or `CSC_INSTALLER_KEY_PASSWORD` in the Custom section of its `.env` sees the line move up into the Apple section, its value kept. Nothing to do.

## 2026-12-23: the signing machine takes the certificate and the PIN from GitHub alone ([#1078](https://github.com/omegajs-dev/omega/issues/1078))

- Look for: by hand, every brand that signs a Windows app on a machine of its own.
- `WIN_EV_TOKEN_PATH` and `WIN_CSC_KEY_PASSWORD` in the machine's own `%LOCALAPPDATA%\omega-runner\.env` are no longer read, and no `omega runner` command asks for them ([runner.md](../desktop/runner.md#how-the-two-signing-keys-get-to-the-box)).
- By hand, in this order:
  1. Put both keys in a brand's own `.env`, or in the one of the company your brands name. A deploy refuses without them, naming each key it cannot find.
  2. Update omega on the signing machine. The old version refuses to start without the two lines.
  3. Delete both lines from the machine's `.env`.
  4. Make one signed build. With releases off it publishes nothing.
- By hand, for a signing run you start yourself (`npx omega sign-windows`): set both keys in the shell first.

## 2026-12-22: `false` turns a config section off everywhere ([#1486](https://github.com/omegajs-dev/omega/issues/1486))

- Look for: by hand, every brand that turned a section of its config off.
- `payment.winback: false`, `connections.<name>: false`, `client.consent: false`, `client.lazyLoading: false`, `edge.providers.cloudflare.webAnalytics: false`, and `seo: false` beside a `config/seo.json5` now do what `enabled: false` in the section does. They passed the config check, and the part stayed on or the page broke.
- `forms.providers.slapform.enabled: false` now stops the website's contact form too: a send shows the notice of a form that is not set up. It sent as long as `formId` was there.
- `connections.<name>: null`, or `connections: null`, refuses a new connection too. It hid the card alone.
- By hand, for a brand that holds one of these lines and wants the part on: delete the line. Google, Discord, Spotify, Twitch and Kick are off by default, so they need `connections.<name>.enabled: true`.
- `client.auth.enabled` does nothing, `true` or `false`. By hand: delete it. To switch the auth module off, write `client.auth: false` or `client.auth.config.policy: 'disabled'`.
- `reviews.enabled` and `targets.web.imagemin.enabled` take `true` or `false` alone. By hand: change any other value, which now fails the load.

## 2026-12-22: a post read or edit opens only the post at that address ([#1285](https://github.com/omegajs-dev/omega/issues/1285))

- Look for: by hand, every brand with code of its own that reads or edits posts.
- `GET /omega/content/post` and `PUT /omega/admin/post` take the last part of the address as the post's whole name, capitals included. Any other address answers 404, where part of a name found a post.
- By hand, for a caller of your own that sends part of a name: send the post's own address.
- The edit answers `url` as it was sent. It answered without `blog/` and the outer slashes. By hand, for a caller that reads it: take the last part of the address.
- `POST /omega/admin/post` drops a leading `blog/` only, so `seo-blog/tips` creates `seo-blog-tips`, where it created `seo-tips`. By hand: send the slug you want.

## 2026-12-22: with releases off, a desktop run publishes nothing ([#1487](https://github.com/omegajs-dev/omega/issues/1487))

- Look for: by hand, every brand with a desktop app whose releases are off.
- With `releases: false`, or `enabled: false` in it, a release run builds and signs the installers and sends them nowhere. It leaves the snap out of the Snap Store and skips a `publish` block of your own in `electronBuilder`, and `hooks/release/*` do not run.
- The GitHub run keeps the installers for 7 days. By hand: download them from the run's page ([releasing.md](../desktop/releasing.md#with-releases-off)).
- By hand, for a brand that wants the store or its own publish address: turn releases on.
- An app built this way has no update feed, so its update check ends in `error`. By hand: set `autoUpdate: false`.

## 2026-12-22: a local server ends on a port it lost, and hosting never takes 5001 ([#1488](https://github.com/omegajs-dev/omega/issues/1488))

- Look for: by hand, every brand that serves its hosting on port 5001.
- `omega serve` and a website's `omega dev` end with exit code 1 when another program takes their port while they start, where they went on with the wrong port. By hand: run the command again.
- `ports.hosting: 5001` in the config, and `omega serve --port=5001` without the local HTTPS server in front, are refused. Firebase never serves hosting on that port, and moved to the next one without a word. By hand: pick another port ([config.md](config.md#port-auto-allocation-n7)).

## 2026-12-22: one Google sign-in serves every brand of a company ([#1495](https://github.com/omegajs-dev/omega/issues/1495))

- Look for: by hand, every brand of a company, and every brand whose service account path starts with two dots.
- omega looks for its Google sign-in in the brand, then in `company/.omega/auth/google-tokens.json`, and saves a new one in the company. An old copy in a brand still wins, until it is removed.
- By hand, to keep a sign-in you have: move one from a brand, or from the company brand's own root, to `company/.omega/auth/google-tokens.json` in the company brand. Then delete `.omega/auth/google-tokens.json` in every brand that should use it.
- By hand, for a brand with a `GOOGLE_CLIENT_ID` of its own: keep its copy. A new brand like that needs an empty file at `.omega/auth/google-tokens.json` before its first sign-in, or it signs in over the company's.
- A sign-in file that is a symlink becomes a plain file at its next refresh. By hand: remove the link and let the brand use its company's sign-in.
- A relative `*_SERVICE_ACCOUNT` path is looked for in the brand, then in the company's folder. By hand, for one that starts with `../`: write the full path.

## 2026-12-22: Claude calls ask for Opus 5.6 by default ([#1467](https://github.com/omegajs-dev/omega/issues/1467), [#1448](https://github.com/omegajs-dev/omega/issues/1448))

- Look for: by hand, every brand whose backend asks Claude.
- A call on `anthropic` or `claude-code` that names no model asks for `claude-opus-5-6`, where `anthropic` asked for `claude-sonnet-4-6` and `claude-code` for `claude-opus-4-7`. So does a newsletter step on either with no model set ([ai-library.md](../backend/ai-library.md#claude-models)).
- On `anthropic` the default's price moved from $3 and $15 to $4 and $20 per million tokens, input and output. The model also thinks before it answers, and that thinking is billed as output.
- By hand, before the first deploy: check that your Anthropic organization keeps data for 30 days, which Opus 5.6 needs. Where it does not, name another model in each call and newsletter step, such as `claude-sonnet-4-6`.
- Opus 5.6 refuses a forced tool. By hand, in a call with `tools.choice: 'required'` or `{ name }` and no `model`: use `'auto'`, or name a model that takes one, such as `claude-sonnet-4-6`.
- Opus 5.6 takes no `temperature`, so omega leaves yours out. By hand, where the setting matters: name a model that takes one, such as `claude-sonnet-4-6`.
- A `timeout` passed to a Claude call now takes effect, where it was ignored and 10 minutes applied. By hand: raise or drop one set too short.

## 2026-12-22: a JSON reply that cannot be read is an error on every AI provider ([#1212](https://github.com/omegajs-dev/omega/issues/1212))

- Look for: by hand, every brand whose backend asks an AI for JSON.
- `response: 'json'` answers an object or a list, or throws naming the provider. On `claude-code` an unreadable reply came back as text.
- By hand, for a `claude-code` call that asks for JSON and reads `content` as text: handle the thrown error, or ask for `response: 'text'`.
- By hand, in a suite: a plain-text `[[reply:...]]` for a JSON request is now an error, so script JSON.

## 2026-12-22: a tool call whose arguments cannot be read is an error ([#1449](https://github.com/omegajs-dev/omega/issues/1449))

- Look for: by hand, every brand whose backend gives an AI tools.
- Arguments a model cut off midway reached the caller as `{}`. The request now fails, naming the provider and the tool. A call with no arguments still answers `{}`.
- By hand, for a brand that passes `tools` to `ctx.ai.request()`: handle the thrown error.

## 2026-12-22: `omega deploy --direct` needs a GitHub token on a website ([#1198](https://github.com/omegajs-dev/omega/issues/1198))

- Look for: by hand, every brand that deploys its website from a computer of its own.
- Without one it refuses before it builds, where it let git ask for a sign-in. The runner of a normal deploy always has one.
- By hand: set `GH_TOKEN` in the brand's `.env`, or sign in with `gh auth login`.

## 2026-12-22: omega keeps a repo's description as the config says it ([#1198](https://github.com/omegajs-dev/omega/issues/1198))

- Look for: by hand, every brand with a repo at GitHub.
- `omega manage` replaces the description of the brand's source and website repos when it differs, one typed on GitHub by hand included. A desktop deploy does the same for the releases repo. Each was set only when the repo was made.
- By hand: put the text you want for the source repo in `brand.description`. An empty one leaves GitHub's alone.

## 2026-12-22: an extension's static files take `{{ }}` tokens ([#1158](https://github.com/omegajs-dev/omega/issues/1158))

- Look for: `[ site.`; by hand, every brand with an extension.
- A static text file under an extension's `src/` takes `{{ brand.name }}`, as a view does: `.html` outside `src/views/`, `.md`, `.liquid`, `.json`, `.yml` and `.yaml`. A `[ site.brand.name ]` left behind ships as written, and nothing says so.
- By hand: write `[ site.<path> ]` as `{{ <path> }}` in those files. Find them with `grep -rnE "\[ *site\." src/`.
- Any `{{ <path> }}` in such a file that matches a config key is now filled, one meant for another template engine included. By hand: rename the variable where that engine should fill it.

## 2026-12-22: the extension's `logger-lite` exports `createLogger` ([#1205](https://github.com/omegajs-dev/omega/issues/1205))

- Look for: by hand, every brand whose extension makes or changes a logger itself.
- `@omega.js/extension/lib/logger-lite` exports `createLogger(name)` in place of a class. `omega.logger` in an extension has a `tag`, such as `[@omega.js/extension:popup]`, and no `name`.
- By hand: `const { createLogger } = require('@omega.js/extension/lib/logger-lite')`, drop `new`, and read `logger.tag`.
- A logger's methods can no longer be assigned. By hand, to capture its lines: swap the `console` method, or give the object a new `logger`.

## 2026-12-22: `allowSubdomainAuth: false` sends a visitor to `brand.url`'s host ([#1207](https://github.com/omegajs-dev/omega/issues/1207))

- Look for: by hand, every brand on a subdomain that turned the sign-in on subdomains off.
- A page on a subdomain of the brand's own host is sent to that host. Every other host stays where it is: `localhost`, a preview address, another site. It was the last two parts of the address, so `example.co.uk` was sent to `co.uk`.
- By hand, for a brand with that setting whose `brand.url` is itself a subdomain: it now signs in on that subdomain. To sign in on the parent site, set `brand.url` to it.

## 2026-12-22: every omega command that starts Chrome finds it one way ([#1214](https://github.com/omegajs-dev/omega/issues/1214))

- Look for: by hand, every computer that names its Chrome in CHROME_PATH, or that has none from puppeteer.
- `omega audit` no longer finds a system Chrome by itself. By hand, on a machine with no puppeteer Chrome: run `npx puppeteer browsers install chrome`, or set `CHROME_PATH`.
- `CHROME_PATH`, where it is set, now picks the Chrome of every test lane too, and a path that names no file fails. By hand: unset it, or point it at the Chrome the tests should use.
- The MCP router's `chrome-devtools-extension` upstream reads it as well. By hand, for that one: name a Chromium or a Chrome for Testing, since Google's own Chrome loads no extension there.

## 2026-12-22: a desktop test's main process reaches this machine alone ([#1360](https://github.com/omegajs-dev/omega/issues/1360))

- Look for: by hand, every brand with a desktop app and suites of its own.
- On a normal run a `main` or `boot` case that calls a real host from the main process, through Node's `fetch` or `https`, fails with the code `CONNECT_TRAP`. A local server and the emulators still answer.
- By hand: start a local server in the case, answer the call in the test, or run that case under `--extended`.

## 2026-12-22: `false` turns a desktop section off ([#1469](https://github.com/omegajs-dev/omega/issues/1469))

- Look for: by hand, every brand that turned a section of its desktop app off.
- `autoUpdate: false`, `remoteConfig: false`, `restartManager: false` and `startup: false` now do what `enabled: false` in the section does, where they passed the config check and changed nothing. `releases: false` is accepted too, and turns off publishing and the site's download links.
- By hand, for a brand that holds one of them and wants the feature on: delete the line.

## 2026-12-22: a backend's own unit suites and a comment in `firebase.json` ([#1211](https://github.com/omegajs-dev/omega/issues/1211))

- Look for: by hand, every brand with a comment in its firebase.json.
- Every backend verb reads past a comment in `firebase.json`. A target's own `test/unit/registration.test.js` and `test/unit/rules-posture.test.js` still fail on one: omega copies the two once and never rewrites them.
- By hand, for a brand with comments in it, in both files: add `const JSON5 = require('@omega.js/backend').require('json5');` at the top, and read `firebase.json` with `JSON5.parse` in place of `JSON.parse`.

## 2026-12-22: `omega update` holds a 0.x minor ([#977](https://github.com/omegajs-dev/omega/issues/977))

- Look for: by hand, every brand that lists a library below version 1.
- In 0.x the second number is the breaking one, so 0.16 to 0.18 is held as a major is. Omega's own packages are the exception. By hand: read the release notes, then run `npx omega update --major`.

## 2026-12-20: one Node version for a whole brand, set in config ([#1197](https://github.com/omegajs-dev/omega/issues/1197), [#1141](https://github.com/omegajs-dev/omega/issues/1141))

- Look for: `sync-nvmrc`; by hand, every brand.
- Every target installs, tests and deploys on one Node version, the config's `node.toolchain` (24). Only the functions uploaded to Google run on another, `targets.backend.node.runtime` (22, and [24 since 2026-12-25](#2026-12-25-every-backend-function-runs-on-cloud-functions-v2-1533)). Both are framework defaults, so a brand writes neither ([config.md](config.md#the-node-versions-node)).
- omega writes the first one into the project root's `.nvmrc` and `package.json` (`devEngines`), and npm refuses any other version. It writes no Node version inside a target, and runs every command on the Node it was started with.
- By hand, for a live brand:
  1. Use Node 24 on every machine and CI job.
  2. Delete every `targets/*/.nvmrc`. If the root `.nvmrc` is a link into a target, delete it first. A workflow of your own that reads a target's `.nvmrc` reads the root one.
  3. Delete `engines.node` from each target's `package.json`. A backend that set its own version moves it to `targets.backend.node.runtime` in the config.
  4. Delete the `postinstall` line naming `sync-nvmrc` from a desktop target's `package.json`.
  5. For a backend with `projectType: 'custom'`, set the Node version on its host, which may have read it from the target.
  6. Run `npx omega manage --service=workspace`, then commit the root `.nvmrc` and `package.json`. In a project that uses one framework alone, any omega verb writes them.

## 2026-12-20: `@omega.js/web` no longer lists `lodash` ([#1442](https://github.com/omegajs-dev/omega/issues/1442))

- Look for: by hand, every brand whose page code imports lodash.
- A web target's page code could import `lodash` without listing it, because the framework did. It no longer does, so an undeclared import may fail the build.
- By hand, for a brand whose page code imports `lodash`: run `npm install lodash` in its web target. Find the imports with `grep -rn "lodash" src/`.

## 2026-12-19: a brand's own Apple signing files win over its company's ([#1406](https://github.com/omegajs-dev/omega/issues/1406))

- Look for: by hand, every brand of a company that holds Apple signing files of its own.
- Each signing file is the brand's own under `.omega/certificates/apple/`, else its company's; the company's came first before. Nothing checks that a certificate and a key belong together, so a brand holding one half of a pair does not sign.
- The certificates walk reads only the API key file `APPLE_API_KEY_ID` names, where it took the first `AuthKey_*.p8` of any name.
- By hand, in a brand of a company that still holds old files under `.omega/certificates/apple/`: it now signs with them. Delete each one that should come from the company.

## 2026-12-19: a company can share a website theme and a default logo ([#1436](https://github.com/omegajs-dev/omega/issues/1436))

- Look for: by hand, every brand of a company that has no logo files of its own.
- A brand with no `assets/logo/brandmark.svg` of its own now ships its company's in every web, desktop and extension build, where the framework default or no image shipped. A `themes/<id>` folder at the brand root or in the company tree now stands in for the packaged theme of that id.
- By hand, for a brand that should keep its own mark: add its `assets/logo/brandmark.svg`.
- A brand with a `brand.font` and no `wordmark.svg` or `combomark.svg` of its own now takes its company's file of that name, where `omega manage` made one from the brand's own name.
- By hand, for a brand that should carry its own name: add its `assets/logo/wordmark.svg` and `assets/logo/combomark.svg`. Or delete the company's two, and the next manage run makes each brand its own.

## 2026-12-19: `--yes` approves a production delete, `--force` does not ([#1417](https://github.com/omegajs-dev/omega/issues/1417))

- Look for: by hand, every brand with a script that deletes accounts or documents, or that gives a flag a value.
- `npx omega firestore:delete` and `npx omega auth:delete` under `--production` ask before they delete. `--force` no longer answers: with no terminal the run is refused naming `--yes`, and nothing is deleted.
- By hand: in each script that passes `--force` to either one, pass `--yes`.
- A flag that takes no value now refuses any but `=true`, such as `--dry-run=false` or `--extended=1`. By hand: type the flag alone, or `--no-<flag>` to turn it off.

## 2026-12-19: the image tag takes `max_width` only ([#1424](https://github.com/omegajs-dev/omega/issues/1424))

- Look for: `max-width=`, `max-width =`; by hand, every brand that limits the width of a video.
- `{% omega_image %}` reads its width limit as `max_width`. A tag still saying `max-width=` renders with no limit, so a wide screen loads the larger file, and nothing says so. On `{% omega_video %}` neither does anything.
- `npx omega migrate` renames an old `uj_image` or `uj_video` tag and leaves its options as written.
- By hand: rename `max-width=` to `max_width=` in every `omega_image` tag, and delete it from every `omega_video` tag. Find them with `grep -rnE "max-width *=" src/`.

## 2026-12-19: a brand's route tool takes its inputs from its route's schema ([#1419](https://github.com/omegajs-dev/omega/issues/1419))

- Look for: by hand, every brand whose backend has tools of its own in mcp.js.
- A tool in the backend's `src/mcp.js` that has a `path` and types `inputSchema` stops the whole assistant endpoint: HTTP answers a 500 and `npx omega mcp` exits, each naming the tool. So does a tool with both a `path` and a `handler`, and one whose route has no schema file.
- By hand, in `src/mcp.js`: delete `inputSchema` from each tool with a `path`. A tool with only a `handler` keeps its own.
- By hand, in `src/schemas/<route>/<method>.js`: give each field its `description`, which the tool now offers. Write the file where the route has none, such as one that runs with `{ validate: false }`.
- By hand: give a tool with both a `path` and a `handler` one of them.
- By hand: a tool whose route is served at another address than its schema's name says `schema: '<name>'`.

## 2026-12-19: a list laid over a list replaces it on the backend ([#1411](https://github.com/omegajs-dev/omega/issues/1411))

- Look for: by hand, every brand whose code sends a route or an email a part of a list.
- Where the backend lays one object over another, the stronger list wins whole; the two were joined by position, so a shorter list kept the tail of the longer one. This covers a request's query over its body, `POST /user/settings/validate`'s new settings over the stored ones, the validated input of a route with `includeUnknown`, and an email's `data` over omega's defaults.
- An email whose `data.email.categories` named fewer entries than omega's own kept omega's last ones in the template's data. The categories SendGrid records are the send's own `categories` and did not change.
- An email's `data.brand` still fills the template's text, logo and links, but no longer changes the email's colors (`data.brand.theme`) or its link tagging (`data.brand.url`, `data.brand.id`): omega's email theme and the configured brand decide both.
- A request whose whole body is a list or plain text puts none of it in `data`, which holds the query alone; its entries were keyed by position.
- By hand: where a route or an email sent only the entries to change, send the whole list. A route that takes a list as its whole body reads `ctx.req.body`.

## 2026-12-19: an admin email copies the brand unless it says no ([#1415](https://github.com/omegajs-dev/omega/issues/1415))

- Look for: by hand, every brand with code of its own that sends mail over the admin route.
- `POST /admin/email`, and the `send_email` assistant tool, with no `copy` now CC `brand.contact.email` and BCC `brand.contact.carbonCopy`, where they copied nobody.
- By hand: send `copy: false` where no copy is wanted.

## 2026-12-19: `POST /general/uuid` takes its text as `name` only ([#1422](https://github.com/omegajs-dev/omega/issues/1422))

- Look for: `general/uuid`; by hand, every brand with code that asks the backend for a version 5 UUID.
- A version 5 request that sends only `input` is refused with the 400 `You must provide a name to hash for UUID v5.`
- By hand: rename `input` to `name` in the caller.

## 2026-12-19: a push notification's link is `clickAction` only ([#1423](https://github.com/omegajs-dev/omega/issues/1423))

- Look for: `click_action`; by hand, every brand with code of its own that announces a post.
- A caller of `POST /admin/notification` that sends `notification.click_action` now opens the brand's own address, and nothing says so. By hand: rename it to `clickAction`.
- `POST /handler/post` now really pushes to every subscriber, where its push was refused every time. By hand: send `sendNotification: false` where no push is wanted.

## 2026-12-19: `GET /admin/stats` takes `update` as true or false only ([#1389](https://github.com/omegajs-dev/omega/issues/1389))

- Look for: by hand, every brand with code of its own that reads omega's statistics or its list of accounts.
- The per-stat form (`update[users]=true`, or an object) is refused with a 400 naming `update`.
- By hand: send `update=true`. It recalculates every stat.
- The list of accounts with `limit=0` now answers 1 user, where it answered 20. By hand: leave `limit` out to get 20.

## 2026-12-19: omega stops reading the old shapes left outside migrate ([#1395](https://github.com/omegajs-dev/omega/issues/1395))

- Look for: `isWritingProtectedUserField`, `protectedFields()`, `canWriteUser()`, `belongsTo(`, `authUid()`, `authEmail()`, `existingData()`, `incomingData()`, `---backend-manager---`, `---omega---`, `core/engagement/feedback`, `page.resolved.`; by hand, every brand older than this note with a backend, an app or a signing machine.
- Running code outside `npx omega migrate` and the frozen `migrate:rules` / `migrate:markers` reads only the shapes today's omega writes ([the rule](rulings.md)). A brand still holding one of the shapes below fixes it by hand.
- **`firebase.json` naming a rules file other than `dist/firestore.rules`**: `omega test` and `omega dev` stop at the "firestore rules in JSON" check with exit 1, and nothing is written; a deploy still ships what `firebase.json` names.
  - By hand: decide the posture first ([migration.md](../manager/migration.md), phase 5 rule 1), then run `npx omega migrate:rules --target=<backend>` (the frozen aid) or set the key to `dist/firestore.rules`.
- **A `firestore.rules` holding the `// ========== OMEGA Rules (vX) ==========` block, a `protectedFields()` or `canWriteUser()` hook, or a call to a renamed helper, under a `firebase.json` that names `dist/firestore.rules`**: no check converts it.
  - The compiled ruleset carries it, and the emulator and `firebase deploy` refuse it (a function defined twice, or a helper neither half defines). A customized hook compiles but nothing calls it, so what it protected is no longer protected.
  - By hand: delete the marker block and keep your rules below it; delete each hook, and move what a customized one enforced into your own `match /users/{uid} { allow create, update: if ...; }` block.
  - Rename the helper calls: `belongsTo` to `isUser`, `emailVerified` to `isEmailVerified`, `isWritingProtectedUserField` to `isWritingFrameworkField`, `authUid` to `getAuthUid`, `authEmail` to `getAuthEmail`, `existingData` to `getExistingData`, `incomingData` to `getIncomingData`.
- **Pre-family markers** (`{{ backend-manager }}`, `///---backend-manager---///`, `///---omega---///`) in `firestore.rules` or `database.rules.json`: the checks no longer defer. A `database.rules.json` without the family block stops the run naming the missing block.
  - By hand: `npx omega migrate:markers --target=<backend>` (the frozen aid), then `migrate:rules`, as the [playbook](../manager/migration.md) says. The next verb then brings the rules in a re-cut `database.rules.json` block to today's.
- **A backend's `functions/` folder** (an old `functions/.gitignore`, `functions/omega-reload-trigger.js`): it stays. By hand: once your code lives in `src/`, delete `functions/`.
- **A `firebase.json` whose `hosting.public` or `functions` `source` is not `dist/public` and `dist`**: the hosting check, now named `firebase.json serves and deploys from dist/`, owns both keys; the scaffold no longer converts `functions` and `public` on its own.
  - One hosting object and one lone `functions` entry are rewritten on the next `omega test` or `omega dev`. Nothing to do by hand.
  - A list of hosting sites with none on `dist/public`, or several `functions` codebases with none on `dist`, stops both verbs with exit 1, and nothing is written. By hand: set `public` to `dist/public` on the backend's own site, and `source` to `dist` on the backend's own entry; any other site or codebase keeps its own folder.
  - A list of hosting sites where none carries the `omega_api` rewrite first and once stops both verbs the same way, naming the rewrite to write. By hand: put it first in `rewrites` on the backend's own site.
- **An email sent or queued with `template: 'default'` or `'core/engagement/feedback'`**: the send fails with a 400 naming the four templates; a queued one is dropped with that error in the log.
  - By hand: use `card` and `feedback`. Find them with `grep -rnE "template: *['\"](default|core/engagement/feedback)" src/`, and before the first deploy look in `emails-queue` for documents whose `settings.template` holds an old name.
- **An unknown newsletter template name** at `marketing.newsletter.content.template`: the render throws naming `clean`, `editorial` and `field-report`, where it rendered `clean`. By hand: name one of the three.
- **An email sent or queued with `data.body`**: it sends with an empty message, and nothing says so.
  - By hand: rename `data.body` to `data.content` (`{ title, message, button }`) in your code, and fix or delete queued `emails-queue` documents carrying `settings.data.body`.
- **A payment provider's webhook URL carrying the old admin key's value** (`BACKEND_MANAGER_KEY`, accepted by the pre-OMEGA backend before its webhook key): every webhook answers 401.
  - By hand: `npx omega manage` registers today's URL with `OMEGA_WEBHOOK_KEY` for Stripe, PayPal and Chargebee and deletes the old one at the same host; re-register any other provider's URL (Chargeblast, Coinbase) with `key=<OMEGA_WEBHOOK_KEY>` in its dashboard.
- **`config/link-exceptions.json`**: it is no longer named; the link check and the audit checks read no exceptions, so each finding the file excused fails `omega test`. By hand: rename it `config/link-exceptions.json5`.
- **`page.resolved.<key>` in a frontmatter value**: it renders empty, and nothing says so. By hand: write `resolved.<key>`; find them with `grep -rn "page.resolved" src/`.
- **`client.sentry` in config**: nothing reads any key of it, so a brand with no DSN at `monitoring.providers.sentry` reports nothing, and a rate or switch left there does nothing, both silently.
  - By hand: move the DSN and each setting of `client.sentry.config` to `monitoring.providers.sentry`, then delete `client.sentry`.
- **`client.firebase.app.config`**: the client finds no Firebase config, so sign-in does not start and the API address cannot derive from the project id. By hand: move it to `cloud.config`.
- **`client.firebase.messaging.config.vapidKey`**: the client asks for push tokens with no VAPID key of yours, and nothing says so. By hand: move it to `cloud.messaging.vapidKey`.
- **`startup.openAtLogin: true`**, or a boolean handed to `omega.startup.setOpenAtLogin()`: the app throws at startup, or at the call, naming the object form. By hand: `startup: { openAtLogin: { enabled: true } }` and `setOpenAtLogin({ enabled: true })`.
- **An older runner install on the Windows signing box** (`%LOCALAPPDATA%\em-runner`, an `em-runner`-registered `C:\actions-runners`, `em-runner-*.cmd` Startup shortcuts, the `omega-runner-watcher` service, `omega-runner-*` scheduled tasks, `actions.runner.*` services under a runner home): `omega runner` no longer names or removes it, and a live `em-runner` listener keeps picking up signing jobs.
  - By hand, on the box: delete the `em-runner-*.cmd` shortcuts; in each old runner folder run `config.cmd remove --token <a removal token>` (or delete the runner under the org's Settings, Actions, Runners), end its `Runner.Listener.exe` and delete the folder.
  - Then `sc delete omega-runner-watcher`; `schtasks /Delete /TN <name> /F` for each `omega-runner-*` task; `sc delete <name>` for each `actions.runner.*` service whose program sits in a runner home; then `npx omega runner install`.

## 2026-12-19: a target's local build holds only that target's keys ([#1402](https://github.com/omegajs-dev/omega/issues/1402))

- Look for: by hand, every brand with a script that reads a key of another target, or with an env file for one environment.
- A web, desktop or extension process loads the brand and company `.env` filtered to its own target's keys, the same set its CI build gets ([config.md](config.md#the-env-cascade-secrets--d15)). A key the env schema declares for another target stays home; a key the schema does not know still reaches every target, and the target's own `.env` is never filtered.
- A renamed key is judged at its own level: a brand `GOOGLE_ANALYTICS_SECRET_<TARGET>` now beats a company `GOOGLE_ANALYTICS_SECRET`, and a plain `GOOGLE_ANALYTICS_SECRET` in the brand `.env` reaches no target.
- It hits a build hook or script of your own that reads another target's declared key (a web hook reading `CHROME_CLIENT_ID`, say) from `process.env`, or a brand that keeps its GA4 secret under the plain name at the brand root.
- By hand: put such a key in the reading target's own `.env`. Move a brand-root `GOOGLE_ANALYTICS_SECRET` to `GOOGLE_ANALYTICS_SECRET_<TARGET>`, one line per target that reads it.
- The verb picks the `.env.<environment>` overlay, never the terminal ([config.md](config.md#the-environment-srcenvironmentjs-817)): `omega build` typed in VS Code or Apple Terminal reads `.env.production`, and `omega test` reads `.env.testing`, where both read `.env.development`. An exported `OMEGA_ENVIRONMENT` still wins.
- The same word picks the config overlay on desktop and extension: `omega deploy`, `release`, `validate-certs` and `sign-windows` typed on a laptop compose `config/omega.production.json5`, where they composed `config/omega.development.json5`.
- By hand: move a key a build, a deploy or a test needs out of the development overlay into its base file, or into that verb's own overlay.

## 2026-12-19: a backend route refuses a sent field of the wrong type ([#1391](https://github.com/omegajs-dev/omega/issues/1391))

- Look for: by hand, every brand with code of its own that calls a route of the backend.
- Every backend route judges a sent field by its schema's declared type before the route runs: a value of another type is answered `400 Invalid settings {<field>}: must be a <type>`, where it was coerced or dropped and answered 200.
- The legal string forms a query string or a form carries still resolve (`'42'` on a number, `'true'` or `'1'` on a boolean, `'a,b'` on a list); the table is in [schemas.md](../backend/schemas.md#how-a-value-resolves).
  - A number takes plain decimal text only (`'42'`, `'-1'`, `'2.5'`, `'.5'`): `'1e3'`, `'+5'`, `'5.'` and `'0x10'` are refused ([#1429](https://github.com/omegajs-dev/omega/issues/1429)). By hand: send the digits, or a JSON number.
- It hits an API caller, a brand page or a brand script that sends, say, `null` to a text field, `'yes'` to a boolean or `''` to a number, to a framework route or to a brand route with a schema.
- By hand: read the field the 400 names and send that field's declared type, or leave the field out to take its default. Defaults are untouched: a schema's own `default` still coerces and is never judged.

## 2026-12-19: `@omega.js/backend/lib/email-constants` exports no `errorWithCode` ([#1392](https://github.com/omegajs-dev/omega/issues/1392))

- Look for: by hand, every brand that takes errorWithCode from the backend's email constants.
- `errorWithCode(message, code)` has one home, `@omega.js/client/modules/error-with-code.js` ([#1420](https://github.com/omegajs-dev/omega/issues/1420)), and the public `./lib/email-constants` door no longer carries it.
- It hits a brand file that imports `errorWithCode` from `@omega.js/backend/lib/email-constants`: the import answers `undefined`.
- By hand: import it from the client instead, `import { errorWithCode } from '@omega.js/client/modules/error-with-code.js'`.

## 2026-12-19: `buildSite` takes no `siteAssetsDir` ([#1404](https://github.com/omegajs-dev/omega/issues/1404))

- Look for: `siteAssetsDir`.
- `buildSite` (exported by `@omega.js/web`) reads the brand asset level as `<consumerDir>/assets` for every caller, from the web's one lane table ([web/index.md](../web/index.md) § Key contracts).
- It hits a script of your own that calls `buildSite` with `siteAssetsDir`: the option is no longer read.
- By hand: delete the `siteAssetsDir` option. If it named a folder other than `<consumerDir>/assets`, move that folder's `js/`, `css/` and `fonts/` there.

## 2026-12-19: every layered object merges by the one rule ([#1405](https://github.com/omegajs-dev/omega/issues/1405))

- Look for: by hand, every brand with an extension, a Mac app, or a config file of its own in a target.
- The extension manifest, the desktop mac entitlements, the MCP router registry and the scaffold seed of a target's `config/omega.json5` merge by the config chain's one rule ([config.md](config.md#merge-rules)).
- A target's `config/omega.json5` value that is the string `'default'` is now a value like any other, never "not set": by hand, delete each such key, and the framework's seed fills it on the next verb.
- A `null` in an extension's `src/manifest.json` now removes that framework default (it used to be filled back in): by hand, delete each `null` you meant as "use the default".
- `platforms.mac.entitlements` written as a string fails the config load: by hand, write it as a map of entitlement key to value.

## 2026-12-19: a PSD template resolves from the company, never copied into the brand ([#1401](https://github.com/omegajs-dev/omega/issues/1401))

- Look for: by hand, every brand of a company that holds PSD templates of its own.
- The assets `templates` operation reads `assets/templates/<name>.psd` from the strongest level holding it, the brand's own, else its company tree's, and copies nothing into the brand ([the rule](rulings.md)).
- It hits a brand of a company whose earlier assets run seeded a company PSD into the brand's `assets/templates/`: that copy now shadows the company's, so a later company edit never reaches the brand.
- By hand: for each PSD in the brand's `assets/templates/` that the company tree also holds and that was never edited in the brand, delete the brand's copy. Keep one you opened and saved in Photoshop (its replaced text lives only there).

## 2026-12-17: old shapes move by hand, and what the bulk aid gets wrong ([#1388](https://github.com/omegajs-dev/omega/issues/1388))

- Look for: `Manager.Middleware(`, `Manager.libraries`, `setupFunctionsIdentity`, `parseMultipartFormData`, `test/_unit`, `resolved.cta.description`, `hooks/build:p`; by hand, every brand that came from an old framework.
- Each shape below is one the verb's target legs get wrong or skip ([the rule](rulings.md)), with the step to take by hand.
- **CommonJS consumer files** ([#1219](https://github.com/omegajs-dev/omega/issues/1219)): the [2026-11-12 section](#2026-11-12-handlers-hooks-and-integrations-are-es-modules-962) is the step.
  - Rewrite each route, hook and integration in today's shape rather than line by line: every import at the top; a load that must stay lazy is `await import()` inside an async function.
  - A sync helper or class constructor that loaded lazily is reshaped so its import sits at the top.
  - Find them: `grep -rln "module.exports" src/ hooks/ test/_init.js`.
- **The backend entry on `Manager.init`** ([#1219](https://github.com/omegajs-dev/omega/issues/1219)): the [2026-09-25 section](#2026-09-25-one-runtime-shape-on-every-package-945) is the step, plus what it leaves out:
  - `exports.<name> =` becomes `omega.functions.<name> =`, and each `functions` read from `Manager.libraries` becomes `omega.firebase.functions`.
  - `Manager.Middleware(req, res).run('<route>', options)` becomes `omega.routes.run('<route>', { req, res }, options)`.
  - Its options `setupSettings`, `includeNonSchemaSettings` and `parseMultipartFormData` are `validate`, `includeUnknown` and `parseMultipart`; the init option `setupFunctionsIdentity` is `identity`.
- **The backend's `test/_unit/`** ([#1219](https://github.com/omegajs-dev/omega/issues/1219)): no run reads it, so its suites never run. By hand: move it to `test/unit/` ([2026-09-27](#2026-09-27-one-dev-verb-on-every-framework-one-test-entry-on-the-backend-983)), then convert its suites as below.
- **Old test suites** ([#1219](https://github.com/omegajs-dev/omega/issues/1219), [#1256](https://github.com/omegajs-dev/omega/issues/1256)):
  - A `defineCases` suite converts with `node scripts/convert-suites.js <folder>` from an omega checkout ([2026-12-11](#2026-12-11-every-suite-takes-describe-and-test-definecases-and-expect-are-gone-1159)).
  - An `inspect:` boot case and an older harness file whose export is the test definition (`{ layer, run }`, `{ type: 'suite', tests }`, `{ layer, inspect }`) are rewritten by hand to `describe` and `test`.
  - Look in every target's `test/` and the brand's `test/e2e/`: the web leg's report names only web's, and none whose export gives `run` by its name alone, `{ layer, run }`.
- **Report lines the web leg gets wrong** ([#1220](https://github.com/omegajs-dev/omega/issues/1220)):
  - A report-mode run lints templates as they were before its own rewrite, so a tag or filter its rules rename (`{% omega_icon %}`, a `uj_*` tag, `| jsonify`) is also listed as unknown. Read the lint lines of the `--execute` run instead.
- **Bare icon names in data** ([#1224](https://github.com/omegajs-dev/omega/issues/1224)): the [2026-09-14 rows](#2026-09-14-one-shape-for-a-links-icon-key-903) reach further than they say.
  - Every `icon` value is the full class (`fa-solid fa-bolt`) in page and layout frontmatter, `<page>.11tydata.json` sidecars, collection frontmatter (`src/_<collection>/*.md`) and section descriptors.
  - No template adds a prefix: a template reading `fa-solid fa-{{ item.icon }}` becomes `{{ item.icon }}` in the same pass, so data and template say it one way.
  - Find them: `grep -rnE "icon: *['\"]?[a-z0-9-]+['\"]?$" src/` and `grep -rn "fa-{{" src/`.
- **The icon tag** ([#1227](https://github.com/omegajs-dev/omega/issues/1227)):
  - The leg writes `fa-solid` first and the tag's class argument after the name, so `{% omega_icon 'spotify', 'fa-brands' %}` becomes `fa-solid fa-spotify fa-brands`. By hand: keep one style class, the one the tag named, first (`fa-brands fa-spotify`).
  - A tag inside a quoted frontmatter value (`headline: "People {% uj_icon \"heart\", \"text-danger\" %} "`) breaks the YAML when the leg rewrites it.
  - Write those by hand before `--execute`, escaped in the value's own quotes (`headline: "People <i class=\"fa-solid fa-heart text-danger\"></i> "`).
- **Page blocks named like config sections** ([#1230](https://github.com/omegajs-dev/omega/issues/1230)): the leg moves a `features:` band and an old `search: { include, category }` block in the head of a page or a layout under `config:`.
  - By hand, before `--execute`: rename a `features:` band and its `resolved.features` reads to `highlights`, and a `search:` catalog block to `catalog`.
  - By hand, for data in a `<page>.11tydata.*` file or in a document's head: nothing, [it stays](../web/index.md#what-omega-migrate-leaves-alone).
- **Section arg renames** ([#1231](https://github.com/omegajs-dev/omega/issues/1231)):
  - The leg renames `hero.tagline` to `hero.badge.text`, `cta.description` to `cta.subheadline` and `cta.button` to `cta.primary_button`, and writes `enabled: true` into `hero.secondary_button`, in every template with a top-level `hero:` or `cta:` block, even a brand layout that renders those keys itself.
  - **`hero.tagline` is still the right key on three layouts of omega's**: the list of alternatives, and the home page of the themes `neobrutalism` and `newsflash`. By hand: on a page of yours that stands on one, turn `badge.text` back into `tagline`.
  - By hand: for a layout whose chain calls no `{% section "marketing/hero" %}` or `"marketing/cta"` with that block, rename its own reads to the new keys (`resolved.hero.tagline` to `resolved.hero.badge.text`), and drop an `enabled: true` no section reads.
- **Flat extension hooks** ([#1385](https://github.com/omegajs-dev/omega/issues/1385)): the leg moves them only on an installed `@omega.js/extension` of 2.0.0 or lower, never on a linked one, and says nothing is due otherwise.
  - By hand: move `hooks/build:pre.js` to `hooks/build/pre.js`, `hooks/build:post.js` to `hooks/build/post.js` and `hooks/middleware:request.js` to `hooks/middleware/request.js`.

## 2026-12-17: omega stops cleaning up text an older omega wrote ([#1366](https://github.com/omegajs-dev/omega/issues/1366))

- Look for: `omega setup`, `@node_modules/@omega.js/AGENTS.md`, `: brand notes`, `RUNTIME_CONFIG`; by hand, every brand older than this note.
- Running code reads only the text and files today's omega writes. A form an older omega wrote is no longer cleaned up: it stays as yours until you fix it by hand.
- **`.gitignore`**: old boilerplate (`# Add your custom ignore patterns below this line`, `# ...`, `# Add your own ignores below. ...`) in a marked Custom section stays; in an unmarked file it lands under Custom on the next walk. By hand: delete those lines.
- **`.env`, brand and company**: an unmarked file's old generated headers (`# <name>: brand secrets ...`, `# <name>: COMPANY secrets ...`) and old group notes land under Custom on its next converge. By hand: delete them.
- **A target's `test/README.md`**: an unmarked old framework text lands under Custom on the next verb. By hand: delete the old framework text there, and keep your own notes.
- **`AGENTS.md` at a project root**: the old `# <name>: brand notes` or `project notes` heading, the old notes boilerplate, an `@node_modules/@omega.js/AGENTS.md` import and the whole of an old per-framework template land under Custom. By hand: delete them.
  - In a brand target such a copy is kept with the move-it warning on every verb. By hand: move your notes to the brand root's Custom section and delete the file.
- **The `node_modules/@omega.js/AGENTS.md` link** stays. By hand: delete it.
- **A composed workflow whose line 1 is an old mark** (`` `omega setup` for <path> ``, or the dash-separated `do not edit`), for a target the brand no longer has, stays and keeps running on GitHub.
  - By hand: delete `.github/workflows/<target>-*.yml` at the brand root and on the brand repo's default branch. A live target's file is rewritten to today's mark by its next verb, as before.
- **A file carrying the section markers where today's template has none** (an old generated `CLAUDE.md`) stays as it is. By hand: delete it; a standalone project's next verb writes today's copy.
- **Root scripts `start: "omega"` and `manage: "omega"`** stay, and a bare `omega` prints help. By hand: `start: "omega dev"`, `manage: "omega manage"`.
- **An `npx omega setup` leg in a target script key of your own** stays and fails with `Unknown command "setup"`. By hand: delete the leg. A framework key is rewritten to its value on every verb, as before.
- **A backend's `test/accounts.json` and `test/backend-manager-tests.js`** stay. By hand: delete both.
- **A desktop target's `config/certs/.gitignore`** (`*` and `!.gitignore`, an old scaffold's) stays, and as a nested ignore file it keeps hiding the folder's tracked `README.md`. By hand: delete it; the target's own `.gitignore` covers the folder.
- **A backend target's `RUNTIME_CONFIG=` line** is unread and fails nothing. By hand: split it into its keys ([backend migration, Part 1](../backend/migration.md#part-1-environment-variable-migration)) and delete the line.

## 2026-12-17: omega stops converting old brand folders and files ([#1383](https://github.com/omegajs-dev/omega/issues/1383))

- Look for: `--migration=targets-rename`, `--migration=state-retirement`; by hand, every brand with an apps folder, or with a state file older than this note.
- No running code converts or recognizes an old brand folder or file. `--migration=targets-rename` and `--migration=state-retirement` are gone: either name lists the available migrations and skips, as any unknown name does.
- **`apps/` in place of `targets/`**: `omega manage` stops at the workspace check, naming `root package.json workspaces must include "targets/*"` and `declared target "<name>" has no dir, create targets/<name>/`; other verbs find no targets.
  - By hand: `git mv apps targets`, change the root `package.json` `workspaces` entry `apps/*` to `targets/*`, run `npm install`, then fix every `apps/` path in your own scripts, workflows and docs.
  - A brand holding both folders merges them into `targets/` by hand first.
- **`.omega/state.json` with its retired sections** (`advertising`, `analytics`, `campaigns`, `captcha`, `certificates`, `chat`, `cloud`, `edge`, `email`, `forms`, `monitoring`, `newsletter`, `payment`, `repo`, `search`): nothing reads them, and nothing tells you.
  - The services re-derive most facts; an interactive manage asks again for the VAPID pair and for each confirmation.
  - By hand: copy each fact the [Two homes, not three](#two-homes-not-three--the-omegastatejson-cache-retired-434) table names to its home, then delete those sections, keeping `deploy` and every other record section.
- **`.omega/deploys.json`**: its records are unread, so each target reads "not deployed yet" until its next deploy. By hand: copy each record under the `deploy` section of `.omega/state.json` (a record already there wins), then delete the file.
- **`.omega/secrets/oauth.json`**: nothing reads it. By hand: delete it.

## 2026-12-17: the assets service names macOS `mac` ([#1384](https://github.com/omegajs-dev/omega/issues/1384))

- Look for: by hand, every brand and every company with a PSD template for a Mac app.
- The three macOS PSD templates are `app-mac-icon`, `app-mac-tray` and `app-mac-dmg`, and their exports and the `.icns` land in `.omega/assets/app/mac/`, where they were `app-macos-*` and `app/macos/`. `mac` is the one name for macOS, as in config.
- It hits a brand, or its company tree, holding `assets/templates/app-macos-icon.psd`, `app-macos-tray.psd` or `app-macos-dmg.psd`: the assets service no longer reads them, so the macOS icon is built from the brandmark and the tray and DMG images are not exported.
- By hand: rename each to `app-mac-<slot>.psd` (`app-mac-icon.psd`, `app-mac-tray.psd`, `app-mac-dmg.psd`) in the brand's and the company's `assets/templates/`.
- `.omega/assets/app/macos/` is unused cache from then on, and nothing deletes it for you: delete it by hand if you like.

## 2026-12-17: `admin-helpers.js` exports no `capitalize` ([#1373](https://github.com/omegajs-dev/omega/issues/1373))

- Look for: `{ capitalize }`; by hand, every brand with an admin page of its own.
- The casing rules live in one module, `@omega.js/client/modules/text-case.js`, and `@omega.js/web`'s `core/js/libs/admin-helpers.js` exports no `capitalize`.
- `upperFirst` is its rule, with one difference: it refuses anything but a string with a `TypeError`, where `capitalize` answered `''` for an absent value.
- It hits a brand page that imports `capitalize` from `__main_assets__/js/libs/admin-helpers.js`: its build fails on the missing export.
- By hand: import `upperFirst` from `@omega.js/client/modules/text-case.js` in its place, and pass it a string (`upperFirst(plan || 'basic')`).

## 2026-12-15: a product's prices name only the keys its type sells ([#1342](https://github.com/omegajs-dev/omega/issues/1342))

- Look for: by hand, every brand that sells something.
- A subscription's `unitAmount`, which [was called `prices`](#2026-12-29-amounts-are-whole-numbers-and-a-brand-sells-in-its-own-currency-1715-1712), names only its cadences (`daily`, `weekly`, `monthly`, `annually`), and a one-time product's names `once`, always.
- Any other key, a one-time product with no `unitAmount.once`, or a subscription `unitAmount` naming no cadence fails the config load, naming the product. Before, such a product loaded and showed as free.
- Every product names its `type`, `subscription` or `one-time`, the free tier included. A product with none, or another value, fails the load naming it. Before, a product with no type read as a subscription in some places and as one-time in others.
- It hits a brand whose `payment.products` carries a misspelled price key, a one-time product with no `once`, or a product with no `type`.
- By hand: spell each price under the key its type sells, `unitAmount: { once: 999 }` on a one-time product. A subscription meant to be free drops `unitAmount` entirely. Write `type: 'subscription'` or `type: 'one-time'` on each product that names none.

## 2026-12-15: a target's old omega workflow copy is deleted by hand ([#1354](https://github.com/omegajs-dev/omega/issues/1354))

- Look for: by hand, every brand with a target that once was a project of its own.
- A workflow omega writes into a standalone project opens with `# GENERATED by the omega standalone scaffold. Do not edit.`, and once that project sits in a brand, its next verb deletes the copy ([#1323](https://github.com/omegajs-dev/omega/issues/1323)).
- A copy omega 0.57.0 or older wrote has no such line, so every verb keeps it and warns that it carries no omega mark.
- It hits a brand target that was once a standalone project and still holds `targets/<name>/.github/workflows/<file>.yml`.
- By hand: delete each such copy omega wrote; omega rewrote it on every verb, so it holds nothing of yours. A copy you wrote yourself: move what it does into a workflow file of your own under the brand root's `.github/workflows/` first (never into `<target>-<file>.yml`, which every verb rewrites), then delete it.

## 2026-12-15: `omega test` reads only saved translations, and takes no `--cached-only` ([#1321](https://github.com/omegajs-dev/omega/issues/1321))

- Look for: by hand, every brand with a script that hands the flag --cached-only to its tests.
- The build `omega test` runs on a web target never calls a translation provider. A page with no saved translation ships untranslated in that build, with the usual warning.
- `omega test --cached-only` is refused by name. It hits a brand whose scripts or CI line pass it to `omega test`.
- By hand: drop `--cached-only` from every `omega test` line. `omega build --cached-only` is unchanged.

## 2026-12-15: every verb rewrites a web target's `src/pages/example.md.txt` ([#1333](https://github.com/omegajs-dev/omega/issues/1333))

- Look for: by hand, every brand that wrote into its website's example.md.txt.
- The walkthrough page is the framework's file: every verb rewrites it to the installed `@omega.js/web`'s copy, where the scaffold used to write it once.
- It hits a web target whose `example.md.txt` was edited by hand: the edit is overwritten at the next verb.
- By hand: move anything you wrote there into a page of its own, `src/pages/<name>.md`, before you update.

## 2026-12-15: `omega manage` makes the brand's Cloudflare zone match config, and its token reads workers ([#1121](https://github.com/omegajs-dev/omega/issues/1121))

- Look for: by hand, every brand with a domain at Cloudflare.
- Inside the brand's own zone, config is the whole list: worker routes; cache, redirect, configuration, security and response header rules; and email forwarding rules that config does not name are removed, hand-made ones included. A catch-all config does not ask for is turned off ([edge.md](../manager/edge.md#what-the-edge-steps-delete)).
- An empty or unset list removes everything of its kind, and `domain.email.forwarding: false` removes every forwarding rule.
- Account-wide workers are still removed only when they carry this brand's `omega:<brand.id>` tag alone.
- The `workers` step reads the account's workers and the zone's routes on every apex brand's walk, so `CLOUDFLARE_TOKEN` needs the permissions for both. A token without either fails the step, naming the missing one.
- It hits every apex brand: the first walk after this change removes whatever the zone holds and config does not name.
- By hand, per brand, before the next `npx omega manage`:
  - give `CLOUDFLARE_TOKEN` [its whole list of permissions](#2026-12-26-omega-says-which-permission-a-key-lacks-1523) in the Cloudflare dashboard;
  - move any hand-made rule, worker route or forwarding rule the zone should keep into `config/omega.json5`; `npx omega manage --dry-run` prints a `− Removing:` line naming what would go.

## 2026-12-14: the omega plugin has one name, and omega never moves a machine's `omega` marketplace ([#1318](https://github.com/omegajs-dev/omega/issues/1318), [#1313](https://github.com/omegajs-dev/omega/issues/1313))

- Look for: `omega-local`, `extraKnownMarketplaces`; by hand, every computer that runs omega from a folder.
- The second marketplace name, `omega-local`, and its manifest `.claude-plugin/marketplace.local.json` are gone.
- A brand's committed `.claude/settings.json` carries only `"omega@omega": true`: no `extraKnownMarketplaces` entry, no `omega@omega-local`. Its private `.claude/settings.local.json` carries no omega key ([agent-docs.md](agent-docs.md#the-omega-plugin-reaches-every-machine-from-the-right-place)).
- The manager adds `omega` from GitHub, under the repo's real name `omegajs-dev/omega`, only when a machine has no `omega` marketplace. A record that exists, from a folder, the old GitHub name or anything else, is left as it is.
- `omega i local` never writes the user's own Claude settings file.
- It hits every brand (its settings files change shape) and every omega developer's machine that used `omega-local`.
- By hand, per brand: run `npx omega manage` or `npm start` at the brand root, and commit the `.claude/settings.json` it heals.
- By hand, per developer machine:
  - take `omega-local` and `omega@omega-local` out of your user settings (`settings.json` in `CLAUDE_CONFIG_DIR`, else `~/.claude`), and run `claude plugin marketplace remove omega-local`;
  - point your own `omega` marketplace at your checkout once: `claude plugin marketplace remove omega`, then `claude plugin marketplace add <checkout>` and `claude plugin install omega@omega`.

## 2026-12-14: only a `disconnected` status removes a connection ([#1311](https://github.com/omegajs-dev/omega/issues/1311))

- Look for: by hand, every brand with a connection provider of its own.
- A connection status check with `removeInvalidTokens` (the default) deletes an account only when the provider's `status` step answers `disconnected`. A step that throws or answers `error` now keeps the record and answers `error` ([connections.md](../backend/connections.md#only-disconnected-removes-anything)).
- It hits a brand's own connection provider with a `status` step that throws on the provider's refusal, such as a 401 or a revoked grant: that account is no longer removed.
- By hand: in that step, answer `'disconnected'` for the provider's clear refusal, and let every other failure throw.

## 2026-12-14: a backend deploy reads the project's own `.env` ([#1297](https://github.com/omegajs-dev/omega/issues/1297))

- Look for: by hand, every backend that is used alone.
- `omega deploy` on a backend loads the `.env` cascade from the target root, with the `production` overlay, before either lane: never the last build's `dist/.env`, which leaves `OMEGA_LICENSE_KEY` out.
- It hits a backend used alone, with no brand above it, that deployed with `--direct`: it went up `keyless`, so its live payments fail. A license key in a target's own `.env` now also wins over the brand's.
- By hand: deploy that backend once more (`npx omega deploy --direct`), and check the run prints `License: licensed`.

## 2026-12-14: omega speaks one Stripe API version ([#1312](https://github.com/omegajs-dev/omega/issues/1312))

- Look for: by hand, every brand that sells through Stripe.
- Every Stripe client omega builds asks for `STRIPE_API_VERSION` (`2026-08-26.dahlia`), and the backend reads only that version's fields ([payment-system.md](../backend/payment-system.md#stripe-is-spoken-to-in-one-stated-api-version)).
- Stripe builds a webhook endpoint's events in the version it was created with and never changes it, so `omega manage` replaces an endpoint at the brand's address made in another major, or in none: the new one first, then the old.
- By hand, in either order: run `npx omega manage` at the brand root, and deploy the backend (`npx omega deploy --target=<backend>`).

## 2026-12-14: a company config never declares a target ([#1304](https://github.com/omegajs-dev/omega/issues/1304))

- Look for: by hand, every brand of a company whose config declares a target.
- A `targets.<name>` entry in a company's `company/config/omega.json5`, or its environment overlay, now gives values only to the brands that declare that target in their own files. It no longer adds the target to a brand that lacks it.
- It hits a brand that had a target only because its company config declared one with a `type`. That target is gone from its loads, `omega manage` and every walk.
- By hand: declare the target in the brand's own `config/omega.json5` (`targets: { <name>: { type: '<type>' } }`). The company's values for it still apply, and the company entry may drop its `type`.

## 2026-12-14: a function takes its environment as `{ env }` ([#1244](https://github.com/omegajs-dev/omega/issues/1244))

- Look for: by hand, every brand that hands an environment to one of omega's functions.
- A function that took an environment object in a place of its own takes it as the `env` key of its last argument. The old form still runs, and silently reads `process.env`.
- It hits a brand that passes one itself. By hand, per function:
  - the desktop and extension test doors: `fixtureOnly(env)` becomes `fixtureOnly({ env })`;
  - `@omega.js/desktop/lib/restart-manager/protocol`: `resolveSharedRoot(appData, env)` becomes `resolveSharedRoot(appData, { env })`, and `getInstalledAppPath(root, platform, env)` becomes `getInstalledAppPath(root, platform, { env })`;
  - `@omega.js/web/deploy`: `deployPathPrefix(config, env, cwd)` becomes `deployPathPrefix(config, { env, cwd })`, and `targetPathPrefix(dir, env)` becomes `targetPathPrefix(dir, { env })`;
  - the `/config` door of the backend, desktop and extension packages: `envPort(name, env)` becomes `envPort(name, { env })`, and `envPorts(env)` becomes `envPorts({ env })`.
- A typed `--env` fails on every omega command, since it would replace the whole environment with one word. No command ever had that flag.

## 2026-12-14: a Chrome Web Store publish needs your publisher ID ([#1279](https://github.com/omegajs-dev/omega/issues/1279))

- Look for: by hand, every brand with an extension in the Chrome Web Store.
- The store's current API takes a publisher ID beside the item id. It lives at `targets.<name>.listings.chrome.publisher`, and it is public.
- It hits every extension target that publishes to the Chrome Web Store. Until it is set, a publish skips Chrome, prints the manual step and still publishes to the other stores.
- By hand: copy it from Publisher > Settings in the [Chrome developer dashboard](https://chrome.google.com/webstore/devconsole) into `config/omega.json5`, or run `npx omega manage --service publishing` at the brand root, which asks for it.

## 2026-12-14: the ad unit classes take no document, and two email field ids are gone ([#1245](https://github.com/omegajs-dev/omega/issues/1245))

- Look for: `newsletter-email`, `"mobile-email"`; by hand, every brand that makes an ad unit itself, or styles omega's email fields.
- `VertUnit`, `PromoUnit` and `buildPromo` in `@omega.js/client/modules/verts.js` read the page off the instance (`omega.doc`). It hits only a brand that builds one itself: `omega.verts.mount()` is unchanged.
- By hand: drop the document argument, `new VertUnit(omega, $el, options)`, `new PromoUnit(omega, $el, options, emit)` and `buildPromo(omega, maxPx, theme, size, width, source)`.
- The ids `#newsletter-email` (the newsflash signup rail) and `#mobile-email` (the download page) are gone. By hand: a brand's own CSS or script selects `.newsletter-form [name="email"]` and `.mobile-email-form [name="email"]`.

## 2026-12-12: a stopped command answers the signal's code ([#1270](https://github.com/omegajs-dev/omega/issues/1270))

- Look for: by hand, every brand with a script that stops one of omega's servers and reads its exit code.
- A stop now ends `omega dev` and `omega emulator` on the signal's exit code: 130 for a Ctrl+C, 143 for a SIGTERM, 129 for a closed terminal. Both exited 0 before.
- `omega emulator` and `omega serve` also answer the code of a server that failed by itself, where they exited 0 or stayed up.
- It hits a script, a CI step or a supervisor that starts one of them, stops it, and reads the exit code as a failure.
- By hand: where that step stops the command on purpose, take those three codes as a good end.

## 2026-12-12: an empty test run fails ([#1264](https://github.com/omegajs-dev/omega/issues/1264))

- Look for: by hand, every brand with a script that tests a target with no suite.
- `omega test` in a target with no test files exits 1 and says so, where it exited 0. At a brand root such a target steps aside, and the run fails only when no target holds a test.
- It hits a script or a CI step that runs `omega test` in a target that has no suite yet.
- By hand: add a suite, or drop that target's own `omega test` step.

## 2026-12-12: `loadModule` keeps its browser objects until the test case ends ([#1255](https://github.com/omegajs-dev/omega/issues/1255))

- Look for: by hand, every brand whose website suites call loadModule.
- The `omega`, `document` and `window` handed to `loadModule` from `@omega.js/web/test` stay in place until the case that called it ends. Before, each global was put back as soon as the module had loaded.
- It hits a web suite that reads the real `document` or `window` after a load in the same case, one that starts a load without awaiting it, and one that loads in `before` or `beforeEach`.
- By hand: `await` every `loadModule` call, since a load still running when its case ends now fails the run.
- By hand: move a load out of `before` or `beforeEach` into each case that needs it. A load made in a hook is put back when that hook ends.

## 2026-12-12: the frameworks' own suites sit in folders named for what they test ([#1268](https://github.com/omegajs-dev/omega/issues/1268))

- Look for: `@omega.js/backend/test/helpers`; by hand, every brand that names one of omega's own suites or their folders.
- Most suites under a framework package's `test/` moved: `node_modules/@omega.js/backend/test/`, and the same folder in `web`, `desktop` and `extension`. A brand's own suites and its `test/` stay where they are.
- It hits a brand whose script, CI step or notes name one framework suite or folder by path. The run ends on 1 with `No test file matches "<path>"`. A bare `--scope=framework` names no path and stays as it was.
- By hand, a backend folder: `test/cli` becomes `test/commands`, and a few of its suites went to `test/scaffold`, `test/runner` and `test/runtime`. `test/helpers` is gone, its suites split by subject into `test/payments`, `test/pipeline`, `test/runtime`, `test/runner`, `test/ai` and others, so name the subject.
- By hand, a suite: `omega test ../../node_modules/@omega.js/backend/test/helpers/mcp-client.test.js` becomes `omega test ../../node_modules/@omega.js/backend/test/mcp/client.test.js`. A name drops what its folders already say, so look under the subject's folder for the rest of the old name.
- Unmoved folders keep their path, `test/rules` and `test/routes` among them, but a suite inside one may sit deeper.
- Two backend folders keep their path and run less, with no error: `test/boot` now holds only the three suites of the boot itself, and `test/runner` gave the `omega test` suites to `test/commands/test`. Name the subject where a step relied on the rest.

## 2026-12-12: every test time limit is a timeout, in milliseconds ([#1260](https://github.com/omegajs-dev/omega/issues/1260))

- Look for: `SPAWN_DEADLINE`, `CASE_DEADLINE`, `SUITE_DEADLINE`, `VERB_DEADLINE`, `TEST_DEADLINE`; by hand, every brand with suites of its own.
- Omega's test doors stand on workkit-core 0.119, which renamed its time limits and kept no old name. `@omega.js/web/test`, `@omega.js/backend/test`, `@omega.js/desktop/test`, `@omega.js/extension/test` and `@omega.js/manager/test` hand out the new names alone.
- It hits every brand with a suite, a test helper, a script or a CI step that names one of them. An ES suite that imports an old name by name fails as it loads.
- In any other file an old name reads as `undefined`: a sum of two fails as the file loads, and a wait on one ends after Node's own 1 second, with no word of why. Rename every one rather than wait for a failure.
- By hand, in every file under a target's `test/` and the brand's `test/e2e/`, its helper files included: `SPAWN_DEADLINE` becomes `SPAWN_TIMEOUT`, `CASE_DEADLINE` becomes `CASE_TIMEOUT` and `SUITE_DEADLINE` becomes `SUITE_TIMEOUT`, with the same values. `VERB_DEADLINE` becomes `VERB_TIMEOUT`.
- By hand, before the rename above, in a `test/e2e/` file on `@omega.js/manager/test`: the harness's `CASE_TIMEOUT` (300000) becomes `E2E_CASE_TIMEOUT`. `CASE_TIMEOUT` still loads from that door, but is now the runner's own 120000.
- By hand: the `deadline` option of `run`, `start`, `runOk`, `startTestVerb` and `runTestVerb` becomes `timeout`.
- By hand: drop any other option a call passes that its helper does not take, since an unknown one now throws at the call. `run` and `runOk` take `cwd`, `env`, `input` and `timeout`; `start` takes those, `stdin` and `detached`; `toolCase` takes `cwd`, `env` and `skip`; `appCases` takes `timeout`.
- By hand: `TEST_DEADLINE=<seconds>` in a script or a CI step becomes `WORKKIT_SUITE_TIMEOUT=<milliseconds>`, so `TEST_DEADLINE=1200` becomes `WORKKIT_SUITE_TIMEOUT=1200000`. Where one slow file is the reason, drop the variable and state that file's own limit in it: `suiteTimeout(1_200_000)` from the door, once, at the top level before any case.
- By hand: a `package.json` of the brand that lists `workkit-core` (a custom target with suites of its own, say) takes the version omega's own packages ask for, `^0.129.0` today, then `npm install`. A suite there that takes its words from `workkit-core/test` makes the same renames.

## 2026-12-12: every command reads a typed path from the folder it runs in ([#1203](https://github.com/omegajs-dev/omega/issues/1203))

- Look for: `omega test build/`; by hand, every brand with a script or a note that gives an omega command a path.
- A path typed after an omega command is read from the folder the command runs in, as git, eslint and Node read one, and from nowhere else. A path that picks nothing ends the run on 1 and names the right one when it can: `Did you mean "test/build/config.test.js"?`.
- It hits a brand whose own scripts, CI steps or notes pass a path to `omega test` or `omega customize`.
- By hand, a test path with no `test/`: `omega test build/config.test.js` becomes `omega test test/build/config.test.js`.
- By hand, a framework's own test: `omega test --scope=framework <path>` becomes the path to where that test is, with no `--scope`: `omega test ../../node_modules/@omega.js/backend/test/rules` in a target. `--scope=framework` with no path still runs them all.
- By hand, a path at a brand root: `omega test --target=backend rules` becomes `omega test targets/backend/test/rules`, since the path picks the target. A file of the brand's own lane is `omega test test/e2e/<file>`.
- By hand, a file to own: `omega customize _includes/core/head.html` becomes `omega customize src/_includes/core/head.html`, the string `omega customize --list` prints. At a brand root both are `targets/web/src/_includes/core/head.html`, with `--target=web`. A page URL (`omega customize /pricing`) is no path and stays as it was.
- By hand, at a brand root, the paths `launch`, `sign-windows`, `finalize-release` and `cdp` take: `omega launch --target=desktop release/mac-arm64/App.app` becomes `omega launch --target=desktop targets/desktop/release/mac-arm64/App.app`.

## 2026-12-11: every suite takes `describe` and `test`; `defineCases` and `expect` are gone ([#1159](https://github.com/omegajs-dev/omega/issues/1159))

- Look for: `defineCases`, `ctx.expect`, `omega test framework:`; by hand, every brand with suites of its own.
- devkit's old runner is gone, and with it `defineCases`, `ctx.expect` and the case object (`{ name, run(ctx) }`). Every suite runs on the kit's runner (`workkit test`), each file in its own process.
  - A suite registers its cases with `describe` and `test` from its framework's test door: `@omega.js/web/test`, `@omega.js/backend/test`, `@omega.js/desktop/test`, `@omega.js/extension/test`, or `@omega.js/manager/test` for a brand's own `test/e2e/` file. Each takes `import { describe, test } from` and `require()` alike.
  - Checks come from Node's own `node:assert/strict`.
- It hits every brand with a suite of its own: a target's `test/` and a brand's `test/e2e/`. A `defineCases` file fails to load, and `npx omega migrate` names each one in a web target.
- The monorepo's root `test:*` scripts and the `omega test` prefix words (`framework:`, `full:`, `web:` and the rest) are gone; `--scope=framework|all` picks the framework's suites.
- By hand: run `node scripts/convert-suites.js <folder>` from an omega checkout on each target's `test/` and on the brand's `test/e2e/`. It rewrites each suite it can in place and prints one line per file: `converted`, `left <path>:<line> <why>` for a file it left untouched, `note` for a line to check and `hand` for an in-app check to lift by hand.
- By hand, for each `left` file: `module.exports = defineCases({ description, tests })` becomes `describe(description, () => { ... })`, each case `test(name, async (t) => { ... })`, `setup` and `cleanup` a `before` and an `after`; `ctx.expect(a).toBe(b)` becomes `assert.strictEqual(a, b)`, `toEqual` `assert.deepStrictEqual`, and so on; a wait is the case's own `t.waitFor`.
  - A backend suite reaches the emulator through `emulator()` from `@omega.js/backend/test` (`http.as('<persona>')`, `firestore`, `rules`); a desktop or extension case that runs inside the app is listed through `inApp(layer, [options], fn)` and checked in Node ([desktop](../desktop/test-framework.md), [extension](../extension/test-framework.md)).
- By hand, for a brand's `test/e2e/` file: rename it `<concern>.serial.test.js`, give its `describe` `skip: e2eSkipReason(process.env)`, await the harness's `boot()` in a `before` and `teardown()` in an `after`, and give each case `timeout: E2E_CASE_TIMEOUT` ([manager/brand.md](../manager/brand.md)).
  - `E2eHarness`, `e2eSkipReason`, `E2E_CASE_TIMEOUT` and `callPage` come from `@omega.js/manager/test`, beside `describe` and `test`: a brand installs the manager and never devkit.
- By hand: drop any prefix word from a script that passes one (`omega test framework:` becomes `omega test --scope=framework`).
- By hand: write a filter's text after `=`. `omega test --filter refund` becomes `omega test --filter=refund`; the spaced form is refused, and so is any flag no run takes.

## 2026-12-09: an extension boot test attaches the live service worker ([#975](https://github.com/omegajs-dev/omega/issues/975))

- Look for: `swTarget`.
- Write no `ctx.extension` call from this entry: `ctx` is gone, so take each suite straight to the [2026-12-11 shape](#2026-12-11-every-suite-takes-describe-and-test-definecases-and-expect-are-gone-1159).
- `ctx.extension.swTarget` is gone from the boot layer. `await ctx.extension.worker()` attaches the extension's live service worker at the call and answers a CDP session on it, detached once the case reports. A worker gone for good rejects with `service worker for <id> is not active`.
- It hits a brand whose own `test/boot/` suites read `ctx.extension.swTarget`. A brand with none has nothing to do.
- By hand: replace `ctx.extension.swTarget.worker()` with `await ctx.extension.worker()`, and read through the session with `evaluateInWorker(session, ctx.extension.id, expression)` from `@omega.js/extension/test` in place of `worker.evaluate(fn)`; an expression that throws rejects with its own error text.
- By hand: a check that the target exists (`swTarget` not null, `type()` is `service_worker`) becomes a call to `ctx.extension.worker()`, which rejects when there is no live worker.

## 2026-12-09: a backend's target checks never touch the live project ([#1159](https://github.com/omegajs-dev/omega/issues/1159))

- Look for: `omega test --offline`, `--seed-campaigns`; by hand, every brand with a live backend.
- The target checks inside `omega test` and `omega dev` read and write local files only. The live campaign check, the live index sync and the storage lifecycle check are gone, and so are the `--offline` and `--seed-campaigns` flags.
- A missing `firestore.indexes.json` takes the framework template; it is no longer pulled from the live project.
- omega's five recurring marketing campaigns (`_recurring-*`) come from the deployed backend. Its frequent campaign cron creates a missing one and puts back the enforced fields, while the campaign's list and its `recurring.enabled` switch are both on. That switch is off by default. By hand, for a brand that wants them: [turn it on](#2026-12-26-a-mailing-list-is-collected-by-itself-and-omegas-own-mail-to-it-has-a-switch-1568).
- By hand: drop `--offline` and `--seed-campaigns` from any script that passes them. Pull live indexes with `npx omega indexes --target=<backend>`, and deploy them with `npx omega deploy`.
- By hand, the storage lifecycle policy the removed check set on the live project, one delete rule per bucket:
  - `gs://us.artifacts.<projectId>.appspot.com` (the Cloud Functions build artifacts) deletes objects older than 1 day, and `gs://bm-backup-firestore-<projectId>` (the Firestore backups) those older than 30 days.
  - Set each once: save `{"rule": [{"action": {"type": "Delete"}, "condition": {"age": 1}}]}` as `lifecycle-1-day.json`, run `gcloud storage buckets update gs://us.artifacts.<projectId>.appspot.com --lifecycle-file=lifecycle-1-day.json`, then do the same with `"age": 30` for `gs://bm-backup-firestore-<projectId>`.
  - Or in the Cloud Console: open the bucket's Lifecycle tab and add a rule, action "Delete object", condition "Age" 1 day (30 for the backups). A bucket the project lacks needs nothing.

## 2026-11-30: a payment product id is lowercase letters, digits and hyphens ([#1178](https://github.com/omegajs-dev/omega/issues/1178))

- Look for: by hand, every brand with payment providers of its own.
- `POST /omega/admin/payment` answers 400 `Invalid productId` for a product id (`payload.details.productIdGlobal`) holding any character outside lowercase letters, digits and hyphens, or that is not a string (a number), and loads nothing. Before, it loaded `payment-providers/<productId>.js` whatever the id held.
- It hits a brand whose product ids break the rule (an uppercase letter, an underscore, a dot). A brand with no `payment-providers/` folder, or with ids such as `basic`, `premium` and `pro`, has nothing to do.
- By hand: rename each such product id to lowercase letters, digits and hyphens everywhere the brand names it, the callers that send it included, and rename its `payment-providers/<productId>.js` file to match.

## 2026-11-12: handlers, hooks and integrations are ES modules ([#962](https://github.com/omegajs-dev/omega/issues/962))

- Look for: `module.exports = async ({`; by hand, every brand with a backend, a desktop app, an extension or a config hook.
- Every file-based handler is an ES module with one default export, taking the same payload as before. A `module.exports` file is refused: `<file> must be an ES module with one default export (export default async (...) => {})`.
- Backend: every route, schema, event, cron job and auth hook file, and the consumer `mcp.js`. A CommonJS `mcp.js` (`module.exports = [ ... ]`) served its tools before and is refused by name now, `<file> must be an ES module with one default export (export default [ ... ])`; by hand, `module.exports = [` becomes `export default [`.
- Desktop: every `hooks/**/*.js` file, and `src/integrations/{tray,menu,context-menu}/index.js`. An integration edit shows on the next launch.
- Extension: every `hooks/**/*.js` file. Only the nested path runs (`hooks/build/pre.js`); a flat `hooks/build:pre.js` is never read.
- Stays CommonJS: helper modules beside a handler, the backend's `src/index.js`, and every test file but `test/_init.js` (below). A test that requires a handler reads its default export.
- By hand, in each such file: `module.exports =` becomes `export default`, a top-level `require` becomes `import` (a lazy one inside a function becomes `await import()`), and `__dirname` becomes `import.meta.dirname`.
- By hand, in a backend target's own `test/unit/registration.test.js`: `const handler = require(file);` becomes `const handler = require(file).default;`, as the scaffold's copy reads.
- A named helper hung on a handler function moves to a sibling module, imported from there. A relative `import` names its file with the `.js` extension.
- Four more kinds of consumer file take the same form, each refused by name otherwise ([#1174](https://github.com/omegajs-dev/omega/issues/1174)):
  - a brand-root config hook (`config/hooks/<point>.js`, the company tree's too): `export default` the hook function;
  - every target's `test/_init.js`: `export default` the factory, still synchronous;
  - a backend's payment provider (`payment-providers/<productId>.js`): `export default class`, and its settings `defaults.js`: `export default` the function;
  - a backend's own connection provider (`connections/<name>.js`): `export default { ... }`, refused otherwise with `<file> must be an ES module with one default export (export default { ... })`.
- By hand, in each such file: the same step as above, `module.exports =` becomes `export default`.
- The Node floor of the Functions-side packages (backend, client, devkit, config, account, analytics, monitoring) and of the monorepo root is `>=22.22`. By hand: use Node 24 everywhere; the [2026-12-20 section](#2026-12-20-one-node-version-for-a-whole-brand-set-in-config-1197-1141) holds the steps.
- No `omega migrate` rule: the by-hand step above is the whole migration.

## 2026-11-11: the web build derives the brand image from the brandmark ([#1066](https://github.com/omegajs-dev/omega/issues/1066))

- Look for: `MINT_BRIDGE`, `mintBridgeSources`.
- No by-hand step: no file moves and no URL changes, and a target's own files keep winning. A fresh deploy is the whole migration.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The web favicon set, `brand/brandmark.svg`, `brand/brandmark.png`, `brand/social.png` | Minted by the manager into `.omega/assets/`, bridged by `MINT_BRIDGE` | The target's own file under `src/assets/images/`, else derived by the build from `assets/logo/brandmark.svg`, each checked on its own | None |
| The desktop app icon (`config/icons/<platform>/icon.png`) | Platform folder, then `global/`, then (Linux) `windows/`, then the bundled default | The same, with the brand's `assets/logo/brandmark.svg`, rasterized to 1024×1024, before the bundled default; the tray and dmg slots are unchanged | None |
| The extension icon (`config/icon.*`) | Every `config/icon.{png,svg}` was processed, and the svg's output landed last, so the svg shipped | `config/icon.svg`, then `config/icon.png`, then the brand's `assets/logo/brandmark.svg`, made into square icons; a target with both own files still ships the svg | None |
| `MINT_BRIDGE`, `mintBridgeSources` (`@omega.js/config`) | Exported | Gone | Drop any import of your own |
| The CI gate on a missing minted set | A CI build with a brandmark and no set failed | Gone: the build makes the set | None |
| The manager's `favicons` operation and `.omega/assets/favicon/` | Ran in the assets service | Gone; a leftover folder is unused cache | Delete the folder if you like |
| The deploy snapshot | Force-added the bridged files under `.omega/assets/` | Nothing under `.omega/` rides | None |

## 2026-11-11: a campaign's `providers` names roles only, and the newsletter generator publishes nothing itself

- Look for: `beehiivPostId`; by hand, every brand with campaigns older than this note, or with code of its own that sends one.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A word in a campaign's `settings.providers` (a `marketing-campaigns` doc, `POST`/`PUT /marketing/campaign`, `sendCampaign()`) | A word that is no role (`sendgrid`, `beehiiv`, a typo) was dropped in silence, so the campaign went to the roles left in the list, or to none. The admin calendar's checkboxes wrote `sendgrid` and `beehiiv` | Only the role words `campaigns` and `newsletter`. Any other word fails the campaign with a coded 400 naming it (keyed by that word in the results), and nothing is sent on any role, so the cron marks it `failed` ([marketing-campaigns.md](../backend/marketing-campaigns.md#campaign-types)). It hits a stored campaign, or a caller of your own, still naming a provider | In every pending or recurring `marketing-campaigns` doc and every caller of your own, write `sendgrid` as `campaigns` and `beehiiv` as `newsletter` in `settings.providers`. For both, name both: `['campaigns', 'newsletter']`. With the key dropped the campaign goes out through `campaigns` alone |
| The newsletter generator's result (`generators/newsletter.js` `generate()`) | The topical tags came back as `tags`, and the generator created its own Beehiiv post before the campaign send created a second one | The tags come back as `contentTags`, which the campaign send carries as the post's tags, and the result gains `report`, the report email's facts. The generator creates no post: `sendCampaign()` publishes the one post. It hits code of your own that calls `generate()` and reads `tags` | Read `contentTags` where your code read `tags` |
| `assets.beehiivPostId` on a generated `marketing-campaigns` doc | The id of the post the generator created | Gone. The one post's id is the doc's `results.newsletter.id`, written from the campaign send | Read `results.newsletter.id` where you read `assets.beehiivPostId`. Docs already written keep their old field |

## 2026-11-11: the snap is named `brand.id`, and a Linux package or release needs the snap login ([#851](https://github.com/omegajs-dev/omega/issues/851))

- Look for: by hand, every brand with a desktop app for Linux.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The snap's name on the Snap Store | electron-builder's default: the desktop target's package.json `name`, lowercased (`playground-desktop`) | `brand.id` (`@omega.js/config`'s `snapName`), registered by `npx omega manage --service publishing` on the account `SNAPCRAFT_STORE_CREDENTIALS` logs in to. A brand that already published under the old name publishes a new snap, and its users stay on the old one | Run `npx omega manage --service publishing` with `snapcraft` installed. If the old name must stay, tell its users to switch (`snap remove <old>` and `snap install <brand.id>`), or drop the snap with `platforms.linux.formats.snap: false` |
| The Linux executable inside the deb, the AppImage and the snap, when the snap ships | The package.json `name`, lowercased | `brand.id`: electron-builder names the snap after `linux.executableName`, so the build pins it there. A `.desktop` file, script or launcher that calls the old binary name stops finding it | Point anything that runs the binary by name at `brand.id` |
| The Snap Store link (`site.targets.<desktop>.downloads.linux.snap`, `/download/linux/snap`) | `https://snapcraft.io/<the product name, sanitized and lowercased>` | `https://snapcraft.io/<brand.id>`, the same name the build pins and the walk registers | Nothing in config. Update any link to the old slug that you wrote by hand |
| A Linux package or release with the snap on and no `SNAPCRAFT_STORE_CREDENTIALS` | Skipped the snap target with a log line and built the deb and the AppImage | The `package` and `release` tasks FAIL first thing, naming `platforms.linux.formats.snap` and `SNAPCRAFT_STORE_CREDENTIALS`. A plain build, a dev run and a test boot make no installer and do not refuse. A mac or Windows package or release goes on. The generated workflow installs `snapcraft` on the Linux job whenever the snap ships, with no secret check | Set the key (`snapcraft export-login -`, or `npx omega manage --service publishing`), then `npx omega deploy` to flow it to CI, or set `platforms.linux.formats.snap: false` |

## 2026-11-11: the Google analytics provider id is `google` ([#1010](https://github.com/omegajs-dev/omega/issues/1010))

- Look for: `'ga4'`, `adapters/ga4`; by hand, every brand with a filter on its analytics logs.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The analytics provider id for Google (the catalog's `providers` keys, a descriptor's `provider`, the `providers` fire option, `@omega.js/analytics`'s `adapters`, the dev fire log) | `ga4`: `event(name, params, { providers: ['ga4', 'meta'] })`, `descriptor.provider === 'ga4'`, `require('@omega.js/analytics/adapters/ga4')`, the fire-log line `page_view → ga4 sent` | `google`, the same id as the config key `analytics.providers.google`, which does not change. Every provider fact lives in one row of `@omega.js/config`'s analytics-providers ([analytics.md](analytics.md#the-provider-rows)). An id no row has selects nothing, and a `providers` list still naming `ga4` says so: the `@omega.js/analytics` facade throws in development and logs a warning in production, and the backend's `deliverConversion` logs a warning and fires to the rest of the list. The old adapter path no longer resolves. It hits a brand whose own code passes a `providers` list naming `ga4`, compares a descriptor's `provider` to it, requires the adapter by path, or filters its logs on the old line | Rename `ga4` to `google` in every `providers` list, `provider` comparison and adapter require of your own, and in any log filter reading the fire line. The brand config needs nothing |

## 2026-11-11: the extension's translated store description is cached in `description.json` ([#905](https://github.com/omegajs-dev/omega/issues/905))

- Look for: `<!-- omega:source`.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| An extension target's saved translation of `config/description.md` | `translations/<lang>/description.md`: the translated markdown under a first line `<!-- omega:source <hash> -->` naming the source it was translated from | `translations/<lang>/description.json`: `{ "<hash of the source>": "<the translated markdown>" }`, the same per-string cache every other translation uses, filled by the one cached call ([translation.md](translation.md#the-one-cached-call-translatecached)). Nothing reads the old file, so a target still carrying only `description.md` ships no translated store description, and a build on a CI runner warns that `description` is cold for each language | For each `translations/<lang>/description.md` whose marker hash still equals the first 12 hex characters of the sha256 of the current `config/description.md`, write `translations/<lang>/description.json` holding that hash as the key and the file's text below the marker line as the value, then delete the `.md`. Where the hash differs, delete the `.md` and run `npx omega build` on your own machine to retranslate. Commit `translations/` |

## 2026-10-30: a desktop view with a leftover token fails the build; the templating `brackets` option is gone ([#1127](https://github.com/omegajs-dev/omega/issues/1127)); the backend slugifier is the client's ([#1130](https://github.com/omegajs-dev/omega/issues/1130))

- Look for: `{ brackets:`; by hand, every brand with a desktop app, or with a post that has an apostrophe in its address.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A `{{ }}` token nothing resolves in a desktop view (`src/views/**/*.html`) or the page template around it | The desktop html task wrote the token literally into `dist/views/<name>/index.html` and the build passed, so the app shipped a page reading `{{ brand.nmae }}` | The build fails naming the view and every leftover token: `Cannot build src/views/main/index.html: unresolved token(s) {{ brand.nmae }}. Check config/omega.json5 and the token spelling`, the same failure the extension's html task already raised ([desktop/templating.md](../desktop/templating.md)). It hits a desktop target whose views carry a misspelled token, or one naming a config key the brand never set | Run `npx omega build --target=<name>` at the brand root and, for each token the failure names, fix its spelling or set the key it reads in `config/omega.json5` |
| `render(input, vars, opts)` of `@omega.js/desktop/lib/templating` | A third `{ brackets }` argument swapped the token delimiters, so `render('Custom [name]', vars, { brackets: ['[', ']'] })` rendered `[name]` | `render(input, vars)` renders `{{ }}` tokens only, through devkit's one renderer; a third argument is ignored, so other delimiters pass through as written ([desktop/templating.md](../desktop/templating.md)). It hits a brand whose own hook or build code passes `{ brackets }` | Drop the third `{ brackets }` argument from every `render` call of your own, and spell those tokens `{{ name }}` |
| `omega.utilities.slugify(input)` (backend) | The backend's own slugifier split on an apostrophe and answered `''` for a non-string, so admin/post saved a post whose `url` was "Don't Panic" at `/blog/don-t-panic`, and the newsletter's article CTA linked there | It is @omega.js/client's one slugifier ([client/modules.md](../client/modules.md#slugify-slugifyjs)): an apostrophe, straight or typographic, is deleted, so the same post lands at `/blog/dont-panic`, and a non-string is stringified first. It hits a post published with an apostrophe in its `url`: the Ghostii article lane (the newsletter, the blog auto-publisher, marketing campaigns) passes the title as the `url`. A slug the web post editor filled in is already the client's and does not move | For each published post whose stored URL carries a `-t-`-style apostrophe split (a link, a sitemap entry, a sent newsletter), re-save the post at the new slug or add a redirect from the old URL to the new one |

## 2026-10-29: Node 24 is the floor outside Cloud Functions ([#1126](https://github.com/omegajs-dev/omega/issues/1126))

- Look for: by hand, every computer and every workflow of your own that runs Node 22.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| `engines.node` of `@omega.js/web`, `@omega.js/desktop`, `@omega.js/extension`, `@omega.js/manager` and `@omega.js/mcp-router` | `>=22` on every package | `>=24` on every package that never runs inside Cloud Functions; `@omega.js/backend` and `@omega.js/client` keep `>=22`, the Node version Google runs the functions on ([publishing.md](publishing.md#what-publishes-what-never-does)). It hits a brand whose machine or CI job still runs Node 22: npm warns `EBADENGINE` on every install there, and an extension target's next verb regenerates its workflow's `NODE_VERSION` to 24 | Move that machine and every such CI job to Node 24, for every target; the [2026-12-20 section](#2026-12-20-one-node-version-for-a-whole-brand-set-in-config-1197-1141) holds the steps |

## 2026-10-20: the auth return param is `returnUrl`, the contact person is gone, desktop sign-out rejects, a brand's own user keys reach `User` ([#831](https://github.com/omegajs-dev/omega/issues/831), [#824](https://github.com/omegajs-dev/omega/issues/824), [#960](https://github.com/omegajs-dev/omega/issues/960), [#955](https://github.com/omegajs-dev/omega/issues/955))

- Look for: `authReturnUrl`, `updateAuthReturnUrl`; by hand, every brand with a backend, a desktop app or an extension.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The auth return-destination query param (web, desktop, extension, backend CLI) | `authReturnUrl` on `/signin`, `/signup`, `/reset` and `/token`, in desktop's `getAuthUrl()` chain, in the extension's `omega.auth.openPage({ authReturnUrl })`, and in the URL `npx omega auth:token --return` prints; the web helper `updateAuthReturnUrl()` | `returnUrl` on every hop. A desktop app and an extension build no such address themselves: `omega.auth.signIn()` opens it. Nothing reads the old name, so an `authReturnUrl` is ignored and the auth page goes to its default ([web/libs.md](../web/libs.md#the-way-back-after-a-sign-in)). It hits every brand whose own code builds an auth link or calls either name, and every INSTALLED desktop or extension app built before this release: its sign-in never returns to the app | Rename `authReturnUrl` to `returnUrl` in every link and redirect of your own, take the call of `updateAuthReturnUrl()` out (a page with the policy `unauthenticated` keeps the address for its tab by itself), and start an app's sign-in with `omega.auth.signIn()`. Then ship the desktop and extension apps alongside the website deploy |
| `brand.contact.person` (config) and the signup emails' signoff | `brand.contact.person` (`name`, `firstName`, `image`, `url`, `urlText`) in `omega.json5`; the welcome, discount-nudge and checkup emails signed off as that person and failed without one | Gone from the config schema: a config still carrying it fails the load as an undeclared key. The three sends sign off as the brand's team, and a send names a person only when its caller passes its own `personal` signoff ([backend/email-system.md](../backend/email-system.md)). It hits every brand whose config carries the block | Run `npx omega migrate --execute` at the brand root: it deletes `brand.contact.person`. By hand, delete the block from `config/omega.json5` |
| Desktop sign-out on a failure (main and renderer) | Main's `omega.auth.signOut()` and the renderer's `omega.signOut()` resolved `{ success: false, error }` when the Firebase sign-out failed, so the `.omega-signout` trigger showed its success notice | Both are `omega.auth.signOut()`, which answers nothing and rejects with the Firebase error; a failed sign-out broadcasts nothing, and the trigger shows its failure notice ([desktop/auth.md](../desktop/auth.md#sign-out-flow)). It hits desktop code that reads `success` off either call | Wrap each call your own code makes in `try`/`catch` (or `.catch()`) where it read `success`, and await it, so a failure is never an unhandled rejection |
| A brand's own top-level keys on the user document (account, every surface) | The account schema's root stripped every key it did not declare, so a brand's `users/{uid}.notes` never reached `User`, `ctx.user`, desktop main's or the extension background's `auth.user`, or `toJSON()`; a stored `plan` was ignored | The root passes a brand's own top-level keys through into `User` on every surface ([client/modules.md](../client/modules.md)). A stored key named like a `User` property (`authenticated`, `uid`, `email`, `plan`, `active`, `trialing`, `cancelling`, `everPaid`, `toJSON`, `profile`) throws, naming it, and the framework Firestore rules now deny a client write of any of those names. It hits a brand whose user documents still carry a legacy top-level `plan` (that user's `User` throws), and code that counted on an unknown key being stripped from `toJSON()` or an API response | Run `npx omega manage --migration=users` at the brand root to audit, then `--migration=users --execute`: it deletes a legacy top-level `plan` (taking it over when `subscription` shows no payment) and names each other stored key of your own that carries one of those names. Rename that one in your code, deploy, then once in the records, and stop writing a key you never meant to keep |

## 2026-10-19: the Jekyll-era filters take `omega_*` names ([#830](https://github.com/omegajs-dev/omega/issues/830))

- Look for: `| slugify`, `| date_to_xmlschema`, `| date_to_rfc822`, `| jsonify`, `| strip_html`, `| number_of_words`, `| where_exp`, `| group_by_exp`, `| relative_url`, `| absolute_url`, `| markdownify`; by hand, every brand whose template prints JSON on more than one line.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The template helper filters (web) | `slugify`, `date_to_xmlschema`, `date_to_rfc822`, `jsonify`, `strip_html`, `number_of_words`, `where_exp`, `group_by_exp`, `relative_url`, `absolute_url`, `markdownify` | `omega_slugify`, `omega_date_xmlschema`, `omega_date_rfc822`, `omega_jsonify`, `omega_strip_html`, `omega_number_of_words`, `omega_where`, `omega_group_by`, `omega_relative_url`, `omega_absolute_url`, `omega_markdownify`, the same behavior. An old name throws at render naming its replacement, so the build fails naming the file and the replacement ([web/template-kit.md](../web/template-kit.md)) | Run `npx omega migrate --target=<name> --execute` at the brand root: its `compat-filters` rule rewrites each `\| <old>` to `\| <new>`, and the report's `jekyll-filter` errors name any leftover. By hand, rename each call from the old form to the new |
| `omega_jsonify`'s default output | Pretty-printed at an indent of 2 | Compact; `omega_jsonify: 2` pretty-prints, and an absent value is `null`. A legacy `uj_jsonify` lands on it through `legacy-prefix`, so it is compact now too | A call that wants pretty output passes the indent: `\| omega_jsonify: 2` |

## 2026-10-19: the chart builders are one `chart()` entry ([#828](https://github.com/omegajs-dev/omega/issues/828))

- Look for: `barChart(`, `stackedBarChart(`, `doughnutChart(`, `lineChart(`.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The charts helper (`__main_assets__/js/libs/charts.js`) | Four builders, `barChart(id, data)`, `stackedBarChart(id, data)`, `doughnutChart(id, data)` and `lineChart(id, data)`, each a function of its own | One entry, `chart(id, kind, data, options)`, `kind` one of `bar`, `stacked`, `doughnut`, `line`; the data grammar is unchanged. A shape the four kinds lack is an `options.definition(lib, colors, data)` function on the page, never a new builder ([web/libs.md](../web/libs.md)) | Replace `barChart(id, data)` with `chart(id, 'bar', data)`; `stackedBarChart` becomes kind `stacked`, `doughnutChart` kind `doughnut` and `lineChart` kind `line` |

## 2026-10-12: a brand's e2e lane is `defineCases` suite files ([#984](https://github.com/omegajs-dev/omega/issues/984))

- Look for: `e2e/run.js`, `harness.step(`, `harness.exit(`, `steps.log`.
- Write no `defineCases` file from this entry: that form is gone, so take each suite straight to the [2026-12-11 shape](#2026-12-11-every-suite-takes-describe-and-test-definecases-and-expect-are-gone-1159).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A brand's own browser lane (`<brandRoot>/test/e2e/`) | ONE entry file, `test/e2e/run.js`, a script the brand-root `omega test` spawned as `node test/e2e/run.js` after the targets; a folder with no `run.js` was skipped in one line | Every `*.test.js` under `test/e2e/` is a `defineCases` suite the brand-root `omega test` runs in-process after the targets, on a bare run only, with a `test/e2e` row in the summary; a failing case fails the run like a target. A `run.js` there is ignored, and a folder with no suite file runs empty and green ([manager/brand.md](../manager/brand.md)) | Rename `test/e2e/run.js` to `test/e2e/<concern>.test.js` and make it `module.exports = defineCases({ type: 'suite', description, timeout: 300000, setup(ctx), cleanup(ctx), tests })` (`require('@omega.js/devkit/test/define-cases')`): `setup` skips on `OMEGA_SKIP_E2E=1` (`ctx.skip('OMEGA_SKIP_E2E=1')`), else builds the harness on `ctx.state` and awaits `boot()`, plus the browser and page; `cleanup` awaits `teardown()` when the harness was built. Each `harness.step(name, fn)` becomes a case `{ name, async run(ctx) { ... } }` in the same order, reading what the steps shared from `ctx.state`. Drop the `try`/`finally`, `harness.exit()`, and any `package.json` script that ran `node test/e2e/run.js` |
| `E2eHarness` (`@omega.js/devkit/test/e2e-harness`) | `boot()`, `launchBrowser()`, `preparePage(page)`, `step(name, fn)`, `failures`, `teardown()`, `exit()`, and a `steps.log` of `PASS` / `FAIL` lines in `test/e2e/.logs/` | `boot()` (rejects naming the leg that failed), `launchBrowser()`, `capturePageConsole(page)`, `preparePage(page)` and `teardown()`; `step`, `failures`, `exit` and `stepsLog` are gone, and no `steps.log` is written. A case's verdict is its line in the run's log (`logs/test.log` at the brand root); `test/e2e/.logs/` keeps `emulator.log`, `dev.log` and `page.log` ([devkit/index.md](../devkit/index.md)) | Move each step body into its case; a script that read `steps.log` greps the run log for `✗` instead |

## 2026-10-11: desktop and extension boot suites take `run(ctx)` ([#984](https://github.com/omegajs-dev/omega/issues/984))

- Look for: `inspect: async`, `--layer=all`; by hand, every brand with a script that reads the result of a test run.
- Write no `run(ctx)` case from this entry: `defineCases` and its cases are gone, so take each suite straight to the [2026-12-11 shape](#2026-12-11-every-suite-takes-describe-and-test-definecases-and-expect-are-gone-1159).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A boot case (desktop and extension `layer: 'boot'`) | `{ description, inspect: async ({ omega, expect, projectRoot, appRoot, frameworkDistRoot, distSnapshotBefore }) => { ... } }` on desktop, `inspect: async ({ extension, page, expect, projectRoot }) => { ... }` on extension, a standalone spec's `inspect` included | `{ name, run: async (ctx) => { ... } }`, the case every other layer takes: the old arguments are `ctx` keys (`ctx.omega`, `ctx.appRoot`, ... on desktop; `ctx.extension`, `ctx.page` on extension) beside `ctx.expect`, `ctx.waitFor`, `ctx.state` and `ctx.skip`. A standalone spec with no `run` fails its file by name, and a case with none fails ([desktop/test-boot-layer.md](../desktop/test-boot-layer.md#test-shape)) | Rename each case's `description` to `name` and its `inspect` to `run`; make the body read `ctx.<key>` for each destructured argument and `ctx.expect` for `expect` (or destructure inside: `const { omega, expect } = ctx;`). A body that runs inside the app is rebuilt from its text, so its parameter list is `(ctx)` or `()`: a destructured `({ omega })` fails that case naming the file. An extension boot suite that needs longer than the 30s default declares `timeout: 45000` at suite level |
| A suite that runs in one of the project's own built views | `layer: 'renderer'` (desktop) or `layer: 'view'` (extension), plus `view: '<name>'`, quietly moved to the boot lane | `layer: 'boot'` plus `view: '<name>'`. `layer: 'renderer'` and `layer: 'view'` always mean the framework's harness page; a `view` left on either fails the file at load, naming it | Change the suite's `layer` to `'boot'` and keep its `view` |
| A page body's view of the page | The page globals only (`window`, `document`); desktop's harness page ran a smaller `expect` of its own | `ctx.page` is the page's `window`, and `ctx.expect` is devkit's one `expect` in every page, every matcher, `.not` and `.rejects` included | None: `window` and `document` still work; `ctx.page` is the portable spelling |
| `npx omega test` output and flags on desktop and extension | `--layer=all` named every layer; `--reporter=json` printed the pretty run plus a `{"event":"summary",...}` line | No `--layer` runs every row (`all` is gone); `--reporter=json` prints one JSON document on stdout, the run's result, and every other line goes to stderr. One Results block for the run | A script that passed `--layer=all` drops the flag; one that parsed the `summary` line reads the document's `passed`, `failed` and `skipped` |

## 2026-10-05: web suites are `defineCases` files ([#984](https://github.com/omegajs-dev/omega/issues/984))

- Look for: by hand, every brand with a website suite that takes its words from Node's own runner.
- Write no `defineCases` file from this entry: that form is gone, so take each suite straight to the [2026-12-11 shape](#2026-12-11-every-suite-takes-describe-and-test-definecases-and-expect-are-gone-1159).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A web suite (`targets/<web>/test/**/*.test.js`) | A plain `node --test` file: `const test = require('node:test')`, `const assert = require('node:assert')` (or `node:assert/strict`), `test('name', () => { assert.ok(x); })`, run by `node --test` after the build and smoke checks | A `defineCases` file run by devkit's case runner, each file in its own process: `const { defineCases } = require('@omega.js/web/test')`, `module.exports = defineCases({ type: 'group', description, tests: [{ name, run: (ctx) => { ctx.expect(x).toBeTruthy(); } }] })`. `node:test` and `node:assert` are gone from every web suite ([web/test-framework.md](../web/test-framework.md#writing-consumer-tests)) | Convert each `test/**/*.test.js` by hand: swap the two requires for `const { defineCases } = require('@omega.js/web/test')`; make each `test('name', fn)` a case `{ name, run: (ctx) => { ... } }` in one `defineCases` group (a `describe` name joins the case name); move a `before`/`after` hook to the group's `setup`/`cleanup`, and a `beforeEach`/`afterEach` body into each case, its teardown as `ctx.after(fn)`; turn each `assert.*` into its `ctx.expect` matcher, as the 2026-10-03 backend entry maps them, with `equal`/`strictEqual` to `toBe` and `deepEqual`/`deepStrictEqual` to the strict `toEqual`. A helper outside a case asserts with the file-level `expect`, so that file requires `{ defineCases, expect }`. A case that fails under the strict matchers is fixed in its expectation, never with a looser matcher |
| The smoke checks | Inline in the verb: one failed check threw `Smoke checks failed` and ended the run before the project suites | Five cases of one `smoke` group, run first, in the same Results block as your suites; a failed case stops no other case, and your suites still run | None |
| A web path target (`npx omega test pages`) | A shell prefix glob: `test/<path>*` for the project, `test/<path>*.test.js` for the framework | The runner's contains match on each suite's root-relative path; it narrows the smoke suite too, so `npx omega test build/notes` runs that suite alone, with no smoke case ([web/test-framework.md](../web/test-framework.md#running-tests)) | A target that now selects more than you meant takes a longer path to narrow; `npx omega test smoke` runs the smoke cases alone |
| `npx omega test` flags on web | None of its own: every flag went to the build | `--filter`, `--layer` (`build`, web's one layer), `--extended` and `--reporter=pretty\|json` ride to the runner as on backend; web refuses every `--lane`, since it owns no lane; every other flag still reaches the build | None |

## 2026-10-03: backend suites assert with expect ([#984](https://github.com/omegajs-dev/omega/issues/984))

- Look for: `run({ assert`, `ctx.assert`, `OMEGA_TEST_RUNNER`; by hand, every brand whose backend has a server of its own and a test setup.
- Write no `expect` check from this entry: `defineCases` and `expect` are gone, so take each suite straight to the [2026-12-11 shape](#2026-12-11-every-suite-takes-describe-and-test-definecases-and-expect-are-gone-1159).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A backend suite's assertions | `run({ assert })` (and a file-level `require('node:assert')`): `assert.ok`, `equal`/`strictEqual`, `deepEqual`/`deepStrictEqual`, `notEqual`/`notStrictEqual`, `match`, `notMatch`/`doesNotMatch`, `isSuccess(r, m?)`, `isError(r, code?, m?)`, `hasProperty(o, p, m?)`, `propertyEquals(o, p, v, m?)`, `isType(v, t, m?)`, `contains(a, v, m?)`, `inRange(v, lo, hi, m?)`, `fail(m)`, `throws`, `doesNotThrow`, `rejects` | `run({ expect })`, devkit's `expect(actual, message?)`: `ok` is `toBeTruthy()`; `equal`/`strictEqual` `toBe`; `deepEqual`/`deepStrictEqual` `toEqual`; `notEqual`/`notStrictEqual` `.not.toBe`; `match` `toMatch`; `notMatch`/`doesNotMatch` `.not.toMatch`; `isSuccess(r, m)` `expect(r, m).toBeSuccess()`; `isError(r, code, m)` `expect(r, m).toBeError(code)`; `hasProperty(o, p)` `toHaveProperty(p)`; `propertyEquals(o, p, v)` `toHaveProperty(p, v)`; `isType(v, t)` `toBeTypeOf(t)`; `contains(a, v)` `toContain(v)`; `inRange(v, lo, hi)` two calls, `toBeGreaterThanOrEqual(lo)` then `toBeLessThanOrEqual(hi)`; `fail(m)` `expect.fail(m)`; `throws`/`doesNotThrow`/`rejects` `toThrow`, `.not.toThrow()`, `.rejects.toThrow()`. A trailing message rides as `expect`'s second argument, and a helper outside a case body takes `expect` from `@omega.js/backend/test`. `ctx.assert` is gone ([backend/test-framework.md](../backend/test-framework.md#checks)) | Convert each suite by hand with the map in the previous column: swap `run({ assert })` for `run({ expect })`, rewrite each call to its matcher, move a trailing message to `expect`'s second argument, and drop the file-level `require('node:assert')`. A suite-level `auth` stays as it is |
| `test/_init.js` on backend | `module.exports = ({ config, omega }) => ({ accounts, setup })`, read by the backend runner's own loader | devkit's factory, the one desktop, extension and web read: `({ projectRoot, config, omega, ctx }) => ({ accounts?, setup?(ctx) })`, its `setup` called with `{ projectRoot, admin, config, accounts, omega, ctx }`. A file that fails to load, exports a non-function, whose factory throws or returns a non-object, or whose `setup` throws, fails the run naming the file | None for a hook that returns `{ accounts, setup }`. A hook that throws now stops the run, so fix it |
| A custom-server backend's `test/_init.js` `setup` | Never ran: a custom-server run skipped the seed and every hook's `setup` with it | Runs once per run, before the first case, with `accounts: null`, since nothing is seeded on a custom server ([backend/test-framework.md](../backend/test-framework.md#the-runner)) | A setup that reads accounts guards on `null` |
| A backend path target (`npx omega test payments`) | Selected a suite whose path relative to `test/` started with the text, or the one file it named exactly | Selects every suite whose relative path CONTAINS the text, devkit's shared rule: `payments` selects `routes/payments/...` and `helpers/payments-meta...` alike ([backend/test-framework.md](../backend/test-framework.md#filtering-tests)) | A target that now selects more than you meant takes a longer path to narrow |
| How the backend test host boots the instance | `OMEGA_TEST_RUNNER` in the runner's env made `initialize()` skip the Firebase init, the function wiring, the server and Sentry | `initialize({ runnerHost: true })`, a boolean option (default `false`); no env name ([backend/index.md](../backend/index.md#the-consumer-entry)) | Code that set `OMEGA_TEST_RUNNER` to boot the instance as a test host passes `initialize({ runnerHost: true })`. A brand that only runs `npx omega test` needs nothing |

## 2026-10-02: one name says a test run is on ([#931](https://github.com/omegajs-dev/omega/issues/931))

- Look for: `OMEGA_TEST_MODE`, `OMEGA_TEST_RUNNER`, `OMEGA_CASE_RUNNER`.
- Write no `defineCases` file from this entry: that form is gone, so take each suite straight to the [2026-12-11 shape](#2026-12-11-every-suite-takes-describe-and-test-definecases-and-expect-are-gone-1159).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| How a process learns a test run is on | Two env names beside the one environment input: `OMEGA_TEST_MODE=true` (set by the backend test and emulator lanes; `envEnvironment()` resolved it to `testing`) and `OMEGA_TEST_RUNNER` (set by the backend test host and the desktop runner; it killed Sentry) | `OMEGA_ENVIRONMENT=testing`, set by every test lane in the child env it builds, and read by `isTesting()` from `@omega.js/config/environment`. `envEnvironment()` reads no test name: an already-set `OMEGA_ENVIRONMENT`, then `ENVIRONMENT=production`, then the development signals, else production. Sentry's test gate is `isTesting()` ([monitoring.md](monitoring.md#the-switches)) | A script, CI step or shell export that sets either sets `OMEGA_ENVIRONMENT=testing` instead; brand code that reads either calls `isTesting()` (`omega.isTesting()`, `ctx.isTesting()`). The extension test harness no longer sets a `globalThis.OMEGA_TEST_MODE` global: a background suite that read it calls `isTesting()`. A brand that only runs `npx omega test` needs nothing |
| devkit's runner marker | `OMEGA_CASE_RUNNER`, set by a runner so `defineCases()` knew a real runner was loading case files | Gone, with no successor: `defineCases()` reads no env var, and a case file registers its own cases only when it is the main module or runs under `--test`. A runner `require`s the file, so it is never main | None: a script that set it needs nothing, so drop the line |

## 2026-10-02: source maps ship in `dist` ([#1064](https://github.com/omegajs-dev/omega/issues/1064))

- Look for: nothing.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A production bundle's source map | None: `bundle()` wrote a map in a dev build only | A `<file>.js.map` beside every bundle and chunk in every mode, each `.js` ending in its `sourceMappingURL` comment. A web deploy publishes them with the site, public; the extension package and the desktop packager leave `*.map` out ([devkit](../devkit/index.md)) | None. A brand whose browser source must stay unreadable on its live site has no switch to turn them off |

## 2026-10-02: a user can link several accounts of one connection provider ([#1061](https://github.com/omegajs-dev/omega/issues/1061))

- Look for: by hand, every brand that connects accounts.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The stored connection record | `users/{uid}.connections.<provider>`: one record `{ type, token, identity, updated }` per provider | `users/{uid}.connections.<provider>.<identityId>`: the same record one level down, keyed by the account's `identity.id`, so a user can hold up to `connections.<provider>.max` accounts of a provider (default 1) ([connections.md](../backend/connections.md)) | Run the manager's `users` migration (`--execute`) BEFORE or WITH the backend deploy: it moves each one-level record under its `identity.id` and leaves a keyed provider alone. Until it runs, a user still in the old shape shows no linked account and can connect again; the migration keeps an account connected meanwhile, and drops the old record when that account is the same identity. A legacy record with no `identity.id` has nothing to key it under and is dropped, one log line naming the uid and the provider (the audit run lists them first). Brand code that reads `connections.<provider>.token` reads `connections.<provider>.<identityId>.token` |
| `status`, `refresh` and `DELETE` on `/omega/user/connections` | `provider` alone named the one record | `provider` plus `id` (the identity id). Without `id`, the one account a user holds serves the call; several answer a 400 naming `id`, and `status` lists them all as `{ connections: [{ id, identity, status }] }` | A brand page or service that calls these for a provider whose `max` is above 1 passes `id`. One-account brands need nothing |

## 2026-10-02: the edge service owns the zone's Cloudflare Web Analytics ([#1070](https://github.com/omegajs-dev/omega/issues/1070))

- Look for: by hand, every brand with a domain at Cloudflare.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Cloudflare Web Analytics on the brand zone | A dashboard switch only; the manager never touched it | `edge.providers.cloudflare.webAnalytics.enabled`, default `true`, reconciled by the edge service's `web-analytics` operation. The first manage run of a brand whose zone has no Web Analytics site CREATES one with automatic install, so the zone starts injecting the beacon, which sits outside the consent gate. Every update sends `auto_install: true`, so a site set up for a hand-installed snippet becomes an automatic one ([edge.md](../manager/edge.md)) | A brand that must not carry the beacon sets `edge.providers.cloudflare.webAnalytics.enabled: false` in `config/omega.json5` before its next manage run. Give `CLOUDFLARE_TOKEN` "Account Settings", or the operation fails and names it |

## 2026-10-02: the backend refuses a connection provider that is not enabled ([#1071](https://github.com/omegajs-dev/omega/issues/1071))

- Look for: by hand, every brand that connects accounts.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| `connections.<provider>.enabled` | Decided only whether the account page offered the provider's card; the backend never read it, so a brand page could drive `authorize`, `tokenize` and `refresh` for a provider that resolved `false` | The backend refuses `authorize`, `tokenize` and `refresh` with a 400 naming the key to set when the resolved value is `false`, and the five packaged providers (Google, Discord, Spotify, Twitch, Kick) resolve `false` by default. `status` and the delete still answer ([connections.md](../backend/connections.md)). Affects a brand that set a packaged provider's `CONNECTIONS_<PROVIDER>_*` credentials, never set `enabled: true`, and drives the routes from its own page | Set `connections.<name>.enabled: true` in `config/omega.json5` for every packaged provider the brand uses. A brand's own provider needs nothing: it is on unless its entry sets `false` |

## 2026-10-02: Firestore and messaging load on first use ([#1062](https://github.com/omegajs-dev/omega/issues/1062))

- Look for: `omega.firebaseFirestore`, `omega.firebaseMessaging`.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The client's Firestore instance | `omega.firebaseFirestore`, a sync getter filled at boot | `await omega.loadFirebaseFirestore()`: one memoized promise of the instance, the SDK imported on the first call (the emulator connected inside it on a local stack). It rejects on a page with no Firebase app, so gate on `omega.firebaseApp` first ([client architecture](../client/architecture.md#what-boot-loads-and-what-waits-for-first-use)) | In page code, replace each `omega.firebaseFirestore` read with `await omega.loadFirebaseFirestore()` inside an async function, and a truthiness check on it with `omega.firebaseApp`. The `omega.firestore` wrapper needs no change |
| The client's Messaging instance | `omega.firebaseMessaging`, a sync getter filled at boot (null without service worker or push support) | `await omega.loadFirebaseMessaging()`: one memoized promise of the instance, null without service worker or push support. `omega.notifications.isSupported()` stays sync | Replace each `omega.firebaseMessaging` read with `await omega.loadFirebaseMessaging()`, gated on `omega.firebaseApp`; a support check reads `omega.notifications.isSupported()` |

## 2026-10-02: a seo item's token is named, never written ([#1059](https://github.com/omegajs-dev/omega/issues/1059))

- Look for: `token: 'env:`, `token: "env:`; by hand, every brand whose search content at GitHub has an author with a token.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A seo content item's token override | `author: { token: 'env:GH_SOCK' }` (or a literal token) on an item of `seo.github.content` | `author: { tokenEnv: 'GH_SOCK' }`: the NAME of a `.env` variable, read from the environment by the seo walk, which fails the item when it is unset. The loader reads `config/seo.json5` as the `seo` section, so the strict schema refuses `seo.github.content[<i>].author.token` at load, and the secret check refuses it in either file | Run `npx omega migrate --execute` at the brand root: it moves each `env:` value to `author.tokenEnv` in `config/omega.json5` and `config/seo.json5`. A literal token is refused and left in place: put it in `.env` as a variable and write `author.tokenEnv: "<NAME>"` by hand |

## 2026-10-01: the repo block's owner key is `repo.owner` ([#1041](https://github.com/omegajs-dev/omega/issues/1041))

- Look for: `provider: 'github', org`, `--org=`; by hand, every brand that names a GitHub owner in its config.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The repo block's owner | `repo: { provider: 'github', org: 'Acme-Org' }` | `repo: { provider: 'github', owner: 'Acme-Org' }`: a GitHub user or org, GitHub's own word for it. The strict schema refuses `repo.org`, naming `npx omega migrate` | Run `npx omega migrate --execute` at the brand root: it moves `repo.org` to `repo.owner` |
| `omega onboard`'s owner flag | `--org=<owner>` | `--owner=<owner>`; `--org` is no flag at all, so it writes no `repo` block | Type `--owner` where a script passed `--org` |
| A seo content item's owner override | `org` on an item of `seo.github.content` | `owner` on the item. The strict schema refuses `seo.github.content[<i>].org`, naming `npx omega migrate`, at load, in `config/omega.json5` and in the `config/seo.json5` sidecar alike | Run `npx omega migrate --execute` at the brand root: it moves each item's `org` to `owner`, in `config/omega.json5` and in `config/seo.json5` |

## 2026-10-01: a default desktop format owes its keys ([#1035](https://github.com/omegajs-dev/omega/issues/1035))

- Look for: by hand, every brand with a desktop app.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| `SNAPCRAFT_STORE_CREDENTIALS` on a desktop target | Owed only when the config wrote `platforms.linux.formats.snap`, so a defaulted snap owed nothing and the build skipped it quietly | Owed whenever the target ships the snap, which is on by default: `omega manage` asks for it, and `omega publish` and the deploy's secrets check refuse without it, naming `platforms.linux.formats.snap` | Set the key (`snapcraft export-login -`, or `npx omega manage --service publishing`), or turn the format off with `platforms.linux.formats.snap: false` (or `platforms.linux: false`) |
| `WIN_EV_TOKEN_PATH` and `WIN_CSC_KEY_PASSWORD` on a desktop target | Owed only when the config wrote `platforms.windows.signing.strategy: 'self-hosted'` | Owed whenever the target ships the Windows installer (`platforms.windows.formats.nsis`, on by default) and signs it self-hosted, the default strategy | Set both keys, pick another `platforms.windows.signing.strategy` (and its own keys), or turn the installer off with `platforms.windows.formats.nsis: false` (or `platforms.windows: false`) |

## 2026-10-01: the omega plugin comes from GitHub, never from the manager package ([#1028](https://github.com/omegajs-dev/omega/issues/1028))

- Look for: `manager/claude-plugin`; by hand, every computer without the omega plugin from GitHub.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A brand's committed `.claude/settings.json` | The `omega` marketplace as a `directory` source at `./node_modules/@omega.js/manager`, `omega@omega` on | `"omega@omega": true` alone, with no marketplace entry, since [2026-12-14](#2026-12-14-the-omega-plugin-has-one-name-and-omega-never-moves-a-machines-omega-marketplace-1318-1313) ([agent-docs.md](agent-docs.md#the-omega-plugin-reaches-every-machine-from-the-right-place)) | None: the next `npx omega manage` or `npm start` heals the file. Commit the change it makes |
| What the `@omega.js/manager` tarball carries | `claude-plugin/` and `.claude-plugin/marketplace.json`, so a brand's sessions loaded the plugin from `node_modules` | Neither: the package ships `AGENTS.md`, `bin/`, `dist/` and `docs/` only, and a machine installs the plugin from GitHub | Once per machine, accept the onboarding offer, or run `claude plugin marketplace add omegajs-dev/omega && claude plugin install omega@omega`. Any hand-written path into `node_modules/@omega.js/manager/claude-plugin/` no longer resolves |

## 2026-10-01: onboard picks the website alone by default ([#1030](https://github.com/omegajs-dev/omega/issues/1030))

- Look for: by hand, every script that makes a brand with a backend.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| `omega onboard`'s default targets | The website and the backend: Enter, or a run with no `--targets`, wrote both | The website alone; `--targets=none` writes a brand with no target, and a rerun inside a brand adds the targets it lacks | None for an existing brand. A script that runs `omega onboard` and expects a backend passes `--targets=web,backend`; the same rerun inside a brand adds the backend it lacks |

## 2026-09-30: the registrar and mailbox provider sets are closed ([#1015](https://github.com/omegajs-dev/omega/issues/1015))

- Look for: by hand, every brand that names a mailbox provider.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The mailbox provider key, `domain.email.providers.<id>` | Any key loaded; one the manager did not know built no MX or SPF records and left Email Routing off, silently | Exactly the rows of the manager's registry, `services/domain/lib/providers.js`: `cloudflare`, `squarespace`, `privateemail`. Any other key fails the load naming `npx omega migrate` | Rename the key to the provider that actually serves the domain's mail, or delete the entry to choose none (the MX/SPF records and Email Routing stay off, as the unknown key left them) |
| The registrar key, `domain.providers.<id>` | Only `namecheap` loaded; `squarespace` failed the load | `namecheap` and `squarespace` both load, the registry's two registrars; any other key still fails | None: a brand whose Squarespace registrar failed the load now loads and gets manual nameserver guidance |

## 2026-09-30: a one-time price is `prices.once`, and only that ([#849](https://github.com/omegajs-dev/omega/issues/849))

- Look for: by hand, every brand that sells something once.
- The key is `unitAmount` today, in whole cents: `unitAmount: { once: 4999 }`. The config refuses `prices` since [2026-12-29](#2026-12-29-amounts-are-whole-numbers-and-a-brand-sells-in-its-own-currency-1715-1712), and `omega migrate --execute` turns one into the other.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A product's one-time price in `payment.products[].prices` | `prices.amount` on any product, or a cadence key such as `prices.monthly` on a `type: 'one-time'` product: the checkout page read both as fallbacks, and every backend reader took `once` alone, so the page priced a purchase the backend then refused | `unitAmount: { once: 4999 }` on a one-time product; a subscription prices its cadences (`daily`, `weekly`, `monthly`, `annually`) and carries no `once`. The config validator refuses `amount` or any cadence key on a one-time product (naming `once`), and `once` or `amount` on a subscription (naming the cadence keys) | Rename the key to `once` on each one-time product. `npx omega migrate --execute` at the brand root moves an `amount` to `once` for you; a cadence key on a one-time product is renamed by hand, and an `amount` on a subscription is deleted by hand (migrate moves it to `once`, which the load then refuses) |

## 2026-09-30: a target's test/README.md is marker-merged ([#843](https://github.com/omegajs-dev/omega/issues/843))

- Look for: by hand, every brand with notes of its own in the test README of a target.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A backend, desktop or extension target's `test/README.md` | Copied once on the first verb and never touched again, so a framework fix to it never reached an existing project | The marked file: the framework's text under `<!-- ========== Default Values ========== -->`, rewritten from the framework's `src/defaults/test/README.md` on every verb; your own notes under `<!-- ========== Custom Values ========== -->`, verbatim. The next verb converges an unmarked copy: a line today's framework text carries goes, and every other line lands under Custom in order. A code block or a table of your own lands whole, and a heading stays with a section that is all yours | Before the next verb, move a note you wrote INSIDE a framework paragraph or table (an extra row in the layout table, say) into a paragraph of its own: the converge keeps it, but lifted out of its table. After it, delete an older framework text that landed under Custom ([2026-12-17](#2026-12-17-omega-stops-cleaning-up-text-an-older-omega-wrote-1366)) |

## 2026-09-30: the backend and the router have exports maps ([#1009](https://github.com/omegajs-dev/omega/issues/1009))

- Look for: `@omega.js/backend/dist/`; by hand, every brand that loads a file from inside the MCP router's package.

`@omega.js/backend` and `@omega.js/mcp-router` declare an `exports` map in the siblings' shape, so a path the map does not name throws `ERR_PACKAGE_PATH_NOT_EXPORTED`. The backend's doors are `.`, `./test`, `./config`, `./lib/email-constants`, `./lib/mcp-utils`, `./cli`, `./ensure-target`, `./migrate` and `./package.json`; any other deep require moves to its door (`dist/mcp/utils.js` is `./lib/mcp-utils`).

- Write no `defineCases` file from this entry: that form is gone, so take each suite straight to the [2026-12-11 shape](#2026-12-11-every-suite-takes-describe-and-test-definecases-and-expect-are-gone-1159).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A backend case file's `defineCases` | `const defineCases = require('@omega.js/backend/dist/vendor/devkit/test/define-cases.js');` | `const { defineCases } = require('@omega.js/backend/test');`, the public test API, the door desktop and extension have | Rewrite that line in every file under the target's `test/`, the three scaffolded `test/unit/` skeletons included (they are copied once, so the new form reaches only a new project) |
| The backend deploy workflow's `.env` writer | `require("@omega.js/backend/dist/vendor/config/env.js")` | `require("@omega.js/backend/config")` | None: the workflow is framework-owned and re-rendered on the next verb |
| A desktop or extension case file's export | A bare `module.exports = { ... };` | `const { defineCases } = require('@omega.js/desktop/test');` (or `@omega.js/extension/test`), then `module.exports = defineCases({ ... });`, the backend's form | Wrap every case file under the target's `test/` by hand; `test/_init.js` and other `_`-prefixed helpers stay as they are. The extension's scaffolded `test/boot/externally-connectable.test.js` is copied once, so the wrapped form reaches only a new project. A bare file still runs under `omega test`, since the wrapper hands the spec back unchanged; what it lacks is the loud failure when `node --test` loads it, which otherwise reports a hollow pass |

## 2026-09-29: one AGENTS.md shape, and marker sections in every mixed file ([#999](https://github.com/omegajs-dev/omega/issues/999), [#1000](https://github.com/omegajs-dev/omega/issues/1000))

- Look for: by hand, every brand with lines of its own in a file that omega writes too.

Every framework-written file holding framework lines and your lines speaks the one marker grammar: a `Default Values` section the framework rewrites on every run, then a `Custom Values` section kept verbatim, which is only its marker line in a fresh file.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A project root's `AGENTS.md` (a brand root, or one framework used alone) | A brand root: line 1 imported `node_modules/@omega.js/manager/AGENTS.md`, then a generated `# <name>: brand notes` heading. A standalone project: the framework's long template, marker-merged | The marked file: `<!-- ========== Default Values ========== -->`, the import, then `<!-- ========== Custom Values ========== -->` and your notes. No generated heading. The next verb (the next manage at a brand root) converges an unmarked file: the manager import goes, every other line lands under Custom in order | At a brand root, delete an old `# <name>: brand notes` heading and old boilerplate from under Custom ([2026-12-17](#2026-12-17-omega-stops-cleaning-up-text-an-older-omega-wrote-1366)). A standalone project adds `@omega.js/manager` as a dev dependency so the import reaches the framework docs ([agent-docs.md](agent-docs.md#supported-shape)) |
| A brand target's `AGENTS.md` | None scaffolds; a copy carrying notes is kept with a warning | Unchanged: none scaffolds, a copy with nothing of yours is removed, a copy carrying notes is kept with a warning | Move those notes under the Custom marker of the brand root's `AGENTS.md`, then delete the target's copy |
| The brand root and company tree `.gitignore` | Unmarked; the manage walk only appended the entries it found missing, so a line the framework retired never left | The marked file: the framework's list under `Default Values`, rewritten every manage; your ignores under `Custom Values`. The next manage converges an unmarked file: the framework's lines and their old headers go to Default, every other line lands under Custom, nothing duplicated | None. Afterwards, put an ignore of your own under `Custom Values`: a line typed into the Default section is rewritten away |
| A target's `.gitignore` Custom section | Shipped with boilerplate under the marker (`# Add your custom ignore patterns below this line`, `# ...`, desktop's `# Add your own ignores below. ...`) | Only the marker line in a fresh file. An existing Custom section stays verbatim, boilerplate included | Delete the boilerplate lines by hand ([2026-12-17](#2026-12-17-omega-stops-cleaning-up-text-an-older-omega-wrote-1366)) |
| The brand root and company tree `.env` | The canonical groups and `# KEY=` placeholders with no markers; a key the framework retired was never removed | The marked file: the groups and placeholders under `Default Values`, rewritten every manage with every set value kept on its key's line; your keys and notes under `Custom Values`, verbatim. The next manage converges an unmarked file: a key the framework does not know and every comment of yours land under Custom in order, except a comment directly above a framework key, which goes with the Default rewrite | Before the next manage, move any hand comment above a framework key under `Custom Values`. Fix any line manage reports "left as-is" (a line dotenv reads another way, such as `KEY: value`) |
| A web target's `.gitattributes` | Unmarked, written once and never healed | In a brand the file is the brand root's. A website used alone has the marked file at its own root, your lines under Custom; the next verb converges the old one | [The 2026-12-24 section](#2026-12-24-content-needs-no-test-and-a-websites-deploy-names-a-dead-link-1522) |

## 2026-09-27: one dev verb on every framework, one test entry on the backend ([#983](https://github.com/omegajs-dev/omega/issues/983))

- Look for: `test:static`, `test/_unit`, `_helpers/connect-trap`; by hand, every brand with a backend.
- Write no `defineCases` file from this entry: that form is gone, so take each suite straight to the [2026-12-11 shape](#2026-12-11-every-suite-takes-describe-and-test-definecases-and-expect-are-gone-1159).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A target's `start` script | web `omega dev`; backend `omega serve`; desktop and extension `omega clean && npm run gulp --` | `omega dev` on every framework target, derived from the verb table's `dev` row. Desktop's and extension's `dev` is clean, then the gulp default task, with the `--` flags forwarded; the backend's is the full emulator suite | None: every verb and the manage walk rewrite `start` |
| The brand-root `omega dev` legs | web `npm run start`, backend `npm run emulator`, desktop and extension `npm run start`, a custom target its `start` | Every target's own `npm run start`; a selected target with no `start` script is skipped in one loud line | None |
| The backend's `emulator` and `test:static` scripts | `emulator` ran `omega emulator`; `test:static` ran `node --test` over `test/_unit` with `test/_helpers/connect-trap.js` preloaded | Gone. `omega emulator` stays a verb, and `npm start` (`omega dev`) boots the same suite. `omega test` is the one test entry: it runs `test/unit/` with the rest, under the runner's own connect trap (loopback only; stood down under `--extended` and `--lane=`) | Delete `emulator` and `test:static` from the backend target's `package.json` (the walk never deletes a key). Move `test/_unit/` to `test/unit/`, convert each file from `node:test` to a runner case file (`module.exports = defineCases({ type: 'group', tests: [{ name, run(context) }] })`, with `defineCases` from `@omega.js/backend/test`; the new skeletons show the shape), and delete `test/_helpers/connect-trap.js` |
| A custom-server backend's `test` and `dev` | `omega test` refused; `test` was a brand-owned script | `omega test` runs the discovered suites with no emulator boot, health check or account setup, and `test` is framework-owned again (`omega test`); `omega dev` refuses, so `start` and `deploy` are the brand's scripts | None: the walk writes `test`. A brand-written `test` is rewritten to `omega test` |

## 2026-09-27: a verb runs in a target of one of its owners ([#985](https://github.com/omegajs-dev/omega/issues/985))

- Look for: `OMEGA_ROOT_DISPATCH`, `test:emulator`, `"publish": "omega publish"`, `"release": "omega release"`.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Where a verb runs | Every verb refused below a root; only a child carrying the `OMEGA_ROOT_DISPATCH` env marker ran there | Inside a target, a verb its framework owns runs in place (`npm test`, `npm start`, `npx omega build`); a brand-wide verb, one only the manager owns, refuses there and prints `cd <brandRoot> && npx omega <verb>`, except a verb that needs no brand (`status`, `onboard`), which runs the manager there. Framework source (`packages/*`) is never a target and still refuses every verb. The marker is gone: nothing sets or reads it | Drop `OMEGA_ROOT_DISPATCH` from any script or hand-written workflow; the generated workflows lose it on the next verb |
| The brand-root fan-out | A framework target ran its framework's bin by path; a custom target, and a custom-server backend's `deploy` / `test`, ran `npm run <verb>` with no flags | Every target runs its own `npm run <verb>`. Only the framework's own script, exactly `omega <verb>`, hears the brand's flags and scope after `--` (a deploy's `--snapshot=<sha>` included); a brand-owned script (a custom target's, a custom-server backend's) runs bare, and under `--dry-run` it stops at the plan | None |
| A framework target's scripts | Each framework's hand-typed `projectScripts` | One `"<verb>": "omega <verb>"` per fan-out verb (`fanout: 'each'`) the framework owns, derived from the verb table, with the scripts the table cannot derive merged over them | None to write them: every verb and the manage walk do. The walk never deletes a key, so delete the ones no framework writes any more by hand: `publish` and `release` from a desktop target (`npx omega publish` / `release --target=<name>` at the brand root replace them) |
| A single-target command at the brand root (`firestore:set`, `emulators`, `launch`, ...) | The picked target's framework bin | Unchanged: the picked target's framework CLI with the argv as typed, never a script; on a custom target it steps aside in one line instead of refusing | None |
| The backend's test scripts | `test` was the static lane (`node --test` over `test/_unit`), `test:static` ran `npm test`, `test:emulator` ran `omega test` | `test` is `omega test` like every framework's, `test:emulator` is gone, and so is `test:static` since [the note of the same day](#2026-09-27-one-dev-verb-on-every-framework-one-test-entry-on-the-backend-983); `projectScriptsCustomOwned` is gone (the backend derives the list), and in custom mode `test` is the brand's: a custom-server backend with no `test` script of its own is skipped, loudly, by the brand-root `omega test` | Delete `test:emulator` and `test:static` from the target's `package.json`: `npm test` runs every suite |

## 2026-09-26: two switches, two names ([#946](https://github.com/omegajs-dev/omega/issues/946))

- Look for: `omega update --apply`, `omega outdated`; by hand, every brand with a script that updates omega.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| `omega update` | A bare run reported; `--apply` installed the safe set; `outdated` and `out` were aliases | A bare run installs the safe set, like every verb that acts by default; `--dry-run` reports and installs nothing; the `outdated` and `out` aliases are gone | Drop `--apply`; a script that relied on a bare report adds `--dry-run`, and `omega outdated` / `omega out` become `omega update --dry-run` |
| The report and do-it switches | `--apply` (update's install) and `--check` (a web flag nothing read) beside `--dry-run` and `--execute` | Two names: `--dry-run` shows the plan on a verb that acts by default (deploy, manage, build, clean, install, onboard, pipeline, devlog, update), `--execute` does the work on a verb that reports by default (`omega migrate`, the manager's `--migration=<name>` lane) | Spell the switch the verb's way; no CLI declares `--apply` or `--check` any more |

## 2026-09-26: the schema is strict, and `omega migrate` owns every old name ([#859](https://github.com/omegajs-dev/omega/issues/859))

- Look for: `RETIRED_KEYS`, `findRetiredKeys`, `assertNoRetiredEnvKeys`; by hand, every brand with a key of its own in its config, or from an old framework.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A config key no rule declares | A WARNING on the load ([#636](https://github.com/omegajs-dev/omega/issues/636)), and a retired name was its own error naming the replacement | An ERROR at any level, one line per path, naming `npx omega migrate`; a retired name fails exactly the same way, and a section with typed keys is closed, so a typo inside it fails too. Documented override blocks (`targets.desktop.electronBuilder`, `windows`, `cdp`, `fileAssociations`, `protocols`, `targets.backend.mcp.authUrl`) and the `client` settings bag stay open ([config.md](config.md#validation)) | Run `npx omega migrate` at the brand root and `--execute` what it converts; delete every custom key of your own (a key nothing reads has no place in omega.json5) |
| A retired `.env` key | A `.env` layer still carrying one FAILED the load | The `.env` layer is open: the line is unread, and `omega migrate` names it by NAME (never a value); `--execute` renames an env-side rename in place | Run `npx omega migrate --execute`, then move or delete what it leaves due |
| The retired tables | `@omega.js/config` exported `findRetiredKeys`, `RETIRED_KEYS`, `RETIRED_PATHS`, `RETIRED_ENV_KEYS`, `findRetiredEnvKeys`, `assertNoRetiredEnvKeys` | Gone from config: they are the migrate verb's rule set, `@omega.js/manager`'s `src/migrate/`, and nothing else reads them | A script that imported them runs `npx omega migrate` instead |
| The retired `.omega/company.json` stamp | A run that found one warned once | Nothing reads it and nothing warns: running code carries no legacy check | `rm .omega/company.json` in every brand ([the 2026-09-12 section](#2026-09-12-one-company-key-and-a-company-tree-inside-the-parent-677)) |
| The UJM converter's passthrough | An unrecognized `_config.yml` section, `permalink`, `pagination`, `defaults`, `generators` and the UJM-json `distribute` / `workflows` rode to `targets.web` | Dropped with a note per path, so a converted config always loads | Carry anything that still matters by hand |

## 2026-09-26: one root `omega migrate` ([#885](https://github.com/omegajs-dev/omega/issues/885))

- Look for: `omega migrate --dry-run`, `omega migrate --check`; by hand, every brand with a script that runs a migration.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The brand-root `omega migrate` | A bare run deleted the retired config keys; `--dry-run` printed the plan | A bare run REPORTS and writes nothing, exiting 1 while a step is due; `--execute` converts. It converts the brand config first, then runs every target's own migration (`--target=` narrows the walk), and ends on the path of this register | Add `--execute` wherever a script meant to convert; drop `--dry-run` |
| A framework's own `migrate` | `npx omega migrate` (and `--check` / `--dry-run`) in a web, backend or extension project: the UJM conversion, the bare-require report, the hook-layout move | Gone from every framework CLI: each is a leg of the brand-root verb, `npx omega migrate --target=<name>`. The backend's `migrate:rules` and `migrate:markers` are unchanged | Run the brand-root form; a standalone legacy project joins a brand first |
| The web leg's library option | `runMigration(root, { check: true })` reported, `runMigration(root)` wrote | `runMigration(root)` reports, `runMigration(root, { execute: true })` writes; `migrateTarget(root, { execute })` answers `{ due, changed, errors }` | Flip the option in any script that calls the library |

## 2026-09-26: every verb runs at a root ([#863](https://github.com/omegajs-dev/omega/issues/863))

- Look for: by hand, every brand with a script or a note that links omega inside a target.
- **Only the row on the link still asks for a step.** Since [a day later](#2026-09-27-a-verb-runs-in-a-target-of-one-of-its-owners-985) a verb runs inside a target again, when the target's framework owns it. So `cd targets/<target> && npx omega <verb>` may stay in a script.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Where a verb runs | `cd targets/<target> && npx omega <verb>`, or `npx omega test` inside `packages/<framework>` | At the root: `npx omega <verb> --target=<target>` at the brand root, `npx omega test --target=<package> framework:` at the monorepo root; inside any subfolder the verb refuses and prints that root form | Run it from the root with `--target=`; a script or alias that `cd`s into a target first drops the `cd` and adds the picker |
| The link flip | `npx omega i local` / `npx omega i live` in any target: web, backend, desktop and extension each carried an `install` command | `npx omega i local` / `npx omega i live` at the brand root: the manager's own verb, one call for the whole tree; no framework has an `install` command, so a standalone project has no link verb | Run it at the brand root; drop any per-target `i local` from scripts and notes |
| A framework verb the manager has no command for | Run inside the target that owns it (`cd targets/web && npx omega translate`) | Passed through from the brand root: `npx omega translate --target=web`, every arg after the verb forwarded as typed; a single-target verb (`launch`, `emulator`, `firestore:get`, ...) needs exactly one `--target=` | Add the picker at the brand root ([../manager/brand.md](../manager/brand.md) § Verbs lists every verb) |

## 2026-09-25: one runtime shape on every package ([#945](https://github.com/omegajs-dev/omega/issues/945))

- Look for: `new (require('@omega.js/`, `import Manager from '@omega.js/`, `omega from '@omega.js/client'`, `omega.library()`, `omega.auth()`, `omega.utilities()`, `omega.firestore()`, `omega.dom()`, `omega.sentry()`, `auth.account.`, `new FormManager('`, `ctx.Manager`, `ctx.settings`, `EventMiddleware`, `/backend-manager/`; by hand, every brand older than this note.
- Write no `inspect` body from this entry: it and `expect` are gone, so take each desktop suite straight to the [2026-12-11 shape](#2026-12-11-every-suite-takes-describe-and-test-definecases-and-expect-are-gone-1159).

Every package's default export is ONE ready-made instance, `omega`, and a consumer never
writes `new`. `initialize(options)` returns that instance on every surface; on the async
surfaces `omega.ready` is the same promise, so a module that did not call it can still await
it. The class is exported by name (`Omega`) for tests only. Accessors are properties, never
zero-arg methods. `auth.user` is always a `User` from `@omega.js/account`: the stored account
document as own fields, the derived facts as getters, and a signed-out `User` (`authenticated`
false, `plan` basic) instead of null. The `@omega.js/manager` package, its `omega manage` verb
and its banners keep their names.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Backend consumer entry (`src/index.js`) | `const Manager = (new (require('@omega.js/backend'))).init(exports, { … });` then `const { functions } = Manager.libraries;` | `const omega = require('@omega.js/backend');`, then `omega.initialize({ … });`, and `module.exports = omega.functions;` as the file's last line | Rewrite the two lines and add the export line. A function of your own joins the map before it: `omega.functions.items = omega.firebase.functions.region(omega.project.resourceZone).https.onRequest((req, res) => omega.routes.run('items', { req, res }));` |
| Desktop consumer entries (`src/main.js`, `src/preload.js`, each `src/assets/js/components/<view>/index.js`) | `new (require('@omega.js/desktop/main'))().initialize()`, or a `manager` instance destructured after `initialize()` | `const omega = require('@omega.js/desktop/main');` (or `/preload`, `/renderer`), then `omega.initialize().then(() => { const { logger, windows } = omega; })` | Rewrite each entry; every `manager.` becomes `omega.` |
| Extension contexts (`background`, `popup`, `sidepanel`, `options`, `page`, `content`, `offscreen`) | `import Manager from '@omega.js/extension/popup'; const manager = new Manager(); await manager.initialize();`, with the client read as `manager.omega` | `import omega from '@omega.js/extension/popup'; await omega.initialize();`: the instance IS the runtime, and the four page contexts carry the client's modules on it (`omega.auth`, `omega.storage`, `omega.bindings`) | Rewrite each context's entry and drop the `omega` destructure. The bare `@omega.js/extension` import is no longer a context (it is the build-time `{ version, build }` entry): import the context entry |
| Web service worker (`src/service-worker.js`) | `import Manager from '@omega.js/web/service-worker'; const manager = new Manager(); manager.initialize()` | `import omega from '@omega.js/web/service-worker'; omega.initialize()`; the framework file is `sw/omega.js` | Rewrite the three lines |
| Web page, layout, section and global modules | `export default ({ manager, options }) => { }`, and `import omega from '@omega.js/client'` for the client | `export default async ({ omega, options }) => { }`; a module that needs the instance outside that call imports `@omega.js/web/runtime` | Rename the argument, and repoint every `@omega.js/client` default import at `@omega.js/web/runtime` |
| A theme's `_theme.js` | A side-effect module: its initializers ran on import | `export default async ({ omega, options }) => { }`, which the host calls with the booted instance | Move the theme's initializers into the default export |
| Web page features | `omega.library().showExitPopup()` and the rest of the `omega.library()` / `omega._library` bag | Properties of the web instance: `omega.appearance`, `omega.shell`, `omega.motion`, `omega.exitPopup.show()` (`exitPopup` is null when the popup is off) | Rewrite each `omega.library()` read to the property |
| Client accessors | `omega.auth()`, `omega.utilities().escapeHTML(x)`, `omega.firestore()`, `omega.bindings()`, `omega.storage()`, `omega.dom()`, `omega.sentry()`, and the rest | `omega.auth`, `omega.utilities.escapeHTML(x)`, `omega.firestore`, `omega.bindings`, `omega.storage`, `omega.dom`, `omega.sentry` | Drop the `()` after every module name; a missed site throws `is not a function` |
| `@omega.js/client` default export | A live singleton, imported anywhere | The base class `Omega` and no instance: web, the extension page contexts and the desktop renderer each export the one instance | Import the instance from the host framework (`@omega.js/web/runtime`, the extension context, `@omega.js/desktop/renderer`), never from `@omega.js/client` |
| The signed-in user | `auth.getUser()` (the Firebase profile, or null), `auth.isAuthenticated()`, `auth.resolveSubscription(account)` | `auth.user`, a `User`: `authenticated`, `uid`, `email`, `plan`, `active`, `trialing`, `cancelling`, `everPaid`, the stored fields (`user.roles`, `user.subscription`), and `user.profile.{displayName,photoURL,emailVerified}` | Replace each call with the property. A `if (user)` check reads `user.authenticated`, since `auth.user` is never null. `auth.getUser()` is another call today: a promise of that `User` |
| The auth listener state | `auth.listen((state) => …)` with `{ user, account, resolved, accountDenied }` | `{ user, denied }`: `user` is the one `User`, `denied` is true only when rules refused the account read. `auth.reload()` re-reads the account and resolves with the new state | Read `state.account.*` and `state.resolved.*` off `state.user`, and `state.accountDenied` as `state.denied` |
| Bindings | Three roots: `auth.user` (the Firebase profile), `auth.account.*` and `auth.resolved.*` | ONE root, `auth.user`: `auth.user.plan`, `auth.user.active`, `auth.user.roles.admin`, `auth.user.profile.displayName`, `auth.user.profile.photoURL`. `usage` stays its own root | Rewrite each `data-omega-bind`: `auth.account.x` and `auth.resolved.x` read `auth.user.x`, `auth.user.displayName` reads `auth.user.profile.displayName`, and `@show auth.user` reads `@show auth.user.authenticated` |
| `FormManager` | `new FormManager('#form', options)`, the class importing the singleton | `new FormManager(omega, '#form', options)` | Pass the instance first |
| Click triggers | `registerTrigger('name', handler)` from `@omega.js/client/modules/triggers.js` | `omega.triggers.register('name', handler)` | Rewrite each registration; the class stays `omega-<name>` |
| Extension auth page and messaging | `openAuthPage()`; `messenger.onMessage = (message, sender, sendResponse) => { }`; `messenger` absent in background and offscreen | `omega.auth.signIn()`; `messenger.onMessage(handler)`, which returns the unsubscribe; `messenger` on every context, and background's `omega.auth.user` built from the whole account document | Rewrite the call and every `onMessage` assignment |
| Desktop main auth | `manager.omega` (the client bridge): `getCurrentUser()`, `onAuthChange(fn)`, `getResolvedPlan()`, `getResolvedRoles()` | `omega.auth`: `.user` (a `User` built from the whole account document), `.listen(fn)`, `.signIn()`, `.signOut()`, `.getIdToken()` | `getCurrentUser()` reads `omega.auth.user`, `onAuthChange` is `listen`, and the plan and roles read `omega.auth.user.plan` and `omega.auth.user.roles` |
| Desktop renderer | `manager.omega` for the client; `manager.storage` and `window.desktop.*` for the main process | The renderer instance extends the client (`omega.auth`, `omega.firestore`); everything that crosses to main is `omega.desktop.{ipc,storage,theme,fontawesome,autoUpdater,analytics,context,usage,remoteConfig}`. `omega.storage` is the page store; the app store is `omega.desktop.storage` | Read the client off the instance, and the app store as `omega.desktop.storage` |
| Desktop integrations (`src/integrations/<tray,menu,context-menu>/index.js`) | `module.exports = ({ manager, tray }) => { }` | `module.exports = ({ omega, tray }) => { }` (menu and context menu likewise) | Rename the argument |
| Desktop test harness | Boot `inspect` bodies received `{ manager, expect, … }`; the harness wrote `__EM_TEST__` lines on stdout | `{ omega, expect, … }`; the prefix is `__OMEGA_TEST__` | Rename the argument, and any grep of a run's stdout |
| Desktop logger export | `require('@omega.js/desktop/lib/logger')` | `require('@omega.js/desktop/build').logger(name)` at build time, `omega.logger` at runtime | Repoint the require |
| Build modules (`@omega.js/desktop/build`, `@omega.js/extension/build`) | `const Manager = new (require('@omega.js/extension/build')); Manager.getConfig();`; hook context `{ manager, projectRoot, mode }` | `const build = require('@omega.js/extension/build'); build.getConfig();` (no class, no `new`); hook context `{ build, projectRoot, mode }` | Rewrite each hook's require and its destructure |
| Backend route handler | `async ({ Manager, ctx, analytics, usage, user, settings, libraries, utilities }) => { }` | `async ({ ctx, omega, user, data, usage, analytics }) => { }`; everything in the list is also on `ctx` | Rename `settings` to `data`, `Manager` to `omega`; `libraries.admin` reads `omega.firebase.admin`, `utilities` reads `omega.utilities` |
| Backend event and cron handlers | Events `({ Manager, ctx, libraries, user, context, change, snapshot })`; cron `({ Manager, ctx, context, libraries })` | Events `({ ctx, omega, user, context, change, snapshot })`; cron `({ ctx, omega, context })` | Same renames as a route |
| Backend `ctx` | `RouteContext`: `ctx.Manager`, `ctx.getUser()`, `ctx.request.user`, `ctx.resolvedUser`, `ctx.settings`, `ctx.ref`, `ctx.constant.pastTime` | `Context`: `ctx.omega`, `ctx.user` (a `User`), `ctx.data`, `ctx.req` / `ctx.res`; request services built on first read: `ctx.usage`, `ctx.analytics`, `ctx.email`, `ctx.ai`, `ctx.metadata(doc)` | Rewrite each read. `ctx.constant.pastTime` has no replacement |
| Backend instance | `Manager.libraries.admin` / `.functions`, the factories (`Manager.User()`, `Manager.Usage()`, `Manager.Analytics()`, `Manager.Settings()`, `Manager.Utilities()`, `Manager.AI()`, `Manager.Email()`, `Manager.Metadata()`), `Manager.Middleware(req, res).run('items', options)` | `omega.firebase.admin` / `omega.firebase.functions` (the SDK; `omega.functions` is the exported map); the request services on `ctx` and the process services on `omega` (`omega.utilities`, `omega.email`, `omega.ai`, `omega.storage({ name })`); `omega.routes.run('items', { req, res }, options)` | A route never constructs a service: read it off `ctx` or `omega` |
| Backend events from a consumer's own trigger | `Manager.EventMiddleware(payload).run('users/on-create')` | `omega.events.run('users/on-create', payload)`: the dispatcher the framework's own triggers use; a relative name loads `<cwd>/events/<name>.js`, a leading `/` is verbatim | Rewrite each trigger: `.onCreate((user, context) => omega.events.run('users/on-create', { user, context }))` |
| Backend consumer routes | A consumer route rode `omega_api` at `/omega/<name>` and won over a framework route of the same name; `omega.run(name, req, res, options)` and `omega.runEvent(name, payload)` | `omega_api` and `/omega/*` serve only the framework's routes and the MCP endpoint. A consumer route is its own function, `omega.routes.run(name, { req, res }, options)` in the region `omega.project.resourceZone`, behind its own hosting rewrite at its own path (`/notes`); `omega.events.run(name, payload)` runs a trigger's handler. A consumer MCP tool's `path` is the path as served (`/notes`) | Give each route its own function and a `{ "source": "{/notes,/notes/**}", "function": "notes" }` rewrite after the `omega_api` one, repoint every caller from `/omega/<name>` to `/<name>`, prefix each consumer tool `path` with `/`, and rename `omega.run`/`omega.runEvent` |
| Backend `initialize()` options | `setupFunctionsIdentity`, and the test-runner switches `initialize`, `setupFunctions`, `setupServer`, `log` | `identity`; the switches are gone (the test runner passes `initialize({ runnerHost: true })`) | Rename `setupFunctionsIdentity`; delete the switches |
| Backend pipeline options | `setupSettings`, `includeNonSchemaSettings`, `parseMultipartFormData` | `validate`, `includeUnknown`, `parseMultipart` | Rename each option passed to `omega.routes.run()` |
| Config environment mixin | `attachTo(Manager)` / `attachEnvironment` from `@omega.js/config` | Each instance calls `getEnvironment()` and the three checks directly | Delete the mixin call |
| Removed outright (backend) | `functions/_legacy/` and the `setupFunctionsLegacy` option, `functions/wrappers/mailchimp/addToList.js`, `helpers/api-manager.js` (`ApiManager`), `helpers/roles.js` (`Roles`), `Manager.install()`, `Manager.debug()`, `self.interface`, `libraries.localDatabase` and `initializeLocalStorage`, `fetchStats`, `server-manager.js` | Gone | Delete every reference; `ctx.usage` covers what `ApiManager` counted |
| The `/backend-manager/*` URL alias | The router stripped the prefix, the edge worker forwarded it, and the `omega_api` hosting rewrite listed `/backend-manager` and `/backend-manager/**` | Gone: a call to the old prefix answers 404 | Repoint every caller at `/omega/*`, and drop the two sources from the brand's `firebase.json` rewrite |
| Removed outright (frontends) | Client `omega.library()` / `omega._library`; extension `openAuthPage()`, the `attachTo` mixins; desktop `manager.omega`, `wmBridge`, `./lib/logger`, `__EM_TEST__` | Gone; each row above names its replacement | Rewrite per the rows above |

## 2026-09-25: one request-schema system ([#823](https://github.com/omegajs-dev/omega/issues/823))

- Look for: `types: ['string'`, `types: ['number'`, `types: ['boolean'`, `types: ['array'`, `types: ['object'`, `schema-zod`; by hand, every brand whose backend has routes older than this note.

A route's schema file exports a function of the request and returns a plain field
declaration. ONE adapter turns that declaration into a zod schema and validates with it, so
zod is the only validator underneath and a schema stays a plain object until it runs: a split
on the plan, the query, the path or any other request fact is ordinary code
(`if (user.plan === 'pro') fields.limit.max = 200;`). Defaults still coerce and never reject.
The hand-rolled engine and the zod builder layer are both gone. The full vocabulary and the
split kinds: [schemas.md](../backend/schemas.md).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The schema function's argument | `({ ctx, user, data, method, headers, geolocation, client })` | `({ user, body, query, path, method, headers, geolocation })`: `user` is the caller's `User`, `body` and `query` are the raw parts (the route still receives their validated merge as `data`) | Read `data.x` as `body.x` or `query.x`, `user.subscription.product.id` as `user.plan`; a schema no longer reaches `ctx` or `client` |
| A field | `{ types: ['string'], default: '' }`, or a builder: `f.string({ default: '' })`, `f.number(…)`, `f.array(…)`, `f.passthrough(…)`, `f.multi(['string', 'number'], …)`, `f.any(…)` | `{ type: 'string', default: '' }`; `type` is one of `string number boolean array object any`, or a list of them | Rewrite each field; `f.passthrough` is `type: 'object'`, `f.multi(list)` is `type: list` |
| Nesting | A nested plain object, or `f.object({ … })` around the whole schema | The function returns the declaration itself; a nested object is `{ type: 'object', fields: { … } }`, array items are `of: { … }` | Return the map directly and wrap each nested group in `fields` |
| `required` | A boolean or a function (`required: () => isPremium`) | A boolean computed in the schema function (`required: isPremium`), never paired with `default` | Compute the condition before the declaration and assign the boolean |
| Path ids | A `default` computed from the request path, plus `min: 1` | `{ type: 'string', path: true }`, filled from the request path's trailing segments in declaration order | Replace the computed default with `path: true` |
| Field keys | `types`, `default`, `value`, `min`, `max`, `required`, `clean`, `sanitize`, `enum` | `type`, `default`, `value`, `min`, `max`, `required`, `clean`, `sanitize`, `enum`, plus `pattern` (a RegExp a sent value must match), `path`, `of` and `fields`; any other key throws, naming its dot-path | Rename `types` to `type`; nothing else to migrate |
| Removed | `helpers/schema-engine.js`, `helpers/schema-zod.js` and its `fields` builders, and a schema file exporting raw zod | Gone: `helpers/schema.js` is the one adapter | Delete the builder require from every schema file |

## 2026-09-14: the companion extension leaves `@omega.js/manager` ([#927](https://github.com/omegajs-dev/omega/issues/927))

- Look for: by hand, every computer whose Chrome loads the companion extension from the manager package.

The companion extension lived at `@omega.js/manager`'s `extension/`, a whole extension
project inside a published package: it carried another product's identity, shipped to no
store, and was cut from the npm tarball, which meant the router's `omega-extension` upstream
could not start on any install but a monorepo checkout. It is the **OMEGA Companion** now,
the OMEGA brand's own extension target (`omega-omega/targets/extension`, Chrome Web Store
lane), and its MCP bridge ships inside `@omega.js/mcp-router` at `servers/omega-extension/`.
The WebSocket contract is unchanged: port 9876, `OMEGA_EXTENSION_PORT` on the server side.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Where the companion extension comes from | `node_modules/@omega.js/manager/extension/`, built and loaded unpacked from inside the package | The OMEGA Companion on the Chrome Web Store, or `omega-omega/targets/extension/packaged/chrome/raw/` loaded unpacked | Load the new path (or the store listing once it exists) at `chrome://extensions`, and drop any script that built the manager's `extension/` tree. The `omega-extension` MCP upstream needs no manager on disk at all now |

## 2026-09-14: desktop and extension take their accent from `brand.color` ([#912](https://github.com/omegajs-dev/omega/issues/912))

- Look for: by hand, every brand with a desktop app or an extension.

The scaffolded `main.scss` carried a literal `$primary: #2563EB`, so recoloring a
desktop app or an extension meant editing css a brand had already forgotten about,
and neither target emitted the runtime `--omega-accent` ramp web has emitted since
[#272](https://github.com/omegajs-dev/omega/issues/272). The sass task now renders
a partial from the resolved `brand.color` before every compile (`dist/assets/scss/_brand.scss`
on desktop, `dist/assets/css/_brand.scss` on the extension) carrying `$primary` plus a
`ramp` mixin of the accent family, and the scaffold reads both.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The accent in a target's `main.scss` | `@use 'omega-desktop' as * with ($primary: #2563EB, …)` (and the `omega-extension` twin) | `@use 'brand';` above the framework import, `$primary: brand.$primary` inside `with (...)`, `@include brand.ramp;` below it | Replace the literal in `src/assets/scss/main.scss` (desktop) or `src/assets/css/main.scss` (extension), and for an accent that DIVERGES from `brand.color` on purpose set `targets.<name>.brand.color` |

## 2026-09-14: one shape for a link's icon key ([#903](https://github.com/omegajs-dev/omega/issues/903))

- Look for: `fa-solid fa-{{`; by hand, every brand that names an icon in its pages or its config.

The base theme spelled a link's `icon` two ways: the footer took the full Font Awesome
class string and emitted it as-is (the one icon mechanism,
[#619](https://github.com/omegajs-dev/omega/issues/619)), while the rest of the chrome
took a bare NAME and wrapped it as `fa-solid fa-<name>`, which cannot express a brand mark
at all. Every chrome site now emits the authored string verbatim, so one key has one shape
and any family the brand's set carries is reachable from data.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A link's icon key in nav, app sidebar, app topbar, page-header, account-dropdown and account-section-header data | `icon: github` (a bare name, wrapped as `fa-solid`) | `icon: fa-brands fa-github` (the full class string) | Prefix every bare name in your `_data` and config with `fa-solid` (or `fa-brands` for a brand mark); `grep -rn "icon:" src/_data config/` |

The same wrap survived one layer down, and went the same way on 2026-09-14
([#929](https://github.com/omegajs-dev/omega/issues/929)): every `{% section %}` arg,
every page-layout arg, the footer's social row and the runtime builders (account sessions,
the usage bars, the admin calendar) now emit the authored string verbatim too. A section
arg can name a brand mark at last, and the account page's device marks (`apple`,
`windows`, `linux`) render for the first time: the solid family never carried them.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A section or page-layout `icon` arg (`marketing/hero` buttons and cards, `marketing/bento`, `marketing/stats`, `marketing/trusted-by`, `marketing/product-demo`, `about/letter`, newsflash `marketing/desks`, and the download / contact / extension / auth / team / alternatives / account / dashboard layouts) | `icon: bolt` (a bare name, wrapped as `fa-solid`) | `icon: fa-solid fa-bolt` (the full class string) | Prefix every bare name in your pages and section calls: `grep -rn "icon:" src/` |
| The feature catalog's `icon` (`features.<id>.icon` in omega.json5) | `icon: 'feather'` | `icon: 'fa-solid fa-feather'` | Prefix each catalog entry in `config/omega.json5` |
| The footer's social row and a team member's link `id` | a platform key wrapped as `fa-solid fa-<platform>` | unchanged: still the platform key | Nothing to do. A social profile is always a brand mark, so the family is derived for you (`website` stays the solid globe) |

## 2026-09-14: ONE deploy branch, and the deploy stops committing your tree ([#915](https://github.com/omegajs-dev/omega/issues/915))

- Look for: `--no-sync`; by hand, every brand that publishes posts and was not deployed since.

A deploy used to COMMIT AND PUSH the developer's own branch first (`git add -A`, message
`Deploy`), which swept whatever the tree happened to hold into the brand's history. Ian,
2026-09-14: "I DO NOT WANT the entire local files committed+pushed to main"; "if all we are
pushing to main is the gh workflow files that's fine". So the push lane is retired: every
brand takes the snapshot lane, CI only ever builds `omega-deploy`, and the default branch
receives the composed workflow files alone, in a `chore(ci): compose <names>` commit made
through the git data api and only when one differs. The developer commits their own work on
their own word, as they always should have.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The lane a deploy takes | `push` for a plain brand (its current branch), `snapshot` on `main` for a nested one, `snapshot` on `omega-deploy` for a linked one | ONE lane: `snapshot` on `omega-deploy` for every brand with a repo (`dispatch` for a brand outside git) | None. The first deploy after this creates the branch and pushes the workflows |
| Committing the tree | the lane's own `git add -A` + commit + push | nothing: a deploy never commits | Commit what you mean to keep before deploying (the snapshot still carries the tree as it stands, committed or not) |
| `--no-sync` | skipped that commit and push on any target verb and at the brand root | retired: the flag no longer exists (passing it is an unknown flag) | Drop it from any script or muscle memory that passes it |
| A stale checkout | force-pushed the deploy branch anyway | REFUSED, naming `git pull` | Pull before deploying, which is the whole step |
| Where the admin publish builds from | the repo's default branch ([#919](https://github.com/omegajs-dev/omega/issues/919)) | `omega-deploy`, written and dispatched there | Run `omega deploy` once from the brand so the branch exists; until then the publish says so and dispatches nothing |

## 2026-09-14: the `Default Values` block is completely managed ([#926](https://github.com/omegajs-dev/omega/issues/926))

- Look for: by hand, every brand with lines of its own among omega's in a file that omega writes too.

The marker merge used to MOVE any Default-block line the new framework block no longer
carried into the consumer's `Custom Values` section, so a rule the framework retired or
rewrote (the `config/certs/` case, [#913](https://github.com/omegajs-dev/omega/issues/913))
survived in every existing target as if the consumer had typed it, and defeated the new
rule. The merged Default block is now exactly the new framework block: a retired line and
a line a user typed inside the framework block cannot be told apart, and the block header
has always said it is overwritten on every setup.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A line inside the `Default Values` block of a target's `.gitignore` or `AGENTS.md` that the framework does not carry | Moved down into `Custom Values` on the next setup | Dropped on the next setup | Move any line of your own into the `Custom Values` section before the next verb run; `.env` values are unaffected (a retired key holding a real value still migrates, only an empty one drops) |

## 2026-09-13: the translation route list, and the page's catalog keys ([#858](https://github.com/omegajs-dev/omega/issues/858))

- Look for: by hand, every brand that keeps pages out of its translations or its page list.

Ian's same-name ruling (2026-09-09) applied to the last two pairs that named one thing two
ways. Both are OMEGA-to-OMEGA, so both are by hand, except the config half, which
`omega migrate` now CONVERTS rather than merely deleting.

`translation.exclude` said what NOT to translate and defaulted to nothing, so a brand that
never thought about it paid a provider for every post it had, and a page could not say
anything at all. `translation.include` says what TO translate: route globs with `!`
negation, read in `.gitignore` order, defaulting to `['**', '!blog/**']`, with a brand list
REPLACING the default and a page overriding it for itself under the same key name
([translation.md](translation.md)).

The page keys `search.include` / `search.category` named the page's entry in `pages.json`
while the config `search` section means Search Console. The page half is `catalog` now,
page-only, with no site-wide default.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The translation route list | `translation: { exclude: ['docs', 'changelog'] }` in omega.json5 | `translation: { include: ['**', '!docs', '!changelog'] }` | Run `npx omega migrate --execute` at the brand root: it writes the converted list and deletes the old key in one run (a bare `npx omega migrate` prints the plan). A brand that wants the new default instead writes `['**', '!blog/**']` by hand |
| The page's catalog entry | `search: { include: false, category: 'Docs' }` in page frontmatter | `catalog: { include: false, category: 'Docs' }` | Rename the block in each page that carries it. `search:` is a bare config section now, so a page still writing it fails the build naming the file |
| A page's translation opt-out | nothing existed | `translation: { include: false }` in page frontmatter | Nothing to migrate: pages that were named in the old `exclude` list ride the converted include list |

## 2026-09-13: the two test-lane env keys retire ([#819](https://github.com/omegajs-dev/omega/issues/819))

- Look for: `OMEGA_TEST_FIREBASE_ADMIN_KEY`, `OMEGA_TEST_USER_UID`; by hand, every brand that may hold one of the two in an env file or at GitHub.

A test lane never asks a brand for a credential. Ian, 2026-09-13: "we need to make it so
that extension and desktop don't need any of those test keys and user IDs ... gets whatever
it needs from the back end". Web, desktop and extension each test their own sign-in against
a persona the backend emulator seeds, so the pair that fed desktop's custom-token
integration case is retired outright ([#904](https://github.com/omegajs-dev/omega/issues/904)
owns the mechanism that replaces it). They are `env-retired.js` rows now, with no
replacement of any kind, so a `.env` layer still declaring one FAILS the load telling you to
delete the line (since the strict-schema change the line is unread instead, and `omega migrate`
names it for deletion). The `testing` schema group went with them, and the two `${{ secrets.* }}`
lines came off every generated web and backend workflow.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The test-lane sign-in credentials | `OMEGA_TEST_FIREBASE_ADMIN_KEY` and `OMEGA_TEST_USER_UID` in `.env` (+ repo secrets on the web and backend repos) | Nothing: each suite signs in as a persona the backend emulator seeds (#904) | Delete both lines from every `.env` layer that carries them, and delete the two repo secrets. No value moves anywhere |

## 2026-09-12: one `build.js` on every browser surface ([#743](https://github.com/omegajs-dev/omega/issues/743))

- Look for: by hand, every brand with a desktop app, a service worker of its own, or a copy of omega's foot.html.

Every browser artifact OMEGA builds now delivers its snapshot the same way: ONE `build.js`
at the artifact's web root, loaded by each HTML shell's first script tag and by each worker's
`importScripts` line. The bundle banners and defines the browser bundles carried retire with
it, and so does web's inline foot script.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Web `/build.js` | The SERVICE WORKER's own transport, written by `writeBuildMeta`: the build MANIFEST (`brand`, `cacheBreaker`, `firebase`, `assets`, `commit`) as `self.OMEGA_BUILD_JSON = {…}` | The one OMEGA wrapper, written by the engine: `self.OMEGA_BUILD_JSON = { config, package, mode, license, builtAt }` plus its `config.dev` line. The service worker reads `config.brand.id`, `config.environment`, `config.buildTime` and `config.cloud.config` off it | Nothing for a page (the head loads it for you). Custom service-worker code reading the old flat keys moves onto `OMEGA_BUILD_JSON.config.*`. `/build.json` is unchanged and still carries the manifest fields (commit, packages, assets, theme) |
| Web page bake | `core/_includes/core/foot.html` emitted the whole wrapper inline in every page | The head loads `/build.js`; a page emits at most one `Object.assign(self.OMEGA_BUILD_JSON.config, <delta>)` line for its own `config:` block | Nothing, unless you overrode `foot.html` and copied the inline bake: delete it, and make sure your `head.html` override keeps the loader tag first |
| Desktop renderer | The snapshot rode in the renderer bundle (esbuild `define` + banner), so consumer renderer code could read the bare `OMEGA_BUILD_JSON` identifier | The view's shell loads `../../build.js`; renderer code reads `window.OMEGA_BUILD_JSON` | Rename a bare `OMEGA_BUILD_JSON` read in your own renderer code to `window.OMEGA_BUILD_JSON`. Main and preload are unchanged |

## 2026-09-12: the web `Configuration` global retires ([#894](https://github.com/omegajs-dev/omega/issues/894))

- Look for: `window.Configuration`, `config.client.firebase`; by hand, every brand with a script or a template that reads the config of a page.

Every browser surface bakes ONE snapshot under one name now: `OMEGA_BUILD_JSON`, wrapping
`{ config, package, mode, license, builtAt }`, with `config` the browser subset
@omega.js/config decides (its guide's "The browser subset"). Web's page chrome emitted a
`Configuration` global instead, the legacy UJM name, composed key by key in
`core/_includes/core/foot.html` from a subset `src/engine.js` wired together.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The page global | `window.Configuration` (a `var Configuration = {…}` literal the foot include composed) | `window.OMEGA_BUILD_JSON.config`, the same read desktop's renderer and every extension context already used | Rename every read. There is NO alias: a theme, page script or consumer module still reading `Configuration` gets `undefined` and throws on the first property. `grep -rn 'Configuration' src/` in your brand's web target |
| The client blob's keys | The `client` block's keys were SPREAD onto the payload's top level, so a page read `Configuration.consent` | The `client` section rides under its own key, and @omega.js/client flattens it onto its own contract: `omega.config.consent` reads the same as before | Nothing to do if you read config through `omega.config.*`. A template or script reading the BAKE directly spells it `OMEGA_BUILD_JSON.config.client.consent` |
| The composed bridges | The engine composed `cloud.config` → `client.firebase.app.config`, `payment` → `client.payment`, `features` → `client.features`, and the foot composed `monitoring.providers.sentry` → `sentry` | Each rides at its canonical home, and @omega.js/client does the mapping for all three surfaces | A template reading `resolved.config.client.firebase.app.config` reads `resolved.config.cloud.config` instead; `client.payment` / `client.features` become `payment` / `features` |
| What may reach a browser | Desktop baked the WHOLE resolved config; the extension kept a hand-written allow list; web's engine wired its own subset | One per-section `client` flag in the schema, read by all three bakes | Nothing to do for a brand. A framework-level addition is a schema row, not a third list. A section with no row does not reach the browser: if a brand value your page needs is missing, it needs the flag |

## 2026-09-12: one company key, and a company/ tree inside the parent ([#677](https://github.com/omegajs-dev/omega/issues/677))

- Look for: `companyWordmark`, `parent: 'self'`, `omega company adopt`; by hand, every company and every brand of one.

A brand used to state its relationship to its company in FOUR places: `brand.company`
(the parent's display name, typed by hand), `company.url` (typed by hand),
`parent` (the webhook topology), and the machine-local `.omega/company.json`
stamp `omega company adopt` wrote. One key says it now, OUTSIDE `brand` (Ian
2026-09-12: "brand key is for things about this brand, and the
parent/company/organization key is OUTSIDE of that"):

```json5
company: { id: 'itw-creative-works' },   // a sub-brand: the parent's brand.id
company: { id: 'self' },                 // the company brand itself
```

The loader FILLS that same key at load: `company: { id, name, url, images: { wordmark } }`,
read from the parent's own config. A brand with no `company` key resolves to
`{ id: null, name: brand.name, url: brand.url, images: {} }`, so no reader needs a
fallback. The company's shared files live in a `company/` folder INSIDE the parent
brand's repo (`company/config/omega.json5`, `company/.env`,
`company/.omega/certificates/apple/`), and a brand-level file the child lacks resolves
from there at the same relative path. WHERE that repo is on a given machine comes from
`~/.omega/brands.json`, where a brand's first run writes its line: nobody
maintains it, and a parent that has never been loaded on this machine is inheritance-off
with one loud line. Full contract: [../manager/company.md](../manager/company.md).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Naming the company | `brand.company: "ITW Creative Works"` + `company: { url: 'https://itwcreativeworks.com' }` | `company: { id: 'itw-creative-works' }` (the parent's `brand.id`) | Add the one key, delete `brand.company` and the typed `company.url`. Both are validation errors now, and a typed `company.name`/`company.url`/`company.images` in a brand file fails the load naming the key |
| The parent's wordmark in email | `brand.images.companyWordmark` | `company.images.wordmark`, resolved from the parent's own `brand.images.wordmark` | Delete the key; set the wordmark once, in the COMPANY brand's own config |
| The webhook topology | `parent: 'self'` / `parent: 'https://parent.example.com'` | `company: { id: 'self' }` / `company: { id: '<parent brand.id>' }` | Delete `parent` and name the company. The key itself is a retired-key error now, whatever its value |
| The webhook OPT-OUT | `parent: false` | `company: { webhooks: false }` ([#677](https://github.com/omegajs-dev/omega/issues/677)) | Move it into the company block. Typed boolean, default `true`, and the only thing it says is "the provider ACCOUNT is shared and its one account-level webhook is owned elsewhere". The campaigns and newsletter services are its only readers, and the resolved `company` section carries it so neither needs a fallback |
| Signing material in a target | The manager's disperse `certs` operation and every desktop verb COPIED the tree into `targets/<name>/config/certs/`, and `CSC_LINK`/`APPLE_API_KEY` were derived from those copies | Each file is READ IN PLACE, the brand's own over its company's, and both paths derive ONCE at the desktop env load as ABSOLUTE paths into it ([#891](https://github.com/omegajs-dev/omega/issues/891)) | Delete the copies under `targets/<name>/config/certs/` (a build never reads them again). Nothing else: the derivation finds the tree. On a RUNNER that directory is still the decode target for the pushed secrets |
| The company folder | A separate company workspace repo, joined by `omega company adopt` writing `.omega/company.json` | `company/` inside the parent brand's repo, joined by `company: { id }` | Move the workspace's `config/omega.json5`, `.env` and `.omega/certificates/` into `<parent brand>/company/`, then `rm .omega/company.json` in every brand. The stamp is read by nothing (a run that finds one says so once) |
| Where a brand is, on this machine | The stamp's absolute path | `~/.omega/brands.json`, one line per brand ([company.md](../manager/company.md#where-the-company-is-the-machine-registry)) | Nothing: run any omega verb inside the parent once and the line appears |
| The directory push's relationship | `parent` names it | `company: { id }` names it | Delete `parent`; a brand with no company skips the push, exactly as no parent did |
| Off-laptop | The runner had no company at all | The dispatching machine resolves and writes `config/company-resolved.json5` beside the brand config, and the company's `themes/` and `assets/logo/brandmark.svg` into `config/company-resolved/`; the deploy snapshot carries both | Nothing: both are generated per deploy and removed right after the push. No runner ever reads `company/` |

## 2026-09-11: targets keyed by name ([#886](https://github.com/omegajs-dev/omega/issues/886))

- Look for: `targets/website`, `--target=website`; by hand, every brand older than this note.

`targets` used to be keyed by TYPE, with a canonical folder per type
(`targets/website` for web) and an ARRAY of id'd instances when a brand ran two of
one type. Every key is a NAME now, the name IS the folder, and every entry declares
its `type`:

```json5
targets: {
  web:       { type: 'web', url: 'https://somiibo.com' },
  community: { type: 'web', url: 'https://community.somiibo.com' },
  backend:   { type: 'backend' },
  desktop:   { type: 'desktop' },
  docs:      { type: 'custom' },
}
```

The name is the folder `targets/<name>`, the `--target=<name>` word, and the derived-repo
suffix. There is no id, no folder key and no name table left: a second web target is a
sibling key, and its NAME is its subdomain (`https://community.<brand host>` unless the
entry names its own `url`). Full contract: [config.md](config.md#targets-every-key-is-a-name-886).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The web target's folder | `targets/website` | `targets/web` | `git mv targets/website targets/web` |
| A target entry | `web: { … }` (the key was the type) | `web: { type: 'web', … }` (the key is the name) | Add `type` to every entry under `targets`; the validator names any entry still missing it |
| A second target of one type | `web: [{ id: 'main' }, { id: 'admin' }]`, folder `targets/website-admin` | `web: { type: 'web' }, admin: { type: 'web' }`, folder `targets/admin` | Turn the array into sibling keys (the ids become the names, `url:` only where the host is not `<name>.<brand host>`), then `git mv targets/website-admin targets/admin`. An array left behind is a validation error naming this row |
| The target picker | `--target=website` | `--target=web` | Update every script, workflow and alias that passes the flag: it takes the NAME |
| Scaffolded workflows + README | Written from the type-keyed folders | Written from the names | Rerun `npx omega manage` at the brand root so the workflows and the README regenerate against the new folders |
| A deploy record from the array form | `.omega/state.json` `deploy` keyed `<type>:<id>` (`web:admin`) | Keyed by the target NAME (`admin`) | Nothing to do: the old key is not carried over, so that target reads "not deployed yet" once and adopts its record on the next live check |

## 2026-09-11: one repo block and the website repo ([#883](https://github.com/omegajs-dev/omega/issues/883))

- Look for: `repo.providers.github`, `repo: { providers`, `resolved.github.repo`; by hand, every brand older than this note.

A brand's repo hosting was spelled in four places (`repo.providers.github`, a separate
top-level `github` identity, a `targets.<name>.github.repo` override, the desktop releases
owner/repo), and the website published to the SOURCE repo's `gh-pages`, so a free org had
to make the whole brand public to serve a site. One block says it now, every repo name
derives, and the built site gets a repo of its own:

```json5
repo: { provider: 'github', org: 'Acme-Org' }
```

| Role | Repo | Visibility |
|---|---|---|
| Source monorepo | `<repo.org>/<brand.id>-omega` | the brand root `package.json` `private` field (absent = private) |
| Releases | `<repo.org>/<brand.id>-releases` | always public |
| Website, one per GitHub-hosted web target | `<repo.org>/<brand.id>-<target name>` | private only when the brand is private AND the org's plan allows private Pages, else public |

Full contract: [config.md](config.md#the-repo-block-and-the-repos-it-derives-883).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The repo block | `repo: { providers: { github: { enabled, org, repo, shared, private } } }` | `repo: { provider: 'github', org }` (`owner` since the 2026-10-01 entry above) | `npx omega migrate --execute` moves the `org` to `repo.owner` and removes the block. It refuses a block that said `enabled: false`: delete the whole `repo` block by hand |
| The GitHub identity block | `github: { user, website }` | nothing | `npx omega migrate --execute` deletes it. Nothing read `user`, and the website has its own derived repo now |
| A per-target repo override | `targets.backend.github.repo` (the CMS content repo) | nothing | Delete it: the CMS commits to the source repo `<brand.id>-omega` |
| The releases repo | `targets.desktop.releases: { owner, repo }` | nothing | Delete both keys. `releases: {}` stays the presence switch for the site's download links |
| Repo visibility | `repo.providers.github.private` | the brand root `package.json` `private` field | Make sure the brand root says `private: true` (or `false` on purpose): the manage walk reconciles the repo to it in both directions |
| Where a web target is served from | implicit (Pages on the source repo) | `targets.<name>.hosting.provider`, default `github`, web targets only | Nothing to write unless a target is hosted elsewhere later; a non-web target carrying `hosting` is a validation error |
| The website's home | the source repo's `gh-pages` branch + its custom domain | the target's own `<brand.id>-<name>` repo, `gh-pages` at most two commits long, Pages with the target's url as the custom domain | 1) `omega manage`: it creates `<brand.id>-<name>` and reports that Pages is still on the home repo. 2) On the HOME repo, remove the custom domain and disable Pages (`gh api -X DELETE repos/<org>/<brand.id>-omega/pages`), then delete its `gh-pages` branch. ORDER MATTERS: a custom domain can be claimed by only one repo, so the home repo has to let go before the website repo can take it. 3) `omega deploy --direct` in `targets/<name>` (or dispatch) so the new repo gets its `gh-pages` branch. 4) `omega manage` again to set the Pages source and the domain |
| The cross-repo token | `GH_TOKEN` on the source repo | unchanged | Rotate nothing: the same secret already has the scope the website and releases pushes need |
| The backend resolved repo (`config.resolved.github`) | `{ owner, name, repo }` with empty strings when unset | `sourceRepo(config)`: `{ owner, name, slug }` or `null` | A consumer reading `.repo` reads `.slug`; a brand with no `repo` block gets `null`, so a route that needs the repo guards on it and names `repo.org` |
| The extension release channel | a release on the SOURCE repo, uploaded with the same-repo Actions token | `<brand.id>-releases`, tag `<target name>-v<version>`, uploaded with `GH_TOKEN` | Nothing to write. The composed `publish.yml` regenerates on the next deploy dry run; delete the old `extension-v*` releases on the home repo when convenient |

## `ultimate-jekyll-manager` → `@omega.js/web`

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Build engine | Jekyll 4 + Ruby/Bundler (`Gemfile`, `Gemfile.lock`, `src/_config.yml`) | Eleventy 3 + LiquidJS, Node only | Run `npx omega migrate --target=<web>` at the brand root, then again with `--execute`: it converts the config, runs the codemod, and deletes `src/_config.yml`, `config/ultimate-jekyll-manager.json`, `Gemfile`, `Gemfile.lock`, `.ruby-version`. Drop the Ruby toolchain from CI |
| Package + CLI | `ultimate-jekyll-manager` dependency; `uj` / `ujm` / `ultimate-jekyll` / `mgr` bins | `@omega.js/web`; `omega` / `omg` / `mgr` | Swap the dependency; replace `npx mgr <verb>` with `npx omega <verb>` in every npm script and workflow |
| Config | `src/_config.yml` + `config/ultimate-jekyll-manager.json` | `config/omega.json5` | Key-by-key table in [config.md](config.md#ultimate-jekyll-manager-src_configyml--configultimate-jekyll-managerjson--omega-migrate-b4-checkpoint-32); `omega migrate` writes it for you |
| Client-runtime config key | `web_manager: { … }` | `client` (`targets.web.client`) | Codemod rule `client-frontmatter` renames page-frontmatter blocks; config blocks relocate per the UJM mapping table in [config.md](config.md#migration--legacy-configs--omegajson5) (the SSOT for the key-by-key moves). The old name is a validation error, not a silent no-op |
| Framework file delivery | `distribute.js` COPIED framework layouts/includes/assets into the consumer repo | Layered resolution (consumer → active theme → base → core), first-layer-wins per relative path, zero copying | Delete every copied framework file from the repo; keep only files you truly override, at the same relative path. `npx omega customize --list` prints the override map |
| Layout values | `layout: themes/[ site.theme.id ]/frontend/pages/blog` (or hardcoded `themes/classy/…`) | The plain layout name: `layout: frontend/pages/blog` | Codemod rule `bracket-layout`, or strip the `themes/<id>/` prefix by hand. An unmigrated value fails the build loudly ("Problem creating an Eleventy Layout") — the engine no longer aliases the old spellings |
| Frontmatter refs | Bracket interpolation — `title: [ site.brand.name ]` | Real Liquid — `title: {{ resolved.config.brand.name }}` | Rewrite `[ … ]` to `{{ … }}` in frontmatter by hand (the codemod covers only `layout:` lines). An unmigrated value ships the literal brackets into the output — nothing resolves them anymore |
| Page data reads | `page.<frontmatterKey>`, `page.content`, `page.slug`, `page.resolved.*`, `page.canonical.url` | Bare `<key>`, `content`, `page.fileSlug`, `resolved.*`, `{{ site.url }}{{ page.url }}` | Codemod rules `page-props`, `page-resolved`, `canonical-url`. `page.next` / `page.previous` / `page.collection` have NO mechanical equivalent — port them by hand to the Eleventy collections API |
| Page frontmatter scope | Any frontmatter key fed the templates | META-ONLY allow-list — every key it holds is [docs/web/frontmatter.md](../web/frontmatter.md); other content keys are stripped with a build warning | Move page content out of frontmatter into `{% section %}` entries or a collection document (collection entries and layouts are exempt — their frontmatter IS the document) |
| Config namespace | A page restated omega.json5 keys BARE (`theme:`, `client:`, `inbound:`) and every template read config off the site global (`{{ site.brand.name }}`, `{{ resolved.theme.id }}`) | Three namespaces ([#607](https://github.com/omegajs-dev/omega/issues/607)): a page's overrides go under a `config:` parent, templates read `resolved.config.<section>` (the WHOLE merged config), `meta` is PAGE machinery keeping its bare/flat spelling, and `site.*` is BUILD FACTS only (collections, `omega`, `time`, `pricing`, `targets`, …) | Codemod rules `config-parent` (the frontmatter keys) and `config-reads` (the reads, bodies + frontmatter values + section `.json` descriptors, [#611](https://github.com/omegajs-dev/omega/issues/611)) — `omega migrate` runs both. Nothing dual-reads, and the `config:` rule runs both ways: a bare config section fails the build naming the key, a non-section key under `config:` fails the same way, and a `site.<section>` read fails naming the expression |
| Site-wide page meta | A `meta` block in the config (`_config.yml`, then omega.json5's `meta` section) set the default title/description/index for every page | NO config meta section at all ([#607](https://github.com/omegajs-dev/omega/issues/607), Ian 2026-08-26 — meta never exists in two places). Page frontmatter `meta:` is the only meta; the site-wide default is `brand.name` / `brand.description` ([docs/web/frontmatter.md](../web/frontmatter.md)) | `omega migrate` drops the legacy block with a note; a converted omega.json5 still carrying `meta` (or `targets.web.meta`) is a retired-key error naming the move. Move a real site-wide title/description into `brand.name` / `brand.description`, and anything per-page into that page's own `meta:` |
| Redirects | Hand-maintained redirect pages under `src/defaults/dist/redirects/**` on UJM's `redirects` layout, and TEMPLATED ones (`/c/:id` → `/code?id=:id`, DashQR's QR codes) hand-authored in the Cloudflare dashboard where nothing declared them | Two declared mechanisms, split by whether the URLs can be enumerated ([#466](https://github.com/omegajs-dev/omega/issues/466)): a redirect PAGE — `redirect.url` in frontmatter on the `modules/utilities/redirect` layout, and the build emits meta-refresh + canonical + noindex — and `edge.providers.cloudflare.rules.redirect`, the zone's dynamic-redirect ruleset `omega manage` reconciles | Redirect pages port as pages (the layout name is the only change). Move every dashboard-authored redirect rule into `edge.providers.cloudflare.rules.redirect` so the zone has a declared source; `omega manage` then owns the ruleset and REMOVES any rule config does not name. There is no web-config redirect key: `targets.web.redirects` existed only in 0.45.0–0.49.0 and is now a retired-key error naming this move |
| `append: true` frontmatter | A page body rendered BELOW the layout's default `{% composition %}` when the page declared the flag | Gone ([#607](https://github.com/omegajs-dev/omega/issues/607)) — a page body always REPLACES the composition | Codemod rule `append-flag` drops the key with a finding. To keep the default bands, run `omega customize <url>` to materialize them into the page, then edit them |
| Nested loops | `forloop.parentloop.<prop>` | A hoisted `{% assign omega_parentloop<depth>_<prop> = forloop.<prop> %}` after the parent `{% for %}` (LiquidJS has no parentloop) | Codemod rule `parentloop`; it flags the cases it will not touch (multi-level, same-line) for hand-hoisting |
| Interpolated tag args | `{% uj_icon "{{ page.icon }}" %}` — Jekyll silently no-op'd it | `{% capture omega_migrate_arg_1 %}…{% endcapture %}` hoisted above, the variable passed as the arg | Codemod rule `tag-arg-interpolation`; verify each reported line that it could not rewrite |
| Icons | The `uj_icon`/`omega_icon` TAG, plus a `prerender_icons` frontmatter list that drew hidden copies for JS to clone | Native Font Awesome markup, `<i class="fa-solid fa-rocket"></i>`, everywhere ([#619](https://github.com/omegajs-dev/omega/issues/619)): the build inlines every icon the rendered page names, and a runtime watcher upgrades whatever JS creates afterwards, from `/assets/icons/<style>/<name>.svg`. Country flags are the second namespace, `<i class="omega-flag omega-flag-us">` | Codemod rule `icon-tag-markup` converts every icon tag (both spellings) to markup; drop `prerender_icons` from frontmatter and delete any `getPrerenderedIcon` call in favour of an `<i class="fa-…">` string. A `label=` option has no native equivalent and is dropped — hand-write `role="img" aria-label` where an icon really carries meaning. Contract: [docs/shared/icons.md](icons.md) |
| Includes | `{% include /components/x.html %}` | `{% include components/x.html %}` (no leading slash) | Codemod rule `include-slash` |
| Analytics template reads | `site.analytics.google` | `resolved.config.analytics.providers.google.id` | Codemod rules `analytics-shape` (the provider shape) then `config-reads` (the namespace) |
| Classy gradient utilities | `.gradient-animated` (gradient shimmer) + `.gradient-grain` (noise overlay) on hero markup | `omega-dotgrid` — the masked dot backdrop v2 puts behind every hero — plus `data-omega-dotfield` where the animation was. Classy v2 ships zero gradients, so the old classes are silent no-ops | Codemod rule `gradient-utilities` converts both once ([#296](https://github.com/omegajs-dev/omega/issues/296)); the pair on one element collapses to ONE `omega-dotgrid`. `.bg-gradient-*` names are NOT touched — v2 still neutralizes those to flat token paint |
| Sass entry | `@use 'ultimate-jekyll-manager' as * with (…)` in `src/assets/css/main.scss`; page CSS files `@use`-ing themselves | `@use 'omega:main' with (…)`; the self-`@use` lines are gone (every layer's page sheet already loads, [#624](https://github.com/omegajs-dev/omega/issues/624)) | `omega migrate`'s consumer-assets pass rewrites both; by hand it is a one-line edit plus deleting the self-`@use` lines |
| JS entry | Seeded `src/assets/js/main.js` bootstrapping the manager | Deleted — core main + the boot runtime own it | `omega migrate` deletes an untouched seed and FLAGS a customized one; port custom logic into a page or section module |
| Client bootstrap | `import webManager from 'web-manager'`; `window.Manager` global | `import omega from '@omega.js/web/runtime'`, the web instance; no window global | Replace the import in every module and delete `window.Manager` references. The accessor and auth shapes are in [one runtime shape](#2026-09-25-one-runtime-shape-on-every-package-945) |
| Deploy | `npu sync --message='Deploy'` shell-out | `omega deploy` (plain git sync + `workflow_dispatch`, or the direct lane) | Replace the script; contract in [deploys.md](deploys.md) |
| Version maintenance | Setup-time `ensureManagerVersion()` + peer-dependency auto-install | The explicit `omega update` verb | Stop expecting self-updates; run `npx omega update` (`--dry-run` to only report) — [updates.md](updates.md) |
| Charts | A page imported `chart.js` bare (it was a `@omega.js/web` dependency) and built its own `new Chart(canvas, config)` | `chart.js` is gone — the framework draws with TanStack Charts ([#772](https://github.com/omegajs-dev/omega/issues/772)), reached ONLY through `__main_assets__/js/libs/charts.js` (`loadCharts`, `chartSlot`, `chart`) | Replace the bare import and the hand-built config with the helpers, and the page's `<canvas>` with `chartSlot`'s markup (an SVG chart has no canvas). A page that genuinely needs the raw grammar imports `@tanstack/charts` bare instead — same framework-resolution rule, new name |

## `backend-manager` → `@omega.js/backend`

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Package + init | `require('backend-manager')`; `Manager.init({ backendManagerConfigPath: 'backend-manager-config.json' })` | `const omega = require('@omega.js/backend');`, then `omega.initialize({ … });` and `module.exports = omega.functions;`; the config loader discovers the file, so there is no config-path option | Swap the dependency, rewrite the entry to that shape and delete the `backendManagerConfigPath` option. The handler and `ctx` shapes are in [one runtime shape](#2026-09-25-one-runtime-shape-on-every-package-945) |
| Config | `functions/backend-manager-config.json` | `functions/config/omega.json5` | Key-by-key table in [config.md](config.md#backend-manager-functionsbackend-manager-configjson--functionsconfigomegajson5--done-checkpoint-19) |
| Exported Cloud Functions | `bm_api`, `bm_signUpHandler`, `bm_createPost`, `bm_cronDaily`, … | `omega_api`, `omega_signUpHandler`, `omega_createPost`, `omega_cronDaily`, … | Deploy the new names, then DELETE the old `bm_*` ones, which keep running, [in this order](../manager/migration.md#the-order-for-a-brand-with-accounts). `bm_api` goes once every caller names `omega_api` |
| Hosting rewrite | `{ source: '/backend-manager/**', function: 'bm_api' }` | `{ source: '{/omega,/omega/**,/mcp,/mcp/**,/.well-known/oauth-protected-resource,/.well-known/oauth-authorization-server,/authorize,/token,/register}', function: 'omega_api' }` | The target checks `omega test` and `omega dev` run write it (and remove duplicates) on one hosting object; on a list of sites, replace the rewrite by hand and keep it FIRST in its site's list |
| API dispatch | Command-based: `POST /backend-manager` with `{ command: 'user:sign-up', payload: {…} }` | REST: `POST /omega/user/sign-up` with the payload AS the body | Rewrite each caller: the command's `:` becomes a path segment, `payload` becomes the body. On the client, `omega.request('/omega/user/sign-up', { method: 'POST', body: {…} })` |
| URL prefix | `/backend-manager/*` | `/omega/*` (also `/omega_api/*` on the direct function URL) | Repoint every caller: the old prefix answers 404 |
| Per-request object | `BackendAssistant`; handler signature `module.exports = async ({ assistant, settings, analytics }) => …` | `Context` (`ctx`); handler signature `export default async ({ ctx, omega, user, data, usage, analytics }) => …`, an ES module ([the 2026-11-12 section](#2026-11-12-handlers-hooks-and-integrations-are-es-modules-962)) | Rename the destructured argument and every `assistant.` call site (`ctx.respond`, `ctx.log`, `ctx.request`) in each custom route, event, and cron handler; `settings` is `data` |
| Environment | `BACKEND_MANAGER_KEY`, `BACKEND_MANAGER_WEBHOOK_KEY`, `BEM_TEST_RUNNER`, `BEM_HTTPS_PORT` | `OMEGA_ADMIN_KEY`, `OMEGA_WEBHOOK_KEY`; the other two have nothing to move: a test lane names `OMEGA_ENVIRONMENT=testing` ([the 2026-10-02 section](#2026-10-02-one-name-says-a-test-run-is-on-931)), and `omega serve` sets `OMEGA_HTTPS_PORT` for the process it starts | `npx omega migrate --execute` renames the two keys in every `.env` layer the brand owns; rename them by hand in CI secrets and in anything else that reads them. `npx omega migrate` names the `BEM_TEST_RUNNER` and `BEM_HTTPS_PORT` lines for deletion: delete them by hand. The two keys' values carry over unchanged |
| AI provider keys | TWO names per provider: `BACKEND_MANAGER_OPENAI_API_KEY` (the company-wide fallback) beside a bare `OPENAI_API_KEY` (the brand's own), and the same pair for Anthropic. The provider preferred the bare one and fell back to the prefixed; `inferContact` read ONLY the prefixed one | ONE name per provider: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` ([#639](https://github.com/omegajs-dev/omega/issues/639)). Every reader takes the bare name through the one env reader; the OMEGA-era `OMEGA_OPENAI_API_KEY` / `OMEGA_ANTHROPIC_API_KEY` twins are removed outright, with no dual-read | `npx omega migrate --execute` renames `BACKEND_MANAGER_OPENAI_API_KEY` (or `OMEGA_OPENAI_API_KEY`) to `OPENAI_API_KEY` in every `.env` layer the brand owns, the company tree's included, same for Anthropic, and refuses a file holding two old names for one key; rename the CI secrets by hand. A key that served EVERY brand moves to the COMPANY `.env` under that same bare name: the cascade is the fallback, never a second key. An interactive `npx omega manage` asks for both once (the `ai` service) and writes them for you |
| CLI | `bm` / `bem` / `backend-manager` / `mgr` bins | `omega` / `omg` / `mgr` (one dispatcher; a backend's `functions/` dir resolves to the backend CLI) | Replace the bin name in npm scripts and workflows |
| `test/*` routes | Every route under `routes/test/` served at its production URL | The whole `test/` route folder 404s outside dev/testing, with zero carve-outs; contract in `docs/backend/routes.md` ([#238](https://github.com/omegajs-dev/omega/issues/238)) | Use `/omega/health` for liveness (a real route, public, no input echoed) — not `/omega/test/health`. A brand whose own `routes/test/*` route must serve in production moves it out of the `test/` folder; debug routes belong in `test/` and are gated by default |
| Test discovery | The BEM runner discovered plain `.js` files under `test/` | the kit's runner (`workkit test`) matches `*.test.js` only (its suite walk, `findSuites` on the test door; devkit's `discovery.js` that held the rule first is gone): a `test/<name>.js` file is invisible, and the run reports zero tests with no error ([#481](https://github.com/omegajs-dev/omega/issues/481)) | Rename every ported test file to `<name>.test.js`; a suite left on the old spelling goes silently dark |
| Marketing prune cron | Ran daily unless `marketing.prune.enabled: false`, so a brand with NO `marketing.prune` block was pruning | Runs only for a brand that writes `marketing.prune.enabled: true`, itself or in its company's config ([marketing-campaigns.md](../backend/marketing-campaigns.md#contact-pruning)). The per-provider safety floors bound what a run may delete | A brand that wants the prune writes `marketing.prune.enabled: true`; everyone else does nothing |
| Firestore rules file | `firestore.rules` carried a framework-managed `// ========== OMEGA Rules (vX.Y.Z) ==========` block that `omega setup` regenerated wholesale on every run | `firestore.rules` is the brand's SOURCE: pure rules, no managed block. The framework half ships inside `@omega.js/backend` and compiles in; `firebase.json` points the emulator and `firebase deploy` at the generated `dist/firestore.rules` ([#255](https://github.com/omegajs-dev/omega/issues/255)) | `npx omega migrate:rules` (the frozen aid) converts the file ONCE (custom region preserved) and retargets `firebase.json`. It is a RUN-ALONE verb, never a side effect of another one ([#522](https://github.com/omegajs-dev/omega/issues/522)): while `firebase.json` still names your own rules file, `omega test` and `omega dev` stop with exit 1 and change nothing, because adopting the compiled artifact changes what the LIVE project enforces; under `dist/firestore.rules` no check converts the source ([the 2026-12-19 section](#2026-12-19-omega-stops-reading-the-old-shapes-left-outside-migrate-1395)). But per-field protection a legacy BEM brand added by HAND-EDITING the managed block is not carried over, because the block is gone: re-declare those keys in your own `match /users/{uid}` block, which merges into the framework's (row below). Keys are TOP-LEVEL: protecting `xp.total` means listing `'xp'` |
| Firestore rules hooks (0.36.0 only) | The compiled model shipped with two brand HOOKS the framework called: `protectedFields()` (a list folded into the user write rule) and `canWriteUser()` (a condition ANDed into it), linted and re-seeded by the compiler | Merge-by-match: a brand match block whose path names a framework block's is MERGED into it, ANDing the brand's condition onto every op both declare. No hooks, no lint, no injection. Rules schema v2.0.0 → v3.0.0 ([#353](https://github.com/omegajs-dev/omega/issues/353)) | `npx omega migrate:rules` (the frozen aid) migrates ONCE: a hook still carrying its shipped default body is deleted, a CUSTOMIZED one is kept as an ordinary function and reported. Nothing calls it any more, so move what it enforced into `match /users/{uid} { allow create, update: if …; }` in your own file and delete it. `protectedFields()` becomes `allow create, update: if !isWritingAny(['xp', …]);` in that block. No check converts a hook ([the 2026-12-19 section](#2026-12-19-omega-stops-reading-the-old-shapes-left-outside-migrate-1395)) |
| Firestore rules helpers | `belongsTo(identity)`, `emailVerified()`, `isWritingProtectedUserField()`, `authUid()`, `authEmail()`, `existingData()`, `incomingData()`; `existingData()` was `resource.data`, so every field helper ERRORED on a create (which denied the write) | One naming convention, `is*` for predicates and `get*` for values: `isUser(identity)`, `isEmailVerified()`, `isWritingFrameworkField()`, `getAuthUid()`, `getAuthEmail()`, `getExistingData()`, `getIncomingData()`, plus new `isWritingAny(fields)` and `isOwner()`. `getRoles()` keeps its name and stays the one helper that bills a document read. `getExistingData()` reads an absent document as `{}`, so the field helpers mean the same thing on create and update ([#353](https://github.com/omegajs-dev/omega/issues/353)) | The `npx omega migrate:rules` migration (the frozen aid) renames every one of those calls inside your rules file; no check renames them ([the 2026-12-19 section](#2026-12-19-omega-stops-reading-the-old-shapes-left-outside-migrate-1395)). Three behaviour changes to know: a signed-in client may now CREATE its own `users/{uid}` document as long as it carries no framework-owned key (before, every client create was denied by the error); `isUser()`'s EMAIL arm now requires a verified token, so an unverified signup claiming an address no longer matches a document keyed by it (the uid arm is unchanged); and `plan` and every other `User` property name are on the framework's protected key list, since a stored one throws when its `User` is built; `npx omega manage --migration=users --execute` deletes a legacy top-level `plan` |
| `isEmailVerified()` source of truth | Read the STORED `users/{uid}.verifications.email` through `getVerifications()`, at one billed document read per call | Reads the AUTH TOKEN: `request.auth != null && request.auth.token.get('email_verified', false) == true`. `getVerifications()` is REMOVED, and `verifications` joins the framework-owned key list ([#353](https://github.com/omegajs-dev/omega/issues/353)) | Nothing to rename — the helper keeps its name and gets honest: nothing in the stack has ever WRITTEN `verifications`, so the old gate was satisfiable only by a client planting the field on its own user document. Rules of yours that called `getVerifications()` must stop (it is gone), and a client write to `users/{uid}.verifications` is denied from now on |
| Framework `match /users/{uid}` ops | `allow read` + `allow write` — and `write` covers delete, where `request.resource` is null, so the field guard ERRORED and an owner deleting their own user document was denied by that error | `allow read` + `allow create, update`. Delete falls through to the admin catch-all and is denied by the RULE ([#353](https://github.com/omegajs-dev/omega/issues/353)) | Only if you TIGHTEN that block from your own `firestore.rules`: ops pair by NAME, so change your `allow write:` to `allow create, update:` or your condition appends as a widening instead of ANDing on. The compiler reports the mismatch loudly rather than letting it look like a tightening |
| Pre-family markers | Four marker shapes with no common grammar: the hand-written `{{ backend-manager }}` placeholder (`firestore.rules`, `database.rules.json`), the `# BEM>>>` … `# <<<BEM` block in `.gitignore`, and the `///---backend-manager---///` … `///---------end---------///` rules block (plus its short-lived `///---omega---///` OMEGA-era flavor) | ONE family grammar, `<comment> ========== <Label> ==========`, everywhere a marker is machine-parsed. Every evergreen verb reads ONLY the family, so a pre-family file converges at no verb | `npx omega migrate:markers` (the frozen aid) converts all four ONCE, run alone: the `# BEM>>>` block is deleted whole (its lines were framework-owned and the Default zone re-writes them), `firestore.rules` lands on the compiled-rules source shape with your own rules kept, and `database.rules.json`'s block is re-cut to the family markers, and the next verb brings its rules to today's ([#40](https://github.com/omegajs-dev/omega/issues/40)). Run it before any other verb: the target checks no longer recognize a pre-family file, and a `database.rules.json` without the family block stops the run ([the 2026-12-19 section](#2026-12-19-omega-stops-reading-the-old-shapes-left-outside-migrate-1395)) |
| Storage rules scaffold | `templates/storage.rules` granted the whole bucket to any signed-in user (`allow read, write: if request.auth!=null`) | Deny-all (`allow read, write: if false`) — a brand that serves files from Storage opts in per path it actually exposes ([#278](https://github.com/omegajs-dev/omega/issues/278)) | Nothing is rewritten in place: the scaffold writes `storage.rules` only when the file is missing, so a migrated brand keeps whatever it arrived with. Read that file once and narrow it by hand — a bucket-wide grant carried over from the old scaffold stays live until you do |

## `electron-manager` → `@omega.js/desktop`

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Package + entries | `require('electron-manager/main' \| '/preload' \| '/renderer' \| '/gulp')` (the scaffold README named a `/test/assert` entry the package never exported) | `require('@omega.js/desktop/main' \| '/preload' \| '/renderer' \| '/gulp')`; no assert entry: a suite checks with Node's own `node:assert/strict` | Swap the dependency and every require path in `src/main.js`, `src/preload.js`, the renderer components, and `gulpfile.js`; in the test files, require `node:assert/strict` in place of the assert entry, and take `describe` and `test` from `@omega.js/desktop/test` ([the 2026-12-11 shape](#2026-12-11-every-suite-takes-describe-and-test-definecases-and-expect-are-gone-1159)) |
| CLI | `em` / `electron-manager` / `mgr` bins | `omega` / `omg` / `mgr` | Replace the bin name in npm scripts and workflows |
| Config | `config/electron-manager.json` | `config/omega.json5` | Key-by-key table in [config.md](config.md#electron-manager-configelectron-managerjson--configomegajson5--done-checkpoint-18) — note the per-OS move: `targets.mac` / `.win` / `.linux` → `targets.desktop.platforms.mac` / `.win` / `.linux` |
| Apple signing material | The legacy company store, `omega-manager/.output/_shared/certificates/apple/` (one set for every brand, on one machine) | The signing tree ([#892](https://github.com/omegajs-dev/omega/issues/892)): each file is the brand's own under `.omega/certificates/apple/`, else its company's under `<company brand>/company/.omega/certificates/apple/`, and a new file goes to the company tree when the brand names a company. The layout is byte-for-byte the legacy one | **By hand, once**: copy `AuthKey_*.p8`, `certificates/*.cer` and `csr/*/{private.key,request.csr}` from the legacy store into the company tree, skipping `_backups` and the legacy `.p12` files (the walk re-exports those with the password it mints). The `csr/*/private.key` half is the load-bearing one: without it the walk ERRORS per type instead of minting a second certificate over a valid one. Step 5 of the [migration playbook](../manager/migration.md) |
| Unsigned mac builds | Every rung warned and carried on, so a mac release could publish unsigned and unnotarized on a green run | Each rung is an ERROR that stops the run ([#891](https://github.com/omegajs-dev/omega/issues/891)): the certificates walk, `validate-certs` (strict in the deploy precheck and in `publish`), the precheck's secrets push (`fatal` on all four frameworks), the workflow's mac steps (`exit 1`), and the notarize hooks (which now staple and PROVE with `stapler validate` + `spctl --assess`). There is no per-brand "unsigned mac" switch | Set `CSC_KEY_PASSWORD` and the `APPLE_*` three in the brand or company `.env` and run `omega manage --service certificates`; `CSC_LINK` and `APPLE_API_KEY` are DERIVED from the signing tree, so neither has to be typed. The env schema marks the set required once `certificates.providers.apple` is declared, and the deploy precheck refuses to publish a half set |
| Windows signing strategy | `config/electron-manager.json` → `signing.windows.strategy` | `config/omega.json5` → `targets.desktop.platforms.win.signing.strategy` | Move the key; the `.env` credential slots (`CSC_LINK`, signtool path, cloud-provider creds) keep their names |
| Windows runner logon account | `WIN_RUNNER_LOGON_ACCOUNT` + `WIN_RUNNER_LOGON_PASSWORD`, plus a DPAPI-encrypted `runner-logon.json` and an `omega runner set-credentials` subcommand, named the account the runner's Windows service ran as | GONE ([#337](https://github.com/omegajs-dev/omega/issues/337)). The signing runner is a Startup-folder `.cmd` in the logged-in user's own session: there is no service and no scheduled task, so there is no second account to name. Nothing read either key | `npx omega migrate` names both lines for deletion in every `.env` layer a brand owns. **On the signing box, by hand**: delete `WIN_RUNNER_LOGON_ACCOUNT` and `WIN_RUNNER_LOGON_PASSWORD` from its `.env` (and from GitHub Actions secrets if they were ever pushed), and delete `%APPDATA%\@omega.js/desktop\runner-logon.json`. Nothing replaces them |
| Windows EV cert reference | `WIN_EV_TOKEN_PATH`, with `WIN_CSC_LINK` silently accepted as a fallback alias by the signer and by `validate-certs` | `WIN_EV_TOKEN_PATH` only: the env-schema name, and the ONE name ([#337](https://github.com/omegajs-dev/omega/issues/337)). Nothing reads `WIN_CSC_LINK`, so a job that only gets it fails loudly naming `WIN_EV_TOKEN_PATH` | **By hand**: write the value as `WIN_EV_TOKEN_PATH` in the brand's `.env` or its company's, and delete `WIN_CSC_LINK` from the signing box's own ([runner.md](../desktop/runner.md#how-the-two-signing-keys-get-to-the-box)). The value (a SHA1 thumbprint or a `.pfx` path) is unchanged. electron-builder's own `WIN_CSC_LINK` is a different variable and is untouched |
| Windows signing runner install | `em runner`: home `%LOCALAPPDATA%\em-runner` (`C:\actions-runners` before v1.2.36), Startup shortcuts and GitHub-side runners named `em-runner-<host>-<org>` | `omega runner`: home `%LOCALAPPDATA%\omega-runner`, shortcuts and runners named `omega-runner-<host>-<org>` ([#337](https://github.com/omegajs-dev/omega/issues/337)). It knows only its own install: nothing names or removes the `em runner` one | **On the signing box**: take the old install down by hand ([the 2026-12-19 section](#2026-12-19-omega-stops-reading-the-old-shapes-left-outside-migrate-1395)), then `npx omega runner install` with `GH_TOKEN` set (`admin:org`) |
| Config validation | EM's local validation util | The shared `@omega.js/config` schema, at boot and in every command that reads the config | Nothing to move, but expect both to report schema findings a legacy config silently carried, and fix them |
| Preload global | `contextBridge.exposeInMainWorld('em', …)` → `window.em` | `window.desktop` | Rename every `window.em.*` call in renderer code |
| Theme controls | `data-em-theme-set="system\|light\|dark"` | `data-omega-theme-set="system\|light\|dark"` | Rename the attribute in every view |
| Client bridge | `web-manager-bridge.js`; `manager.webManager` in renderer entries | The renderer instance extends `@omega.js/client` (`omega.auth`, `omega.firestore`); main reads the account as `omega.auth` | Rewrite every `webManager.` call to `omega.` on the instance; the desktop shapes are in [one runtime shape](#2026-09-25-one-runtime-shape-on-every-package-945) |
| Environment | `BACKEND_MANAGER_KEY` in the app's `.env` | `OMEGA_ADMIN_KEY`, resolved through the `.env` cascade (shell > local > brand root > company) | `npx omega migrate --execute` renames the key in every `.env` layer the brand owns; in a brand monorepo put the value at the brand root and leave the target's placeholder commented |
| Bundler overrides | `config.em.webpack.externals`: an array of extra module names the desktop webpack build marked `commonjs2` external | GONE ([#737](https://github.com/omegajs-dev/omega/issues/737)): the bundler is esbuild and there is no consumer-facing override key. The externals set is the framework's native-module list plus what the consumer's own `package.json` declares from it | Delete the key. Nothing replaces it: ESM-only dependencies BUNDLE (a CommonJS bundle keeps `import.meta.url`, [#906](https://github.com/omegajs-dev/omega/issues/906)), and native modules stay external through the framework's own list. A consumer with a genuinely native module the list does not name raises it upstream: the list lives in `src/gulp/tasks/bundle.js` (`nativeExternals`) and grows there, so every brand gets the fix |
| Gulp task name | `webpack` — `npm run gulp -- webpack`, and `[@omega.js/desktop:webpack]` in the logs | `bundle` — `npm run gulp -- bundle`, `[@omega.js/desktop:bundle]` ([#737](https://github.com/omegajs-dev/omega/issues/737)) | Nothing for a normal consumer: the `build` / `package` / `publish` verbs are unchanged and nobody's npm scripts name the sub-task. Rename it in anything that invokes the gulp task directly, or greps `build.log` for the old tag |
| Downloads mirror | `targets.desktop.downloads: { enabled, owner, repo, tag }`: a second public repo (`download-server`) holding one `installer` tag of fixed-name copies of every artifact, written by the `mirror-downloads` gulp task and by `finalize-release` | GONE ([#799](https://github.com/omegajs-dev/omega/issues/799)): ONE public releases repo per brand, `<brand.id>-releases` by default, whose assets already carry no version ([#620](https://github.com/omegajs-dev/omega/issues/620)), so `/releases/latest/download/<asset>` is the permanent link the mirror existed to provide. All four `downloads.*` keys are retired keys a carrying config now fails validation on | Delete the `downloads` block. Nothing replaces it: the site already links the releases repo, and `targets.desktop.releases` (both keys optional) addresses it. If a published link points at the old mirror repo, redirect it or re-point it at `https://github.com/<owner>/<brand.id>-releases/releases/latest/download/<asset>` |
| Startup config | `startup.openAtLogin: true\|false`, a bare boolean | `startup: { openAtLogin: { enabled, mode } }` (`startup.mode` is a SEPARATE knob: the user-launch mode) | Rewrite `true` as the object under the same key: it throws at startup. A `false` still reads as off ([the 2026-12-19 section](#2026-12-19-omega-stops-reading-the-old-shapes-left-outside-migrate-1395)) |

## `browser-extension-manager` → `@omega.js/extension`

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Package + entries | `require('browser-extension-manager/build')` (the scaffold README named a `/test/assert` entry the package never exported) | `import build from '@omega.js/extension/build'` in each hook, an ES module ([the 2026-11-12 section](#2026-11-12-handlers-hooks-and-integrations-are-es-modules-962)); no assert entry: a suite checks with Node's own `node:assert/strict` | Swap the dependency; in `hooks/build/pre.js` and `hooks/build/post.js` the require becomes `import build from '@omega.js/extension/build'` and `module.exports =` becomes `export default`; swap the require path in `gulpfile.js`; in the tests, require `node:assert/strict` in place of the assert entry, and take `describe` and `test` from `@omega.js/extension/test` ([the 2026-12-11 shape](#2026-12-11-every-suite-takes-describe-and-test-definecases-and-expect-are-gone-1159)) |
| CLI | `xm` / `bxm` / `ext` / `browser-extension-manager` / `mgr` bins | `omega` / `omg` / `mgr` | Replace the bin name in npm scripts and workflows |
| Config | `config/browser-extension-manager.json` | `config/omega.json5` (`targets.extension: {}` — key presence enables the target) | Key-by-key table in [config.md](config.md#browser-extension-manager-configbrowser-extension-managerjson--configomegajson5--done-checkpoint-20) |
| Analytics secret | `analytics.providers.google.secret` in the config file | The brand `.env` → `GOOGLE_ANALYTICS_SECRET_EXTENSION`, delivered to the extension as `GOOGLE_ANALYTICS_SECRET` (the loader hard-fails secret-shaped config keys) | Move the value to the brand root's `.env` under `GOOGLE_ANALYTICS_SECRET_EXTENSION`; the build snapshot bakes it exactly as before |
| Runtime singleton | `import webManager from 'web-manager'`; `manager.webManager` | `import omega from '@omega.js/extension/<context>'`: the context's instance carries the client's modules | Swap the import in every context (background, popup, options, sidepanel, content scripts) and read the client off `omega`; the extension shapes are in [one runtime shape](#2026-09-25-one-runtime-shape-on-every-package-945) |
| DOM bindings | `data-wm-bind` | `data-omega-bind` | Rename the attribute in every view |
| Cross-context messages | `{ command: 'bxm:syncAuth' }`, `{ command: 'bxm:signOut' }` | `{ command: 'omega:syncAuth' }`, `{ command: 'omega:signOut' }` | Rename in any custom `runtime.onMessage` handler or sender the extension ships |
| Bundler | webpack 5 + `babel-loader` + `@babel/preset-env`, with per-lane code splitting (`*.chunk.<hash>.js` plus `.LICENSE.txt` sidecars beside every bundle) | esbuild through @omega.js/devkit's `bundle()` wrapper ([#738](https://github.com/omegajs-dev/omega/issues/738)). No consumer-facing bundler override key existed and none was added; there are no chunks and no license sidecars — every entry is ONE self-contained iife — and the syntax floor is esbuild's `target`, `chrome88, firefox91` (the MV3 minimums), not a browserslist guess | Nothing in a normal project: entry filenames (`assets/js/components/<name>.bundle.js`) are unchanged, and the manifest / views ask for the same paths. Two things to check: anything that referenced a chunk file BY NAME (nothing generated does), and any code that imported a package @omega.js/extension merely carries TRANSITIVELY — only the framework's DECLARED dependencies resolve from the framework now, so declare that package yourself or raise it upstream ([#87](https://github.com/omegajs-dev/omega/issues/87)) |
| Gulp task name | `webpack` — `npm run gulp -- webpack`, and `[@omega.js/extension:webpack]` in the logs | `bundle` — `npm run gulp -- bundle`, `[@omega.js/extension:bundle]` ([#738](https://github.com/omegajs-dev/omega/issues/738)) | Nothing for a normal consumer: the `build` / `publish` verbs are unchanged and nobody's npm scripts name the sub-task. Rename it in anything that invokes the gulp task directly, or greps `build.log` for the old tag |
| Build snapshot delivery | `packaged/<browser>/raw/build.js`: a JSONP file of BXM's own shape, plus a `build.json` sidecar beside it | `packaged/<browser>/raw/build.js` again, but the ONE OMEGA wrapper and the one writer every surface uses: `self.OMEGA_BUILD_JSON = { config, package, mode, license, builtAt };` plus its `config.dev` line ([#743](https://github.com/omegajs-dev/omega/issues/743)). The page template loads it first, `background.js` importScripts it first, and no bundle carries a copy. The `build.json` sidecar is gone | Nothing to do if you read `window.OMEGA_BUILD_JSON` / `self.OMEGA_BUILD_JSON`: the wrapper answers as before, and a `<script src="/build.js">` tag or `importScripts('/build.js')` in a template or worker you overrode is CORRECT again. The payload is the OMEGA subset, so a read of BXM's old flat keys moves (`omega.cache_breaker` → `config.buildTime`, `omega.environment` → `config.environment`, `omega.liveReloadPort` → `config.dev.liveReloadPort`). Tooling that read `build.json` runs `build.js` instead (`readBakedBuildJson()` in `src/gulp/tasks/utils/build-json.js`) |

## `web-manager` → `@omega.js/client`

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Package + import | `import webManager from 'web-manager'` (npm `web-manager`) | `@omega.js/client`, the browser base class `Omega`; each host framework exports the one instance | Swap the dependency and import the host's instance. The modules read as properties (`omega.auth`, `omega.firestore`, `omega.bindings`), and `initialize(configuration)` carries over: [one runtime shape](#2026-09-25-one-runtime-shape-on-every-package-945) |
| Global | `window.Manager` / a page-attached `webManager` | No window global: import the host framework's instance wherever it is needed | Delete the window assignments and the code that reads them |
| DOM bindings | `data-wm-bind` | `data-omega-bind` | Codemod rule `client-markup` (templates, consumer JS, and section `.json` descriptors alike) |
| Sign-out hook | `.auth-signout-btn` class, hardcoded in the auth module | The generic `omega-signout` click trigger (`registerTrigger('signout', …)` → class `omega-signout`) | Codemod rule `client-markup` renames the class everywhere it appears; custom behavior registers its own trigger instead of patching auth |
| Device module | `webManager.usage()` | `omega.device` | Rename the call sites (`usage.js` became `device.js` verbatim) |
| Configuration payload | The site emitted a `web_manager` block into `window.Configuration` | The `client` section of `OMEGA_BUILD_JSON.config` (#894, the row above) | Config-side rename: see the UJM row and [config.md](config.md); nothing dual-reads the old key |
| Version-check manifest | The client probed `/build.json` then `/@output/build/build.json`, reading `data.timestamp` OR `data['npm-build'].timestamp` | One fetch of the site's `build.json` — mounted under the page's `data-omega-path-prefix` stamp on a site served from a URL path ([#364](https://github.com/omegajs-dev/omega/issues/364)), `/build.json` at the domain root — and one read of `data.timestamp` (the omega web build emits exactly this) | Nothing to do on a migrated site. A site still serving the old path or the `npm-build` wrapper logs "No timestamp found in build.json" and never auto-reloads on a new deploy |

## `jekyll-uj-powertools` → `@omega.js/template-kit`

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Delivery | Ruby gem `jekyll-uj-powertools` in the `Gemfile` | JS package `@omega.js/template-kit`, vendored into `@omega.js/web` | Remove the gem line (the whole `Gemfile` goes — see the UJM engine row); nothing to install, the filters and tags are registered by the web engine |
| Tag + filter names | `uj_icon`, `uj_image`, `uj_readtime`, `uj_liquify`, … (`iftruthy`, `iffalsy`, `iffile`, `urlmatches` were already unprefixed) | `omega_image`, `omega_readtime`, `omega_liquify`, … — the four unprefixed names are unchanged, and `uj_icon` becomes MARKUP rather than a renamed tag (the icons row above) | Codemod rules `legacy-prefix` (every registered name) and `icon-tag-markup` (the icon tag); there are NO aliases, so a missed `uj_*` is an undefined tag/filter. Inventory: [docs/web/template-kit.md](../web/template-kit.md) |
| Site namespace | `site.uj.*` (`cache_breaker`, `date.year`, `date.iso`, `placeholder.src`); Jekyll's `site.time` | `site.omega.*`; the build stamp is `site.omega.date.iso`. `site.time` stays, set by the engine to the same instant ([#613](https://github.com/omegajs-dev/omega/issues/613)) | Codemod rule `legacy-prefix` handles `site.uj`; `site.time` needs nothing |
| Markup hooks | `uj-password-show`, `uj-password-hide`, `uj-language-flag`, `uj-language-dropdown`, `uj-schema-*`, `data-uj-no-translate` | `omega-password-show`, `omega-password-hide`, `omega-language-flag`, `omega-language-dropdown`, `omega-schema-*`, `data-omega-no-translate` | Codemod rule `legacy-prefix` renames all of them; check hand-written CSS/JS that selects on the old names |
| Ruby generators + hooks | `variable_resolver.rb`, `blog-taxonomy.rb`, `inject-properties.rb`, `dynamic-pages.rb`, `limit-collections.rb`, `markdown-images.rb`, `parallel-build.rb` | Engine features of `@omega.js/web` (frontmatter Liquid, collections + pagination, the `resolved` cascade) — not template functions | Nothing to migrate: they were never consumer-callable. Which of them exist today and which never got ported is [#78](https://github.com/omegajs-dev/omega/issues/78)'s table, not this register |

## `omega-manager` → `@omega.js/manager`

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Brand config home | Central: `omega-manager/.brands/<id>/config.json` (one repo describing every brand) | The brand's OWN repo: `config/omega.json5` | Convert the brand's config file into the brand repo using the tables in [config.md](config.md) (shared sections at the top level, per-surface settings under `targets.<name>`), then retire the `.brands/<id>/` entry |
| Enabled targets | `targets: ['website', 'backend']` — an array | `targets: { web: {}, backend: {} }` — an object where key PRESENCE enables the target | Rewrite the array as object keys; note the rename `website` → `web` |
| Repo topology | One clone per surface, located by `local.folder` + `github.orgMain` / `orgWebsite` | ONE brand monorepo: npm workspaces, `targets/<target>/` per enabled target ([docs/manager/brand.md](../manager/brand.md)) | Merge the per-surface repos into one brand repo as `targets/web`, `targets/backend`, `targets/desktop`, `targets/extension`; the brand root holds `config/omega.json5`, `.env`, `assets/`, and the workspace `package.json` |
| Durable state | `omega-manager/.output/<id>/state.json` | No durable-state CACHE at all — every provisioned fact lands in the brand's `config/omega.json5`, every secret in its `.env` ([#434](https://github.com/omegajs-dev/omega/issues/434)); the brand's own `.omega/state.json` keeps only per-machine records (the deploy stamps, [#479](https://github.com/omegajs-dev/omega/issues/479)) | Nothing to copy: a manage run resolves the ids from the platform and writes them into their real homes. Never commit `.omega/` |
| Service names (the last eight) | Services still carried their PROVIDER's name: `github` / `cloudflare` / `recaptcha` / `search-console` / `adsense` / `slapform` / `chatsy` / `replyify` ([#418](https://github.com/omegajs-dev/omega/issues/418)) | Every service now matches its config ROLE key: `repo` / `edge` / `captcha` / `search` / `advertising` / `forms` / `chat` / `email`. The provider KEYS underneath are unchanged (`repo.providers.github`, `edge.providers.cloudflare`, `captcha.providers.recaptcha`, `search.providers.searchConsole`, `advertising.providers.adsense`, `forms.providers.slapform`, `inbound.chat.providers.chatsy`, `inbound.email.providers.replyify`) — the service is the role, the provider is a value | Update `--service=<name>` in any script or cron (`--service=cloudflare` is now `--service=edge`, …) and expect the walk's `[NAME]` log tag to change with it |
| AGENTS.md healing | Line 1 imported `@node_modules/@omega.js/manager/AGENTS.md`; the walk rewrote that target and scrubbed the cp244 marker/skeleton lines | Superseded by the marked `AGENTS.md` of the 2026-09-29 section above: the next manage converges the file, every manager import dropped, every other line landing under Custom | Delete the generated heading and a leftover cp244 `<!-- ^ OMEGA framework agent guide ... -->` comment from under Custom by hand: the converge keeps both as your lines ([2026-12-17](#2026-12-17-omega-stops-cleaning-up-text-an-older-omega-wrote-1366)) |
| package.json script healing | Script values leading with the `omega-manager` bin token were healed to `omega` on every walk | Missing `manage: "omega manage"` and `deploy: "omega deploy"` scripts are minted; no existing value is ever rewritten, an old `start: "omega"`, `manage: "omega"` and the `omega-manager` token included | Set `start: "omega dev"` and `manage: "omega manage"` by hand where they still read `omega` ([2026-12-17](#2026-12-17-omega-stops-cleaning-up-text-an-older-omega-wrote-1366)). Replace the leading `omega-manager` token with `omega` by hand (arguments unchanged) — unedited, the script fails at run time with command-not-found: no `omega-manager` bin exists (Ian retired the vestigial shim, 2026-08-05) |
| Secrets store | `omega-manager/.output/<id>/secrets/*.json` | The brand's `.omega/secrets/*` plus the `.env` cascade (local → brand → company) | Move the files into the brand's `.omega/secrets/`; secret VALUES belong in `.env`, never in `omega.json5`. Leave `oauth.json`, the Google OAuth client, behind: nothing reads it |
| Brand assets | `omega-manager/.brands/<id>/assets/` | The brand repo's `assets/` (logo sources, templates); derived variants land in the gitignored `.omega/assets/` | Copy the source assets into the brand repo; a manage cycle regenerates the derived set |
| Entry point | `npm start` inside the omega-manager repo, all brands at once, `--brand <id>` to narrow | `npx omega` (or `npm run manage`) inside the BRAND root — one brand, always; `--service=<name>` still narrows to one service | Run the manage cycle from the brand repo; there is no cross-brand run |
| Retired flags | `--bump`, `--build`, `--sync`, `--deploy`, `--exec`, `--dirty`, `--force-recreate` | Gone with the multi-repo-clone model | Use the per-target verbs instead: `omega deploy` at the brand root fans out (backend → web → extension/desktop), `omega update` handles version bumps. The drop calls are recorded in [#78](https://github.com/omegajs-dev/omega/issues/78) |
| Quick task runner | `npm start -- --quick[=<task>]` in the omega-manager repo: one-off AI prompt tasks under `src/services/_quick/`, run across every brand | Retired; nothing replaced it | Nothing to migrate: a one-off task is a script in the brand, or an issue against the framework |
| Stripe test-flow simulator | `npm run stripe` in the omega-manager repo: the `stripe-cli` flows (cancellation, payment-failure, reset, trial-expiry), run by hand against Stripe test mode | The backend's payment journey tests (`journey-payments-*`: the `test` provider through the full unified pipeline, end to end) and the opt-in `--lane=stripe-live` lane (the pipeline against real Stripe test-mode events, forwarded by `stripe listen`): [docs/backend/payment-system.md](../backend/payment-system.md), [docs/backend/test-framework.md](../backend/test-framework.md) | Run `npx omega test` in the backend target; for real deliveries, `npx omega test --lane=stripe-live` with an `sk_test_` `STRIPE_SECRET_KEY` in `.env.testing` |
| Disperse `products`, `pricing-md` and `cdn` paths | Disperse copied the payment catalog into the backend's `backend-manager-config.json`, stripped hardcoded values from the website's `src/pages/pricing.md`, and copied the derived brand assets into a CDN repo and deployed it | Nothing is copied: every target reads `payment.products[]` in `config/omega.json5` directly. No `pricing.md` is written: pricing renders from that catalog (`site.pricing`, [docs/web/index.md](../web/index.md)). No CDN repo is fed: the derived asset set stays in `.omega/assets/`, and a CDN is a sibling web target ([config.md](config.md)) | Move any plan data a page kept by hand into `payment.products[]` (a page's `pricing.plans` front matter has no successor: [docs/manager/migration.md](../manager/migration.md)); declare a CDN as a sibling `cdn: { type: 'web' }` target |

## Cross-cutting

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Config keys (every framework) | Per-framework key names and homes | The omega.json5 schema | **Do not re-derive them here** — the key-by-key mapping tables are in [config.md](config.md#migration--legacy-configs--omegajson5), one table per legacy framework, and they are the SSOT |
| Config file | One JSON file per framework (`ultimate-jekyll-manager.json`, `backend-manager-config.json`, `electron-manager.json`, `browser-extension-manager.json`) | ONE format everywhere: `config/omega.json5`, merged `defaults ← company ← brand shared ← brand targets.<name> ← local shared ← local targets.<name>` | Convert once, delete the old file. In a brand monorepo the targets carry no config of their own: the brand root's file owns everything |
| Retired key names | Renamed keys used to validate clean and their contents vanished | Retired names FAIL validation wherever they sit, naming their replacement (`web_manager` → `client`, `firebaseConfig` → `cloud`), plus path-based retirements (`slapform` → `forms.providers.slapform`, `cloudflare` → `edge.providers.cloudflare`, …) | Fix what the validator names; the full retired list is [config.md](config.md#migration--legacy-configs--omegajson5) |
| Secrets | Secret values sat in the framework config files | Config hard-fails secret-shaped keys; secrets live in `.env`, resolved through the cascade shell > local > brand root > company | Move every secret out of config into `.env`, brand-root first so the targets inherit it |
| CLI bins | EVERY legacy framework shipped a `mgr` bin (plus `uj`/`bm`/`em`/`bxm`), so in a multi-target repo whichever npm hoisted won | One context-aware dispatcher: `omega` / `omg` / `mgr`, all identical — the nearest `package.json` walking up from cwd names the framework whose CLI runs | Replace legacy bin names in npm scripts and CI; run the verb from the target dir that owns it |
| CLI default | A bare `omega` / `mgr` at a brand root RAN the whole service walk (omega-manager's default command) | Every verb is named: `omega manage` is the walk (one name, no alias), `omega dev` the local stack, `omega deploy` the publish. A bare `omega` prints help and touches nothing ([#229](https://github.com/omegajs-dev/omega/issues/229)) | Replace bare `omega`/`mgr` invocations with `omega manage` in scripts, cron, and CI. A brand still carrying `manage: 'omega'` sets it to `omega manage` by hand: its own `npm run manage` prints help, and no walk rewrites it ([2026-12-17](#2026-12-17-omega-stops-cleaning-up-text-an-older-omega-wrote-1366)) |
| Per-target setup | `omega setup`, run BY HAND in every target (`cd targets/<dir> && npx omega setup`), and the default command a bare `omega` ran | The command is gone. Its LOCAL half (defaults scaffold, `package.json` scripts sync, peer-dependency check, locality check) is `ensureTarget()`, which every verb (`dev`/`build`/`test`/`deploy`) runs first, idempotently and offline. Its NETWORK half (secret publication, cert validation, repo provisioning, framework freshness) is a precheck inside `omega deploy`, opted out with `--no-secrets` on all three frameworks (desktop's `--quick` is gone). A bare `omega` prints help ([#675](https://github.com/omegajs-dev/omega/issues/675)) | Delete `npx omega setup` from npm scripts, CI workflows and runbooks: the verb beside it already does it. A scaffolded workflow's `npx omega setup && npm run build` becomes `npm run build`. Extension consumers on a pre-2.0.0 hook layout move their flat hook files into the nested layout by hand ([2026-12-17](#2026-12-17-old-shapes-move-by-hand-and-what-the-bulk-aid-gets-wrong-1388)): the bulk aid `npx omega migrate --target=<extension> --execute` moves them only on an installed 2.0.0 or lower |
| Package script spelling | Backend, desktop and extension wrote `npx omega <verb>` into every framework-owned target script (web already spelled it bare) | Bare `omega <verb>` on all four frameworks ([#748](https://github.com/omegajs-dev/omega/issues/748)) — npm puts `node_modules/.bin` on the path inside a script, so the prefix bought nothing there; `npx omega` stays canonical for docs and the terminal | Nothing by hand: the next verb's `ensureTarget()` rewrites every framework-owned key in place and a second run is a no-op — commit the one-line diff. A script key the framework never declares is yours and is never touched, and `npx omega <verb>` keeps working wherever you spell it yourself |
| Publish | Per-framework release scripts and `npu sync` | `omega deploy` on every target — deliberate, never triggered by a push; at a brand root it fans out (backend → web → extension/desktop) | Replace publish scripts with `omega deploy`; contract in [deploys.md](deploys.md) |
| Dependency updates | Framework self-update + peer-dependency auto-install at setup | The explicit `omega update` verb (installs the safe set, `--dry-run` only reports, majors opt-in). The peer-dependency install still rides every verb's `ensureTarget()` — a satisfied target installs nothing — and the framework self-update moved to the `omega deploy` precheck ([#675](https://github.com/omegajs-dev/omega/issues/675)) | Run it deliberately — [updates.md](updates.md) |
| Environment prefixes | `BACKEND_MANAGER_*`, `BEM_*`, framework-specific names | `OMEGA_*` — except a THIRD-PARTY credential, which keeps the vendor's own name (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `STRIPE_SECRET_KEY`); `OMEGA_*` is for the keys OMEGA itself mints or owns | Rename in `.env`, CI secrets, and every reader. `@omega.js/config`'s env schema is the current list — the brand root's `.env` stub renders from it |
| Default/Custom file markers | The marker grammar in `_.gitignore` (no framework scaffolds a target `.env` any more, and a marker-bearing `AGENTS.md` converges to the one project-root shape on the next verb) | **UNCHANGED: this is not legacy.** The Default/Custom marker grammar is the live defaults-engine mechanism that merges framework-owned lines into consumer-owned files | Leave the markers alone in migrated files; every verb's `ensureTarget()` rewrites the Default block and preserves everything under Custom |

## One provider shape — `role.providers.<provider>` ([#425](https://github.com/omegajs-dev/omega/issues/425))

Not a legacy→OMEGA row: this is an OMEGA-internal config rename, made
deliberately before the first npm publish closes the window. Config sections
carried four shapes for the same idea — a `providers` block, a singular pick
(`provider: 'sentry'`), a bare vendor key (`certificates.apple`) and a fourth
word (`payment.processors`) — so a consumer had to memorise which section used
which. Every role now names its vendors ONE way: `role.providers.<provider>`,
where key PRESENCE is the pick and `false` is the deliberate off switch. The
null = unset / false = disabled tri-state is unchanged; it just moved into the
key. `cloud` is the ratified exception (`cloud.provider` + `cloud.config` — its
discriminator is read by 34 runtime files across every framework's bootstrap
and already delivers no-rename-on-a-second-provider).

Every row below is enforced: the old path FAILS validation naming its
replacement, so nothing is silently lost. There is no dual-read.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Payment providers | `payment.processors.{stripe,paypal,chargebee,coinbase}` | `payment.providers.{stripe,paypal,chargebee,coinbase}` — contents identical | `npx omega migrate --execute` moves the block as it is. The singular `processor` followed one issue later — the whole word is `provider` now, stored data included ([#428](#one-word--provider-everywhere-428) below) |
| Apple signing | `certificates.apple.{bundleIdPrefix,capabilities,profiles,certificates}` | `certificates.providers.apple.{…}` — contents identical | Nest the `apple` block one level under `providers`. Windows signing will sit beside it rather than adding a second bare vendor key. Nothing on disk moves: the signing tree stays `.omega/certificates/apple/` |
| Domain registrar | `domain.provider: 'namecheap' \| 'squarespace' \| null` | `domain.providers.<registrar>` — e.g. `providers: { namecheap: {} }` | Replace the string with a keyed entry. **No entry = none chosen** and the domain service skips, exactly what `null` meant |
| Mailbox provider | `domain.email.provider: 'cloudflare' \| 'squarespace' \| 'privateemail' \| null` | `domain.email.providers.<provider>` | Same edit one level down. `domain.email.forwarding` stays role-level — it is provider-agnostic |
| Translation engine | `translation.provider: 'claude' \| 'chatgpt'` | `translation.providers.<name>` — `{ claude: {} }` or `{ chatgpt: {} }` | Replace the string with a keyed entry. An absent block still means `claude` (the no-API-key default), so a brand that never set `provider` needs no edit. `translation.model` stays role-level — it overrides whichever engine is chosen |
| Devlog writer | `devlog.provider: 'ghostii'` plus its settings flat on `devlog` (`lookbackDays`, `orgs`, `excludeRepos`, `excludeCommits`, `excludeTopics`, `includePrivate`, `postPath`, `destinations`, `overrides`) | `devlog.providers.ghostii.{lookbackDays,orgs,excludeRepos,excludeCommits,excludeTopics,includePrivate,postPath,destinations,overrides}` | `npx omega migrate --execute` moves the nine provider-hung keys inside `providers.ghostii` unchanged and drops the `provider` string (the key IS the writer). `devlog.enabled` stays role-level: it is the pipeline's switch, not the writer's |
| Error monitoring | `monitoring.provider: 'sentry'` plus its settings flat on `monitoring` (`org`, `dsn`, `environment`, `sampleRate`, `tracesSampleRate`, `scrubEmail`, `attachScreenshot`, `bundlePatterns`) | `monitoring.providers.sentry.{org,dsn,environment,sampleRate,tracesSampleRate,scrubEmail,attachScreenshot,bundlePatterns}` | `npx omega migrate --execute` moves the eight knobs inside `providers.sentry` unchanged and drops the `provider` string (the key IS the monitor). `monitoring.enabled` stays role-level. **Per-surface DSNs move too**: `targets.<name>.monitoring.dsn` → `targets.<name>.monitoring.providers.sentry.dsn`, moved the same way, and the manager's `monitoring/dsn` operation writes the new path. DSN presence is still the runtime enable signal; nothing on Sentry's side changes (same projects, same keys, same release tags) |
| Email marketing | `marketing.campaigns.provider: 'sendgrid'` + `marketing.campaigns.listId` | `marketing.campaigns.providers.sendgrid.listId` | `npx omega migrate --execute` nests `listId` under `providers.sendgrid` and drops the `provider` string. `marketing.campaigns.enabled` stays role-level. The list keeps its SendGrid UUID |
| Newsletter | `marketing.newsletter.provider: 'beehiiv'` + `marketing.newsletter.publicationId` | `marketing.newsletter.providers.beehiiv.publicationId` | `npx omega migrate --execute` nests `publicationId` under `providers.beehiiv` unchanged and drops the `provider` string. **`marketing.newsletter.enabled` AND `marketing.newsletter.content` stay role-level**: `content` (sources, categories, tone, template, theme, sponsorships) configures @omega.js/backend's newsletter GENERATOR, not Beehiiv, so it does not move. Beehiiv holds no copy of the id: inbound webhooks are matched against config, so there is no data migration |
| AI blog | `blog.provider: 'ghostii'` | `blog.providers.ghostii` (key presence chooses the writer) | Replace the string with an (empty) `providers.ghostii` entry, or omit the block — an absent `providers` still defaults to ghostii. `blog.enabled` and `blog.content` stay role-level (content is pipeline config) |

Per-target overrides convert on the same terms: a `targets.<name>` block
carrying any of these keys is resolved at the top level, so it fails validation
with the same message and takes the same edit.

Two words the brand files carried but nothing read are simply gone with the
edit: `marketing.campaigns.platform` / `marketing.newsletter.platform` (a
legacy-BEM spelling of the same pick) BECOME the provider key. They are not in
the retired-path guard — they were already dead config, so nothing was lost
before or after — but leaving one behind now buys nothing.

## One word — `provider` everywhere ([#428](https://github.com/omegajs-dev/omega/issues/428))

The other half of #425, and the same window: #425 normalized the config SHAPE
and deliberately left the singular runtime word `processor` standing, which
meant a brand read `payment.providers` in config and wrote `processor` on every
document it produced. Ian's ruling (2026-08-21): consistency wins — ONE word,
`provider`, in code, on the API, and in stored data. Everything below changed
together; there is no dual-read on any of it.

Third-party vocabulary is untouched: where a field name belongs to Stripe,
PayPal, Chargebee or Chargeblast, it is still read verbatim (Chargeblast's
alert payload still sends `processor`, and the route normalizes it onto our
`provider` on the way in).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Payments API param | `processor` on all eight payments routes (`intent`, `cancel`, `plan`, `portal`, `refund`, `uncancel`, `webhook`, `winback`) — body field or `?processor=` query, per route | `provider` in the same position | Rename it in every caller. A first-party brand gets this from the framework's own frontend; a CUSTOM caller (a mobile client, a server integration, a saved webhook URL at Stripe/PayPal/Chargebee) must be repointed — the webhook and dispute-alert routes read it from the QUERY STRING, so the URL registered at the provider changes too. `npx omega manage` rewrites the webhook URLs it owns; anything registered by hand is a by-hand edit. An unrenamed param is an `Unknown provider: undefined` 400, never a silent default |
| Checkout dev param | `?_dev_cardProcessor=test\|stripe\|chargebee` | `?_dev_cardProvider=…` | Update saved QA links and any script driving a dev checkout. The old param is ignored (the palette control reads only the new name) |
| Email merge field | `user_subscription_payment_processor` (path `subscription.payment.processor`) | `user_subscription_payment_provider` (path `subscription.payment.provider`) | Rename the token in every custom email template. An unrenamed token resolves to nothing — the merge-field table no longer declares the old name |
| Analytics param | `payment_processor` on every commerce event (`purchase`, `refund`, plan changes, trial events) | `payment_provider` | Rename it in saved GA4 explorations, custom dimensions, and any dashboard filtered on the old key. Registered GA4 custom dimensions are per-name: register `payment_provider` alongside, and historical rows keep the old name |
| Stored Firestore field | `processor` on `payments-orders` / `payments-intents` / `payments-webhooks`, `alert.processor` on `payments-disputes`, and `subscription.payment.processor` on `users` | `provider` / `alert.provider` / `subscription.payment.provider` | **This one has DATA.** Deploy the new backend and delete the old one's functions that run by themselves, or they write the old name again. Then run `npx omega manage --migration`, which prints what it would change and writes nothing, and the same with `--execute` ([the order](../manager/migration.md#the-order-for-a-brand-with-accounts)). `users` converts an account's own, `payment-provider` the four payment collections, in either order and as often as you like: a name beats a `null`, and with a name in both `provider` stays |
| Firestore composite index | `subscription.payment.processor` ASC + `subscription.cancellation.pending` ASC (the PayPal expiry cron's query) | Same index on `subscription.payment.provider` | The next verb's `ensureTarget()` rewrites `firestore.indexes.json`; deploy indexes before the backfill so the cron's query has one when the data lands. The old index is orphaned — delete it in the Firebase console once nothing queries the old field |
| Payment module directory | `libraries/payment/processors/<vendor>.js`, the per-route `<route>/processors/` folders, and `libraries/load-processor.js` (`loadProcessor()`) | `libraries/payment/providers/`, `<route>/providers/`, `libraries/load-provider.js` (`loadProvider()`) | Only a brand that requires a framework payment module by path (a custom route, a custom cron) is affected: repoint the require and rename the call |
| Admin payment sub-handler dir | `<brandRoot>/payment-processors/<productId>.js` — the per-product handler `POST /omega/admin/payment` loads | `<brandRoot>/payment-providers/<productId>.js` | Rename the directory. The file name's rule: [2026-11-30](#2026-11-30-a-payment-product-id-is-lowercase-letters-digits-and-hyphens-1178); a brand with no such directory (almost all) has nothing to do |

## Two homes, not three — the `.omega/state.json` CACHE retired ([#434](https://github.com/omegajs-dev/omega/issues/434))

omega-manager's three-bucket principle came across intact: user choices in
config, durable derived data in `.omega/state.json`, per-run transients in
`.omega/runs/`. The middle bucket did not earn its keep. Almost everything in
it was a CACHE of what each idempotent ensure re-reads from the platform on
every run anyway, and the handful of facts that were genuinely durable were
sitting in a gitignored per-machine file instead of the two homes the
frameworks actually read — so a fresh clone silently lost them, and a
brand's `omega.json5` could stay `null` for months next to a state file that
had the answer.

The rule now: **a provisioned fact lands in `config/omega.json5`, a secret
lands in the brand `.env`, and everything else re-derives.** The handler
return key `state` survives as the WITHIN-RUN carry (how the zone operation
hands its zone id to the operations after it) and is written to no file.

`.omega/runs/{ts}.json` is unchanged, and so is `.omega/state.json` — what
retired is its CONTENT, not the file. It lives on as the ONE per-machine
RECORD file, sectioned per fact kind
([#479](https://github.com/omegajs-dev/omega/issues/479)): its `deploy`
section is the record `@omega.js/devkit/deploy-record` writes on every
successful deploy verb, and future record kinds join it as sibling top-level
sections. Deploy-record owns only `deploy` and passes every other section
through verbatim, and nothing reads a retired section or the interim
`.omega/deploys.json` the records spent 0.45.0 in
([#449](https://github.com/omegajs-dev/omega/issues/449)): both move by hand
([2026-12-17](#2026-12-17-omega-stops-converting-old-brand-folders-and-files-1383)).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The state file | `.omega/state.json`, per-service keyed, written after every service | The service-keyed sections are gone, and nothing reads them. The file keeps only its machine records (`deploy`, and any future record section) | **This one has DATA.** By hand: copy each fact the rows below name to its home, then delete those sections, keeping `deploy` and every other record section ([2026-12-17](#2026-12-17-omega-stops-converting-old-brand-folders-and-files-1383)) |
| GA4 Measurement Protocol secrets | `analytics.streams.{target}.apiSecret` in state; the disperse service read it from there | `GOOGLE_ANALYTICS_SECRET_{TARGET}` in the brand `.env`, written by the analytics service; the schema's `deliverAs` composes each target's own `GOOGLE_ANALYTICS_SECRET` from it on every verb | Copy them by hand (the first row), or let the next `npx omega manage` re-resolve them from GA |
| VAPID key pair | `cloud.cloudMessaging.{vapidPublicKey,vapidPrivateKey}` in state | Public half → `cloud.messaging.vapidKey` in omega.json5 (it ships to every browser); private half → `VAPID_PRIVATE_KEY` in the brand `.env` | Split them by hand (the first row). Lose them and there is no API to re-read them: an interactive run re-prompts for the pair from the Firebase console |
| Cloudflare zone id | `edge.zoneId` in state (read by nothing across runs) | `edge.providers.cloudflare.zone` in omega.json5 — the id `omega purge` targets from a build, where no Cloudflare token is in play | Nothing by hand: the edge service keeps it current, and the resolved id always wins over a stale hand-set one |
| Reconcile confirmations | `search.gaLinked`, `payment.{radarConfirmed,disputesConfirmed}`, `cloud.authentication.oauthRedirectsConfigured`, `captcha.domainsConfirmed` in state | `search.providers.searchConsole.gaLinked`, `payment.providers.stripe.{radarConfirmed,disputesConfirmed}`, `cloud.oauthRedirectsConfigured`, `captcha.providers.recaptcha.domainsConfirmed` in omega.json5 | Copy them by hand (the first row), or confirm each again when an interactive manage asks. These are the only reconcile flags config keeps: each is a human console action with no read API on either side, so nothing can re-check it. Every OTHER flag was dropped: the ensure re-reads the platform |
| Everything else | Repo identity, Search Console property URL, GA stream ids and URIs, Stripe account id, provider product ids, Apple certificates/profiles/bundle id, Sentry project map, the Firebase SDK config, billing/firestore/database/storage/hosting/functions status, SendGrid + Beehiiv names | Not persisted anywhere | Nothing to do — every one of them is re-read from its platform (or re-derived from config) by the idempotent ensure that owned it. The provider product ids and the SDK config already had their config home; state was a duplicate |
| `@omega.js/manager/state` subpath export | `require('@omega.js/manager/state')` → `readState` / `writeState` / `statePath` / `STATE_DIR` | Removed. `writeRunOutput` moved to `src/lib/run-output.js` and is still exported from the package root | Delete the import. Nothing in the monorepo or any brand used it |

## One vocabulary — a brand's surfaces live in `targets/` ([#443](https://github.com/omegajs-dev/omega/issues/443))

Config has always called them `targets`; the folder they lived in said `apps/`,
and this monorepo's own `apps/` meant something else again — the in-repo test
BRANDS. Three meanings for two words. Ian's ruling (2026-08-21): one
vocabulary. A brand monorepo's surfaces live under `targets/`, and this
monorepo's brands live under `brands/`. Same behavior, new names — discovery,
scaffolding, the FILE_MAP semantics, disperse, the CI workflow templates and
every doc changed together, and nothing dual-reads `apps/`.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Brand folder | `<brandRoot>/apps/<target>` — `apps/website`, `apps/backend`, `apps/desktop`, `apps/extension`, `apps/website-admin` | `<brandRoot>/targets/<target>` — the dir names inside are unchanged | **By hand, once per brand**: `git mv apps targets`, then `npm install` at the brand root ([2026-12-17](#2026-12-17-omega-stops-converting-old-brand-folders-and-files-1383)). Nothing heals this inside a run: `omega manage` stops at its workspace check and other verbs find no targets. A brand carrying BOTH folders merges them into `targets/` by hand and deletes `apps/` |
| Root workspaces glob | `"workspaces": ["apps/*"]` | `"workspaces": ["targets/*"]` | By hand: change the `apps/*` entry to `targets/*`, every other entry kept. Run `npm install` at the brand root afterwards so npm re-links `node_modules/<app>` at the new path |
| Paths in YOUR files | `apps/website/...` in the brand's own scripts, CI workflows, editor config, READMEs, `.env` comments | `targets/web/...` | By hand: moving the folder changes none of your text. `npx omega manage` rewrites the workflow templates it owns; anything you authored is yours to grep |
| This monorepo's brand folder | `apps/sandbox-brand`, `apps/omega-playground`, `apps/newsflash-brand` | `brands/<same>` | Monorepo-internal — nothing for a consumer brand to do |
| CI base-path helper ([#455](https://github.com/omegajs-dev/omega/issues/455)) | `require('@omega.js/web/deploy').appPathPrefix()` — called by name from the scaffolded `.github/workflows/build.yml` | `targetPathPrefix()` — same signature, same behavior | A brand whose workflow still calls the old name re-scaffolds it (`npx omega manage` rewrites the workflows it owns) at its migration session; no alias exists |
| Config merge-layer word ([#455](https://github.com/omegajs-dev/omega/issues/455)) | The per-target-dir layer was the **app layer**: docs said `… ← app shared ← app targets.<name>`, `loadConfig()`/`composeTargetConfig()` returned `files.app`, and `resolveEnvChain()` returned `{ app, brand, company }` | The **local layer**: `… ← local shared ← local targets.<name>`, `files.local`, `{ local, brand, company }` | Nothing in an authored `omega.json5` changes (the layer is positional, no `app:` key ever existed). Code reading `files.app` or `chain.app` renames the key; no alias exists |

## One DNS flip — `emailurl.<domain>` rides the Cloudflare proxy ([#646](https://github.com/omegajs-dev/omega/issues/646))

Links inside a transactional email opened with the browser's insecure-site
warning on every brand not yet on OMEGA. The cause, confirmed live on
2026-08-27: SendGrid rewrites every link through the branded link host
`emailurl.<domain>`, that host serves NO certificate of its own
(`https://emailurl.<legacy domain>` fails certificate validation, while plain
HTTP answers), and the account's link branding carries no SSL setting at all —
every one of its 36 entries is `valid: true`, `legacy: false`, with no `ssl`
field. So a click could only ever land on an `http://` hop first, and Chrome
said so. The edge service's DNS default now creates that one record
**proxied**, so Cloudflare terminates TLS at the edge with the zone's own
certificate and forwards to sendgrid.net.

**The flip is ORDERED, and the DNS ensure enforces the order itself.** SendGrid
validates a branded link by resolving `emailurl.<domain>` as a CNAME to
sendgrid.net, and a proxied record answers with Cloudflare's addresses instead
— so proxying first locks a NEW domain's branding out of ever validating. Every
run the edge service reads `GET /v3/whitelabel/links` and only writes
`proxied: true` when SendGrid reports that host `valid: true`; until then the
record stays grey-clouded and the run warns, naming the record. Nothing to
sequence by hand: since
[#693](https://github.com/omegajs-dev/omega/issues/693) the campaigns
service CREATES the branding when the account has none, writes both of its
CNAMEs, waits for the validation later in the same walk, and flips that record
to proxied itself —
the edge service's next read agrees, because a valid branding desires a proxied
record.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| `emailurl.<domain>` CNAME → `sendgrid.net` | Grey-clouded (`proxied: false`), so the click resolved straight to SendGrid over HTTP | Orange-clouded (`proxied: true`) once SendGrid reports the link branding valid — the only SendGrid record that is; `emailauth`, the `<sendgrid id>` owner CNAME and both DKIM keys stay grey, because SendGrid validates those by CNAME lookup | **Per legacy brand, once**: run `npx omega manage` for a brand the edge service owns — an already-validated branding (every live ITW brand) flips on that run; a branding still pending stays grey with a warning, and the rerun after SendGrid validates flips it. By hand elsewhere: validate the branded link in SendGrid FIRST, then turn the proxy ON for `emailurl.<domain>` in Cloudflare |

## Unsubscribe-group ids leave the code — config carries them ([#649](https://github.com/omegajs-dev/omega/issues/649))

Every transactional send attaches a SendGrid unsubscribe (ASM) group, and BEM
hardcoded the seven ids in `constants.js`. Those ids belong to the SendGrid
ACCOUNT they were created in — ITW's — so a brand on any other account either
sent under a group that does not exist there or under a stranger's. Ids are
account data, never code: the campaigns service now provisions the seven groups
by NAME and writes each id into the brand's own `config/omega.json5`, and the
backend keeps only the KEYS (`GROUP_KEYS` in `constants.js`).

Matching by name is what makes sibling brands sharing one SendGrid account
converge: the second brand's run finds the groups the first one created and
lands the SAME ids.

**A missing id fails the send LOUDLY** (coded 400, naming the config path). It
is a programmer error — the manage walk never ran for this brand — and a
fallback would be the exact bug this removes.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| ASM group ids | `GROUPS` in `packages/backend/src/manager/libraries/email/constants.js` — seven literal ids compiled into the framework | `marketing.campaigns.providers.sendgrid.groups.<key>` in the brand's `config/omega.json5`, one integer per key (`orders`, `hello`, `account`, `marketing`, `security`, `newsletter`, `internal`) | **Per brand, once**: run `npx omega manage` (or `--service=campaigns`) — the campaigns service creates any group the account is missing and writes all seven ids into `config/omega.json5`. By hand: read the ids from SendGrid → Suppressions → Unsubscribe Groups and write the block yourself. The ensure matches by NAME, so on an account whose groups carry legacy-prefixed names ("BEM - Order Updates"), RENAME them to the canonical "OMEGA - " names FIRST (ids never change, so legacy sends keep working) — otherwise the ensure creates a duplicate set and unsubscribe state splits (this happened once on the shared account, repaired 2026-08-29). A brand on its own fresh account just gets its own groups. Until the block exists, every send throws instead of mailing under a foreign group |
| `prepare.resolveSender()` signature | `resolveSender({ sender, from, group }, brand, brandDomain)` | `resolveSender({ sender, from, group }, brand, brandDomain, omega)`: the fourth argument carries the config the ids live in | Only affects code calling `prepare.js` directly: pass `omega` as the fourth argument. `group:` still accepts a raw numeric id AND now accepts a group KEY, which resolves through config |

## `brand.subdomains` becomes web targets ([#588](https://github.com/omegajs-dev/omega/issues/588))

A legacy brand running sibling sites off one domain declared them as a
`brand.subdomains` list (soundgrail: `[app, music, exhale]`). Nothing in OMEGA
DECLARED that key (no schema rule, no default, never materialized) and one
thing read it: the cloud hosting op, which ensured an `api.{sub}.{domain}`
Firebase Hosting domain per entry. Ian's 2026-09-01 call: each subdomain shares
the ONE backend, and the fact the list was reaching for is a web TARGET.

So a target is the home. The target's NAME IS the subdomain, so a bare
`admin: { type: 'web' }` resolves to `https://admin.<brand host>`; an entry's own
`url` overrides it for a custom host, and every target shares one
`api.<domain>`. `subdomains` is a retired KEY now (a name test, so it fires at
every depth): a config still carrying the list fails validation with the recipe
instead of silently steering the hosting op.

The brand-level facts stay brand-level. `cloud.config.authDomain` is compared
against `brand.url` for every target (one Firebase project, one backend, one
authDomain), and so is the persona domain the test lanes seed. What IS per
target is the public surface: `site.url`, the gh-pages CNAME, and the deploy
path prefix, so `targets/admin` publishes to admin.acme.test instead of
over the main site.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| Sibling sites of one brand | `brand: { subdomains: ["admin", "cdn"] }`, unvalidated, read only by the cloud hosting op | `targets: { web: { type: 'web' }, admin: { type: 'web' }, cdn: { type: 'web' } }` ([config.md](config.md#targets-every-key-is-a-name-886)); each target lives in `targets/<name>` | **Per brand, once, by hand**: delete the `brand.subdomains` list and write the sibling keys (the names are the subdomains verbatim; add `url:` only where the host is NOT `<name>.<brand host>`). Create each `targets/<name>` dir; `npx omega manage` names the missing ones. No converter: the validator refuses the old key and names the replacement |
| Firebase Hosting API domains | `api.{domain}` **plus** `api.{sub}.{domain}` per subdomain entry | `api.{domain}` alone: one backend, one api host, however many targets | **Nothing to write**: the next `npx omega manage` reconciles the default site with the single domain. Any `api.{sub}.{domain}` a previous run created stays in Firebase and Cloudflare until removed BY HAND, because nothing deletes a live domain, so drop the custom domain in the Firebase console and its Cloudflare CNAME once no client calls it |

## Plan limits become the features catalog ([#647](https://github.com/omegajs-dev/omega/issues/647))

A metered feature used to be spelled TWICE on every product — a number in
`limits` and a display row in the `features` array — and its display copy was
unified across products by a BACKFILL rule (a definition on any one product's
copy explained every other). Its PACING was a third thing again: a product-wide
`rateLimit` that no single feature could opt out of.

So a feature is defined ONCE now, in a top-level `features` catalog (name, icon,
definition, and the `usage` block that meters it), and each product names only
its VALUE. A limit and the row that renders it can no longer disagree, because
there is only one place each fact is written. The backfill retires with the
duplication it existed to paper over: nothing repeats, so nothing needs
unifying.

The counting side changes with it. `Usage.init()` / `validate()` / `increment()`
/ `set()` / `update()` / `setUser()` / `addMirror()` / `setMirrors()` are gone,
replaced by ONE call — `await ctx.usage.consume('<feature>')` — which checks
both counters, refuses with a 429 naming which one hit, else counts and writes
([docs/backend/usage-rate-limiting.md](../backend/usage-rate-limiting.md)).
The hCaptcha over-limit fallback `validate()` carried goes with it: it had no
caller (`marketing/contact`, its only user, passed
`useCaptchaResponse: false`), and a captcha is a bot check, not a quota.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| A metered feature's limit | `payment.products[].limits: { requests: 100 }` | `payment.products[].features: { requests: 100 }`, against a `features.requests` catalog entry carrying a `usage` block | **`npx omega migrate --execute` does it**: each `limits` key moves into the product's `features` map (same number, a MONTHLY limit, `-1` unlimited), and each id gets a counted `features.<id>` entry (`usage: {}`), named by its list row or, with none, its id in sentence case. It refuses, the products left as written, a limit beside a `value` on one product, a counted id listed with no number, or a limited id the catalog authors as a perk |
| A feature's display copy | `payment.products[].features: [{ id, name, icon, definition, value }]`, repeated per product, definitions unified by a cross-product backfill | `features.<id>: { name, icon, definition }` once, and `payment.products[].features: { <id>: value }` | **`npx omega migrate --execute` does it**: the first name, icon (a bare `robot` becomes `fa-solid fa-robot`) and definition each id carries become its catalog entry, in first-appearance order, and each product keeps only `<id>: value` (`true` for a row with none). Two products giving one id different copy is refused, naming both: settle it by hand, then run it again. A feature a tier does NOT include becomes `false` or is omitted |
| Pacing | `payment.products[].rateLimit: 'daily' \| 'monthly'`, one shape for every metric on the product | `features.<id>.usage.pace: 'daily' \| false`, per feature | **Per brand, once, by hand**: delete `rateLimit`. Day pacing is now the DEFAULT on every counted feature, so a product that carried `rateLimit: 'daily'` needs nothing; one that carried `'monthly'` sets `usage: { pace: false }` on each of its features' catalog entries |
| Mirrored counters | `usage.addMirror('agents/x')` / `setMirrors([...])` at the call site, per request, writing the WHOLE usage object | `features.<id>.usage.mirror: ['agents']` in config, resolved from `user.owns.agents`, writing only the touched feature's counters | **Per brand, once, by hand**: delete the call-site mirror calls, name the document KINDS on the catalog entry, and make sure the code that creates an owned document records its id on the owner's `owns.<kind>` array (a framework field, server-written only). The migration leaves `owns` empty, so write the ids of the documents people have already there too |
| Proxy billing | `await usage.setUser(ownerUid)` swapped the counter's target user mid-request | Removed. A route that must bill another account resolves that account itself and counts against the mirror the catalog declares | **Per brand, by hand**: rework any proxy-billing route around `consume` + a catalog mirror. There is no replacement for silently re-pointing a counter at another user |
| The counting call | `await usage.validate(m); usage.increment(m); await usage.update();` | `await ctx.usage.consume(m)` | **Per brand, by hand**: replace the three-call dance (and the hand-rolled `getUsage() >= LIMIT` gates that grew around it) with one `consume`. It THROWS the 429 — catch it only to reshape the message |
| Anonymous counting | `Usage().init(ctx, { key: ip })` — an explicit key silently switched a signed-in user's storage too | `ctx.usage.forKey(ip)` — a SEPARATE counter | **Per brand, by hand**: replace each keyed `init` with `forKey`. A signed-in caller's own counters can no longer be redirected by passing a key |
| Per-user extra credits | `subscription.limits.<name>` on the account, read before the plan's own number | `user.usage.overrides.<feature>`, a number that wins over the plan's | **`npx omega manage --migration=users` moves them**, those higher than the plan gives, and names each one the config does not count. Admin-written only, and the reset cron never touches it |
| A page's own `features:` block | A page or layout could name a top-level `features:` frontmatter block of its own content (a marketing "Features" band) and read it as `resolved.features` | `features` is a CONFIG SECTION now, so a page key may not shadow it — rename the block (the framework's own `/download`, `/extension` and the neobrutalism index call theirs `highlights`) | **Per brand, by hand**: rename any top-level `features:` frontmatter block and its `resolved.features.*` reads. A section restated bare in `config:` is a build error naming the key, and a `site.features` read is one too, so an unmigrated page fails loudly rather than rendering an empty band |

## The user-connection feature is `connections` ([#788](https://github.com/omegajs-dev/omega/issues/788))

The lane a brand's users link third-party accounts through was named `oauth2`
in the API, the user record, the config section, the env prefix, the brand
provider folder and the callback URL, while the UI called it "Connections".
Ian's 2026-09-03 ruling: the product concept is a CONNECTION, and a connection
will not always be an OAuth grant — an API key or a bot token is one too — so
the whole feature carries the product word, and each stored record names its
own kind with a `type` field (`'oauth2'` today, the only kind that exists).
OAuth's own version is not the reason; OAuth 2.1 still calls itself OAuth 2.

Nothing dual-reads the old names. The user DOCUMENTS move in one step of the
brand migration — `npx omega manage --migration=users --execute`, whose `users`
migration writes `connections.<provider>` with its `type` and deletes `oauth2`
in the same write ([manager/migrations.md](../manager/migrations.md)) — and the
config key is a retired-key error naming its replacement. Everything else in
the table is by hand, once per brand. One transient at the deploy itself: a
connect attempt whose provider login was already open fails its callback once
(the state cipher and the session key changed with the name) and succeeds on
retry; its stale `usage/{uid}.oauth2` session clears with the daily clean.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| User record | `users/{uid}.oauth2.{provider}` | `users/{uid}.connections.{provider}`, each record carrying `type: 'oauth2'` | **The migration moves them**: `npx omega manage --migration=users` audits, `--execute` writes. Idempotent — a document already moved is a no-op, and a document carrying both keeps `connections` and drops the leftover |
| Route | `GET \| POST \| DELETE /omega/user/oauth2` | `/omega/user/connections`; the actions (`authorize`, `status`, `tokenize`, `refresh`) and the delete keep their names, but `authorize` and `tokenize` no longer accept an admin `uid` — a passed one answers 400 naming the argument, since both need the connecting user's own browser. `status`, `refresh` and the delete still take one as an admin (each acts at the provider on that user's behalf), and a trusted read of a stored token is `GET /omega/admin/firestore?path=users/<uid>` with the admin key ([#782](https://github.com/omegajs-dev/omega/issues/782)) | Repoint any caller of your own that names the path. The framework's own callers (the account page, the callback page) move with the framework. A server-side caller that passed a `uid` to `authorize` or `tokenize` moves that call to the user's OWN browser session — no admin key can stand in for it — and reads the resulting token through the admin firestore route |
| Config section | `oauth2: { <provider>: {…} }` | `connections: { <provider>: {…} }`: the per-provider block is byte-identical, with ONE change of meaning ([#793](https://github.com/omegajs-dev/omega/issues/793)): a PACKAGED provider (google, discord, spotify, twitch, kick) is `enabled: false` in the framework defaults, so an entry that relied on "absent means enabled" is now off | Rename the key in `config/omega.json5`, and add `enabled: true` to each packaged provider's block that does not already carry it — a brand's OWN provider is unchanged (present unless `enabled: false`). A config still carrying `oauth2` is a retired-key error naming the move ([config.md](config.md#migration--legacy-configs--omegajson5)) |
| Credentials | `OAUTH2_<PROVIDER>_CLIENT_ID` / `OAUTH2_<PROVIDER>_CLIENT_SECRET` | `CONNECTIONS_<PROVIDER>_CLIENT_ID` / `CONNECTIONS_<PROVIDER>_CLIENT_SECRET` | **`npx omega migrate --execute` renames the pair** for every provider in every `.env` layer the brand owns (the brand root's and its overlays, the company tree's, each target's), the value untouched ([config.md](config.md#retired-env-keys-the-migrate-table-omegajsmanager-srcmigrateretired-envjs)); rename the CI secrets any workflow injects them from by hand. The env schema does not know the old name, so a provider whose pair keeps it reads an empty client id and its authorize leg 500s |
| Provider console redirect URI | `<websiteUrl>/oauth2` | `<websiteUrl>/connections/callback` | **Register the new URI at every provider** whose block the brand declares (Google Cloud console, Discord developer portal, Spotify dashboard, …). Add it BESIDE the old one, deploy, then remove the old one — a redirect URI is matched exactly, so a deploy ahead of the console edit breaks every link attempt |
| Brand provider module | `targets/backend/src/oauth2/<name>.js` | `targets/backend/src/connections/<name>.js` | Move the directory. The lane resolves `${omega.cwd}/connections/` first and the package's own second, exactly as before |
| Website callback page | the `/oauth2` default page (`blueprint/auth/oauth2`) | `/connections/callback` (`blueprint/connections/callback`) | **Nothing for a brand that never overrode it.** A brand carrying its own copy moves it to the new path and layout name; `/connections` itself stays free for a future listing page |
| Provider module shape ([#793](https://github.com/omegajs-dev/omega/issues/793)) | `verifyIdentity(tokenizeResult, Manager, ctx, uid)`, `buildAuthorizeUrl(context)`, `revokeToken(token, {…})`, `verifyConnection(refreshToken, {…})`, `authParams`, `urls.tokenize` + `urls.refresh` + `urls.status`, and a copy of the "already connected" query inside `verifyIdentity` | ONE context object for every step, called as a method on the module: `identity(context)` (required, → `{ id, … }`), `authorize`, `exchange`, `refresh`, `revoke`, `status`; `params` for extra authorize params; ONE `urls.token`; `urls.revoke` optional; `urls.status` deleted | **Per provider module, by hand** (switchboard's YouTube provider is the known one outside this repo): rename the six members, fold `urls.tokenize`/`urls.refresh` into `urls.token`, rename `authParams` → `params`, drop `urls.status`, read `tokenizeResult`/`Manager`/`ctx`/`uid`/`clientId` off the one `context` argument, and DELETE the uniqueness query — the route owns it now and matches on `identity.id`, so the step just answers the identity, with a string `id`. A module missing `identity()` or `urls.token` throws at load naming the file |

## One target picker — `--target=` on every brand-root verb ([#780](https://github.com/omegajs-dev/omega/issues/780))

The brand-root fan-outs picked targets with `--only=<a,b>` / `--except=<a,b>`
while `omega test` picked with `--target=<a,b>`. One picker now, one spelling on
all six verbs (`deploy`, `build`, `clean`, `dev`, `update`, `test`): the tokens
are unchanged (a target key like `web`, or a target dir name like `website`), and
a token matching nothing stops the run: never a run-everything fallback, and
never the matched subset either.

Beyond parity, `--only` was also firebase's own flag on the backend target:
`firebase deploy --only hosting` picks a SERVICE, so one flag name meant two
things on one verb. That pass-through is untouched and stays a target-level
flag, run from `targets/backend`.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The brand-root target picker | `omega deploy --only=web,backend`, and the same flag on `build`, `clean`, `dev`, `update` | `omega deploy --target=web,backend` on every one of them | **Per brand, by hand**: respell `--only=` as `--target=` in npm scripts, CI workflows and shell aliases. Passing `--only` now fails loudly naming `--target=`, so nothing runs the wrong set silently |
| Subtracting from the set | `--except=<a,b>` (the default set minus these) | No subtractive form: name the exact set with `--target=` | **Per brand, by hand**: replace `omega dev --except=backend` with `omega dev --target=web`. A GUI/watcher target (desktop, extension) still has to be named to boot |

## The brand SOURCE repo derives as `<brand.id>-omega` ([#809](https://github.com/omegajs-dev/omega/issues/809))

Brand repo names grew inconsistent (`clockii-omega`, `omega-playground`,
`studymonkey-website`), so Ian ruled one rule on 2026-09-07: every repo a brand owns is
`<brand.id>-<role>`. The releases repo already derived that way (`<brand.id>-releases`);
the SOURCE repo's default was the bare `brand.id` and is now `<brand.id>-omega`. Nothing
else moved: the typed `repo.providers.github.repo` slug still wins, and the owner half is
unchanged.

The blast radius is every reader of `brandRepo()`: web's `omega deploy --direct` (its
Pages project address included), the manager's github service (org, repo and Pages
reconciliation), the backend's `resolved.github` CMS commits, and the release dispatch.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The brand source repo's default name | `brand.id` verbatim (`acme` → `Acme-Org/acme`) | `<brand.id>-omega` (`acme` → `Acme-Org/acme-omega`) | **Per brand, by hand, and only if the brand relied on the default**: either declare the existing name once with `repo.providers.github.repo: "<name>"` (a bare name, or an `owner/name` slug when the repo sits under another org), or rename the GitHub repo to `<brand.id>-omega` and let the default derive it. A brand that already types the slug is untouched |

## Public identifiers leave `.env` for config ([#893](https://github.com/omegajs-dev/omega/issues/893))

Six values were declared in both homes at once. Ian, 2026-09-12: "it seems our custom is
to put IDs in config. should we do that? seems like env is standard to be secrets only."
The rule that settles it is in [config.md](config.md) ("Config or env?"): config holds what
is PUBLIC by design (visible in a store URL, shipped to browsers, printed in a binary),
`.env` holds secrets, the login coordinates that only travel with a secret, and machine
paths. Nothing about the SECRET halves changed: `RECAPTCHA_SECRET_KEY`,
`PAYPAL_CLIENT_SECRET`, `CHARGEBEE_API_KEY` and every store API credential stay in `.env`.

There is no dual-read, so a `.env` layer that still declares one of the six FAILS the load
naming the move (`@omega.js/config`'s `env-retired.js`, checked in the ONE place a `.env`
layer is parsed; since the strict-schema change the line is unread instead, and `omega migrate`
names the move). The three listing ids also left the extension's CI secrets block: a
public id rides the config snapshot a deploy pushes, like every other config value.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The Chrome Web Store item id | `CHROME_EXTENSION_ID` in `.env` (+ a repo secret) | `targets.<name>.listings.chrome.id` | Move the value into config beside that listing's `url`, delete the `.env` line, and delete the repo secret |
| The AMO add-on id | `FIREFOX_EXTENSION_ID` in `.env` (+ a repo secret) | `targets.<name>.listings.firefox.id`, which IS the manifest's `browser_specific_settings.gecko.id` | Move the value into config, delete the `.env` line and the repo secret. A manifest declaring a different gecko id now fails the package: delete that key, or make the two match. A brand that never published gets the derived id pinned into its config by the extension's local scaffold, on the first verb run in the target |
| The Edge Partner Center product id | `EDGE_PRODUCT_ID` in `.env` (+ a repo secret) | `targets.<name>.listings.edge.id` | Move the value into config, delete the `.env` line and the repo secret |
| The reCAPTCHA site key | `RECAPTCHA_SITE_KEY` in `.env` (+ a web repo secret) | `captcha.providers.recaptcha.siteKey` (already declared) | Delete the `.env` line; most brands already carry the value in config. The manage walk's captcha service asks for it there now |
| The PayPal client id | `PAYPAL_CLIENT_ID` in `.env`, bridged into `process.env` at backend boot | `payment.providers.paypal.clientId` (already declared), read directly by the provider library | Delete the `.env` line; the config key is where it was already |
| The Chargebee site name | `CHARGEBEE_SITE` in `.env`, bridged into `process.env` at backend boot | `payment.providers.chargebee.site` (already declared), read directly by the provider library | Delete the `.env` line; the config key is where it was already |

## The four schema-less web sections retire ([#850](https://github.com/omegajs-dev/omega/issues/850))

`favicon`, `manifest`, `icons` and `currency` were legacy UJM presentation blocks the
config converter wrote under `targets.web`, with no schema rule anywhere: @omega.js/web
kept a private list so its own `config:` guard would pass them. Ian, 2026-09-09:
everything the build processes needs a schema definition, favicons stay auto-generated
with no consumer config, and any new web-only shape lives under `targets.web`, never at
the root. So the list is gone, `CONFIG_SECTIONS` is exactly the schema's list, and each of
the four is a registered retired path ([config.md](config.md#migration--legacy-configs--omegajson5)):
a brand still carrying one fails validation naming what answers it now. `omega migrate`
drops the three and moves the currency, with a note each.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The favicon folder | `targets.web.favicon.path` pointed the head's icon links at a folder of your own | The shipped set only: the target's own `src/assets/images/favicon/`, else the set the build derives from the brand's `assets/logo/brandmark.svg`, at `/assets/images/favicon` (plus a root `favicon.ico`) | Delete the key. Change the brand's brandmark, or put your own set in the target's favicon folder; there is no path to override |
| The browser chrome color | `targets.web.favicon.theme-color` fed the `theme-color` meta | **`brand.color`**, the one place a brand states its hex (the accent ramps derive from it too, [theming.md](theming.md)) | Delete the key. Set `brand.color` if it is not set already; a brand with no color emits no `theme-color` meta at all |
| The web app manifest block | `targets.web.manifest` | Nothing: no reader exists, and the manifest that ships is the favicon set's own `site.webmanifest` | Delete the key. Every value under it was already being ignored |
| The footer link icons | `targets.web.icons`, a name-to-markup map the footer looked each `link.icon` up in | The `icon` on the link itself, as Font Awesome classes: `icon: 'fa-brands fa-github'` ([#619](https://github.com/omegajs-dev/omega/issues/619), [icons.md](icons.md)) | Delete the key and spell each link's icon as its own `fa-*` classes in your `src/_includes/frontend/sections/footer.json`. The legacy block only ever held a `style`, which the lookup could never resolve, so those icons were rendering empty already |
| The price currency | `targets.web.currency` (or a root `currency`), read by the pricing JSON-LD | **`payment.currency`**, beside the providers that charge in it | Move the value. `omega migrate` does it for you; by hand it is one key |

## One platform vocabulary, and one shipping declaration ([#867](https://github.com/omegajs-dev/omega/issues/867))

OMEGA said `mac` in a login record, `macos` in an icon dir, `win` in a config key and
`chromium` in a build dir, all for the same three or four things. Ian, 2026-09-10: ONE
vocabulary, the client's (`getPlatform()` / `getBrowser()`), everywhere OMEGA speaks for
itself: platforms `mac`, `windows`, `linux`, `chrome`, `firefox`, `edge`; formats `dmg`,
`nsis`, `deb`, `appimage`, `snap`, `zip`, `store`. Node's `darwin`/`win32`,
electron-builder's `mac`/`win`/`AppImage` and GitHub's runner labels are foreign
vocabularies, each translated at one point; `APPLE_*` and `SNAPCRAFT_*` env names stay,
because they name vendors.

With it, what a target SHIPS became one declaration in one shape on both targets:
`targets.<name>.platforms.<platform>.formats.<format>`, presence = enabled, every platform
and format on by default, `false` to drop one, per-format settings inside the format.

**The config half is a migration, not hand-editing**:
`npx omega migrate --execute` at the brand root moves both retired keys with their settings in every
omega file it judges, and moves each desktop target's icon dir ([#1376](https://github.com/omegajs-dev/omega/issues/1376)).

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The Windows platform block | `targets.desktop.platforms.win` | `targets.desktop.platforms.windows` (installer knobs and `signing` unchanged inside it) | Run `npx omega migrate --execute`; it moves the block with every setting |
| What the desktop ships | implicit (deb + AppImage always, snap behind `platforms.linux.snap.enabled`) | `platforms.<platform>.formats.<format>` | Run `npx omega migrate --execute`: `linux.snap` moves into `linux.formats.snap` and its `enabled` flag becomes presence (`enabled: false` becomes `formats.snap: false`) |
| What the extension ships | implicit (every browser built, a store published when its API credentials happened to be set) | `platforms.<chrome|firefox|edge>.formats.<zip|store>` | Nothing to move: declare the block only to DROP something (`edge: false`) |
| The mac icon dir | `config/icons/macos/` | `config/icons/mac/` | Run `npx omega migrate --execute`; its desktop leg moves the dir in each desktop target, the one place the icons are read, and refuses when `config/icons/mac/` already exists |
| The chromium build dir | `packaged/chromium/raw/` + `packaged/chromium/extension.zip` | `packaged/chrome/raw/` + `packaged/chrome/extension.zip` | Nothing to move (the dir is generated): re-point a "Load unpacked" bookmark and any local script |
| The opera extension build | `packaged/opera/` (a third build, published nowhere: the Opera Add-ons have no API) | gone | Nothing. Opera installs the chrome build like every other Chromium browser |
| The site's download links | `/download/mac/universal`, `/download/windows/universal`, `/download/linux/debian` | `/download/mac/dmg`, `/download/windows/nsis`, `/download/linux/deb` | Nothing: the three old segments keep their pages as redirects to the same file. `/download/linux/snap` now goes to the brand's Snap Store listing |
| The desktop asset names | `<Product>-mac-universal.dmg`, `<Product>-windows-universal.exe`, `<Product>-linux-debian.deb` | `<Product>-mac-dmg.dmg`, `<Product>-windows-nsis.exe`, `<Product>-linux-deb.deb` | Nothing in the brand. The next release publishes the new names, and the site links them from the same table; a link typed by hand somewhere outside OMEGA needs retyping |
| The `platforms` workflow input | accepted `darwin`, `win`, `ubuntu` as spellings | `mac`, `windows`, `linux` (or `all`) | Retype any saved dispatch that used an alias. `mac,darwin` used to turn the Windows leg on, because `darwin` contains `win` |
| Each env key's mint page | the manager's REQUIRES registry, per service | the env schema's `label` / `url` / `hint` | Nothing in a brand: the walk asks from the schema now, which is why the signing and store credentials can be asked for at all |

## One dispatch trigger on every workflow ([#923](https://github.com/omegajs-dev/omega/issues/923))

All four templates accepted a second trigger, `repository_dispatch: [omega-deploy]`,
and the HTTP surface advertised it as a way in. It never worked the way it read:
an event TYPE is not a ref, so such a run checks out the DEFAULT branch, which
since [#915](https://github.com/omegajs-dev/omega/issues/915) never carries
the deploy tree. Nothing in OMEGA ever sent one, so the trigger is gone rather
than pinned.

| Contract | Old form | New form | Manual migration step |
|---|---|---|---|
| The workflow dispatch channel | `POST /repos/<o>/<r>/dispatches` with `{"event_type":"omega-deploy"}` | `POST /repos/<o>/<r>/actions/workflows/<file>/dispatches` with `{"ref":"omega-deploy"}` | Retype any caller outside OMEGA that sent the event type. A brand's own verbs already dispatched this way, so nothing in the brand changes; its next omega verb rewrites the composed workflow |

## Deliberate compatibility that REMAINS

Old forms the new system still speaks ON PURPOSE, because a party outside this
ecosystem still sends them. They are NOT accommodations to clean up: each one
retires when its named condition is met, and never unilaterally.

| Compatibility | Who still speaks it | Retirement condition |
|---|---|---|
| `backendManagerKey` sent in outbound request bodies (`process.env.OMEGA_ADMIN_KEY` under the OLD field name) | Legacy-BEM parent deployments, the Ghostii API, and ITW's `wrapper` Cloud Function — all still reading that field | Each upstream migrates to the new stack and accepts the `omega-admin-key` header; fix per upstream, never unilaterally |
| The Ghostii flat-article response fallback | api.ghostii.ai, whose production backend runs legacy BEM and can return the flat field shape | Ghostii returns only the structured shape |
| `legacyProductIds` / `legacyPlanIds` matching in the PayPal and Chargebee providers | Currently-billing subscribers on plan/product IDs created before the current catalog | The last subscription on a legacy ID ends or is migrated |
| The legacy desktop deep-link param translation in web core auth (`?destination=&source=app&signout=&cb=` → `returnUrl` / `authSignout`, chained through `/token`) | Shipped legacy desktop apps whose auth links are baked into installed binaries | Those app versions are out of circulation |
| Fixed legacy download filenames in the desktop mirror-downloads task (`Somiibo.dmg`, `Somiibo-Setup.exe`, `somiibo_amd64.deb`) | Every published download link and site pointing at the stable, version-less filename | No published link depends on the stable filename |
| A visitor's old campaign note, which a website turns into today's (`migrateLegacyAttribution()` in web's `core/js/core/query-strings.js`) | The visitor's own browser, where no command of omega's reaches it. It is converted once, and its old form deleted | The core brands have moved |
| A missing answer about mails counts as no "no" (`isMarketingRevoked()` in the backend's email library) | An address with no account, which has no record of an answer | None: it is a present shape |
