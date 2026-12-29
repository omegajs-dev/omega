/**
 * The retired config keys: the `omega migrate` rule set, and the only code that
 * knows an old config name. RETIRED_KEYS are NAMES walked at every depth;
 * RETIRED_PATHS are exact paths from the root, a target NAME read as its TYPE,
 * and a shared row also fires inside each framework target entry.
 */
const { TARGETS, TARGET_TYPES, keyPath, itemPath, pathSteps } = require('@omega.js/config');
const { isPlainObject } = require('@omega.js/config/merge');
const { excludeToInclude } = require('@omega.js/devkit/translation-include');
const { AGAIN } = require('@omega.js/devkit/migrate-move');
const { ConvertRefused, oneWrite, unchanged, repoOwner, tokenEnvName, snapFormat, amountToUnits, pricesToUnits } = require('./converters.js');
const { productsFeatures } = require('./features-move.js');

// A row: { replacement, why }, an optional `convert(value, at)` answering its
// writes `[{ path, value, from? }]` (converters.js), and an optional
// `when(value)` it fires on.
// key NAME, matched at every depth
const RETIRED_KEYS = {
  web_manager: {
    replacement: 'client',
    why: 'it configures @omega.js/client; WebManager is not an OMEGA concept',
  },
  firebaseConfig: {
    replacement: 'cloud',
    why: "the provider-discriminated role key: cloud: { provider: 'firebase', config: {…} }",
  },
  cookieConsent: {
    replacement: 'client.consent',
    why: 'the banner became a real consent gate: the block names the DECISION, not the cookie, and its palette/theme/type keys are gone (tokens paint it, the visitor\'s region picks opt-in vs opt-out)',
  },

  subdomains: {
    replacement: 'targets.web',
    why: "each subdomain is its own web TARGET: [\"admin\", \"cdn\"] becomes sibling keys beside the main site, `admin: { type: 'web' }, cdn: { type: 'web' }`, where the NAME is the subdomain (https://admin.<brand host>), an entry's own `url` overrides it for a custom host, and the targets share ONE api.<domain>",
  },

  oauth2: {
    replacement: 'connections',
    why: "the product concept is a CONNECTION: the per-provider block is unchanged, the credentials are the CONNECTIONS_<PROVIDER>_CLIENT_ID/_SECRET env pair now, and a brand's own provider lives at targets/backend/src/connections/<name>.js",
  },

  parent: {
    replacement: 'company.webhooks',
    why: "the company block names the parent: the topology is `company: { id: '<parent brand.id>' }` (or 'self'), and the only other thing `parent` ever said, `false` for \"the provider ACCOUNT is shared and its one account-level webhook is owned elsewhere\", is `company: { webhooks: false }`",
  },
};


/** The row of a setting that held a decimal amount of money, for one reason everywhere. */
function amountRow(replacement, convert) {
  return { replacement, convert, why: 'an amount of money is a whole number in the smallest unit of its currency, 999 for $9.99, and its key says so' };
}

// exact dotted path from the root, a `targets.<type>` row matching every target of that type
const RETIRED_PATHS = {
  slapform: {
    replacement: 'forms.providers.slapform',
    why: 'config keys name the ROLE, not the vendor',
  },
  chatsy: {
    replacement: 'inbound.chat.providers.chatsy',
    why: 'config keys name the ROLE, not the vendor: one home for the manager fields and the widget settings',
  },
  replyify: {
    replacement: 'inbound.email.providers.replyify',
    why: 'config keys name the ROLE, not the vendor',
  },
  cloudflare: {
    replacement: 'edge.providers.cloudflare',
    why: 'config keys name the ROLE, not the vendor',
  },
  recaptcha: {
    replacement: 'captcha.providers.recaptcha',
    why: 'config keys name the ROLE, not the vendor',
  },
  searchConsole: {
    replacement: 'search.providers.searchConsole',
    why: 'config keys name the ROLE, not the vendor: `seo` already means the parasite-SEO content feature',
  },
  gcp: {
    replacement: 'cloud',
    why: 'one cloud home: gcp.organizationId/billingAccount are now cloud.organizationId/cloud.billingAccount',
  },
  firebase: {
    replacement: 'cloud',
    why: 'one cloud home: the provisioning fields are now cloud.shared/supportEmail/apiSubdomain, and projectId lives only at cloud.config.projectId',
  },
  'advertising.providers.google-adsense': {
    replacement: 'advertising.providers.adsense',
    why: 'provider ids drop the vendor prefix and every key is camelCase: the slots are displaySlot/inArticleSlot/inFeedSlot/multiplexSlot',
  },

  'advertising.providers.adsense.enabled': {
    replacement: 'advertising.providers.adsense',
    why: 'adsense has ONE switch: `client` presence manages the account, renders the units and writes the ads.txt record together: set `advertising.providers.adsense: false` to opt the provider out, and there is no second gate to disable it with',
  },
  'advertising.providers.adsense.units': {
    replacement: 'advertising.providers.adsense',
    why: 'adsense has ONE switch: the render gate the key proposed was refused: `client` presence is the whole answer, so a managed-but-ad-free brand omits the block and manages the account by hand',
  },

  'payment.processors': {
    replacement: 'payment.providers',
    why: 'one provider shape everywhere: the block is `providers` in every role, payment included (and the singular word is `provider` on a subscription/webhook document, on the payments routes, and in the code)',
    convert: oneWrite(unchanged),
  },
  'certificates.apple': {
    replacement: 'certificates.providers.apple',
    why: 'one provider shape everywhere: no bare vendor keys; Windows signing will sit beside it as certificates.providers.<vendor>',
  },
  'domain.provider': {
    replacement: 'domain.providers.<registrar>',
    why: 'one provider shape everywhere: the registrar is a KEY under `domain.providers` (namecheap/squarespace); no entry = none chosen and the domain service skips, exactly as a null provider did',
  },
  'domain.email.provider': {
    replacement: 'domain.email.providers.<provider>',
    why: 'one provider shape everywhere: the mailbox provider is a KEY under `domain.email.providers` (cloudflare/squarespace/privateemail); `domain.email.forwarding` stays role-level',
  },
  'translation.provider': {
    replacement: 'translation.providers.<name>',
    why: 'one provider shape everywhere: presence picks the engine ({ claude: {} } / { chatgpt: {} }); `translation.model` stays role-level',
  },
  'devlog.provider': {
    replacement: 'devlog.providers.ghostii',
    why: 'one provider shape everywhere: the writer is a KEY under `devlog.providers`, and its settings moved inside it; `devlog.enabled` stays role-level',
  },
  'devlog.lookbackDays': {
    replacement: 'devlog.providers.ghostii.lookbackDays',
    why: 'provider-hung devlog settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'devlog.orgs': {
    replacement: 'devlog.providers.ghostii.orgs',
    why: 'provider-hung devlog settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'devlog.excludeRepos': {
    replacement: 'devlog.providers.ghostii.excludeRepos',
    why: 'provider-hung devlog settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'devlog.excludeCommits': {
    replacement: 'devlog.providers.ghostii.excludeCommits',
    why: 'provider-hung devlog settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'devlog.excludeTopics': {
    replacement: 'devlog.providers.ghostii.excludeTopics',
    why: 'provider-hung devlog settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'devlog.includePrivate': {
    replacement: 'devlog.providers.ghostii.includePrivate',
    why: 'provider-hung devlog settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'devlog.postPath': {
    replacement: 'devlog.providers.ghostii.postPath',
    why: 'provider-hung devlog settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'devlog.destinations': {
    replacement: 'devlog.providers.ghostii.destinations',
    why: 'provider-hung devlog settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'devlog.overrides': {
    replacement: 'devlog.providers.ghostii.overrides',
    why: 'provider-hung devlog settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'monitoring.provider': {
    replacement: 'monitoring.providers.sentry',
    why: "one provider shape everywhere: the monitor is a KEY under `monitoring.providers` (only sentry today); `monitoring.enabled` stays role-level",
  },
  'monitoring.org': {
    replacement: 'monitoring.providers.sentry.org',
    why: 'provider-hung Sentry settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'monitoring.dsn': {
    replacement: 'monitoring.providers.sentry.dsn',
    why: 'provider-hung Sentry settings live under the provider that reads them: per-surface DSNs are targets.<name>.monitoring.providers.sentry.dsn',
    convert: oneWrite(unchanged),
  },
  'monitoring.environment': {
    replacement: 'monitoring.providers.sentry.environment',
    why: 'provider-hung Sentry settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'monitoring.sampleRate': {
    replacement: 'monitoring.providers.sentry.sampleRate',
    why: 'provider-hung Sentry settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'monitoring.tracesSampleRate': {
    replacement: 'monitoring.providers.sentry.tracesSampleRate',
    why: 'provider-hung Sentry settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'monitoring.scrubEmail': {
    replacement: 'monitoring.providers.sentry.scrubEmail',
    why: 'provider-hung Sentry settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'monitoring.attachScreenshot': {
    replacement: 'monitoring.providers.sentry.attachScreenshot',
    why: 'provider-hung Sentry settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'monitoring.bundlePatterns': {
    replacement: 'monitoring.providers.sentry.bundlePatterns',
    why: 'provider-hung Sentry settings live under the provider that reads them',
    convert: oneWrite(unchanged),
  },
  'marketing.campaigns.provider': {
    replacement: 'marketing.campaigns.providers.sendgrid',
    why: "one provider shape everywhere: the email-marketing vendor is a KEY under `marketing.campaigns.providers`; `marketing.campaigns.enabled` stays role-level",
  },
  'marketing.campaigns.listId': {
    replacement: 'marketing.campaigns.providers.sendgrid.listId',
    why: 'the list id is a SendGrid fact and lives under the provider that reads it',
    convert: oneWrite(unchanged),
  },
  'marketing.newsletter.provider': {
    replacement: 'marketing.newsletter.providers.beehiiv',
    why: "one provider shape everywhere: the newsletter vendor is a KEY under `marketing.newsletter.providers`; `marketing.newsletter.enabled` and `marketing.newsletter.content` stay role-level (content is pipeline config, not Beehiiv config)",
  },
  'marketing.newsletter.publicationId': {
    replacement: 'marketing.newsletter.providers.beehiiv.publicationId',
    why: 'the publication id is a Beehiiv fact and lives under the provider that reads it',
    convert: oneWrite(unchanged),
  },
  'blog.provider': {
    replacement: 'blog.providers.ghostii',
    why: "one provider shape everywhere: the blog writer is a KEY under `blog.providers`; `blog.enabled` and `blog.content` stay role-level (content is pipeline config)",
  },

  'meta.title': {
    replacement: 'brand.name (and the page\'s own frontmatter `meta.title`)',
    why: 'a title never exists in two places: page frontmatter `meta:` is the only per-page meta, and the site-wide default is the brand block the head falls back to',
  },
  'meta.description': {
    replacement: 'brand.description (and the page\'s own frontmatter `meta.description`)',
    why: 'a description never exists in two places: page frontmatter `meta:` is the only per-page meta, and the site-wide default is the brand block the head falls back to',
  },

  'seo.index': {
    replacement: 'targets.web.meta.index',
    why: 'a global value and its specific override share ONE name: the site-wide default is `targets.web.meta.index` and a page overrides it with `meta.index` in its own frontmatter; `seo` keeps `enabled` and `github.content`',
    convert: webMetaIndex,
  },

  'targets.web.download': {
    replacement: 'targets.desktop.releases',
    why: 'two homes for one fact: the /download page and its shortlinks derive from the desktop target\'s releases block, curated onto site.targets.desktop.releasesUrl; a hand-written map could point at a release that does not exist',
  },
  'targets.web.extension': {
    replacement: 'targets.extension.listings',
    why: 'two homes for one fact: the /extension page and its shortlinks read the extension target\'s store listings, curated onto site.targets.extension.listings',
  },

  'targets.web.favicon': {
    replacement: 'nothing for the path; the brand\'s assets/logo/brandmark.svg is the source image',
    why: 'the web build ships the favicon set at /assets/images/favicon: the target\'s own `src/assets/images/favicon/`, else a set it derives from the brand\'s assets/logo/brandmark.svg, so a path override pointed the whole site at a folder nothing fills; theme-color comes from `brand.color` now, the one place a brand states its hex',
  },
  'targets.web.manifest': {
    replacement: 'nothing: the favicon set ships site.webmanifest',
    why: 'no reader anywhere in @omega.js/web: the web app manifest that ships is the favicon set\'s own site.webmanifest, so every key under this block was a value nothing consulted',
  },
  'targets.web.icons': {
    replacement: 'the `icon` on the link itself, as Font Awesome classes',
    why: 'one icon mechanism: a footer link carries its own `fa-*` classes (`icon: \'fa-brands fa-github\'`), so the name-to-markup map is gone; the legacy block only ever held a `style`, which the map lookup could never resolve',
  },
  'targets.web.currency': {
    replacement: 'payment.currency',
    why: 'two homes for one fact: the price currency belongs to the payment section every other surface reads it from, and the pricing JSON-LD reads it there',
    convert: oneWrite(unchanged),
  },

  'targets.web.redirects': {
    replacement: 'edge.providers.cloudflare.rules.redirect',
    why: 'redirects are not web config: a TEMPLATED redirect (/c/:id → /code?id=:id) is a Cloudflare redirect rule the edge service reconciles, and a redirect whose URLs can be enumerated is a PAGE on the `modules/utilities/redirect` layout with `redirect.url` in its frontmatter',
  },

  'targets.desktop.em.webpack.externals': {
    replacement: 'nothing: the externals set is framework-owned',
    why: "the desktop bundler is esbuild and there is no consumer-facing override key: the externals set is the framework's native-module list (`nativeExternals` in @omega.js/desktop's src/gulp/tasks/bundle.js) plus what the consumer's own package.json declares from it, so a genuinely native module the list misses is raised upstream and every brand gets the fix",
  },

  'payment.products.limits': {
    replacement: 'payment.products[].features',
    why: 'a product names one VALUE per feature: `limits: { saves: 100 }` becomes `features: { saves: 100 }`, and the feature itself (name, icon, definition, pacing, mirrors) is defined once in the top-level `features` catalog',
    convert: productsFeatures,
  },
  'payment.products.features': {
    replacement: 'payment.products[].features (a map { <id>: value }, each feature defined once at features.<id>)',
    why: 'a feature is defined ONCE in the top-level `features` catalog (name, icon, definition, usage), and a product names only its value, so the display rows repeated on every product become one catalog entry each',
    convert: productsFeatures,
    when: Array.isArray,
  },
  'payment.products.rateLimit': {
    replacement: 'features.<id>.usage.pace',
    why: 'pacing is per FEATURE now: day pacing is the default on every counted feature, and `usage: { pace: false }` on the catalog entry is the opt-out the product-wide `rateLimit: "monthly"` used to be',
  },

  'payment.products.prices': amountRow('payment.products[].unitAmount', pricesToUnits),
  'payment.winback.amount': amountRow('payment.winback.unitAmount', amountToUnits),

  'targets.desktop.downloads.enabled': {
    replacement: 'targets.desktop.releases',
    why: 'one public releases repo per brand: the fixed-name mirror is gone, and the versionless assets on the releases repo ARE the permanent download links',
  },
  'targets.desktop.downloads.owner': {
    replacement: 'targets.desktop.releases.owner',
    why: 'one public releases repo per brand: there is no second repo to own, and the releases owner defaults to the brand repo owner',
  },
  'targets.desktop.downloads.repo': {
    replacement: 'targets.desktop.releases.repo',
    why: 'one public releases repo per brand: the release artifacts and the marketing downloads are the same assets in `<brand.id>-releases`',
  },
  'targets.desktop.downloads.tag': {
    replacement: 'nothing: the versionless assets live on the `v<x.y.z>` release',
    why: 'one public releases repo per brand: a stable mirror tag is what `/releases/latest/download/<asset>` replaced, so no tag is configured anywhere',
  },

  'repo.org': {
    replacement: 'repo.owner',
    why: 'a repo is owned by a user or an org, and GitHub\'s word is owner: `repo: { provider: \'github\', owner }` is the whole block, so the value moves unchanged',
    convert: oneWrite(unchanged),
  },
  'seo.github.content.org': {
    replacement: 'seo.github.content[].owner',
    why: 'a repo is owned by a user or an org, and GitHub\'s word is owner: an seo content item names its own repo owner with `owner`, so the value moves unchanged inside its item',
    convert: oneWrite(unchanged),
  },
  'seo.github.content.author.token': {
    replacement: 'seo.github.content[].author.tokenEnv',
    why: 'a token never lives in config: the key names the `.env` variable that holds it, so `env:GH_SOCK` becomes `tokenEnv: "GH_SOCK"`, and the seo walk fails the item when that variable is unset',
    convert: oneWrite(tokenEnvName),
  },
  'repo.providers.github': {
    replacement: 'repo.owner',
    why: 'ONE repo block: `repo: { provider: \'github\', owner }` is the whole declaration, and the owner owns every repo the brand derives',
    convert: oneWrite(repoOwner),
  },
  'repo.providers.github.repo': {
    replacement: 'nothing: the source repo IS `<brand.id>-omega`',
    why: 'no repo NAME is configurable anywhere: a repo name that must differ is a brand id that must differ, so rename the GitHub repo to `<brand.id>-omega` instead',
  },
  'repo.providers.github.private': {
    replacement: 'the brand root package.json `private` field',
    why: 'visibility has ONE statement: `private: true` (or absent) is a private brand, `false` a public one, and the manage walk reconciles the repo to it in both directions',
  },
  'repo.providers.github.shared': {
    replacement: 'nothing: an org may host many brands, and no brand rewrites an org profile',
    why: 'the org-profile reconcile is gone, so there is no shared-org exception left to declare',
  },
  'repo.providers.github.enabled': {
    replacement: 'the presence of the `repo` block',
    why: 'presence is the switch, exactly as a target key\'s presence enables that target: a brand that hosts its source somewhere the manager does not touch omits the block',
  },
  'github.user': {
    replacement: 'nothing: the owner is `repo.owner`',
    why: 'the separate GitHub identity block is gone: nothing read `user`, and every repo address derives from `repo.owner` plus `brand.id`',
  },
  'github.website': {
    replacement: 'nothing: a web target\'s site repo is `<brand.id>-<target name>`',
    why: 'the website repo derives now: each GitHub-hosted web target publishes its built site to its own `<brand.id>-<name>` repo, Pages serving it at the target\'s url',
  },
  'brand.company': {
    replacement: 'company.name (resolved from `company: { id }`)',
    why: "the company is ONE top-level key now: type `company: { id: '<parent brand.id>' }` (or 'self') and the loader fills company.name/url/images from the parent's own config, so no brand restates its parent's facts",
  },
  'brand.images.companyWordmark': {
    replacement: 'company.images.wordmark (resolved from `company: { id }`)',
    why: "the parent's wordmark is the parent's own `brand.images.wordmark`, resolved through `company: { id }` for every sub-brand instead of pasted into each one",
  },
  brands: {
    replacement: 'nothing: the machine registry ~/.omega/brands.json says where each brand sits',
    why: 'a company file named its brands\' discovery roots; a run in a brand records it in the machine registry, and a brand finds its company there through `company: { id }`',
  },
  'brand.contact.person': {
    replacement: 'nothing: the sends sign off as the brand',
    why: 'the welcome, discount-nudge and checkup emails speak as the brand\'s team and sign off as it, so no human identity is configured anywhere',
  },

  'platforms.win': {
    replacement: 'platforms.windows',
    why: "ONE platform vocabulary, the client's: the block moves unchanged, its formats inside it (platforms.windows.formats.nsis). `npx omega migrate --execute` at the brand root moves it",
    convert: oneWrite(unchanged),
  },
  'platforms.linux.snap': {
    replacement: 'platforms.linux.formats.snap',
    why: 'what a target ships is one declaration now: every platform and format defaults ON and `platforms.linux.formats.snap: false` is the only way to drop the snap. Presence IS the switch, so the `enabled` flag is gone, and the settings (channels, confinement, grade, autoStart) move inside the format. `npx omega migrate --execute` at the brand root moves it',
    convert: oneWrite(snapFormat),
  },

  'translation.exclude': {
    replacement: 'translation.include',
    why: "the route list says what to TRANSLATE now: globs with `!` negation, read in .gitignore order, defaulting to ['**', '!blog/**'], so `exclude: ['docs']` becomes `include: ['**', '!docs']`, and a page overrides it for itself with `translation.include: true`/`false` in its own frontmatter. `npx omega migrate --execute` at the brand root performs the move",
    convert: oneWrite(excludeToInclude),
  },

  'targets.desktop.releases.owner': {
    replacement: 'nothing: the releases repo is `<brand.id>-releases` under `repo.owner`',
    why: 'one public releases repo per brand, with no override: `releases: {}` stays the presence switch for the site\'s download links',
  },
  'targets.desktop.releases.repo': {
    replacement: 'nothing: the releases repo is `<brand.id>-releases` under `repo.owner`',
    why: 'one public releases repo per brand, with no override: `releases: {}` stays the presence switch for the site\'s download links',
  },

  dataRequest: {
    replacement: 'targets.backend.records',
    why: "the list of what else is a person's data is gone: the copy and the deletion of an account find every document whose `owner` is the person, in every collection. Only an exception is named, `targets.backend.records.<collection>`: `keep: true` stays without its owner, `download: false` is in no copy, each with its `reason`",
  },
  adsense: {
    replacement: 'advertising.providers.adsense.client',
    why: "the AdSense account is the ad provider's own `client` id (ca-pub-…), from which the manager derives the account, so a top-level `adsense` section is read by nothing: write the id as `advertising.providers.adsense.client` if it is not there yet",
  },
  download: {
    replacement: 'targets.desktop.releases',
    why: 'two homes for one fact: the /download page and its shortlinks derive from the desktop target\'s releases block, curated onto site.targets.desktop.downloads; a hand-written map could point at a release that does not exist',
  },
};

// The per-target `github` override, one row per TYPE, so a type nobody listed
// by hand is covered too.
for (const type of TARGET_TYPES) {
  RETIRED_PATHS[`targets.${type}.github.repo`] = {
    replacement: 'nothing: every repo the brand owns is `<brand.id>-<role>` under `repo.owner`',
    why: 'no repo NAME is configurable anywhere: the CMS commits to the SOURCE repo `<brand.id>-omega`, so a content repo of its own is a brand of its own',
  };
}

/**
 * A map's value for a key a config wrote, read off the map's own properties
 * only, so a key named like a built-in (`constructor`) matches nothing.
 * @param {object} map
 * @param {string} key
 * @returns {*} The value, or undefined when the map has no such own key.
 */
function ownValue(map, key) {
  return Object.hasOwn(map, key) ? map[key] : undefined;
}

/**
 * The SHAPE a walked path matches rows by: list positions dropped, a target
 * NAME read as its TYPE. The reported path stays the real one.
 * @param {string} path
 * @param {object} types - target name → type
 * @returns {string}
 */
function shapePath(path, types) {
  const parts = pathSteps(path).filter((step) => typeof step !== 'number');

  if (parts[0] === 'targets' && parts.length > 1 && ownValue(types, parts[1])) {
    parts[1] = ownValue(types, parts[1]);
  }

  return parts.join('.');
}

/**
 * The FRAMEWORK target entry a path sits inside, as `targets.<name>`. A custom
 * or untyped entry is the brand's own, as the strict-schema pass reads it.
 * @param {string} path
 * @param {object} types - target name → type
 * @returns {string|null} The entry, or null outside a framework target entry.
 */
function entryOf(path, types) {
  const steps = pathSteps(path);

  if (steps[0] !== 'targets' || steps.length < 3 || !TARGETS.includes(ownValue(types, steps[1]))) {
    return null;
  }

  return keyPath('targets', steps[1]);
}

/**
 * The shape of a path inside a FRAMEWORK target entry read as the shared level
 * it overrides (`targets.<name>.` taken off), so a shared row fires there too.
 * @param {string} path
 * @param {object} types - target name → type
 * @returns {string|null} The shared shape, or null outside a framework target entry.
 */
function sharedShape(path, types) {
  if (entryOf(path, types) === null) {
    return null;
  }

  return pathSteps(path).slice(2).filter((step) => typeof step !== 'number').join('.');
}

// A replacement's key path: its first word, standing alone or before a parenthesis
const KEY_PATH = /^[\w$<>[\].-]+(?= \(|$)/;

/**
 * A row's replacement as the key path it leads with.
 * @param {string} replacement
 * @returns {string|null} e.g. 'seo.github.content[].owner'; null when it is prose.
 */
function replacementPath(replacement) {
  const [word] = replacement.match(KEY_PATH) || [];
  return word || null;
}

/**
 * A replacement as a target entry reads it: a key path not under `targets`
 * moves under the entry, and anything else (prose, a path from the root) is
 * printed as written.
 * @param {string} replacement - The row's replacement, written from the shared level.
 * @param {string} entry - The entry the finding sits in, `targets.<name>`.
 * @returns {string}
 */
function entryReplacement(replacement, entry) {
  const word = replacementPath(replacement);

  if (!word || word === 'targets' || word.startsWith('targets.')) {
    return replacement;
  }

  return `${entry}.${replacement}`;
}

/**
 * Every declared target's name → type, read off the config being walked.
 * @param {object} object - Parsed config (or any sub-tree of one).
 * @returns {object} name → type; {} when there is no targets map.
 */
function targetTypes(object) {
  const targets = object && object.targets;
  if (!isPlainObject(targets)) return {};

  const types = {};
  Object.keys(targets).forEach((name) => {
    const entry = targets[name];
    if (isPlainObject(entry) && typeof entry.type === 'string') {
      types[name] = entry.type;
    }
  });

  return types;
}

/**
 * The `seo.index` row's converter: the value as it is, at the `meta.index` of
 * every web target it applied to, written in the file it sits in. Refused in
 * the seo sidecar and wherever no web target reads it, so no write declares a
 * target the brand never had.
 * @param {*} value - The authored `seo.index`.
 * @param {{ config: object, path: string, target?: string, name?: string, types?: object, section?: string }} at - The
 *   parsed file, the finding's path, and the file's kind as the config pass hands it.
 * @returns {Array<{ path: string, value: *, from: string[] }>}
 */
function webMetaIndex(value, { config, path, target, name, types, section }) {
  if (section) {
    throw new ConvertRefused(`config/seo.json5 holds the seo section only: write \`meta.index\` in the web target's entry of config/omega.json5 by hand and delete \`index\` here, ${AGAIN}`);
  }

  const webs = webEntriesOf(config, { path, target, name, types });
  if (webs.length === 0) {
    throw new ConvertRefused(`no web target reads it where it sits, so it has no \`meta.index\` to move to: delete it by hand, ${AGAIN}`);
  }

  return webs.map((entry) => ({ path: keyPath(keyPath(entry, 'meta'), 'index'), value, from: [path] }));
}

/**
 * The web entries a path applies to, each as the path its keys sit under:
 * inside an entry (a framework entry, or the root of a target's own file,
 * spelled '') that entry when it is web; at the root of any other file each
 * web name the file's types give, else the file's own typed entries.
 * @param {object} config - The parsed file.
 * @param {{ path: string, target?: string, name?: string, types?: object }} at
 * @returns {string[]}
 */
function webEntriesOf(config, { path, target, name, types }) {
  const typed = targetTypes(config);
  const entry = entryOf(path, typed);

  if (entry !== null) return ownValue(typed, pathSteps(entry)[1]) === 'web' ? [entry] : [];
  if (name) return target === 'web' ? [''] : [];

  return Object.entries(types || typed).filter(([, type]) => type === 'web').map(([web]) => keyPath('targets', web));
}

function walk(node, path, found, scope) {
  if (Array.isArray(node)) {
    node.forEach((item, index) => walk(item, itemPath(path, index), found, scope));
    return;
  }

  if (!isPlainObject(node)) {
    return;
  }

  const { types, own } = scope;
  Object.keys(node).forEach((key) => {
    const childPath = keyPath(path, key);

    // The root of a target's own file is that target's entry, at the file's own level
    const ownRoot = Boolean(own) && pathSteps(childPath)[0] !== 'targets';
    const shaped = ownRoot ? keyPath(keyPath('targets', own), childPath) : childPath;
    const entry = ownRoot ? null : entryOf(childPath, types);

    // A finding inside a framework target entry names its replacement there
    const inEntry = (row) => (entry === null ? row : { ...row, replacement: entryReplacement(row.replacement, entry) });
    const fires = (row) => row && (!row.when || row.when(node[key]));
    const named = ownValue(RETIRED_KEYS, key);

    if (fires(named)) {
      found.push({ path: childPath, key, ...inEntry(named) });
    }

    // An exact `targets.<type>` row wins over the shared row the same key
    // matches, and its replacement is written from the root on purpose
    const exact = ownValue(RETIRED_PATHS, shapePath(shaped, types));
    const shared = sharedShape(shaped, types);
    const row = exact || (shared !== null && ownValue(RETIRED_PATHS, shared) && inEntry(ownValue(RETIRED_PATHS, shared)));

    if (fires(row)) {
      found.push({ path: childPath, key, ...row });
    }

    walk(node[key], childPath, found, scope);
  });
}

/**
 * Every retired key a config carries, in file order.
 * @param {object} object - Parsed config (or any sub-tree of one).
 * @param {{ own?: string, types?: object }} [file] - `own`, the target name whose own
 *   file `object` is, so its root keys are read as that target's entry; `types`, the
 *   brand's target types the file was read with (a type the file writes wins).
 * @returns {Array<{ path: string, key: string, replacement: string, why: string, convert?: Function, when?: Function }>}
 */
function findRetiredKeys(object, { own, types } = {}) {
  const found = [];
  walk(object, '', found, { own, types: { ...types, ...targetTypes(object) } });
  return found;
}

module.exports = { findRetiredKeys, targetTypes, replacementPath, ownValue, RETIRED_KEYS, RETIRED_PATHS };
