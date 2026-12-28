/**
 * Schema rules for the backend's `usage`: how much of the counted features everybody who is
 * not signed in may use together. What one visitor or one account may use is the plan's number,
 * under `payment.products`. docs/backend/usage-rate-limiting.md.
 */

// No key on the way to the number may be `false` or `null`: a count with no number has no answer
const USAGE_RULES = [
  {
    path:        'usage',
    type:        'object',
    required:    false,
    nullable:    false,
    description: "The backend's own limits on the counted features, beside the plans'.",
  },
  {
    path:        'usage.signedOut',
    type:        'object',
    required:    false,
    nullable:    false,
    description: 'The limits for visitors who are not signed in.',
  },
  {
    path:        'usage.signedOut.maxPerDay',
    type:        'integer',
    required:    false,
    nullable:    false,
    min:         1,
    default:     2000,
    description: 'How many uses of the counted features everybody who is not signed in has in one day (UTC), all visitors and all features together. Past it a visitor is asked to sign in, and whoever is signed in goes on. Default 2000. A brand whose API is open to visitors writes the number it wants to pay for.',
  },
];

module.exports = { USAGE_RULES };
