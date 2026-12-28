/**
 * Schema rules for `auth`: `auth.providers`, the ways to sign in beside an email and a
 * password, with one row per provider the sign-in code knows and the one reader of the
 * section, and the backend's own cap on sign-ups. docs/shared/config.md § Sign-in providers.
 */

const { deepFreeze } = require('./deep-freeze.js');
const { isPlainObject, mergeValue } = require('./merge.js');
const { getAtPath } = require('./paths.js');
const { onUnlessOff, onlyWhenOn } = require('./switches.js');

const PROVIDERS_PATH = 'auth.providers';

// `id` is Firebase's own name for the provider, `logo` a mark @omega.js/web ships
const AUTH_PROVIDERS = deepFreeze({
  google:   { enabled: true, id: 'google.com', name: 'Google', logo: 'google' },
  facebook: { enabled: false, id: 'facebook.com', name: 'Facebook', logo: 'facebook' },
  twitter:  { enabled: false, id: 'twitter.com', name: 'X', logo: 'x' },
  github:   { enabled: false, id: 'github.com', name: 'GitHub', logo: 'github' },
});

const PROVIDER_RULES = Object.entries(AUTH_PROVIDERS).flatMap(([key, row]) => {
  const path = `${PROVIDERS_PATH}.${key}`;
  const rule = (field, type, description) => ({ path: `${path}.${field}`, type, required: false, default: row[field], description });

  return [
    rule('enabled', 'boolean', `Whether people can sign in with ${row.name} (default ${row.enabled}). \`${path}: false\` is the short form of off.`),
    rule('id', 'string', `Firebase's own id of ${row.name}, which its button asks for (default '${row.id}').`),
    rule('name', 'string', `The name people read for it: on its button, on its account page row and in every message (default '${row.name}').`),
    rule('logo', 'string', `The logo beside that name: a mark @omega.js/web ships, by name, or a full URL (default '${row.logo}').`),
  ];
});

const SHARED = [
  {
    path:        'auth',
    type:        'object',
    required:    false,
    nullable:    false,
    description: 'Who may sign in, and how. It has no off: the backend keeps its cap on sign-ups here. `auth.providers: false` leaves an email and a password alone.',
  },
  ...PROVIDER_RULES,
];

// No key on the way to the cap may be `false` or `null`: a backend with no number refuses everybody
const BACKEND = [
  {
    path:        'auth.signup',
    type:        'object',
    required:    false,
    nullable:    false,
    description: "The backend's rules for a new account.",
  },
  {
    path:        'auth.signup.maxPerIpPerDay',
    type:        'integer',
    required:    false,
    nullable:    false,
    min:         1,
    default:     2,
    description: 'Signups allowed per client network per day (beforeUserCreated blocks the rest). Default 2. Raise it when the audience shares egress (NAT/CGNAT/VPN, offices, campuses).',
  },
];

// Each provider's switch, read by the polarity its own row states
const SWITCHES = Object.fromEntries(Object.entries(AUTH_PROVIDERS).map(([key, row]) => {
  const rule = row.enabled ? onUnlessOff : onlyWhenOn;
  return [key, rule(`${PROVIDERS_PATH}.${key}.enabled`)];
}));

/**
 * The sign-in providers of a config, each one whole and in the config's own order: one that
 * is off by a bare `false` still has its id, name and logo here.
 * @param {object} config - A resolved config.
 * @returns {Object<string, { enabled: boolean, id: string, name: string, logo: string }>}
 */
function signInProviders(config) {
  const written = getAtPath(config, PROVIDERS_PATH);
  const entries = mergeValue(AUTH_PROVIDERS, isPlainObject(written) ? written : {});

  return Object.fromEntries(Object.keys(entries)
    .filter((key) => Object.hasOwn(SWITCHES, key))
    .map((key) => [key, { ...AUTH_PROVIDERS[key], ...entries[key], enabled: SWITCHES[key](config) }]));
}

module.exports = { AUTH_RULES: { shared: SHARED, backend: BACKEND }, signInProviders };
