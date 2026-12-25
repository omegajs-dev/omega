/**
 * register-liquid.js: the LiquidJS engine adapter. Registers every omega_* filter, every
 * omega_ tag (and the unprefixed iftruthy/iffalsy/iffile/urlmatches), and a thrower per
 * retired Jekyll-era filter name. A direct consumer imports the plain functions instead.
 *
 * The options: `site` (the site.* object), `getCollection(name)` (docs shaped
 * { id, url, data }), `fileExists(path)` (backs iffile and a post's picture),
 * `hasSizes(address)` (does the site's build make sizes of this picture; unanswered, as the
 * build does by default), `markdown(content)` (backs omega_markdownify and
 * omega_content_format), `logos: { dir }` (the omega_logo SVG root).
 * Usage: docs/web/template-kit.md § Adapter contract.
 */

// Libraries
const {
  FILTER_NAMES, createIncrementReturn, createRelativeUrl, createAbsoluteUrl, createMarkdownify,
} = require('./filters.js');
const { TAGS } = require('./tags/index.js');
const { COMPAT_REPLACEMENTS, jekyllFilter } = require('./jekyll-compat.js');

// Per-render-context counters for omega_increment_return
const incrementRegisters = new WeakMap();

/**
 * Build the variable-lookup function for a LiquidJS render context.
 * @param {object} context - LiquidJS Context
 * @returns {function} (dotPath) => value | undefined
 */
function buildLookup(context) {
  return (dotPath) => {
    try {
      return context.getSync(String(dotPath).split('.'));
    } catch {
      return undefined;
    }
  };
}

/**
 * Collect the full scope of a LiquidJS render context (globals + locals).
 * @param {object} context - LiquidJS Context
 * @returns {object}
 */
function contextScope(context) {
  return typeof context.getAll === 'function' ? context.getAll() : context.environments;
}

/**
 * Build the engine-neutral tag ctx from a LiquidJS render context.
 */
function buildTagCtx(context, options) {
  const lookup = buildLookup(context);
  return {
    lookup,
    page: lookup('page') || null,
    site: {
      config: options.site || lookup('site') || {},
      getCollection: options.getCollection || (() => []),
      getCollectionNames: options.getCollectionNames || (() => []),
      fileExists: options.fileExists || (() => false),
      // Unanswered, buildImageHtml asks its default
      hasSizes: options.hasSizes,
    },
    options,
  };
}

/**
 * Register all template-kit filters and tags on a LiquidJS engine.
 * @param {object} engine - LiquidJS engine instance
 * @param {object} [options] - see the usage block above
 * @returns {object} the engine (chainable)
 */
function registerLiquid(engine, options = {}) {
  // --- Context-free omega_* filters ---
  for (const [name, fn] of Object.entries(FILTER_NAMES)) {
    engine.registerFilter(name, fn);
  }

  // --- Context-coupled omega_* filters ---
  engine.registerFilter('omega_increment_return', function (input) {
    if (!incrementRegisters.has(this.context)) incrementRegisters.set(this.context, {});
    return createIncrementReturn(() => incrementRegisters.get(this.context))(input);
  });

  engine.registerFilter('omega_liquify', async function (input, maxDepth = 10) {
    return liquifyWithContext(this.liquid, this.context, input, maxDepth);
  });

  engine.registerFilter('omega_content_format', async function (input) {
    if (input === null || input === undefined || input === false) return '';

    const liquified = await liquifyWithContext(this.liquid, this.context, input, 10);
    const page = buildLookup(this.context)('page');

    if (page && page.extension === '.md' && options.markdown) {
      return options.markdown(liquified);
    }
    return liquified;
  });

  engine.registerFilter('omega_relative_url', createRelativeUrl(options.site));
  engine.registerFilter('omega_absolute_url', createAbsoluteUrl(options.site));
  engine.registerFilter('omega_markdownify', createMarkdownify(options.markdown));

  // --- Retired Jekyll-era names: each throws naming its omega_* successor ---
  for (const name of Object.keys(COMPAT_REPLACEMENTS)) {
    engine.registerFilter(name, jekyllFilter(name));
  }

  // --- Tags ---
  for (const [name, def] of Object.entries(TAGS)) {
    registerTag(engine, name, def, options);
  }

  return engine;
}

/**
 * Recursive liquify against the caller's render context.
 */
async function liquifyWithContext(liquid, context, input, maxDepth) {
  if (input === null || input === undefined || input === false) return '';

  const scope = contextScope(context);
  let result = String(input);
  let depth = 0;

  while ((result.includes('{{') || result.includes('{%')) && depth < maxDepth) {
    const next = await liquid.parseAndRender(result, scope);
    if (next === result) break;
    result = next;
    depth++;
  }

  return result;
}

/**
 * Register one engine-neutral tag definition as a LiquidJS tag.
 */
function registerTag(engine, name, def, options) {
  engine.registerTag(name, {
    parse(tagToken, remainTokens) {
      this.markup = String(tagToken.args || '').trim();
      if (!def.block) return;

      this.tpls = [];
      let closed = false;
      while (remainTokens.length) {
        const token = remainTokens.shift();
        if (token.name === `end${name}`) {
          closed = true;
          break;
        }
        this.tpls.push(this.liquid.parser.parseToken(token, remainTokens));
      }
      if (!closed) throw new Error(`tag {% ${name} %} not closed`);
    },

    * render(context, emitter) {
      const ctx = buildTagCtx(context, options);

      if (!def.block) {
        emitter.write(def.render(ctx, this.markup, () => ''));
        return;
      }

      // LAZY inner render: a skipped branch must not render, because its {% assign %} writes
      // into the shared scope and would clobber the outer value. def.render is sync, so it
      // gets a marker back; the body renders after, only if requested, and replaces the
      // marker in the output.
      const INNER_MARK = '\u0000omega-inner\u0000';
      let wantsInner = false;
      const probe = def.render(ctx, this.markup, () => {
        wantsInner = true;
        return INNER_MARK;
      });

      if (!wantsInner) {
        emitter.write(probe);
        return;
      }

      const innerHtml = yield this.liquid.renderer.renderTemplates(this.tpls, context);
      emitter.write(String(probe).replace(INNER_MARK, () => innerHtml));
    },
  });

  return engine;
}

module.exports = { registerLiquid, buildLookup, buildTagCtx };
