/**
 * Schema rules for `payment`: the currency every price is in, each provider's public
 * datum, the product catalog, the cancel flow's save offer and the cart reminders.
 * The section's own switch (`payment.enabled`) is the manager's, in schema-manager.js.
 */

// The durations a winback coupon can be built for on every provider that supports the
// offer. Stripe's 'repeating' needs a duration_in_months nothing here asks for. It lives
// HERE, with the rule that enumerates it, and schema.js and winback.js hand it on.
const WINBACK_DURATIONS = ['once', 'forever'];

// The keys of one product. A list's items are checked for their keys alone, so the type,
// the prices and the features of each are validate.js's to judge.
const PRODUCT_RULES = [
  {
    path:        'payment.products.id',
    type:        'string',
    required:    false,
    description: "The product's own id, which every provider, order and account names it by.",
  },
  {
    path:        'payment.products.name',
    type:        'string',
    required:    false,
    description: "The product's name, on every page, mail and provider.",
  },
  {
    path:        'payment.products.type',
    type:        'string',
    required:    false,
    description: "'subscription' or 'one-time'. Every product names it, the free tier too.",
  },
  {
    path:        'payment.products.unitAmount',
    type:        'object',
    required:    false,
    description: 'The prices, each a whole number in the smallest unit of payment.currency: { monthly: 999, annually: 9999 } for a subscription by its cadences, { once: 4999 } for a one-time product. A subscription with none is the free tier.',
  },
  {
    path:        'payment.products.trial.days',
    type:        'integer',
    required:    false,
    description: "How long the subscription's free trial runs, in days.",
  },
  {
    path:        'payment.products.features',
    type:        'object',
    required:    false,
    description: 'What the product includes, { <catalog id>: value }: a number on a counted feature (the MONTHLY limit, -1 unlimited), or true/false/a string on a perk.',
  },
  {
    path:        'payment.products.description',
    type:        'string',
    required:    false,
    description: "What the product is, at each provider and on the checkout page. The brand's own description at a provider when unset.",
  },
  {
    path:        'payment.products.tagline',
    type:        'string',
    required:    false,
    description: "The short line under the product's name on the pricing page.",
  },
  {
    path:        'payment.products.popular',
    type:        'boolean',
    required:    false,
    description: 'The highlight badge on the plan card.',
  },
  {
    path:        'payment.products.url',
    type:        'string',
    required:    false,
    description: "Where the plan's button goes. Unset, a free plan goes to /signup, the enterprise tier to /contact, and a paid plan to the checkout.",
  },
  {
    path:        'payment.products.enterprise',
    type:        'boolean',
    required:    false,
    description: 'The talk-to-us tier: its own full-width row, never a card.',
  },
  {
    path:        'payment.products.hidden',
    type:        'boolean',
    required:    false,
    description: 'Never rendered on the pricing page, still created on every provider and purchasable by id, as QA tiers and grandfathered plans are.',
  },
  {
    path:        'payment.products.archived',
    type:        'boolean',
    required:    false,
    description: 'No longer sold: its objects stay at each provider, which are no longer kept in step, and every new checkout refuses it.',
  },
  {
    path:        'payment.products.stripe.productId',
    type:        'string',
    required:    false,
    description: "Machine-written: the product's id at Stripe.",
  },
  {
    path:        'payment.products.stripe.legacyProductIds',
    type:        'array',
    required:    false,
    description: 'Older ids of the product at Stripe, whose subscriptions still resolve to it.',
  },
  {
    path:        'payment.products.paypal.productId',
    type:        'string',
    required:    false,
    description: "Machine-written: the product's id at PayPal.",
  },
  {
    path:        'payment.products.paypal.legacyProductIds',
    type:        'array',
    required:    false,
    description: 'Older ids of the product at PayPal, whose subscriptions still resolve to it and whose plans go off sale.',
  },
  {
    path:        'payment.products.chargebee.itemId',
    type:        'string',
    required:    false,
    description: "The product's item at Chargebee, which its price ids begin with.",
  },
  {
    path:        'payment.products.chargebee.legacyPlanIds',
    type:        'array',
    required:    false,
    description: 'Older plans of the product at Chargebee, from before its items, whose subscriptions still resolve to it.',
  },
];

const PAYMENT_RULES = [
  {
    // Which codes it takes is validate.js's to say, one line for each wrong one
    path:        'payment.currency',
    type:        'string',
    nullable:    false,
    required:    false,
    default:     'USD',
    description: "The one currency the brand sells in, an ISO 4217 code in three capital letters: what every price is made, charged, refunded, stored, shown and reported in. A sale that was made keeps the currency it was made in, so a brand that changes it writes every unitAmount anew. Defaults to 'USD'.",
  },
  {
    path:        'payment.providers.stripe.publishableKey',
    type:        'string',
    required:    false,
    match:       /^pk_(test|live)_/,
    description: 'Stripe publishable key. Lives in config (not secret); the secret key stays in env.',
  },
  {
    path:        'payment.providers.paypal.clientId',
    type:        'string',
    required:    false,
    description: 'PayPal client ID. Lives in config; secret stays in env.',
  },
  {
    path:        'payment.providers.chargebee.site',
    type:        'string',
    required:    false,
    description: 'Chargebee site slug.',
  },
  {
    path:        'payment.providers.coinbase.enabled',
    type:        'boolean',
    required:    false,
    default:     false,
    description: 'Coinbase Commerce (crypto) checkout, one-time purchases only. Its ONLY credential is a secret (COINBASE_COMMERCE_API_KEY), so there is no public datum to gate on: this is the switch, default OFF, because an accidental ON shows a Crypto button no key can complete.',
  },
  {
    path:        'payment.products',
    type:        'array',
    required:    false,
    description: 'Product catalog, lowest tier first, referenceable from every target and the ONLY pricing-page source. The keys of a product are the rows below, a closed list: any other stops the load.',
  },
  ...PRODUCT_RULES,
  {
    path:        'payment.winback.enabled',
    type:        'boolean',
    required:    false,
    default:     true,
    description: 'The cancel-flow save offer, shown before the cancellation questionnaire. Defaults ON; false is the whole off switch, and the cancel flow goes straight to the questionnaire.',
  },
  {
    path:        'payment.winback.percent',
    type:        'integer',
    required:    false,
    min:         1,
    max:         100,
    default:     50,
    description: "Whole percentage off the next cycle the save offer pitches. Defaults to 50. One file names this or payment.winback.unitAmount, never both, and a stronger file's shape takes the place of a weaker one's.",
  },
  {
    path:        'payment.winback.unitAmount',
    type:        'integer',
    required:    false,
    min:         1,
    description: 'Flat amount off the next cycle, a whole number in the smallest unit of payment.currency (1000 = $10.00), instead of a percentage: it takes the place of the default payment.winback.percent.',
  },
  {
    path:        'payment.winback.duration',
    type:        'string',
    required:    false,
    enum:        WINBACK_DURATIONS,
    default:     'once',
    description: "How long the accepted offer lasts: 'once' (the next cycle only, the default) or 'forever' (a permanent price cut).",
  },
  {
    path:        'payment.cartReminders.enabled',
    type:        'boolean',
    required:    false,
    default:     true,
    description: 'The five reminders for a cart left behind at the checkout. Defaults ON; false mails none, and a cart whose reminder falls due is closed, so turning it on again mails nobody about an old cart.',
  },
];

module.exports = { PAYMENT_RULES, WINBACK_DURATIONS };
