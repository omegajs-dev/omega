# Stripe Webhook Forwarding

- **Dev forwarding is switched off today.** `npx omega serve`, `npx omega emulator` and `npx omega stripe` (alias `stripe:listen`) each call the backend's one forwarder, and it prints `Stripe webhook forwarding is currently disabled - coming soon!` and starts nothing. `npx omega stripe` then exits.
- The one lane that forwards real Stripe deliveries today is the opt-in test lane, `npx omega test --lane=stripe-live` ([test-framework.md](test-framework.md#opt-in-lanes---lane)).

**What the forwarder checks once it is switched on:**
- `STRIPE_SECRET_KEY` set in the `.env` cascade (the target's `.env`, else the brand's)
- `OMEGA_WEBHOOK_KEY` set in the same cascade
- [Stripe CLI](https://stripe.com/docs/stripe-cli) installed
- A missing one skips the forwarding with an info line.

The forwarding URL is: `http://localhost:{hostingPort}/omega/payments/webhook?provider=stripe&key={OMEGA_WEBHOOK_KEY}`

- Both forwarders run `stripe listen --latest` (one argument list, `src/cli/utils/stripe-listen.js`), since the Stripe CLI takes no exact version: events arrive in Stripe's newest version, whose fields the backend reads the same as in `STRIPE_API_VERSION`.
- The pipeline never reads the version a payload came in anyway: it places each event by Stripe's own record ([payment-system.md](payment-system.md#a-webhook-is-placed-by-the-providers-record-not-its-payload)).

The key on that URL is the whole check: a forwarded delivery is verified exactly like a real one, and the backend holds no Stripe signing secret ([payment-system.md](payment-system.md#webhook-verification)).
