/**
 * The request pipeline: what every HTTP request passes through between the
 * router and the route handler, as ONE ordered list of named steps.
 *
 * Both request paths converge here: the deployed `omega_api` function and the
 * custom server's express routes (index.js), and a consumer's own Cloud
 * Function through `omega.routes.run()`. Each step reads and writes one shared state
 * (`{ omega, ctx, req, res, routePath, options, route, handler, settings }`) and
 * returns true when it ENDED the request (a response went out); `run()` stops there,
 * and answers a throw of any step. The handler receives `{ ctx, omega, user, data, usage, analytics }`.
 * `refuseWrongAddress()` stands before them all.
 */
const path = require('path');
const fs = require('fs');
const JSON5 = require('json5');
const jetpack = require('fs-jetpack');
const { EDGE_KEY, WRONG_ADDRESS, canHaveEdgeKey } = require('@omega.js/config/edge-key');
const { deepMerge, isPlainObject } = require('@omega.js/config/merge');
const Context = require('./context.js');
const { edgeKeyOf } = require('./context/client-info.js');
const Settings = require('./services/settings.js');
const { loadRoute } = require('./libraries/load-handler.js');
const { projectUserForLog, redactHeadersForLog, redactDataForLog, describeBodyForLog } = require('./helpers/log-redaction.js');

// The one CORS policy every request passes (the MCP lane and the custom server included)
const cors = require('cors')({ origin: true });

// The `test/` route folder is DEVELOPMENT-ONLY: it exists to exercise the
// framework, and nothing in it belongs at a production URL. There are no
// exceptions: a production host is probed through a real route, `routes/health`.
const DEV_ONLY_ROUTE_FOLDER = 'test';

// The HTTP method files a route directory may carry (index.js serves every method)
const METHOD_FILES = ['get', 'post', 'put', 'delete', 'patch', 'options', 'head'];

/**
 * The route path's segments, normalized the SAME way the loader's
 * path.resolve() below will read it. The router takes this straight off the
 * request URL, so every decision must key off the normalized form or a caller
 * walks past it with `./`, `//` or `x/../` and still lands on the handler.
 * @param {string} routeName - Route path (e.g. 'test/usage', './test/usage')
 * @returns {string[]} Segments ('x/../test/usage' → ['test', 'usage'])
 */
function normalizeRouteSegments(routeName) {
  return path.posix
    .normalize(String(routeName || '').replace(/\.js$/, '').toLowerCase())
    .split('/')
    .filter((segment) => segment && segment !== '.');
}

/**
 * Whether a route path names something OUTSIDE the routes directory. A leading
 * `..` is refused even when it climbs back in (`../routes/test/usage` resolves
 * right back to `routes/test/usage`, walking past every folder-level gate), and
 * an absolute path is refused because path.resolve() would hand it the whole
 * filesystem (`/omega/../schemas/test/usage` otherwise require()s a schema
 * module as a handler).
 * @param {string} routeName - Route path
 * @returns {boolean}
 */
function isRouteOutsideRoutesDir(routeName) {
  const raw = String(routeName || '').replace(/\.js$/, '');

  if (path.posix.isAbsolute(raw)) {
    return true;
  }

  return normalizeRouteSegments(raw)[0] === '..';
}

/**
 * Whether a route must be refused because it belongs to a development-only
 * folder and this is production. ONE guard for the whole folder instead of a
 * copy per handler, so a NEW `routes/test/*` file is gated the day it lands.
 * @param {string} routeName - Route path (e.g. 'test/usage', 'user/sign-up')
 * @param {string} environment - omega.getEnvironment() ('development' | 'testing' | 'production')
 * @returns {boolean}
 */
function isDevOnlyRouteBlocked(routeName, environment) {
  const segments = normalizeRouteSegments(routeName);

  if (segments[0] !== DEV_ONLY_ROUTE_FOLDER) {
    return false;
  }

  return environment === 'production';
}

/**
 * End a request that came around the brand's Cloudflare zone, whatever address it used: the
 * zone sends the brand's key with every request to `api.<domain>`, and nobody else can. Asked
 * on deployed Cloud Functions alone; a backend that holds no key refuses nobody.
 * @param {object} exchange - { omega, req, res, options }: the pipeline options of the function,
 *   whose `anyAddress: true` answers at every address of it.
 * @returns {boolean} true when it ended the request.
 */
function refuseWrongAddress({ omega, req, res, options = {} }) {
  const isRefused = options.anyAddress !== true
    && omega.isProduction()
    && omega.options.projectType === 'firebase'
    && edgeKeyOf(req.headers, omega.env.get(EDGE_KEY)) === 'missing'
    && canHaveEdgeKey(omega.config);

  if (isRefused) {
    new Context(omega, { req, res }).respond(`${WRONG_ADDRESS}: call ${omega.getApiUrl()}`, { code: 403 });
  }

  return isRefused;
}

// A route path may only ever name a handler INSIDE the routes directory. It
// arrives off the request URL, and the loader feeds it straight to
// path.resolve(), so anything that climbs out is refused FIRST, before any
// folder-level gate keys off a path that resolve() would rewrite.
function guardRoutePath({ ctx, routePath }) {
  if (isRouteOutsideRoutesDir(routePath)) {
    ctx.log(`Middleware.run(): Refused ${routePath} — a route path may not escape the routes directory`);
    ctx.respond('Not found', {code: 404});

    return true;
  }
}

// Development-only route folders are 404'd in production. This is the one place
// every request path converges, so gating here gates every test route at once,
// including any added later.
function guardDevOnly({ ctx, routePath }) {
  if (isDevOnlyRouteBlocked(routePath, ctx.getEnvironment())) {
    ctx.log(`Middleware.run(): Refused ${routePath} — the ${DEV_ONLY_ROUTE_FOLDER}/ route folder is development-only`);
    ctx.respond('Not found', {code: 404});

    return true;
  }
}

// The pipeline's options, defaulted, on a copy: a brand may hand one object to several
// routes. routesDir/schemasDir default to the consumer's own.
function resolveOptions(state) {
  const { omega, routePath } = state;
  const options = { ...state.options };

  options.authenticate = typeof options.authenticate === 'boolean' ? options.authenticate : true;
  options.setupAnalytics = typeof options.setupAnalytics === 'boolean' ? options.setupAnalytics : true;
  options.setupUsage = typeof options.setupUsage === 'boolean' ? options.setupUsage : true;
  options.validate = typeof options.validate === 'undefined' ? true : options.validate;
  options.sanitize = typeof options.sanitize === 'undefined' ? false : options.sanitize;
  options.includeUnknown = typeof options.includeUnknown === 'undefined' ? false : options.includeUnknown;
  options.schema = typeof options.schema === 'undefined' ? routePath : options.schema;
  options.parseMultipart = typeof options.parseMultipart === 'undefined' ? true : options.parseMultipart;
  options.routesDir = typeof options.routesDir === 'undefined' ? `${omega.cwd}/routes` : options.routesDir;
  options.schemasDir = typeof options.schemasDir === 'undefined' ? `${omega.cwd}/schemas` : options.schemasDir;

  state.options = options;
}

// Parse multipart/form-data: the body is the `json` field whole, or the fields
async function parseMultipart({ ctx, req, options }) {
  if (!options.parseMultipart || !req.headers['content-type']?.includes('multipart/form-data')) {
    return;
  }

  try {
    const parsed = await ctx.parseMultipart();

    if (parsed.fields.json) {
      ctx.request.body = JSON5.parse(parsed.fields.json || '{}');
    } else {
      ctx.request.body = parsed.fields;
    }

    // Re-assign data how the Context normally does it
    ctx.request.data = deepMerge(ctx.request.body, ctx.request.query);

    ctx.log(`Middleware.run(): Parsed multipart form data successfully`);
  } catch (e) {
    ctx.respond(new Error(`Failed to parse multipart form data: ${e.message}`), {code: 400});

    return true;
  }
}

// The route's file: the method's own (get.js, post.js) first, then index.js. It is loaded once,
// and what a load threw is kept, for the request has its line before loadHandler() answers
function findRoute(state) {
  if (state.route) {
    return state.route;
  }

  const { ctx, routePath, options } = state;
  const dir = path.resolve(options.routesDir, routePath.replace('.js', ''));
  // Existence is checked BEFORE require so a route module's own broken require
  // can't be mistaken for a missing file
  const file = [`${ctx.request.method.toLowerCase()}.js`, 'index.js'].find((name) => fs.existsSync(path.join(dir, name)));

  try {
    const loaded = file ? loadRoute(path.join(dir, file)) : {};

    state.route = { dir, file, ...loaded };
  } catch (error) {
    state.route = { dir, file, error };
  }

  return state.route;
}

// The request trace and its headers, credentials and the person hidden (helpers/log-redaction.js).
// Only a route that loaded can say its body may be shown, and a wakeup loads none
function logRequest(state) {
  const { ctx } = state;
  const { data, body, query, headers, geolocation, addressFrom } = ctx.request;
  const address = addressFrom ? `${geolocation.ip} by ${addressFrom}` : 'unknown';
  const method = ctx.request.method.toLowerCase();
  const strippedUrl = stripUrl(ctx.request.url);
  const isShown = !data.wakeup && findRoute(state).privateBody === false;
  const sent = isShown ? redactDataForLog(data) : { ...redactDataForLog(query), body: describeBodyForLog(body) };

  ctx.log(`Middleware.process(): Request (${address} @ ${geolocation.country || '?'}, ${geolocation.region || '?'}, ${geolocation.city || '?'}) [${method} > ${strippedUrl}]`, JSON.stringify(sent));
  ctx.log(`Middleware.process(): Headers`, JSON.stringify(redactHeadersForLog(headers)));
}

// Wakeup trigger: quit immediately, before the route module is even required,
// so a warm-up ping costs nothing but the cold start it exists to absorb
function wakeup({ ctx }) {
  if (ctx.request.data.wakeup) {
    ctx.log(`Middleware.process(): Wakeup activated at ${new Date().toISOString()}`);
    ctx.respond({wakeup: true});

    return true;
  }
}

// Take the handler of the route's file. A route DIR with no file for this method
// answers an honest 405 instead of a 500. One that holds no method's file at all, such
// as `admin/cron` above `admin/cron/run`, is no route.
function loadHandler(state) {
  const { ctx, routePath } = state;
  const method = ctx.request.method.toLowerCase();
  const { dir, file, handler, error } = findRoute(state);

  if (error) {
    ctx.respond(new Error(`Unable to load route @ (${routePath}): ${error.message}`), {code: 500});

    return true;
  }

  if (!file && METHOD_FILES.some((name) => fs.existsSync(path.join(dir, `${name}.js`)))) {
    ctx.respond(new Error(`Method not allowed: ${method.toUpperCase()} is not supported by ${routePath}`), {code: 405});

    return true;
  }

  if (!file) {
    ctx.respond(new Error(`Unable to load route @ (${routePath}): route does not exist`), {code: 404});

    return true;
  }

  state.handler = handler;
  ctx.log(file === `${method}.js`
    ? `Middleware.process(): Loaded route: ${file}`
    : `Middleware.process(): Method-specific file (${method}.js) not found, using index.js`);
}

// Resolve the caller into ctx.user
async function authenticate({ ctx, options }) {
  if (options.authenticate) {
    await ctx.authenticate();
  }
}

// The usage counter: LAZY.
// Building it costs nothing, and it resolves the account on its first
// consume()/read(), so a route that never counts never pays for one.
function attachUsage({ ctx, options }) {
  // Reading the getter builds the counter now, bound to this request
  if (options.setupUsage) {
    void ctx.usage;
  }
}

// The caller, as an allow-listed projection (never the document: it carries api.privateKey)
function logUser({ ctx }) {
  const user = ctx.user;

  ctx.log(`Middleware.process(): User (${user.auth.uid}, ${user.subscription.product.id}=${user.subscription.status} (resolved: ${user.plan})):`, JSON.stringify(projectUserForLog(user)));
  ctx.debug(`Middleware.process(): The address of ${user.auth.uid}:`, user.auth.email);
}

// Analytics as the caller: the uid, else the IP, else 'unknown'
function attachAnalytics({ ctx, options }) {
  // Reading the getter builds it now, with the caller just authenticated
  if (options.setupAnalytics) {
    void ctx.analytics;
  }
}

// Validate the input against the route's schema into ctx.data (the instance is
// held: the trim and sanitize passes read the declaration it validated with)
function resolveData(state) {
  const { ctx, routePath, options } = state;
  const data = ctx.request.data;

  if (!options.validate) {
    ctx.data = data;

    return;
  }

  try {
    state.settings = new Settings(ctx);
    ctx.data = state.settings.resolve({ schema: options.schema, dir: path.resolve(options.schemasDir), routePath });
  } catch (e) {
    ctx.respond(new Error(`Unable to resolve schema ${options.schema}: ${e.message}`), {code: e.code || 500});

    return true;
  }

  // Merge the validated input over the raw one, so undeclared keys reach the route too
  if (options.includeUnknown) {
    ctx.data = deepMerge(data, ctx.data);
  }

  // Log multipart files if they exist
  const files = ctx.request.multipart.files || {};
  if (files) {
    ctx.log(`Middleware.process(): Multipart files`, JSON.stringify(redactDataForLog(files)));
  }
}

// Trim whitespace on every string of the input (always on); respects `trim: false` on a
// schema field, for one that holds somebody's text or file and is stored as it was sent
function trim({ omega, ctx, settings }) {
  ctx.data = runPass(ctx.data, settings ? settings.declaration : null, 'trim', (value) => omega.utilities.trim(value));
}

// Optional HTML strip (off by default, opt in with `{ sanitize: true }`); respects
// `sanitize: false` on individual schema fields. Sanitize at the HTML-insertion
// site instead unless you need a belt-and-suspenders pass here.
function sanitize({ omega, ctx, options, settings, route }) {
  if (options.sanitize) {
    ctx.data = runPass(ctx.data, settings ? settings.declaration : null, 'sanitize', (value) => omega.utilities.sanitize(value));
  }

  ctx.log(`Middleware.process(): Resolved settings with schema=${options.schema}`, JSON.stringify(route.privateBody ? describeBodyForLog(ctx.data) : redactDataForLog(ctx.data)));
}

// Run the route, which answers through ctx.respond() itself
async function runHandler({ omega, ctx, handler }) {
  await handler({
    ctx: ctx,
    omega: omega,
    user: ctx.user,
    data: ctx.data,
    usage: ctx.usage,
    analytics: ctx.analytics,
  });
}

// Answer what a step or the route threw, with its own code. A request that could not
// even be read has no context, so its answer goes out through one that holds no request.
function answerError({ omega, ctx, res }, error) {
  const answering = ctx || new Context(omega, { res });

  answering.respond(error, { code: error instanceof Error ? error.code : 500 });
}

// Remove the request's own folder (its uploads, a route's downloads) once it has answered:
// it sits in the memory of an instance that serves many more. A route may still be
// streaming a file out of it, so an answer under way is waited for.
function removeFiles({ ctx, res }) {
  // A request that could not be read has no folder
  if (!ctx) {
    return;
  }

  const remove = () => {
    // Nothing above hears a throw from here, and one that nobody hears ends the instance
    try {
      jetpack.remove(ctx.tmpdir);
    } catch (e) {
      ctx.report(e);
    }
  };

  if (res.writableEnded === false && !res.destroyed) {
    res.once('close', remove);
  } else {
    remove();
  }
}

// The request pipeline, in order
const STEPS = [
  guardRoutePath,
  guardDevOnly,
  resolveOptions,
  parseMultipart,
  logRequest,
  wakeup,
  loadHandler,
  authenticate,
  attachUsage,
  logUser,
  attachAnalytics,
  resolveData,
  trim,
  sanitize,
  runHandler,
];

/**
 * Run one request through the pipeline.
 * @param {object} omega - the Omega instance.
 * @param {string} routePath - the route path (e.g. 'user/sign-up').
 * @param {object} req - the request.
 * @param {object} res - the response.
 * @param {object} [options] - the pipeline options (see resolveOptions and refuseWrongAddress).
 * @returns {*} what cors() returns.
 */
function run(omega, routePath, req, res, options) {
  return cors(req, res, async () => {
    const state = {
      omega: omega,
      ctx: null,
      req: req,
      res: res,
      routePath: routePath,
      options: options || {},
      route: null,
      handler: null,
      settings: null,
    };

    // cors() drops what this callback returns, so a throw let out of here is never answered,
    // and Google's framework ends the instance on it, with every other request it is serving
    try {
      // Before the context, which takes the key off the request
      if (refuseWrongAddress(state)) {
        return;
      }

      state.ctx = new Context(omega, { req, res });

      for (const step of STEPS) {
        if (await step(state)) {
          return;
        }
      }
    } catch (e) {
      answerError(state, e);
    } finally {
      removeFiles(state);
    }
  });
}

// Run `change` on every value of the input but a field that opts out with `<key>: false`.
// `fields` is the declaration level that describes obj (a nested object's `fields`)
function runPass(obj, fields, key, change) {
  // No object of fields (an array's items have no schema, a Date is one value): change it directly
  if (!isPlainObject(obj)) {
    return change(obj);
  }

  // Built from entries, so a name of `__proto__` stays an ordinary one
  return Object.fromEntries(Object.entries(obj).map(([name, value]) => {
    const field = fields && Object.hasOwn(fields, name) ? fields[name] : null;

    return [name, field?.[key] === false ? value : runPass(value, field ? field.fields : null, key, change)];
  }));
}

function stripUrl(url) {
  const newUrl = new URL(url);

  return `${newUrl.host}${newUrl.pathname}`.replace(/\/$/, '');
}

module.exports = {
  run,
  cors,
  refuseWrongAddress,
  STEPS,
  trim,
  isDevOnlyRouteBlocked,
  isRouteOutsideRoutesDir,
  DEV_ONLY_ROUTE_FOLDER,
  METHOD_FILES,
};
