/**
 * Env schema rows for the accounts omega works with: the pasted keys and the sign-ins, with what
 * each must be allowed to do, and the service accounts. Adding a permission is one entry here:
 * its `name` as the service's page shows it, its `ids` where the service calls it something
 * else, `for`, what omega cannot do without it, and `on`, which finds it from the call that was
 * refused (`<METHOD> <address> <body>`). One only the backend or a deploy uses has no `on`.
 * `unchecked`: the check ahead does not judge it. `marketing`: only marketing email needs it.
 */
const { SERVICE_SWITCHES, holds, onUnlessOff, emailRoleOn, chosen, hasTarget, all, asks } = require('./env-when.js');
const { permissionHint } = require('./env-permissions.js');

// The asks several keys share, each stated once. A key only the backend reads
// is asked only of a brand that has one; a registrar must be chosen before
// the domain service asks anything.
const BACKEND = hasTarget('backend');
const DOMAIN_ON = all(SERVICE_SWITCHES.domain, chosen('domain.providers'));

const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/';

// The scopes of an organization are needed by few brands, so only a refused call names them
const GITHUB_PERMISSIONS = [
  { name: 'repo', for: 'make the brand\'s repos, set their secrets and Pages, or start a deploy', on: /^(repo|secret|release) |^\S+ repos\// },
  { name: 'workflow', for: 'put the deploy\'s workflow files in the repo' },
  { name: 'read:org', for: 'list the organizations a new brand can live in', on: /^\S+ user\/orgs/, unchecked: true },
  { name: 'admin:org', for: 'read the organization\'s plan and its groups of build machines', on: /^\S+ orgs\//, unchecked: true },
];

// A rule step's list is told by its phase, in the address it is read at and in the body it is written with
const phase = (...names) => new RegExp(names.map((name) => `/phases/${name}/|"phase":"${name}"`).join('|'));

// Edit everywhere, since it reads too: one token then serves every brand of a company.
// `optional`: most brands work without it, so only the step that misses it says so
const CLOUDFLARE_PERMISSIONS = [
  { name: 'Zone > Zone > Edit', for: 'find the brand\'s zone, or make it', on: /^\S+ \/zones(\/[^/\s?]+)?(\?\S*)?( |$)/ },
  { name: 'Zone > DNS > Edit', for: 'write the zone\'s DNS records', on: /^\S+ \S*\/dns_records/ },
  { name: 'Zone > Zone Settings > Edit', for: 'write the zone\'s settings and speed test, or turn email routing on', on: /^\S+ \S*(\/settings|\/speed_api\/|\/email\/routing(\/enable)?( |$))/ },
  { name: 'Zone > Email Routing Rules > Edit', for: 'write the email forwarding rules', on: /^\S+ \S*\/email\/routing\/rules/ },
  { name: 'Account > Email Routing Addresses > Edit', for: 'ask an inbox to confirm that it takes forwarded email', on: /^\S+ \S*\/email\/routing\/addresses/ },
  { name: 'Zone > Cache Rules > Edit', for: 'write the cache rules', on: phase('http_request_cache_settings') },
  { name: 'Zone > Config Rules > Edit', for: 'write the configuration rules', on: phase('http_config_settings') },
  { name: 'Zone > Single Redirect > Edit', for: 'write the redirects', on: phase('http_request_dynamic_redirect') },
  { name: 'Zone > Transform Rules > Edit', for: 'write the rules on request and response headers', on: phase('http_response_headers_transform', 'http_request_late_transform') },
  { name: 'Zone > Managed Headers > Edit', for: 'write the managed headers', on: /^\S+ \S*\/managed_headers/ },
  { name: 'Zone > Zone WAF > Edit', for: 'write the security rules', on: phase('http_request_firewall_custom') },
  { name: 'Zone > Workers Routes > Edit', for: 'write the worker routes', on: /^\S+ \S*\/workers\/routes/ },
  { name: 'Zone > SSL and Certificates > Edit', for: 'see whether a certificate reaches the API of a brand on a subdomain', on: /^\S+ \S*(\/acm\/total_tls|\/ssl\/certificate_packs)/, optional: true },
  { name: 'Zone > Cache Purge > Purge', for: 'clear the cache after a deploy', on: /^\S+ \S*\/purge_cache/ },
  { name: 'Account > Workers Scripts > Edit', for: 'upload or remove a worker', on: /^\S+ \S*\/workers\/scripts/ },
  { name: 'Account > Account Settings > Edit', for: 'set up Web Analytics, or find the account', on: /^\S+ (\/accounts( |$|\?)|\S*\/rum\/)/ },
];

// Meta has one permission for everything omega asks of it
const META_PERMISSIONS = [
  { name: 'ads_management', for: 'make the pixel, or send its conversions', on: /^\S+ \// },
];

const SENTRY_PERMISSIONS = [
  { name: 'org:read', for: 'find the organization, its teams and its projects', on: /^GET \/organizations\// },
  { name: 'team:write', for: 'make or rename the brand\'s team', on: /^(POST \/organizations\/[^/\s]+\/teams|PUT \/teams)\// },
  { name: 'project:write', for: 'make or rename a project', on: /^(POST \/teams\/\S+\/projects|PUT \/projects)\// },
  { name: 'project:read', for: 'read a project\'s address for reports', on: /^GET \/projects\/\S+\/keys\// },
];

const SENDGRID_PERMISSIONS = [
  { name: 'Mail Send', ids: ['mail.send'], for: 'send any email' },
  // The read scope also writes
  { name: 'Marketing', ids: ['marketing.read'], for: 'keep the contacts, lists, fields and segments, or send a campaign', on: /^\S+ \/marketing\//, marketing: true },
  { name: 'Sender Authentication', ids: ['whitelabel.read', 'whitelabel.create'], for: 'prove the brand\'s domain, or brand its links', on: /^\S+ \/whitelabel\// },
  { name: 'Unsubscribe Groups', ids: ['asm.groups.read', 'asm.groups.create'], for: 'make the unsubscribe groups every email names', on: /^\S+ \/asm\/groups/ },
  { name: 'Event Notification', ids: ['user.webhooks.event.settings.read', 'user.webhooks.event.settings.update'], for: 'hear of bounces, spam reports and unsubscribes', on: /^\S+ \/user\/webhooks\/event\//, marketing: true },
];

const BEEHIIV_PERMISSIONS = [
  { name: 'publications:read', for: 'find the publication', on: /^GET \/publications(\/[^/\s?]+)?(\?\S*)?( |$)/ },
  { name: 'custom_fields:read', for: 'keep the newsletter\'s fields', on: /^GET \S*\/custom_fields/ },
  { name: 'custom_fields:write', for: 'keep the newsletter\'s fields', on: /^(POST|PATCH|DELETE) \S*\/custom_fields/ },
  { name: 'segments:read', for: 'check the segments', on: /^GET \S*\/segments/ },
  { name: 'webhooks:read', for: 'hear of unsubscribes', on: /^GET \S*\/webhooks/ },
  { name: 'webhooks:write', for: 'hear of unsubscribes', on: /^(POST|PATCH|DELETE) \S*\/webhooks/ },
  { name: 'subscriptions:read', for: 'add, find or remove a subscriber' },
  { name: 'subscriptions:write', for: 'add, find or remove a subscriber' },
  // Beehiiv leaves it out of its list for a plan with no post API, whatever the key was given
  { name: 'posts:write', for: 'create a newsletter post', unchecked: true },
  { name: 'identify:read', for: 'list what the key may do', on: /^GET \/workspaces\/permissions/ },
];

// `services`: the services of `omega manage` that need it
const GOOGLE_PERMISSIONS = [
  { name: 'View and administer all your Firebase data and settings', ids: [`${GOOGLE_SCOPE}firebase`], for: 'set up Firebase in that project', on: /^\S+ https:\/\/firebase[a-z]*\.googleapis\.com\//, services: ['cloud'] },
  { name: 'See, edit, configure, and delete your Google Cloud data', ids: [`${GOOGLE_SCOPE}cloud-platform`], for: 'set up the brand\'s Google Cloud project', on: /^\S+ https:\/\/(cloudresourcemanager|serviceusage|iam|iap|identitytoolkit|firestore)\.googleapis\.com\//, services: ['cloud'] },
  { name: 'View and manage your Google Cloud Platform billing accounts', ids: [`${GOOGLE_SCOPE}cloud-billing`], for: 'put the project on the paid plan', on: /^\S+ https:\/\/cloudbilling\.googleapis\.com\//, services: ['cloud'] },
  { name: 'See your primary Google Account email address', ids: [`${GOOGLE_SCOPE}userinfo.email`], for: 'tell which account is signed in, or make the sign-in screen', on: /^\S+ https:\/\/www\.googleapis\.com\/oauth2\//, services: ['cloud'] },
  { name: 'View and manage Search Console data for your verified sites', ids: [`${GOOGLE_SCOPE}webmasters`], for: 'add the site to Search Console, or hand in its sitemaps', on: /^\S+ https:\/\/www\.googleapis\.com\/webmasters\//, services: ['search'] },
  { name: 'Manage the list of sites and domains you control', ids: [`${GOOGLE_SCOPE}siteverification`], for: 'prove to Google that the domain is yours', on: /^\S+ https:\/\/www\.googleapis\.com\/siteVerification\//, services: ['search'] },
  { name: 'Edit Google Analytics management entities', ids: [`${GOOGLE_SCOPE}analytics.edit`], for: 'set up Google Analytics', on: /^\S+ https:\/\/analyticsadmin\.googleapis\.com\//, services: ['analytics'] },
  { name: 'View your AdSense data', ids: [`${GOOGLE_SCOPE}adsense.readonly`], for: 'read the site\'s state in AdSense', on: /^\S+ https:\/\/adsense\.googleapis\.com\//, services: ['advertising'] },
];

// By name, since each stands at its own place in env-schema.js: that order is a brand's `.env`
const ACCOUNT_KEYS = {
  GH_TOKEN: {
    name:        'GH_TOKEN',
    owner:       'repo',
    targets:     ['web', 'backend', 'desktop', 'extension'],
    group:       'github',
    secret:      true,
    required:    false,
    deployReads: true,
    delivery:    { web: 'ci', backend: 'env', desktop: 'ci', extension: 'ci' },
    service:     'GitHub',
    signIn:      { run: 'gh auth login', add: 'gh auth refresh -h github.com -s <permission>', store: 'GH_CONFIG_DIR' },
    permissions: GITHUB_PERMISSIONS,
    // The Windows signing box registers itself as a runner with it
    box:         { use: 'runner', required: true },
    label:       'GitHub token',
    url:         'https://github.com/settings/tokens',
    hint:        permissionHint('A classic personal access token with the scopes', GITHUB_PERMISSIONS),
    description: 'GitHub token for repo + seo work and the backend\'s content/admin routes (blog commits, workflow dispatch); the web target publishes CI secrets with it and the desktop target cuts releases and mirrors downloads with it. The sign-in of `gh` serves the manager instead; the deployed backend needs the token. The extension target carries it too: its publish uploads the built zips to the `<brand.id>-releases` repo, a repo that run does not own, so the run-scoped `secrets.GITHUB_TOKEN` cannot reach it.',
  },
  CLOUDFLARE_TOKEN: {
    name:        'CLOUDFLARE_TOKEN',
    owner:       'edge',
    answerLevel: 'company',
    targets:     ['web'],
    group:       'cloudflare',
    secret:      true,
    required:    false,
    askedWhen:   asks({ edge: SERVICE_SWITCHES.edge, domain: DOMAIN_ON }),
    delivery:    { web: 'ci' },
    service:     'Cloudflare',
    permissions: CLOUDFLARE_PERMISSIONS,
    label:       'Cloudflare API token',
    url:         'https://dash.cloudflare.com/profile/api-tokens',
    // A token belongs to a person or to the account, and each kind is edited on its own page
    accountPage: 'https://dash.cloudflare.com/?to=/:account/settings/api-tokens',
    hint:        permissionHint('Create a token for all zones of the account, with the permissions', CLOUDFLARE_PERMISSIONS),
    description: 'Cloudflare API token: the edge service and every DNS-writing flow use it. The web build workflow\'s post-publish purge step reads it from the runner env, so the publish lane pushes it as a repo secret.',
  },
  META_ACCESS_TOKEN: {
    name:        'META_ACCESS_TOKEN',
    owner:       'analytics',
    targets:     ['backend'],
    group:       'pixels',
    secret:      true,
    required:    false,
    askedWhen:   asks({ analytics: all(BACKEND, SERVICE_SWITCHES.analytics, onUnlessOff('analytics.providers.meta')) }),
    delivery:    { backend: 'env' },
    service:     'Meta',
    renew:       true,
    permissions: META_PERMISSIONS,
    label:       'Meta Pixel access token',
    url:         'https://business.facebook.com/settings/system-users',
    hint:        permissionHint('A Business Manager SYSTEM USER token, which creates the pixel and signs the conversions, with the permission', META_PERMISSIONS),
    description: 'Business Manager system-user token: creates the Meta pixel and signs the conversions the backend sends.',
  },
  SENTRY_AUTH_TOKEN: {
    name:        'SENTRY_AUTH_TOKEN',
    owner:       'monitoring',
    answerLevel: 'company',
    targets:     [],
    group:       'monitoring',
    secret:      true,
    required:    false,
    requiredWhen: holds('monitoring.providers.sentry.dsn'),
    askedWhen:   asks({ monitoring: all(SERVICE_SWITCHES.monitoring, chosen('monitoring.providers', 'sentry')) }),
    service:     'Sentry',
    // Its scopes are set when it is made, and never after
    renew:       true,
    permissions: SENTRY_PERMISSIONS,
    label:       'Sentry personal auth token',
    url:         'https://sentry.io/settings/account/api/auth-tokens/',
    hint:        permissionHint('Create a personal token, since an organization token cannot create projects, with the scopes', SENTRY_PERMISSIONS),
    description: 'Personal Sentry auth token: the monitoring service provisions projects with it. Source maps upload nowhere; they ship public beside the bundles.',
  },
  SENDGRID_API_KEY: {
    name:        'SENDGRID_API_KEY',
    owner:       'campaigns',
    targets:     ['backend'],
    group:       'email-marketing',
    secret:      true,
    required:    false,
    askedWhen:   asks({ campaigns: all(BACKEND, emailRoleOn('campaigns')) }),
    delivery:    { backend: 'env' },
    service:     'SendGrid',
    permissions: SENDGRID_PERMISSIONS,
    label:       'SendGrid API key',
    url:         'https://app.sendgrid.com/settings/api_keys',
    hint:        permissionHint('Create a key with Full Access, or one with the permissions', SENDGRID_PERMISSIONS),
    description: 'SendGrid API key: every transactional and campaign email the backend sends, and the contact lists the campaigns service reconciles.',
  },
  BEEHIIV_API_KEY: {
    name:        'BEEHIIV_API_KEY',
    owner:       'newsletter',
    targets:     ['backend'],
    group:       'email-marketing',
    secret:      true,
    required:    false,
    askedWhen:   asks({ newsletter: all(BACKEND, emailRoleOn('newsletter')) }),
    delivery:    { backend: 'env' },
    service:     'Beehiiv',
    permissions: BEEHIIV_PERMISSIONS,
    label:       'Beehiiv API key',
    url:         'https://app.beehiiv.com/settings/workspace/api',
    hint:        permissionHint('Create a key with the permissions', BEEHIIV_PERMISSIONS),
    description: 'Beehiiv API key: newsletter subscriptions and the publication the newsletter service reconciles.',
  },
};

// The sign-ins no `.env` line can stand for
const SIGN_INS = [
  {
    name:        'GOOGLE_SIGN_IN',
    owner:       'cloud',
    targets:     [],
    group:       'kept',
    secret:      true,
    required:    false,
    heldAt:      { brand: '.omega/auth/google-tokens.json', company: '.omega/auth/google-tokens.json' },
    service:     'Google',
    signIn:      { run: 'npx omega manage' },
    permissions: GOOGLE_PERMISSIONS,
    description: 'The Google sign-in the cloud, analytics, search and advertising services share: one consent in the browser, saved for every brand of the company.',
  },
  {
    name:        'FIREBASE_SIGN_IN',
    owner:       'backend',
    targets:     [],
    group:       'kept',
    secret:      true,
    required:    false,
    signIn:      { run: 'firebase login', store: 'XDG_CONFIG_HOME' },
    description: 'The sign-in of the `firebase` program, which keeps it itself: a deploy started by hand acts as that person.',
  },
  {
    name:        'GCLOUD_SIGN_IN',
    owner:       'backend',
    targets:     [],
    group:       'kept',
    secret:      true,
    required:    false,
    signIn:      { run: 'gcloud auth login', store: 'CLOUDSDK_CONFIG' },
    description: 'The sign-in of the `gcloud` program, which keeps it itself: `omega logs:read` reads the project\'s logs through it.',
  },
];

// The accounts a machine acts as: another product's, whose key file a `.env` line names, the
// brand's own Firebase one, and what stands in for one of them
const SERVICE_ACCOUNT_KEYS = [
  {
    name:        'SLAPFORM_SERVICE_ACCOUNT',
    owner:       'forms',
    answerLevel: 'company',
    targets:     [],
    group:       'service-accounts',
    secret:      true,
    required:    false,
    askedWhen:   asks({ forms: SERVICE_SWITCHES.forms }),
    heldAt:      { typed: true },
    label:       'Slapform\'s service-account JSON path',
    url:         null,
    hint:        'Operator-only: the Slapform project\'s own service-account JSON, from its Firebase console. Absolute, or relative to the brand root or the company\'s folder',
    description: 'Path to the Slapform service-account JSON the forms service authenticates with.',
  },
  {
    name:        'CHATSY_SERVICE_ACCOUNT',
    owner:       'chat',
    answerLevel: 'company',
    targets:     [],
    group:       'service-accounts',
    secret:      true,
    required:    false,
    askedWhen:   asks({ chat: SERVICE_SWITCHES.chat }),
    heldAt:      { typed: true },
    label:       'Chatsy\'s service-account JSON path',
    url:         null,
    hint:        'Operator-only: the Chatsy project\'s own service-account JSON, from its Firebase console. Absolute, or relative to the brand root or the company\'s folder',
    description: 'Path to the Chatsy service-account JSON the chat service authenticates with.',
  },
  {
    name:        'REPLYIFY_SERVICE_ACCOUNT',
    owner:       'email',
    answerLevel: 'company',
    targets:     [],
    group:       'service-accounts',
    secret:      true,
    required:    false,
    askedWhen:   asks({ email: SERVICE_SWITCHES.email }),
    heldAt:      { typed: true },
    label:       'Replyify\'s service-account JSON path',
    url:         null,
    hint:        'Operator-only: the Replyify project\'s own service-account JSON, from its Firebase console. Absolute, or relative to the brand root or the company\'s folder',
    description: 'Path to the Replyify service-account JSON the email service authenticates with.',
  },
  {
    name:        'SERVER_SERVICE_ACCOUNT',
    owner:       'server',
    answerLevel: 'company',
    targets:     [],
    group:       'service-accounts',
    secret:      true,
    required:    false,
    askedWhen:   asks({ server: SERVICE_SWITCHES.server }),
    heldAt:      { typed: true },
    label:       'the company server\'s service-account JSON path',
    url:         null,
    hint:        'Operator-only: the company server project\'s own service-account JSON, from its Firebase console. Absolute, or relative to the brand root or the company\'s folder',
    description: 'Path to the server service-account JSON the server service authenticates with.',
  },
  // The three for Mr. Logo, strongest first: the assets service asks with the first one set
  {
    name:        'MRLOGO_SERVICE_ACCOUNT',
    owner:       'assets',
    targets:     [],
    group:       'service-accounts',
    secret:      true,
    required:    false,
    heldAt:      { typed: true },
    label:       'Mr. Logo\'s service-account JSON path',
    url:         null,
    hint:        'Operator-only: the Mr. Logo project\'s own service-account JSON. Absolute, or relative to the brand root or the company\'s folder',
    description: 'Path to the Mr. Logo service-account JSON the assets service generates brand artwork through.',
  },
  {
    name:        'MRLOGO_API_KEY',
    owner:       'assets',
    targets:     [],
    group:       'service-accounts',
    secret:      true,
    required:    false,
    label:       'Mr. Logo API key',
    url:         null,
    hint:        'The private API key of an existing Mr. Logo account',
    description: 'API key of a Mr. Logo account: the assets service draws a missing brandmark with it when there is no MRLOGO_SERVICE_ACCOUNT.',
  },
  {
    name:        'LOGO_API_ID_TOKEN',
    owner:       'assets',
    targets:     [],
    // It lives one hour, so no `.env` template offers a line for it
    group:       'runtime',
    secret:      true,
    required:    false,
    description: 'A Mr. Logo sign-in token pasted for one run: the assets service draws a missing brandmark with it when neither MRLOGO_SERVICE_ACCOUNT nor MRLOGO_API_KEY is set.',
  },
  {
    name:        'DIRECTORY_SERVICE_ACCOUNT',
    owner:       'directory',
    targets:     [],
    group:       'service-accounts',
    secret:      true,
    required:    false,
    heldAt:      { typed: true },
    label:       'the parent project\'s service-account JSON path',
    url:         null,
    hint:        'Operator-only: the parent company project\'s own service-account JSON, from its Firebase console. Absolute, or relative to the brand root or the company\'s folder',
    description: 'Path to the service-account JSON of the PARENT project, whose directory the directory service writes the brand\'s entry in.',
  },
  {
    name:        'OMEGA_SERVICE_ACCOUNT_JSON',
    owner:       'cloud',
    targets:     ['backend'],
    group:       'runtime',
    secret:      true,
    required:    false,
    delivery:    { backend: 'ci' },
    // No company: a key opens one Firebase project, so a company's would act on another
    heldAt:      { target: 'service-account.json', brand: '.omega/secrets/service-account.json' },
    description: "The deploy credential, as the service-account JSON's own CONTENTS: the backend deploy runs on a runner now, and a runner has no `.omega/secrets/` to read the key file from, so the deploy precheck publishes the file's bytes as this repo secret and the composed workflow writes them back to the path `firebase deploy` authenticates with. It is a FILE everywhere else, so it renders no brand .env line (the runtime group) and never composes into the artifact's own .env.",
  },
  {
    match:       /^OMEGA_ACCOUNT_PASSWORD__[A-Z0-9_]+$/,
    owner:       'account',
    targets:     [],
    group:       'machine',
    secret:      true,
    required:    false,
    description: 'Password of one of the brand\'s own accounts, pinned by hand (OMEGA_ACCOUNT_PASSWORD__<EMAIL>): the account service reads it before it derives one from ACCOUNT_PASSWORD_SEED. The accounts are the brand\'s to name, so the family is a pattern.',
  },
];

module.exports = { BACKEND, DOMAIN_ON, ACCOUNT_KEYS, SERVICE_ACCOUNT_KEYS, SIGN_INS };
