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
const { deepMerge } = require('@omega.js/config/merge');
const { stamp } = require('@omega.js/client/modules/stamp.js');

const { User } = require('./helpers/account.js');
const Usage = require('./services/usage.js');
const Analytics = require('./services/analytics.js');
const Metadata = require('./services/metadata.js');
const { instanceEnv } = require('./libraries/env.js');
const printAs = require('./helpers/print-as.js');
const logging = require('./context/logging.js');
const respond = require('./context/respond.js');
const authenticate = require('./context/authenticate.js');
const parse = require('./context/parse.js');
const { getClient } = require('./context/client-info.js');

/**
 * The context of one handler invocation.
 */
class Context {
  /**
   * @param {object} omega - the Omega instance (the environment, config and process services).
   * @param {object} [exchange] - { req, res }: the HTTP exchange, absent for events and cron.
   * @param {object} [options] - { accept, showOptionsLog, optionsLogString, fileSavePath, functionName, functionType, environment }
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

    // The request services, built on first read (see the getters below)
    this._services = {};

    // Outside a function invocation (CLI lane, internal helpers) the module is the manager core
    this.meta = {
      startTime: stamp(),
      name: options.functionName || env.FUNCTION_TARGET || 'manager',
      environment: options.environment || this.getEnvironment(),
      type: options.functionType || env.FUNCTION_SIGNATURE_TYPE || 'unknown',
    };

    // The invocation id: the runtime's, else a fresh one
    try {
      const headers = (req && req.headers) || {};

      this.id = headers['function-execution-id']
        || headers['X-Cloud-Trace-Context']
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

    this.tmpdir = path.resolve(os.tmpdir(), options.fileSavePath, uuid.v4());
  }

  /** The caller: a signed-out `User` until authenticate() resolves one. */
  get user() {
    this._services.user = this._services.user || new User();

    return this._services.user;
  }

  /** The counted-feature gate for this caller (services/usage.js). */
  get usage() {
    this._services.usage = this._services.usage || new Usage(this);

    return this._services.usage;
  }

  /** GA4 events as this caller (services/analytics.js). */
  get analytics() {
    this._services.analytics = this._services.analytics || new Analytics(this);

    return this._services.analytics;
  }

  /** Transactional and marketing email, logging through this context (libraries/email). */
  get email() {
    // Heavy, and most invocations send nothing
    this._services.email = this._services.email || new (require('./libraries/email/index.js'))(this);

    return this._services.email;
  }

  /** The provider-agnostic AI surface, logging through this context (libraries/ai). */
  get ai() {
    // Heavy, and most invocations ask nothing
    this._services.ai = this._services.ai || new (require('./libraries/ai/index.js'))(this);

    return this._services.ai;
  }

  /**
   * Stamp a document's metadata block (services/metadata.js).
   * @param {object} [metadata] - { tag }: the tag to stamp, else a fresh uuid.
   * @param {object} [document] - the document the block is written onto.
   * @returns {object} the metadata block.
   */
  metadata(metadata, document) {
    this._services.metadata = this._services.metadata || new Metadata(this);

    return this._services.metadata.set(metadata, document);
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
 * The parsed request of an HTTP exchange.
 * @param {Context} ctx - the context being built (its meta and omega are set).
 * @param {object} req - the request.
 * @param {object} options - the context options (`accept`).
 * @returns {object} ctx.request.
 */
function buildRequest(ctx, req, options) {
  const request = {};

  request.referrer = req.headers?.referrer || req.headers?.referer || '';
  request.method = req.method || undefined;

  // Set geolocation + client data from headers (client-info.js owns the header vocabulary)
  const client = getClient(req.headers, req);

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
  uid: ctx._services.user?.auth?.uid,
}));

module.exports = Context;
