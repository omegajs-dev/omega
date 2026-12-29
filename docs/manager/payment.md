# The payment service — products, prices, and webhooks

The `payment` service reconciles the brand's payment providers to `payment.products`: Stripe
(account profile, products + prices, webhook, plus the two Dashboard-only guidance checks),
PayPal (catalog products + billing plans, webhook), and Chargebee (item family → items → item
prices, webhook). Product ids are written back into omega.json5, their one home.

## What it reconciles

**Stripe** — `stripe-account` (business profile diffed to brand config),
`stripe-radar` and `stripe-disputes` (Dashboard-only, so: guidance + an interactive confirm),
`stripe-webhook`, `stripe-products` (config id → metadata match → create; stale
prices ARCHIVED, since Stripe cannot delete a price).

**PayPal** — `paypal-account` (an auth probe that also resolves live vs sandbox),
`paypal-webhook`, `paypal-products` (catalog products: config id → exact name → create; billing plans matched by
interval + amount + currency + trial-cycle presence, duplicates and stale plans deactivated, legacy
products' active plans deactivated so no new subscription lands on them). A product with
`trial.days` gets TWO plans per paid interval — the trial twin and the skip-trial twin,
named `<Display> (Monthly)` and `<Display> (Monthly, no trial)` — because PayPal puts a
trial on the PLAN, so a buyer who is not owed one needs a plan with no free cycle on it
([#761](https://github.com/omegajs-dev/omega/issues/761)). Neither twin is a duplicate
or a stale copy of the other, so a rerun creates and deactivates nothing; a brand that
already ships trials needs ONE manage run to mint the new twins.

**Chargebee** — `chargebee-account` (an API-access probe), `chargebee-webhook`,
`chargebee-products` (fully deterministic ids — family `{brandId}`, item
`{brandId}-{productId}`, price `{brandId}-{productId}-{interval}` — so resolution needs no
stored state at all: a 404 on the deterministic id means "create it").

**Coinbase Commerce** — **nothing**, and that is the whole design
([#642](https://github.com/omegajs-dev/omega/issues/642)). A crypto charge is created ad
hoc at checkout, so there is no catalog to reconcile, and its webhook endpoint is set by hand
in the Coinbase dashboard (the API manages none). Its entire manage-time surface is the
CREDENTIAL, which the setup contract asks for in `setup` — gated on
`payment.providers.coinbase.enabled` being explicitly `true`, so a brand that never turned
crypto on is never asked for a key it has no use for. `--provider=coinbase` therefore asks for
the key and then skips, saying so.

### The order of the changes

- **A product comes first, then its prices.** A refused product gets none, and the other products go on. Chargebee's item family comes before every item.
- **A price at another amount, or in another currency, goes off sale and the new one is made, in one change** at Stripe and PayPal. Who pays by the old one goes on paying it. When the new one is refused, the line says that the product may not be on sale until a run makes it.
- **PayPal's legacy plans go last.** They stay on while anything before them in the step was refused, so a brand always has a plan to sell.

### The currency

- **Every price is made in `payment.currency`** ([which codes it takes](../shared/config.md#the-currency)), its amount as [the config has it](../shared/config.md#amounts-of-money). A price is matched by its currency too.
- **A currency that one provider lacks stops the service before it makes anything anywhere.** Else a brand would sell at one provider and fail at the other. The line names the provider and the two ways out:

```
PayPal takes no KRW, and payment.currency says KRW. Nothing was made at any payment service. Choose another currency, or turn PayPal off with payment.providers.paypal: false
```

- **Every provider the config turns on is asked**, by its public keys there: PayPal by its `clientId`, say. It counts as well when `--provider` narrows the run to another one, or when this computer lacks its secret key.
- The service then ends as failed, and the walk stops there unless it runs with `--continue-on-error`.
- PayPal takes 22 currencies, listed as `PAYMENT_PROVIDERS.paypal.currencies` in `@omega.js/config`. What Stripe or Chargebee lacks, their own refusal names.
- **Chargebee takes a currency only once it is switched on there**, by hand: Settings, Configure Chargebee, Currencies. A refused price says so.
- A Chargebee price in dollars has the id above. In any other currency the code stands behind it, `{brandId}-{productId}-monthly-eur`, and behind its inner name, `(Monthly) EUR`. The name a customer reads has none.
  - Chargebee keeps one price for each currency and period. So the old one stays, since plans may run on it, and no checkout names it.

### To change the currency

1. On Chargebee, switch the new currency on.
2. Write `payment.currency`, and every `unitAmount` anew: the products', and `payment.winback.unitAmount`. omega never exchanges a number.
3. Run `npx omega manage --service=payment --dry-run` and read which prices it would make.
4. Run it again without `--dry-run`, and deploy the backend and the website right after it. Between the two a new checkout fails.

- Running plans go on in the old currency until they end ([what that means for them](../backend/payment-system.md#a-plan-in-another-currency-than-the-brands)).

### Webhooks

- **Every webhook step leaves one working webhook on the brand's API address**, on all three providers. It is matched by its exact URL and made when missing. One the provider turned off is turned on again, and its events are corrected where the provider shows them.
  - Every other webhook at that address goes: a second one with the same URL, or one with an old key. One on another host or path is never touched.
  - An old webhook goes only once the new one works, so a brand is never left with none.
- **`stripe-webhook` creates its endpoint in `STRIPE_API_VERSION`** (`@omega.js/config`), the one Stripe API version every omega client speaks ([docs/backend/payment-system.md](../backend/payment-system.md#stripe-is-spoken-to-in-one-stated-api-version)).
- Stripe never changes an existing endpoint's version, so an endpoint at the brand's URL with another major (the word after the dot) or none is REPLACED: the new one is created first, then the old one deleted.
- Both may deliver one event meanwhile, and the backend keeps one document per event id. A second run changes nothing; one in the same major is kept.
- A dry run creates and deletes nothing and prints the plan.

## Config

- `payment.enabled: false` (or `payment: false`): skip. The service also skips when `payment.products` has no paid,
  non-archived entry.
- `payment.products[]` — the SSOT. Free tiers have no prices; an archived product keeps its
  provider objects but stops being reconciled.
- `payment.products[id=…].{stripe,paypal}.productId`: written back on create/match, at once, into the product's row of the brand's own `config/omega.json5`.
  - So a brand that sells its company's products needs those rows in its own file. Without them the step fails before it makes anything, and prints the rows to add. The list there replaces the company's, so it names every product the brand sells.
- `payment.providers.stripe.{publishableKey,updateAccountInfo,radar,radarConfirmed,disputesConfirmed}`,
  `payment.providers.paypal.clientId`, `payment.providers.chargebee.site` — the public halves
  live in config; each provider can be disabled with `payment.providers.<name>: false`.
- `payment.providers.coinbase.enabled` — the exception, because Coinbase Commerce has NO public
  half: its API key is the entire credential, so `enabled` (default OFF) is both the switch and
  the opt-out, and the setup flow's "Disable permanently" lands `false` THERE rather than on the
  provider block.
- `brand.images.brandmark` — the product image the providers show (omega-manager hardcoded a
  company CDN).

**Credentials**: `STRIPE_SECRET_KEY`, `PAYPAL_CLIENT_SECRET`, `CHARGEBEE_API_KEY`,
`COINBASE_COMMERCE_API_KEY` — each OPTIONAL (`gates: false`), so a missing Stripe key never
gates a PayPal brand and each entry's "Disable permanently" writes only its own provider's
`false` (coinbase's lands on `payment.providers.coinbase.enabled`). `OMEGA_WEBHOOK_KEY` is
OMEGA's own and is minted, not asked for. `--provider=stripe|paypal|chargebee|coinbase`
narrows a run to one provider's operations.

## Gotchas

- **A shared Firebase project has no `api.{domain}` backend** to receive events, so every
  webhook operation is skipped there.
- **Stripe can refuse a key the change of the account's own profile.** The change then waits for the owner: the step warns and names the Dashboard page, and `payment.providers.stripe.updateAccountInfo: false`, which turns the profile sync off.
  - No answer from Stripe, a fault there or "too many requests" is a failure.
- **Radar rules and Enhanced Dispute Protection have no API.** They print the desired rules
  plus a Dashboard deep-link and stay warned until confirmed; the confirmation is one of the
  few reconcile flags config keeps ([#434](https://github.com/omegajs-dev/omega/issues/434)).
- **Chargebee does not return `enabled_events`**, so event drift cannot be diffed: events are
  set on CREATE only, and changing them means delete + recreate.
- **Chargebee has no daily billing cycle**, and its one-time `once` prices are not managed yet
  (a visible note, not a silent skip).
- **PayPal sandbox mode** reconciles the payments-QA fixtures, so the step closes with the
  sandbox-buyer reminder.
