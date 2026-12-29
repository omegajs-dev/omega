/**
 * Schema rules for `domain`: the service switch and two provider-keyed roles. The registrar
 * sits at `domain.providers.<id>` and the mailbox provider at
 * `domain.email.providers.<id>`; each accepted id is one row here, matching
 * the manager's domain provider registry (services/domain/lib/providers.js).
 */

const DOMAIN_RULES = [
  {
    path:        'domain.enabled',
    type:        'boolean',
    required:    false,
    description: "The domain service's switch: `false` is the permanent opt-out the manage gate's Disable lands, and the registrar credentials are never asked for again. The mail `domain.email` has Cloudflare route still runs. Absence means on.",
  },
  {
    path:        'domain.providers',
    type:        'object',
    required:    false,
    answerLevel: 'company',
    description: "The brand's REGISTRAR, named as the one KEY under it ({ namecheap: {} }). Presence picks it, and no entry means nothing chosen, so the domain service leaves the nameservers alone. The accepted registrars are the rows below, one per registrar in the manager's domain provider registry (services/domain/lib/providers.js); the entry may be empty.",
  },
  {
    path:        'domain.providers.namecheap',
    type:        'object|boolean',
    required:    false,
    description: 'Namecheap as the registrar, the one provider whose nameservers the domain service points at the Cloudflare zone via API (NAMECHEAP_USERNAME + NAMECHEAP_API_KEY in .env). An empty object is the whole declaration, and `false` turns it off; every other registrar gets manual instructions.',
  },
  {
    path:        'domain.providers.squarespace',
    type:        'object|boolean',
    required:    false,
    description: 'Squarespace as the registrar: no API, so the domain service prints the nameservers to set while the zone is pending, and an interactive run opens its nameserver page. An empty object is the whole declaration, and `false` turns it off.',
  },
  {
    path:        'domain.email.providers',
    type:        'object|boolean',
    required:    false,
    description: "The brand's MAILBOX provider, named as the one KEY under it. The accepted providers are the rows below, one per mailbox provider in the manager's domain provider registry (services/domain/lib/providers.js), which owns each one's MX records and SPF include. Presence picks it; no entry leaves the MX/SPF records and the domain service's email-routing operation off, and the manage walk asks for one. `false` = none, and stop asking.",
  },
  {
    path:        'domain.email.providers.cloudflare',
    type:        'object|boolean',
    required:    false,
    description: 'Cloudflare Email Routing as the mailbox: its MX records and SPF include, and the domain service forwards domain.email.forwarding through it. An empty object is the whole declaration, and `false` turns it off.',
  },
  {
    path:        'domain.email.providers.squarespace',
    type:        'object|boolean',
    required:    false,
    description: 'Squarespace email forwarding (Mailgun) as the mailbox: its MX records and SPF include. An empty object is the whole declaration, and `false` turns it off.',
  },
  {
    path:        'domain.email.providers.privateemail',
    type:        'object|boolean',
    required:    false,
    description: 'Namecheap Private Email as the mailbox: its MX records and SPF include. An empty object is the whole declaration, and `false` turns it off.',
  },
  {
    path:        'domain.email.forwarding',
    type:        'array|boolean',
    required:    false,
    description: "Address forwarding rules ([{ from: 'support' | '*', to: 'inbox@example.com' }]) the mailbox provider reconciles. Role-level and provider-agnostic. An empty list under a provider that routes mail is asked for by the manage walk; `false` = none, and stop asking.",
  },
];

module.exports = { DOMAIN_RULES };
