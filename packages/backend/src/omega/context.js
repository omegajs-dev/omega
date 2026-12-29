/**
 * Context: the `ctx` every route, event and cron handler receives, one instance per
 * request or per trigger invocation (docs/backend/index.md § Context).
 *
 * `ctx.request` is null outside HTTP. The request services are built on first read,
 * and `ctx.user` is a signed-out `User` until `authenticate()` lands one. The
 * logging, response, auth and parsing methods are mixed in from context/.
 */
const os = require('os');
const path = require('path');
const uuid = require('uuid');
const { EDGE_KEY, canHaveEdgeKey } = require('@omega.js/config/edge-key');
const { deepMerge } = require('@omega.js/config/merge');
const { stamp } = require('@omega.js/client/modules/stamp.js');

const { User } = require('./helpers/account.js');
const Usage = require('./services/usage.js');
const Analytics = require('./services/analytics.js');
const Metadata = require('./services/metadata.js');
const { get: envValue, instanceEnv } = require('./libraries/env.js');
const { proxyOf } = require('./helpers/address.js');
const printAs = require('./helpers/print-as.js');
const logging = require('./context/logging.js');
const respond = require('./context/respond.js');
const authenticate = require('./context/authenticate.js');
const parse = require('./context/parse.js');
const { getClient, takeOffEdgeHeaders } = require('./context/client-info.js');

// The lines about the edge key that each instance has printed, since each is printed once
const saidOfEdgeKey = new WeakMap();

/**
 * The context of one handler invocation.
 */
class Context {
  /**
   * @param {object} omega - the Omega instance (the environment, config and process services).
   * @param {object} [exchange] - { req, res }: the HTTP exchange, absent for events and cron.
   * @param {object} [options] - { accept, showOptionsLog, optionsLogString, fileSavePath, functionName, functionType, environment, uid, user, callerId }
   */
  constructor(omega, { req = null, res = null } = {}, options = {}) {
    options.accept = options.accept || 'json';
    options.showOptionsLog = typeof options.showOptionsLog !== 'undefined' ? options.showOptionsLog : false;
    options.optionsLogString = typeof options.optionsLogString !== 'undefined' ? options.optionsLogString : '\n\n\n\n\n';
    const env = instanceEnv(omega);
    options.fileSavePath = options.fileSavePath || env.npm_package_name || '';

    // The invocation's start in milliseconds, for a duration: `meta.startTime` names its whole second
    this.startedAt = Date.now();

    this.omega = omega;
    this.req = req;
    this.res = res;

    // The caller and its counter, built on first read (see the getters below) and shared
    // with every context forUser() answers. A background job is given its owner as the caller
    this._services = options.user ? { user: options.user } : {};

    // The services that log through this one context, so each forUser() has its own
    this._bound = {};

    // The account the lines name in place of the caller: an event's own, or the one forUser() gave
    this._uid = options.uid || null;

    // What tells a caller apart who has neither an account nor an address here: a job's own id
    this._callerId = options.callerId || null;

    // Outside a function invocation (CLI lane, internal helpers) the module is the manager core
    this.meta = {
      startTime: stamp(),
      name: options.functionName || env.FUNCTION_TARGET || 'manager',
      environment: options.environment || this.getEnvironment(),
      type: options.functionType || env.FUNCTION_SIGNATURE_TYPE || 'unknown',
    };

    // The invocation id: the runtime's, else a fresh one. Node hands every header over in small letters
    try {
      const headers = (req && req.headers) || {};

      this.id = plainId(headers['function-execution-id'])
        || plainId(headers['x-cloud-trace-context'])
        || omega.utilities.randomId();
    } catch {
      this.id = this.startedAt;
    }

    this.tag = `${this.meta.name}/${this.id}`;
    this.logPrefix = '';

    // The parsed request, on HTTP only
    this.request = req ? buildRequest(this, req, options) : null;

    // The route's validated input, set by the request pipeline
    this.data = undefined;

    // Visual request separator in dev logs
    if (
      this.request
      && this.isDevelopment()
      && ((this.request.method !== 'OPTIONS') || (this.request.method === 'OPTIONS' && options.showOptionsLog))
    ) {
      console.log(options.optionsLogString);
    }

    if (this.request) {
      noteEdgeKey(this);
    }

    this.tmpdir = path.resolve(os.tmpdir(), options.fileSavePath, uuid.v4());
  }

  /** The caller: a signed-out `User` until authenticate() resolves one. */
  get user() {
    this._services.user = this._services.user || new User();

    return this._services.user;
  }

  /** The account this context's lines name: the one it was given, else the signed-in caller, else null. */
  get uid() {
    return this._uid || this._services.user?.auth?.uid || null;
  }

  /**
   * Who calls, for a service outside that tells callers apart: the signed-in caller's uid, else
   * the request's address, else the id this context was given, else `unknown`.
   */
  get callerId() {
    return this.user.auth.uid || this.request?.geolocation.ip || this._callerId || 'unknown';
  }

  /**
   * This context for another account: the same request, caller, usage counter and answer,
   * its lines and its mails naming that account. The one it is called on stays as it is, so
   * a job on many people at once never mixes them up.
   * @param {string} [uid] - the account; with none, or the one named already, it answers itself.
   * @returns {Context} the context whose lines name that account.
   */
  forUser(uid) {
    if (!uid || uid === this.uid) {
      return this;
    }

    // Built now, so the one counter logs as the caller whoever asks for it first
    void this.usage;

    return Object.assign(Object.create(this), { _uid: uid, _bound: {} });
  }

  /** The counted-feature gate for this caller (services/usage.js). */
  get usage() {
    this._services.usage = this._services.usage || new Usage(this);

    return this._services.usage;
  }

  /** GA4 events as this caller (services/analytics.js). */
  get analytics() {
    this._bound.analytics = this._bound.analytics || new Analytics(this);

    return this._bound.analytics;
  }

  /** Transactional and marketing email, logging through this context (libraries/email). */
  get email() {
    // Heavy, and most invocations send nothing
    this._bound.email = this._bound.email || new (require('./libraries/email/index.js'))(this);

    return this._bound.email;
  }

  /** The provider-agnostic AI surface, logging through this context (libraries/ai). */
  get ai() {
    // Heavy, and most invocations ask nothing
    this._bound.ai = this._bound.ai || new (require('./libraries/ai/index.js'))(this);

    return this._bound.ai;
  }

  /** Background jobs, which belong to the account this context names (services/jobs.js). */
  get jobs() {
    // A circle: a job runs with a context of its own
    this._bound.jobs = this._bound.jobs || new (require('./services/jobs.js'))(this);

    return this._bound.jobs;
  }

  /** Notifications to the brand's phone apps at Apple: the instance's own, so every request shares one signature. */
  get push() {
    return this.omega.push;
  }

  /**
   * Stamp a document's metadata block (services/metadata.js).
   * @param {object} [metadata] - { tag }: the tag to stamp, else a fresh uuid.
   * @param {object} [document] - the document the block is written onto.
   * @returns {object} the metadata block.
   */
  metadata(metadata, document) {
    this._bound.metadata = this._bound.metadata || new Metadata(this);

    return this._bound.metadata.set(metadata, document);
  }

  // Environment helpers, forwarded from the Omega instance, the ONE source.
  // Exactly one of the three is*() is true: isDevelopment() is NOT true in
  // testing, so isProduction() is never `!isDevelopment()`.
  getEnvironment() {
    return this.omega.getEnvironment();
  }

  isDevelopment() {
    return this.omega.isDevelopment();
  }

  isProduction() {
    return this.omega.isProduction();
  }

  isTesting() {
    return this.omega.isTesting();
  }
}

/**
 * The id a request header opens with (`<trace>/<span>;o=1`), and nothing after it: a visitor may
 * send one, and it stands in the front of every line, where `uid=<somebody>` would pass for ours.
 * @param {string} [value] - the header.
 * @returns {string|undefined} its letters, digits and dashes; nothing when it opens with none.
 */
function plainId(value) {
  return /^[a-z0-9-]+/i.exec(value || '')?.[0];
}

/**
 * Name the command for a brand whose requests come through Cloudflare without the key, once
 * for each instance. A brand that cannot have a key hears nothing: the command makes it none.
 * @param {Context} ctx - the context, its request read.
 */
function noteEdgeKey(ctx) {
  const { addressFrom, edgeKey, geolocation } = ctx.request;
  let line;

  if (addressFrom === 'claimed') {
    line = 'OMEGA_EDGE_KEY is not set: run npx omega manage, then npx omega deploy';
  } else if (edgeKey === 'missing' && proxyOf(geolocation.ip) === 'cloudflare') {
    line = 'A request came through Cloudflare without OMEGA_EDGE_KEY: run npx omega manage';
  }

  const said = saidOfEdgeKey.get(ctx.omega) || new Set();

  if (line && !said.has(line) && canHaveEdgeKey(ctx.omega.config)) {
    saidOfEdgeKey.set(ctx.omega, said.add(line));
    ctx.warn(line);
  }
}

/**
 * The parsed request of an HTTP exchange.
 * @param {Context} ctx - the context being built (its meta and omega are set).
 * @param {object} req - the request, which loses the headers the brand's Cloudflare zone set.
 * @param {object} options - the context options (`accept`).
 * @returns {object} ctx.request.
 */
function buildRequest(ctx, req, options) {
  const request = {};

  request.referrer = req.headers?.referrer || req.headers?.referer || '';
  request.method = req.method || undefined;

  // Set geolocation + client data from headers (client-info.js owns the header vocabulary)
  const client = getClient(req.headers, req, { edgeKey: envValue(EDGE_KEY, { env: instanceEnv(ctx.omega) }) });

  takeOffEdgeHeaders(req);

  // Who named the address, and whether the request brought the brand's key
  request.addressFrom = client.addressFrom;
  request.edgeKey = client.edgeKey;

  request.geolocation = {
    ip: client.ip,
    continent: client.continent,
    country: client.country,
    region: client.region,
    city: client.city,
    latitude: client.latitude,
    longitude: client.longitude,
  };

  request.client = {
    userAgent: client.userAgent,
    language: client.language,
    platform: client.platform,
    mobile: client.mobile,
    url: client.url,
  };

  // Set request type
  if (
    req.xhr || (req.headers?.accept || '').includes('json')
    || (req.headers?.['content-type'] || '').includes('json')
  ) {
    request.type = 'ajax';
  } else {
    request.type = 'form';
  }
  request.url = parse.tryUrl(ctx, req);
  request.path = req.path || '';

  // Set body and query
  if (options.accept === 'json') {
    request.body = parse.tryParse(req.body || '{}');
    request.query = parse.tryParse(req.query || '{}');
  }

  request.headers = req.headers || {};

  // The query over the body, in a copy of its own: the body stays as sent
  request.data = deepMerge(request.body, request.query);

  // Filled by parseMultipart()
  request.multipart = {
    fields: {},
    files: {},
  };

  return request;
}

// Mix in the concern modules
Object.assign(
  Context.prototype,
  logging.methods,
  respond.methods,
  authenticate.methods,
  parse.methods,
);

// A print shows which invocation this is, never the request's headers, the
// caller's document or a service. The path drops its query, which can carry a
// key, and the uid is read off a caller already resolved: a print builds nothing.
printAs(Context, (ctx) => ({
  id: ctx.id,
  tag: ctx.tag,
  meta: ctx.meta,
  method: ctx.req?.method,
  path: ctx.req ? `${ctx.req.path || ctx.req.url || ''}`.split('?')[0] : undefined,
  uid: ctx.uid,
}));

module.exports = Context;
