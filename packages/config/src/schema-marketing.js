/**
 * Schema rules for `marketing`: the two email roles (campaigns, newsletter), each naming its
 * vendor as a key under `providers`, the monthly prune, and the `utm` values of every mail's
 * links. A role's `enabled` says whether its list is collected, and `recurring.enabled` beside
 * it whether omega sends to that list by itself.
 *
 * Enumerated field by field: as one opaque object, a typo in a list id or a publication id
 * reads as nothing and the sync silently lands contacts in the wrong place.
 */

const { UTM_KEYS, UTM_NAMES } = require('./utm.js');

// A fixed text, whole `{name}`s of UTM_NAMES, or both
const UTM_VALUE = new RegExp(`^(?:[^{}]|\\{(?:${UTM_NAMES.map((name) => name.replace('.', '\\.')).join('|')})\\})*$`);

// What the links of every mail carry until the config says otherwise
const UTM_DEFAULTS = {
  enabled: true,
  utm_source: '{brand.id}',
  utm_medium: 'email',
  utm_campaign: '{mail.name}',
  utm_content: '{mail.type}',
};

/**
 * The rules of one `utm` section, the same shape at each place that has one.
 * @param {string} section - The section it stands in (`marketing`, `marketing.newsletter`, ...).
 * @param {string} mails - The mails it is for, in the words of its description.
 * @param {object} [defaults] - Default by key: `marketing.utm` alone has them.
 * @returns {object[]} The rules.
 */
function utmRules(section, mails, defaults = {}) {
  const row = (key, rule) => ({
    path: `${section}.utm.${key}`,
    ...rule,
    required: false,
    ...(Object.hasOwn(defaults, key) ? { default: defaults[key] } : {}),
  });

  return [
    {
      path:        `${section}.utm`,
      type:        'object',
      required:    false,
      description: `The \`utm_\` values on the links of ${mails}. \`false\` is short for \`{ enabled: false }\`, and \`null\` takes back what the company wrote here.`,
    },
    row('enabled', { type: 'boolean', description: `Whether omega puts \`utm_\` values on the links of ${mails}.` }),
    ...UTM_KEYS.map((key) => row(key, {
      type:        'string',
      match:       UTM_VALUE,
      description: `The \`${key}\` on the links of ${mails}: a fixed text, names in braces, or both. The names: ${UTM_NAMES.map((name) => `{${name}}`).join(', ')}. \`null\` leaves the value off.`,
    })),
  ];
}

const MARKETING_RULES = [
  {
    path:        'marketing',
    type:        'object',
    required:    false,
    description: 'Marketing automation: the campaigns + newsletter roles (each provider-keyed), the prune switch and the `utm` values of every mail.',
  },
  ...utmRules('marketing', 'every mail', UTM_DEFAULTS),
  {
    path:        'marketing.transactional',
    type:        'object',
    required:    false,
    description: 'A mail to one person or to the brand\'s own team. It holds `utm` alone: these mails have no off switch, so `false` here is refused.',
  },
  ...utmRules('marketing.transactional', 'a mail to one person or to the brand\'s own team (account mails, receipts, reminders, alerts)'),
  ...utmRules('marketing.campaigns', 'a campaign through SendGrid'),
  ...utmRules('marketing.newsletter', 'a newsletter through Beehiiv, and of its copies for pasting by hand'),
  {
    path:        'marketing.campaigns.enabled',
    type:        'boolean',
    required:    false,
    default:     true,
    description: 'Role-level switch for email marketing (default true). false turns off the backend contact sync and the campaigns, and `omega manage` keeps only what account and payment email needs: domain auth, link branding and the unsubscribe groups. It is the one off switch: `false` or `null` at a section above the groups fails the check, since every email needs its group.',
  },
  {
    path:        'marketing.campaigns.recurring.enabled',
    type:        'boolean',
    required:    false,
    default:     false,
    description: 'The four monthly sale mails omega makes and sends by itself (default false). Only true turns them on, and only while marketing.campaigns.enabled is on. A campaign a person made does not ask it.',
  },
  {
    path:        'marketing.campaigns.providers.sendgrid.listId',
    type:        'string',
    required:    false,
    description: "SendGrid Marketing list UUID the brand's contacts land in. Written back by the campaigns service; unset means contacts reach All Contacts only.",
  },
  {
    path:        'marketing.campaigns.providers.sendgrid.groups.orders',
    type:        'integer',
    required:    false,
    description: "SendGrid unsubscribe (ASM) group id for order and billing email (receipts, renewals, refunds, plan changes). Written back by the campaigns service, which provisions the group by name; ASM ids are per SendGrid ACCOUNT, so this is config and never code. Unset makes @omega.js/backend fail the send loudly.",
  },
  {
    path:        'marketing.campaigns.providers.sendgrid.groups.hello',
    type:        'integer',
    required:    false,
    description: "SendGrid unsubscribe (ASM) group id for onboarding email (welcome, checkup, feedback request). Written back by the campaigns service, which provisions the group by name; ASM ids are per SendGrid ACCOUNT, so this is config and never code. Unset makes @omega.js/backend fail the send loudly.",
  },
  {
    path:        'marketing.campaigns.providers.sendgrid.groups.account',
    type:        'integer',
    required:    false,
    description: 'SendGrid unsubscribe (ASM) group id for account-action email (deletion, data requests), and the fallback for any send naming no group. Written back by the campaigns service, which provisions the group by name; ASM ids are per SendGrid ACCOUNT, so this is config and never code. Unset makes @omega.js/backend fail the send loudly.',
  },
  {
    path:        'marketing.campaigns.providers.sendgrid.groups.marketing',
    type:        'integer',
    required:    false,
    description: "SendGrid unsubscribe (ASM) group id for promotional email (offers, win-back, abandoned cart) and every marketing Single Send. Written back by the campaigns service, which provisions the group by name; ASM ids are per SendGrid ACCOUNT, so this is config and never code. Unset makes @omega.js/backend fail the send loudly.",
  },
  {
    path:        'marketing.campaigns.providers.sendgrid.groups.security',
    type:        'integer',
    required:    false,
    description: "SendGrid unsubscribe (ASM) group id for security email (password reset, 2FA, sign-in alerts). Written back by the campaigns service, which provisions the group by name; ASM ids are per SendGrid ACCOUNT, so this is config and never code. Unset makes @omega.js/backend fail the send loudly.",
  },
  {
    path:        'marketing.campaigns.providers.sendgrid.groups.newsletter',
    type:        'integer',
    required:    false,
    description: "SendGrid unsubscribe (ASM) group id for newsletter email (announcements, industry news). Written back by the campaigns service, which provisions the group by name; ASM ids are per SendGrid ACCOUNT, so this is config and never code. Unset makes @omega.js/backend fail the send loudly.",
  },
  {
    path:        'marketing.campaigns.providers.sendgrid.groups.internal',
    type:        'integer',
    required:    false,
    description: "SendGrid unsubscribe (ASM) group id for internal alert email (dispute alerts, system notifications to the brand contact). Written back by the campaigns service, which provisions the group by name; ASM ids are per SendGrid ACCOUNT, so this is config and never code. Unset makes @omega.js/backend fail the send loudly.",
  },
  {
    path:        'marketing.newsletter.enabled',
    type:        'boolean',
    required:    false,
    default:     true,
    description: 'Role-level switch for the newsletter list (default true). false turns off the newsletter service, the backend subscriber sync and every newsletter, one a person made included.',
  },
  {
    path:        'marketing.newsletter.recurring.enabled',
    type:        'boolean',
    required:    false,
    default:     false,
    description: 'The weekly newsletter omega writes with AI and sends by itself (default false). Only true turns it on, and only while marketing.newsletter.enabled is on: it pays for AI and mails the readers. A newsletter a person made does not ask it.',
  },
  {
    path:        'marketing.newsletter.providers.beehiiv.publicationId',
    type:        'string',
    required:    false,
    description: "Beehiiv publication id (e.g. 'pub_xxxxx') the brand's subscribers land in, and the id every inbound Beehiiv webhook event is matched against. Written back by the newsletter service.",
  },
  {
    path:        'marketing.newsletter.content',
    type:        'object|array',
    required:    false,
    description: "Newsletter-PIPELINE config (sources, categories, tone, template, theme, sponsorships), a single object or an array whose first entry the generator uses. Role-level on purpose: it configures @omega.js/backend's generator, not Beehiiv.",
  },
  {
    path:        'marketing.prune.enabled',
    type:        'boolean',
    required:    false,
    default:     false,
    description: 'Monthly cold-contact prune across both providers (default false). Only true turns it on: it deletes contacts at the email services.',
  },
];

module.exports = { MARKETING_RULES };
