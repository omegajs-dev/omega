/**
 * @omega.js/config: the single config format for every OMEGA project type.
 *
 * One file, config/omega.json5, identical shape everywhere: shared sections + a `targets`
 * object whose KEY PRESENCE says which targets a brand enables. Any shared key inside a
 * target entry overrides the shared value for that surface. There is NO dual-read of a
 * legacy file. The format: docs/shared/config.md.
 *
 * Private workspace package: vendored into the published frameworks at prepare time,
 * never published on its own.
 */

const { TARGETS, CUSTOM_TARGET_TYPE, isCustomTargetEntry, BACKEND_PROJECT_TYPES, backendProjectType, SHARED_SECTIONS, CLIENT_SECTIONS, MAIN_SECTIONS, SHARED_SCHEMA, TARGET_SCHEMAS, BRAND_ID_PATTERN, AMO_CATEGORIES } = require('./schema.js');
const { signInProviders } = require('./schema-auth.js');
const { clientConfig, mainConfig, CLIENT_FACT_KEYS } = require('./client-config.js');
const { deepMerge } = require('./merge.js');
const { findSecretKeys, SECRET_KEY_PATTERN } = require('./secrets.js');
const { chosenProvider } = require('./providers.js');
const { validateConfig, schemaRule, undeclaredPaths, undeclaredAuthoredPaths, undeclaredLine, runSchema, formatErrors, assertValidConfig } = require('./validate.js');
const { resolvedBrandHost } = require('./brand-host.js');
const { EDGE_KEY } = require('./edge-key-name.js');
const { keyPath, itemPath, pathSteps, spellSteps, getAtPath } = require('./paths.js');
const { loadConfig, composeTargetConfig, hasOmegaConfig, resolveConfigPath, overlayPath, seoSidecarPath, readConfigFile, getEnabledTargets, findBrandRoot, findBrandConfigPath, resolveBrandRoot, FILE_NAME, CONFIG_LOCATIONS } = require('./load.js');
const { resolveProjectType } = require('./project-type.js');
const { ENV_ENVIRONMENTS, ENVIRONMENT_VAR, getEnvironment, isDevelopment, isProduction, isTesting, setEnvironment, buildLaneEnvironment } = require('./environment.js');
const { loadEnv, loadEnvFile, reloadEnv, envEnvironment, resolveEnvChain, envLayerFiles, envLevelFiles, envFileValues, applyDeliverAs, composeTargetEnv, assertEnvReadsBack, envLine, serializeEnv } = require('./env.js');
const { ENV_SCHEMA, ENV_GROUPS, DELIVERY_MODES, envFileGroups, envSchemaEntry, envKeysForTarget, generatedEnvKeys, isMadeByOmega, envKeysByGroup } = require('./env-schema.js');
const { WORKFLOW_OWNED_KEYS, deliveredName, deliveredKeys, workflowSecretKeys, envFileKeys, artifactEnvValues, bakeKeys, publishSecretKeys, renderSecretsBlock, renderEnvFileKeys } = require('./env-delivery.js');
const { ENV_VERBS, SHIP_SERVICE, missingEnvKeys, baseMissingKeys, missingConfigKeys, serviceAskedKeys, namedServiceKeys } = require('./env-needs.js');
const { connectionEnvKeys, isConnectionOn } = require('./connections.js');
const { permissionNames, permissionIds, googleScopes, accessTitle, permissionById, permissionLine, noteMissing, refusedCall, missingPermissions, neededPermissions, cloudflareRefusal, googleApiIsOff } = require('./env-permissions.js');
const { resolveCompany, resolveCompanyRoot, companyCodeDir, companyCodePaths, companyBrandId, companySection, companyDir, recordBrand, readRegistry, registryFile, COMPANY_CODE_FOLDERS, COMPANY_DIR, COMPANY_RESOLVED_DIR, COMPANY_RESOLVED_FILE, COMPANY_SELF } = require('./company.js');
const { MINT_ROOT, LOGO_SOURCES_DIR, BRANDMARK_SOURCE, FAVICON_DEST, BRANDMARK_SVG_DEST, BRANDMARK_PNG_DEST, SOCIAL_PNG_DEST } = require('./mint-bridge.js');
const { applyConfigEdits, writeConfigValues, writeConfigFileValues, applyConfigRemovals, removeConfigValues, removeConfigFileValues } = require('./edit.js');
const { schemaDefaults, planMerge, defaultsOver, setAtPath } = require('./defaults.js');
const { applyCanonicalOrder, CANONICAL_TOP_LEVEL_ORDER } = require('./order.js');
const { nodeVersions } = require('./node-versions.js');
const { resolveSeedMode } = require('./seed.js');
const { resolveHook, loadHook } = require('./hooks.js');
const { LEVELS, levelFile, levelDir, typedFile, shownValue } = require('./levels.js');
const { heldFile, heldFolder, heldParts, typedFileKeys } = require('./held-file.js');
const { toSiteGlobal } = require('./site-global.js');
const { PLATFORMS, FORMATS, enabledFormats, formatKeys, windowsCloudProviderKeys, snapName, snapNameError, formatKeysSet, desktopProductName, sanitizeProductName, desktopArtifactName, desktopArtifactNames } = require('./platforms.js');
const { WINDOWS_SIGNING_STRATEGIES, DEFAULT_WINDOWS_SIGNING_STRATEGY, WINDOWS_CLOUD_PROVIDERS, windowsSigningStrategy } = require('./windows-signing.js');
const { resolveWinbackOffer, WINBACK_OFFER_DEFAULTS, WINBACK_DURATIONS } = require('./winback.js');
const { PAYMENT_PROVIDERS, paymentProvider, takesCurrency, UNNAMED_CURRENCY, chargebeeItemPriceId, cadenceOfItemPrice, STRIPE_API_VERSION } = require('./payment-providers.js');
const { EMAIL_PROVIDERS, emailProvider, emailProviderForRole } = require('./email-providers.js');
const { ANALYTICS_PROVIDERS, analyticsProvider } = require('./analytics-providers.js');
const { SUBSCRIPTION_CADENCES, MONTHS_PER_CADENCE, INTERVAL_PER_CADENCE, intervalFor, paypalIntervalFor, intervalFromPaypal, cadenceFor, daysFor, addInterval, soldCadences } = require('./payment-cadences.js');
const { currencyDigits, toUnitAmount, toDecimal, afterDiscount, priceText, moneyText } = require('./amounts.js');
const { REPO_PROVIDERS, HOSTING_PROVIDERS, repoBlock, sourceRepo, repoDrift, repoMissing, releasesRepo, releasesOn, websiteRepo, hostingProvider, pagesHost, pagesAddress, defaultAddressReason, brandVisibility } = require('./repo.js');
const { FUNCTIONS_REGION, isDefaultPagesHost, apiAddress, runServiceName } = require('./api-address.js');
const { isDemoProject } = require('./demo.js');
const { deriveBundleIdPrefix, composeBundleId, brandBundleId } = require('./bundle-id.js');
const { APPLE_PUSH_ENVIRONMENTS, applePushSenders, applePlatforms, appleApps, appsSentFrom, pushEnvironments, appleAppErrors } = require('./apple-apps.js');
const { DEV_FACT_CHANNEL, devFactMissing } = require('./dev-facts.js');
const { CLASSIC_PORTS, CLASSIC_DEV_ORIGIN, LOCAL_PORTS, TEST_PORT_OFFSET, isPortFree, isTcpPortFree, isPortQuiet, signOf, lostPortError, NO_HOSTING_PORT, noHostingPortError, takenPortError, onTestPorts, searchStart, movedPortsLine, resolvePorts, writePortsFile, readPortsFile, readRunningPorts, clearPortsFile, readSiblingPorts, readSiblingOrigin, envName, portsToEnv, envPort, envPorts } = require('./ports.js');
const { TARGET_NAME_PATTERN, TARGET_TYPES, targetEntries, targetsOfType, hasTargetOfType, targetPath, targetNameFromDir, targetUrl, targetPortOffset, brandHost } = require('./targets.js');
const { TARGET_TYPE_ROWS, targetType } = require('./target-types.js');
const { localContentDir } = require('./local-content.js');

module.exports = {
  // Loading
  loadConfig,
  composeTargetConfig,
  hasOmegaConfig,
  resolveConfigPath,
  overlayPath,
  seoSidecarPath,
  // The ONE read of a JSON5 file whose error names the file and the reason
  readConfigFile,
  getEnabledTargets,
  findBrandRoot,
  findBrandConfigPath,
  resolveBrandRoot,
  FILE_NAME,
  CONFIG_LOCATIONS,

  // .env cascade (shell > target .env > brand .env > company .env), each level
  // overlaid by its own `.env.<environment>` file: the process half of the one fold
  loadEnv,
  // One .env that belongs to no brand (the signing box's own), by the same fold
  loadEnvFile,
  // The reload half: drops what a file level owns, then loads again, so an
  // EDITED value lands and the shell still wins
  reloadEnv,
  resolveEnvChain,
  envLayerFiles,
  // The chain's files by level, the one list the fold and every watcher read
  envLevelFiles,
  // The values one .env file holds: an empty value claims no key
  envFileValues,

  // The ONE environment vocabulary ('development' | 'testing' | 'production'):
  // the overlay's file suffix and every framework's own environment answer
  ENV_ENVIRONMENTS,
  // The ONE environment module every target answers from: one input
  // (OMEGA_ENVIRONMENT on Node, the baked config.environment in a browser),
  // no per-surface default, a missing input is a loud error.
  ENVIRONMENT_VAR,
  getEnvironment,
  isDevelopment,
  isProduction,
  isTesting,
  setEnvironment,
  // The word a node BUILD LANE is for, from its build-mode flag and whatever a
  // parent lane named: the desktop and extension build modules set this
  buildLaneEnvironment,
  // The AMBIENT answer a lane resolves when nothing named one for it, and the
  // producer of the input above
  envEnvironment,

  // The schema's `deliverAs` rename: the ONE place a brand-level name
  // becomes the name a target's runtime reads, applied one level at a time
  applyDeliverAs,

  // The artifact half of the one fold: FILES only (company ← brand ← target),
  // the shared levels filtered per target, written by every verb that stages one
  composeTargetEnv,

  // The .env serializer SSOT — every writeback renders through these
  assertEnvReadsBack,
  envLine,
  serializeEnv,

  // The env schema: the ONE inventory of the keys OMEGA needs: the
  // manager's mint and order lanes, every verb's target delivery, and the
  // backend's env reader all derive from it, so a new key is one entry
  ENV_SCHEMA,
  ENV_GROUPS,
  DELIVERY_MODES,
  envFileGroups,
  envSchemaEntry,
  envKeysForTarget,
  generatedEnvKeys,
  isMadeByOmega,
  envKeysByGroup,

  // The delivery renderer: the ONE derivation of how a declared key
  // reaches each target: the generated workflow's secrets block, the build's
  // bake list, and the set a push-secrets publisher sends. No framework keeps
  // a hand-written list, and a secret can never bake into an artifact
  WORKFLOW_OWNED_KEYS,
  deliveredName,
  deliveredKeys,
  workflowSecretKeys,
  envFileKeys,
  artifactEnvValues,
  bakeKeys,
  publishSecretKeys,
  renderSecretsBlock,
  renderEnvFileKeys,

  // The ONE answer to "which env keys is this brand missing", by config, verb
  // and target: every verb calls it, none keeps a list or a test of its own
  ENV_VERBS,
  SHIP_SERVICE,
  missingEnvKeys,
  baseMissingKeys,
  missingConfigKeys,
  serviceAskedKeys,
  namedServiceKeys,

  // The providers a user connects an account of: whether a config has one on, and the
  // `.env` names of its key pair
  connectionEnvKeys,
  isConnectionOn,

  // What a key or a sign-in must be allowed to do, off its row: the names, and the
  // scopes Google is asked for, one service's or all
  permissionNames,
  permissionIds,
  googleScopes,

  // The one line for a permission that is missing. A client hands a call its service
  // refused to refusedCall, a check calls noteMissing, and the run's summary prints
  // missingPermissions and neededPermissions
  accessTitle,
  permissionById,
  permissionLine,
  noteMissing,
  refusedCall,
  missingPermissions,
  neededPermissions,
  // The one judge of Cloudflare's refusal: omega manage and a website's cache purge
  cloudflareRefusal,
  // And of Google's on an API that is off: omega manage and a backend deploy
  googleApiIsOff,

  // The ONE cascade: the levels weakest first, and the lookups that answer which
  // level's file or folder wins (the readers: docs/manager/company.md)
  LEVELS,
  levelFile,
  levelDir,
  // The file an env schema row names (`heldAt`), through that lookup, and the `home`
  // a new one is written to; its folder; the blanks read back from a file's name; and the
  // keys whose line holds a file's path
  heldFile,
  heldFolder,
  heldParts,
  typedFileKeys,
  // The file a path typed in a `.env` names, through that lookup, and the places
  // asked, for the message of a path that names none
  typedFile,
  // That value as a message prints it: a secret pasted in a path's place is never shown
  shownValue,

  // The ONE company resolver: `company: { id }` in, the company's public
  // facts plus its tree on this machine out; `file()` reads the company level alone
  resolveCompany,
  // A brand root in, its company's tree out (or null): the `companyRoot` a
  // caller resolves once and hands to each level lookup
  resolveCompanyRoot,
  // The folders of backend code a company shares, and where they stand in its tree
  // for one target of its brands
  COMPANY_CODE_FOLDERS,
  companyCodeDir,
  companyCodePaths,
  // A config in, the `brand.id` of its company out, the brand's own with none
  companyBrandId,
  // The resolved `company` section picked from a resolveCompany() answer: the
  // one shape the loader and the deploy snapshot's generated layer both write
  companySection,
  // A root's own company tree (`<root>/company`), else null
  companyDir,
  // The machine registry `~/.omega/brands.json`: a loadConfig keeps its own brand's
  // line right, a copy of one excepted, so a sibling's `company: { id }` resolves
  recordBrand,
  readRegistry,
  registryFile,
  COMPANY_DIR,
  COMPANY_SELF,
  // The generated layer a deploy hands a runner, which has no registry and no
  // company tree to resolve from: the resolved file, and the folder of shared
  // files standing in for the tree
  COMPANY_RESOLVED_FILE,
  COMPANY_RESOLVED_DIR,

  // The brand's logo names: the committed sources, the manager's mint root,
  // and the site paths a web build ships the brand image at
  MINT_ROOT,
  LOGO_SOURCES_DIR,
  BRANDMARK_SOURCE,
  FAVICON_DEST,
  BRANDMARK_SVG_DEST,
  BRANDMARK_PNG_DEST,
  SOCIAL_PNG_DEST,

  // Writeback (comment-preserving edits + canonical top-level key order)
  applyConfigEdits,
  writeConfigValues,
  writeConfigFileValues,
  applyConfigRemovals,
  removeConfigValues,
  removeConfigFileValues,
  getAtPath,
  applyCanonicalOrder,
  CANONICAL_TOP_LEVEL_ORDER,

  // Schema-derived defaults: the merge chain's lowest layer, and the lines of a
  // brand's omega.json5 that hold one over its company's answer
  schemaDefaults,
  planMerge,
  defaultsOver,
  setAtPath,

  // The ONE reader of the `node` section: every scaffold, the backend stage and
  // the root pins take their Node version from it
  nodeVersions,

  // Layer-aware consumer seeding (brand target = no local-layer config at all)
  resolveSeedMode,

  // Owner hooks (config/hooks/<call-site>.js, resolved by levelFile)
  resolveHook,
  loadHook,

  // Template surface
  toSiteGlobal,

  // The ONE browser-safe subset: what web's page chrome, desktop's
  // renderer bundle and every extension bundle bake as OMEGA_BUILD_JSON.config.
  // mainConfig is what desktop's main process and preload bake there: that and
  // the main process's own sections
  clientConfig,
  mainConfig,
  CLIENT_FACT_KEYS,

  // The ONE shipping vocabulary and format table: what each target can
  // ship, what each format needs, and the versionless asset names
  // @omega.js/desktop packages under and the site links straight at
  PLATFORMS,
  FORMATS,
  enabledFormats,
  formatKeys,
  WINDOWS_SIGNING_STRATEGIES,
  DEFAULT_WINDOWS_SIGNING_STRATEGY,
  WINDOWS_CLOUD_PROVIDERS,
  windowsSigningStrategy,
  windowsCloudProviderKeys,
  snapName,
  snapNameError,
  formatKeysSet,
  desktopProductName,
  sanitizeProductName,
  desktopArtifactName,
  desktopArtifactNames,

  // The cancel-flow save offer: ONE home for the 50%-off default, read
  // by the backend's apply route and baked into the web client blob at build
  resolveWinbackOffer,
  WINBACK_OFFER_DEFAULTS,
  WINBACK_DURATIONS,

  // One capability descriptor per payment provider: the backend's registry
  // reads it and the browser bake carries it as payment.capabilities
  PAYMENT_PROVIDERS,
  paymentProvider,
  takesCurrency,
  // The id of a price at Chargebee, the currency it and the price's name leave out, and the
  // cadence read back out of one
  UNNAMED_CURRENCY,
  chargebeeItemPriceId,
  cadenceOfItemPrice,
  // The one home of a sum of money: whole numbers in the smallest unit, in and out, what a
  // code leaves of one, and how a person reads it
  currencyDigits,
  toUnitAmount,
  toDecimal,
  afterDiscount,
  priceText,
  moneyText,
  SUBSCRIPTION_CADENCES,
  MONTHS_PER_CADENCE,
  INTERVAL_PER_CADENCE,
  intervalFor,
  paypalIntervalFor,
  intervalFromPaypal,
  cadenceFor,
  daysFor,
  addInterval,
  soldCadences,
  // The one Stripe API version: every Stripe client asks for it, and every
  // webhook endpoint the manager creates names it
  STRIPE_API_VERSION,

  // One row per email-marketing provider: callers reach a provider through
  // the role it serves (campaigns, newsletter)
  EMAIL_PROVIDERS,
  emailProvider,
  emailProviderForRole,

  // One row per analytics provider: every analytics reader derives from it and
  // the browser bake carries it as analytics.capabilities
  ANALYTICS_PROVIDERS,
  analyticsProvider,

  // demo-* project ids are emulator-only (Firebase's convention) — cloud
  // surfaces short-circuit on this instead of 403ing at Google
  isDemoProject,

  // The repo derivations: ONE `repo: { provider, owner }` block, and every
  // repo a brand owns derives its name from `<brand.id>-<role>`, so no
  // repo name or visibility is ever configured
  REPO_PROVIDERS,
  HOSTING_PROVIDERS,
  repoBlock,
  // The SOURCE monorepo `<brand.id>-omega`: the dispatch, the repo secrets, the
  // scaffolded workflows and the CMS commits all address this one
  sourceRepo,
  // Whether the repo `origin` names IS that source repo: the one
  // comparison and the one drift line, stated at boot and refused on by the
  // verbs that act on the derived repo
  repoDrift,
  // The ONE line every refusal quotes when a role's repo is unaddressable
  repoMissing,
  // The brand's ONE public releases repo `<brand.id>-releases`, always public:
  // the one home every release reader takes its address from
  releasesRepo,
  // The switch over it (`releases: false`, or `enabled: false` in it, is off)
  releasesOn,
  // A web target's own repo `<brand.id>-<name>`, holding the BUILT site so the
  // source monorepo can stay private, plus where that target is served from
  websiteRepo,
  hostingProvider,
  // The Pages custom domain of a web target: the manage walk sets it on the
  // repo, the deploy writes it into the CNAME, from this ONE derivation
  pagesHost,
  // A GitHub-hosted web target's default Pages address (an unset brand.url
  // resolves to it), the test for a default Pages host, and the ONE reason a
  // domain-managing reader skips one with
  pagesAddress,
  isDefaultPagesHost,
  defaultAddressReason,
  // The brand's ONE API address (api.<host>, or the functions address on a
  // default Pages host) and the region it names
  apiAddress,
  FUNCTIONS_REGION,
  // The name Google's logs use for a deployed function
  runServiceName,
  // Visibility has ONE statement, the brand root's package.json `private`
  brandVisibility,

  // The bundle-identifier policy:
  // ONE derivation for the id the certificates service registers and the id the
  // desktop build signs under. brandBundleId is the brand's own at Apple: the one its
  // desktop target declares, else the derived one
  deriveBundleIdPrefix,
  composeBundleId,
  brandBundleId,

  // The apps a brand has at Apple, what each needs there, and who sends to it. Who may
  // send at all is the `targets` of the push rows of the env schema. applePlatforms is what
  // the brand's own identifier is signed for: with none, no app has it
  APPLE_PUSH_ENVIRONMENTS,
  applePushSenders,
  applePlatforms,
  appleApps,
  appsSentFrom,
  pushEnvironments,
  appleAppErrors,

  // Validation
  validateConfig,
  undeclaredPaths,
  undeclaredAuthoredPaths,
  undeclaredLine,
  runSchema,
  formatErrors,
  assertValidConfig,
  // The rule that declares a path as a file spells it: the manager reads whose
  // answer a value is off it
  schemaRule,

  // The one spelling of a config path, and its one parser
  keyPath,
  itemPath,
  pathSteps,
  spellSteps,

  // The brand's own HOST, resolved from a target `url` or `brand.url`, the ONE derivation
  // of it: whoever needs the bare domain asks here
  resolvedBrandHost,

  // The edge key's `.env` name alone: everything else about it is its own subpath (edge-key.js)
  EDGE_KEY,

  findSecretKeys,
  SECRET_KEY_PATTERN,

  // The one provider shape, `role.providers.<provider>`, where key
  // presence is the pick and `false` is the deliberate off switch
  chosenProvider,

  // The sign-in providers of a brand, each with what its button draws: the web build's
  // site global and the manager's cloud service read them here
  signInProviders,

  // Merge
  deepMerge,

  // Port auto-allocation (dev/emulator only)
  // The ONE missing-dev-fact error: no surface carries a browser-side
  // copy of the classic numbers, so a read that finds no baked map
  // throws this instead of assuming one
  DEV_FACT_CHANNEL,
  devFactMissing,

  CLASSIC_PORTS,
  CLASSIC_DEV_ORIGIN,
  LOCAL_PORTS,
  TEST_PORT_OFFSET,
  isPortFree,
  isTcpPortFree,
  isPortQuiet,
  signOf,
  lostPortError,
  NO_HOSTING_PORT,
  noHostingPortError,
  takenPortError,
  onTestPorts,
  searchStart,
  movedPortsLine,
  resolvePorts,
  writePortsFile,
  readPortsFile,
  readRunningPorts,
  clearPortsFile,
  readSiblingPorts,
  readSiblingOrigin,
  envName,
  portsToEnv,
  envPort,
  envPorts,

  // The targets map: every key is a NAME, every entry declares its
  // `type`, and the name IS the folder, so this is the ONE derivation of a
  // target's path, its dir walk, its public url, and its dev-port offset
  TARGET_NAME_PATTERN,
  TARGET_TYPES,
  targetEntries,
  targetsOfType,
  hasTargetOfType,
  targetPath,
  targetNameFromDir,
  targetUrl,
  targetPortOffset,
  brandHost,

  // One row per target type: every per-type rule, every reader derives from it
  TARGET_TYPE_ROWS,
  targetType,

  // How ONE backend target runs, the loader's answer for its folder: a brand may have a
  // Firebase backend and a server of its own
  resolveProjectType,

  // The ignored folder of a website a local backend writes its files to and
  // `omega dev` shows posts from
  localContentDir,

  // Schema (pure data)
  TARGETS,
  CUSTOM_TARGET_TYPE,
  isCustomTargetEntry,
  BACKEND_PROJECT_TYPES,
  backendProjectType,
  SHARED_SECTIONS,
  CLIENT_SECTIONS,
  MAIN_SECTIONS,
  SHARED_SCHEMA,
  TARGET_SCHEMAS,
  BRAND_ID_PATTERN,
  AMO_CATEGORIES,
};
