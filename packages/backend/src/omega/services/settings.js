const path = require('path');
const { isPlainObject } = require('@omega.js/config/merge');
const { validate, pathParams } = require('../helpers/schema.js');
const { User } = require('../helpers/account.js');
const { loadHandler } = require('../libraries/load-handler.js');
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

// The module that issues a schema's require: a resolution failure it issues is a missing schema file
const LOADER = require.resolve('../libraries/load-handler.js');

/**
 * Settings: the request service that validates a request's input against its
 * route schema. A schema file exports a function of the request's raw parts,
 * `({ user, body, query, path, method, headers, geolocation })`, and returns a
 * plain field declaration; helpers/schema.js validates with it. The pipeline
 * runs this once per request and hands the result to the route as `data`;
 * `declaration` is kept for the trim and sanitize passes (per-field `trim: false`, `sanitize: false`).
 */
class Settings {
  /**
   * @param {object} ctx - the Context whose input this validates.
   */
  constructor(ctx) {
    this.ctx = ctx;

    this.declaration = null;
  }

  /**
   * Load a route's schema, call it with the request, and validate the input.
   * @param {object} options
   * @param {string} options.schema - the schema name: `<dir>/<schema>/<method>.js`, else `<dir>/<schema>/index.js`.
   * @param {string} [options.dir] - the schemas directory (default: the consumer's `schemas/`).
   * @param {string} [options.routePath] - the route path the request path's `path: true` ids follow (default: the schema name).
   * @param {object} [options.input] - the input to validate (default: the request's body and query, merged).
   * @param {object} [options.user] - the `User` the schema receives (default: ctx.user).
   * @returns {object} the validated data.
   * @throws {Error} 400 on a refusal, 500 when no schema file exists or it returns no declaration.
   */
  resolve({ schema, dir, routePath, input, user }) {
    const ctx = this.ctx;

    // ctx.request is null outside HTTP (a document resolved from a trigger)
    const request = ctx.request || {};
    const schemaName = schema.replace('.js', '');

    dir = dir || `${ctx.omega.cwd}/schemas`;
    routePath = typeof routePath === 'undefined' ? schemaName : routePath;

    // The route receives the validated merge as `data`
    const declaration = Settings.declarationOf({ dir, schema: schemaName, request, user: user || ctx.user, log: (...args) => ctx.log(...args) });
    const { data, error } = validate(declaration, typeof input === 'undefined' ? request.data : input, {
      pathParams: pathParams(request.path, routePath),
    });

    if (error) {
      throw ctx.report(error, {code: 400});
    }

    this.declaration = declaration;

    return data;
  }

  /**
   * A route schema's declaration: its file (`<schema>/<method>.js`, else
   * `<schema>/index.js`) called with the request's raw parts by name. resolve()
   * validates against it, and an MCP tool offers it (mcp/utils.js routeInputSchema()).
   * @param {object} options - `dir`, the schemas directory, and the rest below.
   * @param {string} options.schema - the schema name, without `.js`.
   * @param {object} [options.request] - the request the parts are read off (default: none, every part empty).
   * @param {object} [options.user] - the `User` the schema receives (default: a signed-out one).
   * @param {Function} [options.log] - told which file loaded.
   * @returns {object} the declaration.
   * @throws {Error} a `code: 500` Error when no schema file exists or it returns no plain declaration.
   */
  static declarationOf({ dir, schema, request = {}, user = new User(), log = () => {} }) {
    const factory = loadSchema(path.resolve(dir, schema), (request.method || '').toLowerCase(), schema, log);
    const declaration = factory({
      user,
      body: request.body || {},
      query: request.query || {},
      path: request.path || '',
      method: request.method || '',
      headers: request.headers || {},
      geolocation: request.geolocation || {},
    });

    if (!isPlainObject(declaration)) {
      throw errorWithCode(`Invalid schema ${schema}: the schema function must return a plain field declaration`, 500);
    }

    return declaration;
  }
}

// The schema module: the method file (post.js) first, then index.js
function loadSchema(schemaDir, method, schemaName, log) {
  const methodFile = `${method}.js`;

  // Fall back only when THIS file is missing; one that loads and throws surfaces.
  // err.requireStack[0] is the module that issued the failing require: the loader
  // only when the schema file itself cannot be resolved (a message match cannot
  // tell, since Node's "Require stack:" names the schema file in both cases).
  const isMissingModule = (err) => err
    && err.code === 'MODULE_NOT_FOUND'
    && Array.isArray(err.requireStack)
    && err.requireStack[0] === LOADER;

  try {
    const factory = loadHandler(path.resolve(schemaDir, methodFile));
    log(`Settings.resolve(): Loaded method-specific schema: ${schemaName}/${methodFile}`);

    return factory;
  } catch (methodErr) {
    if (!isMissingModule(methodErr)) {
      throw methodErr;
    }
  }

  try {
    const factory = loadHandler(path.resolve(schemaDir, 'index.js'));
    log(`Settings.resolve(): Method-specific schema not found, using main schema fallback`);

    return factory;
  } catch (indexErr) {
    if (!isMissingModule(indexErr)) {
      throw indexErr;
    }

    throw errorWithCode(`No schema for ${method.toUpperCase()} request: expected ${schemaName}/${methodFile} or ${schemaName}/index.js`, 500);
  }
}

module.exports = Settings;
