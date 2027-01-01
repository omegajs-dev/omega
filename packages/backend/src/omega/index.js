/**
 * @omega.js/backend's runtime: the `Omega` class and its ONE instance.
 *
 * The package's main export IS the instance; a consumer never writes `new`.
 * initialize() stays SYNCHRONOUS: Firebase reads a functions entry's exports at
 * module load. A custom-server backend (projectType `custom`) listens on PORT
 * instead and exposes `server` ({ app, server }).
 *
 * The consumer entry and every member: docs/backend/index.md.
 */
const path = require('path');
const EventEmitter = require('events');
const jetpack = require('fs-jetpack');
const firebaseAdmin = require('firebase-admin');
const { hasOmegaConfig, loadConfig, schemaDefaults, loadEnv, formatErrors, backendProjectType, envEnvironment, envSchemaEntry, envPort, CLASSIC_PORTS, apiAddress, FUNCTIONS_REGION } = require('@omega.js/config');
const { VISITOR_HEADER } = require('@omega.js/config/edge-key');
const environment = require('@omega.js/config/environment');
const { JOBS } = require('@omega.js/client/modules/background-job.js');
const { CREDENTIAL_HEADERS } = require('./helpers/log-redaction.js');
const { resolvedConfigValues } = require('./helpers/resolved-config.js');
const printAs = require('./helpers/print-as.js');
const { envReader, guardIsAdvisory, instanceEnv } = require('./libraries/env.js');
const Context = require('./context.js');
const events = require('./events.js');
const Analytics = require('./services/analytics.js');
const Utilities = require('./services/utilities.js');
const UserService = require('./services/user.js');
const Storage = require('./services/storage.js');
const { createAccount } = require('./libraries/create-account.js');
const { DELETIONS } = require('./libraries/person/deletion-job.js');
const { SIGNUP_JOBS } = require('./libraries/user-doc.js');
const { watchTestMode } = require('../test/utils/test-mode-file.js');
const { PACKAGE_JSON } = require('../utils/package-root.js');

const EVENTS_DIR = path.resolve(__dirname, './events');
const CRON_DIR = path.resolve(EVENTS_DIR, './cron');

// Process-level latch for the TEST-environment banner: initialize() can run more
// than once in a process, and the banner is boot information, said once.
let testBannerLogged = false;

/**
 * ONE dev port read for every local URL: the `OMEGA_<NAME>_PORT` map the
 * booting CLI published, else `CLASSIC_PORTS` (a process booted straight onto
 * `firebase emulators:start` has no map, and its firebase.json IS the classic stack).
 * @param {string} name - the port's name ('functions', 'hosting', 'website').
 * @param {object} options - { env }: the instance's env object.
 * @returns {number} the published port, else the classic default.
 */
function devPort(name, { env }) {
  const classic = CLASSIC_PORTS[name];

  // Loud by design: a typo'd name would otherwise compose a URL with `undefined`
  // in it and fail as a connection refusal somewhere far from here
  if (!classic) {
    throw new Error(`[@omega.js/backend:index] No classic port named \`${name}\` in @omega.js/config CLASSIC_PORTS (${Object.keys(CLASSIC_PORTS).join(', ')})`);
  }

  return envPort(name, { env }) || classic;
}

// The emulator boots a FRESH functions worker per invocation (53 worker processes
// for 92 invocations on one measured seed), so its test-environment boot lines
// stay silent there and LOUD (once) in a deployed process that resolves test mode.
function isUnderEmulator(env) {
  return env.FUNCTIONS_EMULATOR === 'true';
}

// firebase-tools' function scan: it builds this process's environment itself, with
// no OMEGA_HOME, and the verb that started it has already recorded the brand.
function isFunctionScan(env) {
  return env.FUNCTIONS_CONTROL_API === 'true';
}

// Development OR testing (no environment named) resolves the local URLs: test runs hit
// the local emulator. The parent URLs never do: the parent is a real remote server.
function isLocal(omega, environment) {
  return environment === 'development' || (!environment && (omega.isDevelopment() || omega.isTesting()));
}

// The consumer's package.json: the functions dir's first, else the cwd's own,
// loaded here as its path is known only at the call
function resolveProjectPackage(dir) {
  try {
    return require(path.resolve(dir, 'functions', 'package.json'));
  } catch (e) {}

  try {
    return require(path.resolve(dir, 'package.json'));
  } catch (e) {}
}

/**
 * Define a property its first read makes. It is listed like any other, as the deploy lists
 * the functions map, and a brand may still set its own.
 * @param {object} target - the object it goes on.
 * @param {string} name - its name.
 * @param {function(): *} make - its value, made once.
 */
function defineLazy(target, name, make) {
  const settle = (value) => Object.defineProperty(target, name, { value, enumerable: true, configurable: true, writable: true });

  Object.defineProperty(target, name, {
    enumerable: true,
    configurable: true,
    get: () => settle(make())[name],
    set: settle,
  });
}

/**
 * The `firebase-functions/v2` SDK, its parts loaded one by one on their first read: the whole
 * of it brings Firestore's client, which a function that touches no document never needs.
 * @returns {object} what `require('firebase-functions/v2')` answers, by name.
 */
function functionsSdk() {
  const sdk = {};

  defineLazy(sdk, 'setGlobalOptions', () => require('firebase-functions/v2/options').setGlobalOptions);
  defineLazy(sdk, 'https', () => require('firebase-functions/v2/https'));
  defineLazy(sdk, 'identity', () => require('firebase-functions/v2/identity'));
  defineLazy(sdk, 'scheduler', () => require('firebase-functions/v2/scheduler'));
  defineLazy(sdk, 'firestore', () => require('firebase-functions/v2/firestore'));

  // Every other part is a brand's own to use, and comes with the whole
  return new Proxy(sdk, {
    get: (parts, name) => (name in parts || typeof name === 'symbol' ? parts[name] : require('firebase-functions/v2')[name]),
  });
}

/**
 * The backend runtime. One instance per process: the package's main export.
 */
class Omega extends EventEmitter {
  #storage = null;
  #email = null;
  #ai = null;
  #push = null;

  constructor() {
    super();

    this.version = PACKAGE_JSON.version;

    // The consumer's pre/post hooks, keyed by function name (events.js)
    this.handlers = {};
    // The Cloud Functions map the consumer exports (firebase projectType)
    this.functions = {};
    // { app, server } once a custom-server backend is listening
    this.server = null;

    // Here, never in initialize(): the stdio MCP server never boots, and a create
    // route's schema it reads mints its id with `omega.utilities.randomId()`
    this.utilities = new Utilities(this);

    // A consumer's own Cloud Function runs a request through the pipeline as the
    // named route: `https.onRequest((req, res) => omega.routes.run('items', { req, res }))`.
    // `options` are the pipeline options (pipeline.js resolveOptions); a payload
    // missing req or res is a programmer error, thrown by name.
    this.routes = { run: (name, { req, res } = {}, options) => {
      if (!req || !res) { throw new Error(`[@omega.js/backend:index] omega.routes.run('${name}', { req, res }) needs both req and res`); }
      // Heavy, and only a function that answers a request needs it
      return require('./pipeline.js').run(this, name, req, res, options);
    } };

    // A consumer's own trigger runs its handler through the framework:
    // `identity.onUserCreated(({ user, context }) => omega.events.run('users/on-create', { user, context }))`.
    // A relative name loads `${cwd}/events/<name>.js`; a leading `/` is verbatim.
    this.events = { run: (name, payload) => events.run(this, name, payload) };
  }

  /**
   * Boot the backend. Synchronous; returns the instance.
   * @param {object} [options] - projectType, resourceZone, sentry, reportErrorsInDev,
   *   firebaseConfig, serviceAccountPath, checkNodeVersion, uniqueAppName, cwd, projectPackageDirectory,
   *   logSavePath, express.bodyParser, identity, useFirebaseLogger, ctx, runnerHost
   * @param {object} [options.env] - the env object the instance reads and writes (default `process.env`)
   * @returns {Omega} the instance.
   */
  initialize(options = {}) {
    // A runner host (the test runner) has already initialized firebase-admin and is
    // no Functions runtime: the Firebase init, the function wiring, the custom
    // server and Sentry stay off
    options.runnerHost = typeof options.runnerHost === 'undefined' ? false : options.runnerHost;
    // Not enumerable: it carries every secret, and a printed instance or options must not
    Object.defineProperty(options, 'env', { value: options.env || process.env, enumerable: false, configurable: true });
    options.identity = typeof options.identity === 'undefined' ? true : options.identity;
    options.resourceZone = typeof options.resourceZone === 'undefined' ? FUNCTIONS_REGION : options.resourceZone;
    options.sentry = typeof options.sentry === 'undefined' ? !options.runnerHost : options.sentry;
    options.reportErrorsInDev = typeof options.reportErrorsInDev === 'undefined' ? false : options.reportErrorsInDev;
    options.useFirebaseLogger = typeof options.useFirebaseLogger === 'undefined' ? true : options.useFirebaseLogger;
    options.serviceAccountPath = typeof options.serviceAccountPath === 'undefined' ? envSchemaEntry('OMEGA_SERVICE_ACCOUNT_JSON').heldAt.target : options.serviceAccountPath;
    options.checkNodeVersion = typeof options.checkNodeVersion === 'undefined' ? true : options.checkNodeVersion;
    options.uniqueAppName = options.uniqueAppName || undefined;
    options.ctx = options.ctx || {};
    options.cwd = typeof options.cwd === 'undefined' ? process.cwd() : options.cwd;
    options.logSavePath = typeof options.logSavePath === 'undefined' ? false : options.logSavePath;
    options.express = options.express || {};
    options.express.bodyParser = options.express.bodyParser || {};
    options.express.bodyParser.json = options.express.bodyParser.json || { limit: '100kb' };
    options.express.bodyParser.urlencoded = options.express.bodyParser.urlencoded || { limit: '100kb', extended: true };

    const { env } = options;

    this.options = options;
    this.cwd = options.cwd;
    this.env = envReader({ env });
    this.project = options.firebaseConfig || JSON.parse(env.FIREBASE_CONFIG || '{}');
    this.project.resourceZone = options.resourceZone;
    this.project.serviceAccountPath = path.resolve(this.cwd, options.serviceAccountPath);
    this.package = resolveProjectPackage(options.projectPackageDirectory || this.cwd);

    // Resolve the .env cascade from the functions dir (functions/.env rides the
    // deploy artifact; the brand/company layers exist only in local dev)
    try {
      loadEnv(this.cwd, { env });
    } catch (e) {
      throw new Error(`Failed to set up environment variables from .env file: ${e.message}`, { cause: e });
    }

    // The environment's ONE input, resolved ONCE per env object; a deploy that
    // named its own environment already set it, and it is left as it is
    if (!env.OMEGA_ENVIRONMENT) {
      environment.setEnvironment(envEnvironment({ env }), { env });
    }

    // The consumer's config/omega.json5, loaded as `omega deploy` loads it: the schema's
    // defaults, the company, the brand. None means the schema's defaults alone, and an
    // advisory env guard below (the framework fixture)
    const hasConsumerConfig = hasOmegaConfig(this.cwd);

    if (hasConsumerConfig) {
      const { config, errors } = loadConfig(this.cwd, 'backend', { record: !isFunctionScan(env), env });
      this.config = config;

      // Boot warns on schema findings; audit (the target checks) throws
      if (errors.length) {
        console.warn(`[@omega.js/backend:index] config/omega.json5 schema warnings:\n${formatErrors(errors)}`);
      }
    } else {
      this.config = schemaDefaults('backend');
    }

    // How this backend RUNS: Cloud Functions, or the same app on PORT.
    // The target's own `projectType` in the config decides; an explicit option wins.
    // firebase-functions loads only for the mode that has functions.
    options.projectType = options.projectType || backendProjectType(this.config);

    this.firebase = {
      admin: firebaseAdmin,
      app: null,
      functions: options.projectType === 'firebase' ? functionsSdk() : null,
    };

    // Config-DERIVED values: `config.resolved.github.slug` and the rest,
    // computed once from @omega.js/config's private recipes
    this.config.resolved = resolvedConfigValues(this.config);

    // The wonderful-log file sink the Context logger also writes to, loaded only
    // when a log file is asked for
    this.fileLogger = options.logSavePath
      ? new (require('wonderful-log'))({ console: { enabled: false }, file: { enabled: true, path: options.logSavePath } })
      : null;

    this.sentry = null;

    // Every REQUIRED env key: a brand's backend refuses to boot without one,
    // in every environment; advisory only without a consumer config
    try {
      this.env.assertRequired('backend');
    } catch (e) {
      if (!guardIsAdvisory({ hasConsumerConfig })) { throw e; }
      console.warn(`[@omega.js/backend:index] ${e.message}`);
    }

    // The keys this brand's OWN config made mandatory: production refuses,
    // every other environment warns (a half-configured local loop is normal)
    try {
      this.env.assertRules(this.config, 'backend');
    } catch (e) {
      if (this.getEnvironment() === 'production') { throw e; }
      console.warn(`[@omega.js/backend:index] ${e.message}`);
    }

    // The process services, built once; email, ai and push on their first read (the getters below)
    new UserService(this);
    this.#storage = new Storage(this);
    this.logger = new Context(this, {}, options.ctx);
    this.#email = null;
    this.#ai = null;
    this.#push = null;

    this.project.apiUrl = this.getApiUrl();
    this.project.websiteUrl = this.getWebsiteUrl();

    env.ENVIRONMENT = env.ENVIRONMENT || this.getEnvironment();
    env.OMEGA_API_URL = this.project.apiUrl;
    env.OMEGA_WEBSITE_URL = this.project.websiteUrl;

    // The Firebase logger compat shim, in production only: it routes console to
    // Cloud Logging's structured logger, which local runs have no use for
    if (env.GCLOUD_PROJECT && this.isProduction() && options.useFirebaseLogger) {
      require('firebase-functions/logger/compat');
    }

    // The test environment: the banner once per process (silent under the
    // emulator, see isUnderEmulator), and the test-mode file watcher that lets
    // the test command flip env vars on the running emulator
    if (this.isTesting()) {
      if (!isUnderEmulator(env) && !testBannerLogged) {
        testBannerLogged = true;
        this.logger.log('⚠️⚠️⚠️ Running in TEST environment, some features may be disabled ⚠️⚠️⚠️');
      }

      watchTestMode(path.dirname(this.cwd), this.logger, { quiet: isUnderEmulator(env), env });
    }

    if (this.isDevelopment()) {
      // The Node version check runs in development alone, so its library loads here
      const version = require('wonderful-version');
      const nodeUsing = version.major(process.versions.node);
      const nodeRequired = version.major(this.package?.engines?.node || '0.0.0');

      // firebase-tools overwrites console.log under the emulator, so it goes to stderr
      // https://stackoverflow.com/questions/56026747/firebase-console-log-on-localhost
      if (env.GCLOUD_PROJECT) {
        const logFix = (...args) => console.error(...args);
        console.log = logFix;
        console.info = logFix;
      }

      // Refuse an unsupported Node.js version (checkNodeVersion: false only logs it)
      if (version.is(nodeUsing, '<', nodeRequired)) {
        const msg = `Node.js version mismatch: using ${nodeUsing} but asked for ${nodeRequired}`;
        if (options.checkNodeVersion) {
          this.logger.error(new Error(msg));
          return process.exit(1);
        }
        this.logger.log(msg);
      }
    }

    const brandId = this.config.brand?.id;

    if (!brandId) {
      this.logger.warn('⚠️ Missing config.brand.id');
    }

    // Sentry: @omega.js/monitoring owns the policy; `sentry` is the ONE
    // capture handle (null when off), and its SDK loads only when it is on
    if (options.sentry) {
      this.sentry = require('@omega.js/monitoring/node').initialize({
        config:       this.config.monitoring,
        release:      { id: brandId || this.project.projectId, version: this.package.version },
        isProduction: this.isProduction(),
        allowInDev:   options.reportErrorsInDev,
        // The credentials, and the visitor's address, which the SDK leaves out by itself
        // under every other name
        privateHeaders: [...CREDENTIAL_HEADERS, VISITOR_HEADER],
        env,
        // Read at capture time: one process serves many invocations
        tags: () => ({
          'function.name': this.logger.meta.name,
          'function.type': this.logger.meta.type,
          'environment':   this.getEnvironment(),
        }),
      });
    }

    if (!options.runnerHost) {
      this.#initializeFirebase(options);

      if (options.projectType === 'firebase') {
        this.#wireFunctions(options);
      }

      if (options.projectType === 'custom') {
        this.#startServer(options);
      }
    }

    // The boot event, as the server itself
    this.logger.analytics.forUser(Analytics.SERVER_UUID).event('admin/initialized', {});

    return this;
  }

  // Firebase Admin: a managed runtime (ADC, Cloud Functions/Run, the emulator) uses its
  // own identity; a staged service-account.json is ONLY for local scripts
  #initializeFirebase(options) {
    const admin = this.firebase.admin;
    const env = instanceEnv(this);
    const onCloudRuntime = !!env.K_SERVICE || !!env.FUNCTION_TARGET;

    if (onCloudRuntime || isUnderEmulator(env)) {
      this.firebase.app = admin.initializeApp();
      return;
    }

    // A test run's process outside the emulator holds no live credential: its
    // instance boots as a runner host, firebase-admin on the emulator (emulator())
    if (this.isTesting()) {
      throw new Error(`[@omega.js/backend:index] A test run never opens the live project: boot the instance with runnerHost (emulator() does), not on ${env.GOOGLE_APPLICATION_CREDENTIALS || this.project.serviceAccountPath}`);
    }

    if (env.GOOGLE_APPLICATION_CREDENTIALS) {
      this.firebase.app = admin.initializeApp();
      return;
    }

    // The brand's service account: a path known only at the call
    const serviceAccount = require(this.project.serviceAccountPath);
    const loadedProjectId = serviceAccount.project_id;
    const expectedProjectId = this.project.projectId;

    // A cert for the wrong project fails every Firestore call far from the cause,
    // so boot refuses: project id to project id, EXACTLY (a brand id is not one)
    if (expectedProjectId && loadedProjectId !== expectedProjectId) {
      throw new Error(`Service account project mismatch: ${loadedProjectId} is not ${expectedProjectId} — fix ${this.project.serviceAccountPath}`);
    }

    this.firebase.app = admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      databaseURL: this.project.databaseURL || `https://${this.project.projectId}.firebaseio.com`,
    }, options.uniqueAppName);
  }

  // The Cloud Functions map: omega_api (every route and the MCP endpoint), the
  // auth and Firestore triggers, and the two cron schedules
  #wireFunctions(options) {
    const functions = this.functions;
    const sdk = this.firebase.functions;
    const { setGlobalOptions, https, identity, scheduler } = sdk;
    const event = (file, payload) => events.run(this, `${EVENTS_DIR}/${file}`, payload);

    // What every function shares, a brand's own included: a second call replaces these
    // whole. No `invoker` here: a brand's task function takes it too, and would be open to
    // everybody. A web function needs none, since the Firebase CLI opens each one it makes.
    const shared = {
      region: options.resourceZone,
      memory: '512MiB',
      ...this.#runtimeAccount(),
    };

    setGlobalOptions(shared);

    // A document trigger is declared as it is first read: the deploy and the emulator read
    // them all, and a running function its own alone, so no other one loads Firestore for it.
    // It names what it shares itself, since a brand may have set its own options by then.
    const onWritten = (name, document, file, own) => defineLazy(functions, name, () => sdk.firestore.onDocumentWritten(
      { ...shared, document, ...own },
      ({ change, context }) => event(file, { change, context }),
    ));

    // Open to everyone, set again on every deploy: omega checks each caller itself. The router
    // loads with the first request, as no other function has one
    functions.omega_api = https.onRequest(
      { timeoutSeconds: 60 * 5, invoker: 'public' },
      (req, res) => require('./router.js').dispatch(this, req, res),
    );

    // The blocking identity triggers (the `identity` option opts out). Google stops
    // waiting after 7 seconds. Their event has the user in `data`, the context beside it.
    if (options.identity) {
      functions.omega_authBeforeCreate = identity.beforeUserCreated(
        { timeoutSeconds: 7 },
        ({ data, ...context }) => event('auth/before-create.js', { user: data, context }),
      );

      functions.omega_authBeforeSignIn = identity.beforeUserSignedIn(
        { timeoutSeconds: 7 },
        ({ data, ...context }) => event('auth/before-signin.js', { user: data, context }),
      );
    }

    functions.omega_authOnCreate = identity.onUserCreated(
      ({ user, context }) => event('auth/on-create.js', { user, context }),
    );

    // It waits for the mailing lists, whose providers get a minute for each of their two calls
    functions.omega_authOnDelete = identity.onUserDeleted(
      { timeoutSeconds: 60 * 5 },
      ({ user, context }) => event('auth/on-delete.js', { user, context }),
    );

    // It waits for the ad platforms, which get two tries of a minute
    onWritten('omega_notificationsOnWrite', 'notifications/{token}', 'firestore/notifications/on-write.js', { timeoutSeconds: 60 * 3 });
    // It waits for the order email, the ad platforms and the lists, which get a minute a try
    onWritten('omega_paymentsWebhookOnWrite', 'payments-webhooks/{eventId}', 'firestore/payments-webhooks/on-write.js', { timeoutSeconds: 60 * 5 });
    onWritten('omega_paymentsDisputeOnWrite', 'payments-disputes/{alertId}', 'firestore/payments-disputes/on-write.js');

    // The slow work of a finished sign-up: the name guess alone may take a minute
    onWritten('omega_usersSignupOnWrite', `${SIGNUP_JOBS}/{uid}`, 'firestore/users-signups/on-write.js', { timeoutSeconds: 60 * 5 });
    // The deletion of all that a gone account left, collection after collection
    onWritten('omega_usersDeletionOnWrite', `${DELETIONS}/{uid}`, 'firestore/users-deletions/on-write.js', { timeoutSeconds: 60 * 9 });
    // A background job of a brand's, with the most Google gives a function that reacts to a document
    onWritten('omega_backgroundJobOnWrite', `${JOBS}/{id}`, 'firestore/background-jobs/on-write.js', { timeoutSeconds: 60 * 9 });

    functions.omega_cronDaily = scheduler.onSchedule(
      { schedule: '0 0 * * *', timeZone: 'Etc/UTC', timeoutSeconds: 60 * 5 },
      ({ context }) => events.run(this, `${CRON_DIR}/daily.js`, { context }),
    );

    // Frequent cron runs the inline newsletter generator (AI structure + section images
    // + article + uploads); past 10 minutes a run would meet the next one. One that times out
    // or OOMs before a campaign's send started is retried by the lease reclaim; after it,
    // the campaign is never sent again by itself.
    functions.omega_cronFrequent = scheduler.onSchedule(
      { schedule: '*/10 * * * *', timeoutSeconds: 60 * 9 },
      ({ context }) => events.run(this, `${CRON_DIR}/frequent.js`, { context }),
    );
  }

  // The account every function runs as: the one its staged key names. An emulator
  // may have no key; `omega deploy` refuses to upload functions without one.
  #runtimeAccount() {
    const key = jetpack.read(this.project.serviceAccountPath, 'json');

    return key?.client_email ? { serviceAccount: key.client_email } : {};
  }

  // Custom-server mode: the same routes on an express app listening on PORT,
  // loaded only when the process runs in that mode
  #startServer(options) {
    require('./server.js').start(this, options);
  }

  // Transactional and marketing email, logging through the instance: built on its first
  // read, since it brings every mail library with it
  get email() {
    this.#email = this.#email || new (require('./libraries/email/index.js'))(this.logger);

    return this.#email;
  }

  // The AI surface, built on its first read the same way
  get ai() {
    this.#ai = this.#ai || new (require('./libraries/ai/index.js'))(this.logger);

    return this.#ai;
  }

  // Notifications to the brand's phone apps at Apple, built on its first read the same way
  get push() {
    this.#push = this.#push || require('./libraries/push.js').createPush(this);

    return this.#push;
  }

  // A named local JSON store (services/storage.js), memoized per name
  storage(options) {
    return this.#storage.get(options);
  }

  /**
   * Make an account from code (libraries/create-account.js), for a brand's own backend.
   * @param {object} account - { kind, email, password, uid, displayName, emailVerified }, where
   *   `kind` is 'person' or 'service' and has no default.
   * @returns {Promise<{ uid: string, doc: object }>} the account, and its record.
   */
  createAccount(account) {
    return createAccount({ ctx: this.logger, admin: this.firebase.admin }, account);
  }

  // The framework's own module context: a brand cannot resolve its dependencies
  require(name) {
    return require(name);
  }

  // The environment: @omega.js/config's ONE implementation, reading the
  // OMEGA_ENVIRONMENT initialize() resolved. Exactly one is*() is true:
  // isDevelopment() is NOT true in testing, and isProduction() is a real
  // positive check, never `!isDevelopment()`.
  getEnvironment() {
    return environment.getEnvironment({ env: instanceEnv(this) });
  }

  isDevelopment() {
    return environment.isDevelopment({ env: instanceEnv(this) });
  }

  isProduction() {
    return environment.isProduction({ env: instanceEnv(this) });
  }

  isTesting() {
    return environment.isTesting({ env: instanceEnv(this) });
  }

  // The URL getters answer for the running environment; `environment` names another
  getApiUrl(environment) {
    if (isLocal(this, environment)) {
      const httpsPort = envPort('https', { env: instanceEnv(this) });
      return httpsPort
        ? `https://localhost:${httpsPort}`
        : `http://localhost:${devPort('hosting', { env: instanceEnv(this) })}`;
    }
    return apiAddress(this.config.brand?.url || '', this.project.projectId, this.project.resourceZone);
  }

  getWebsiteUrl(environment) {
    // The scheme follows the local https stack: ONE mkcert install fronts backend
    // AND web dev, so the instance's proxy presence (OMEGA_HTTPS_PORT) is the
    // honest signal for the website's scheme too
    const websiteScheme = envPort('https', { env: instanceEnv(this) }) ? 'https' : 'http';
    return isLocal(this, environment)
      ? `${websiteScheme}://localhost:${devPort('website', { env: instanceEnv(this) })}`
      : this.config.brand?.url || '';
  }

  // The parent's website URL: the RESOLVED company IS the topology, so a
  // brand with a company resolves the parent's url, and one without (or
  // `company: { id: 'self' }`) its own. No `api.` subdomain.
  getParentUrl() {
    return this.config.company?.url || this.config.brand?.url || '';
  }

  // The parent's API URL (its `apiAddress`), ALWAYS the live one, in every
  // environment. A brand that is its own parent runs in its own known region; a
  // sub-brand's company carries the parent's project id but never its region,
  // so the default region stands, as on the client and the manager.
  getParentApiUrl() {
    const region = this.isParent() ? this.project.resourceZone : undefined;
    return apiAddress(this.getParentUrl(), this.config.company?.cloud?.config?.projectId, region);
  }

  // Whether this backend IS the webhook root: the brand names no company, or
  // names itself as one. Gates parent-only routes.
  isParent() {
    const id = this.config.company?.id;
    return !id || id === 'self';
  }
}

// A print shows who this backend is, never its config, env or Firebase app;
// the instance a package import answers prints before initialize() too
printAs(Omega, (omega) => ({
  version: omega.version,
  brand: omega.config?.brand?.id,
  project: omega.project?.projectId,
  cwd: omega.cwd,
}));

// The ONE instance, initialized by the consumer's src/index.js
const omega = new Omega();

module.exports = omega;
module.exports.Omega = Omega;
