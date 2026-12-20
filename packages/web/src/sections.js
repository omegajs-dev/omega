/**
 * The section/component library machinery: the `{% section %}`, `{% component %}`
 * and `{% composition %}` Liquid tags, their slots, schemas and resolution
 * through the layer chain. The contract: docs/web/sections.md.
 *
 * Context-free, and load-bearing: section markup renders against `{ args }` ONLY,
 * no page globals. A string value holding Liquid renders at the CALL site first,
 * and slot output is merged after that, so it never renders twice.
 */
const fs = require('node:fs');
const path = require('node:path');
const JSON5 = require('json5');
const yaml = require('js-yaml');
const reads = require('@omega.js/devkit/reads');
const { isPlainObject, mergeValue } = require('@omega.js/config/merge');
const { mapStrings } = require('@omega.js/config/map-strings');
const { registerHeroAnimationTag, HERO_DIR } = require('./hero-animations.js');
const { slugify } = require('@omega.js/client/modules/slugify.js');
const Logger = require('@omega.js/devkit/logger');

// The warning sink's default: build-time output stamps the identity tag
// itself, so no message hand-writes a module prefix of its own.
// Callers that inject a sink (tests, the engine) still own their formatting.
const logger = new Logger('sections');

// The two tiers share one implementation; only the folder family, the filenames
// and the gallery differ. `gallery` is a kind's showcase URL SPACE: `url` is its
// index, `base` is what entry pages hang off (frames at `<base>/<id>/frames/<slug>`).
// Showcase templates read these off the entry and never compose a url.
const KINDS = {
  section: {
    dirname: '_sections',
    basename: 'section',
    gallery: { kind: 'section', url: '/test/sections', base: '/test/sections', label: 'Section library' },
  },
  component: {
    dirname: '_components',
    basename: 'component',
    gallery: { kind: 'component', url: '/test/components', base: '/test/components', label: 'Component library' },
  },
};

// The section subfolders each base of the `sections` lane holds: the two kinds and the hero animations.
const SECTION_DIRS = [...Object.values(KINDS).map((kind) => kind.dirname), HERO_DIR];

// Section ids are kebab-case category paths (marketing/hero) — never
// dotted/absolute/traversal paths.
const NAME_SHAPE = /^[a-z0-9][a-z0-9-]*(\/[a-z0-9][a-z0-9-]*)*$/;

/**
 * Levenshtein distance — small inputs only (arg-name did-you-mean).
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function levenshtein(a, b) {
  const rows = Array.from({ length: a.length + 1 }, (unused, i) => [i]);
  for (let j = 1; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      rows[i][j] = Math.min(
        rows[i - 1][j] + 1,
        rows[i][j - 1] + 1,
        rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
  }
  return rows[a.length][b.length];
}

/**
 * The nearest known arg name within edit distance 2, for warning text.
 * @param {string} key
 * @param {string[]} known
 * @returns {string} ' — did you mean "x"?' or ''
 */
function suggest(key, known) {
  let best = null;
  let bestDistance = 3;
  for (const candidate of known) {
    const distance = levenshtein(key, candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best ? ` — did you mean "${best}"?` : '';
}

/**
 * Parse the inline named-arg list after the section name:
 * `headline: page.title, meta: "a, b"` → [{ key, expr }]. Quote-aware — a
 * comma inside a quoted value never splits. Value expressions are handed to
 * LiquidJS's evalValue verbatim (literals, dotted paths, filters all work).
 * @param {string} rest - the markup after the quoted name (leading comma ok)
 * @returns {Array<{key: string, expr: string}>}
 */
function parseInlineArgs(rest) {
  const pairs = [];
  let text = rest.trim().replace(/^,/, '');
  while (text.trim()) {
    const match = text.match(/^\s*([\w-]+)\s*:/);
    if (!match) throw new Error(`bad inline args near "${text.trim().slice(0, 40)}" — expected key: value`);
    let i = match[0].length;
    let quote = null;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ',') {
        break;
      }
    }
    const expr = text.slice(match[0].length, i).trim();
    if (!expr) throw new Error(`inline arg "${match[1]}" has no value`);
    pairs.push({ key: match[1], expr });
    text = text.slice(i + 1);
  }
  return pairs;
}

// {% slot name %}…{% endslot %} regions inside a section/component block
// body. Not a registered tag — pure body-text grammar, so a stray slot
// outside a block call fails loudly as an unknown tag.
const SLOT_RE = /\{%-?\s*slot\s+([A-Za-z_][\w-]*)\s*-?%\}([\s\S]*?)\{%-?\s*endslot\s*-?%\}/g;
const SLOT_STRAY_RE = /\{%-?\s*(?:slot|endslot)\b/;

/**
 * Split a block body into its YAML remainder and its named slot blocks.
 * @param {string} bodyText - raw captured block body
 * @returns {{yamlText: string, slots: Array<{name: string, source: string}>}}
 */
function extractSlots(bodyText) {
  const slots = [];
  const seen = new Set();
  const yamlText = bodyText.replace(SLOT_RE, (match, slotName, source) => {
    if (seen.has(slotName)) throw new Error(`duplicate {% slot ${slotName} %} — one block per name`);
    seen.add(slotName);
    slots.push({ name: slotName, source });
    return '';
  });
  if (SLOT_STRAY_RE.test(yamlText)) {
    throw new Error('malformed slot block — every {% slot name %} needs a name and a matching {% endslot %}');
  }
  return { yamlText, slots };
}

/**
 * Render every Liquid-carrying string in an args tree against the caller's
 * scope: fresh containers, source never mutated. The walk cannot wait on a render,
 * so one walk lists the texts and a second, in the same order, puts the results in:
 * one render per place, since a counter or a logo answers differently each time.
 * @param {object} liquid - the LiquidJS engine
 * @param {object} scope - plain scope object (context.getAll())
 * @param {*} value
 * @returns {Promise<*>}
 */
async function liquifyDeep(liquid, scope, value) {
  const texts = [];
  mapStrings(value, (text) => {
    texts.push(text);
    return text;
  });

  const rendered = [];
  for (const text of texts) {
    rendered.push(text.includes('{{') || text.includes('{%') ? await liquid.parseAndRender(text, scope) : text);
  }

  return mapStrings(value, () => rendered.shift());
}

/**
 * Validate a value against a schema type name. Warn-only machinery — callers
 * turn `false` into a message.
 * @param {*} value
 * @param {string} type - 'string' | 'number' | 'boolean' | 'array' | 'object'
 * @returns {boolean}
 */
function matchesType(value, type) {
  if (value === null || value === undefined) return true; // explicit null = "remove" — always legal
  switch (type) {
    case 'array': return Array.isArray(value);
    case 'object': return isPlainObject(value);
    case 'html': return typeof value === 'string'; // finished markup — slot blocks or capture-passed
    case 'string': case 'number': case 'boolean': return typeof value === type;
    default: return true; // unknown schema type — never punish the caller
  }
}

// The asset lanes an override folder may declare `inherit` for. html can't be
// inherited (not overriding it IS inheritance) and json5 can't (the folder is
// its own manifest — theme defaults are theme identity).
const INHERITABLE_LANES = new Set(['js', 'scss']);

/**
 * Read an entry folder's declared inherit lanes from its json5. Absent file,
 * unreadable file (resolveEntry warns that at render time), or no `inherit`
 * key → []. A malformed declaration throws — a contradictory manifest is a
 * structural error, like traversal ids.
 * @param {string} entryDir
 * @param {string} basename - 'section' | 'component'
 * @returns {string[]} validated lane names
 */
function readInheritLanes(entryDir, basename) {
  const metaPath = path.join(entryDir, `${basename}.json5`);
  if (!fs.existsSync(metaPath)) return [];
  let meta;
  try {
    meta = JSON5.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    return [];
  }
  if (meta.inherit === undefined) return [];
  if (!Array.isArray(meta.inherit) || meta.inherit.some((lane) => !INHERITABLE_LANES.has(lane))) {
    throw new Error(`[sections] ${metaPath}: inherit must be an array drawn from ${[...INHERITABLE_LANES].join('/')} — got ${JSON.stringify(meta.inherit)}`);
  }
  return meta.inherit;
}

/**
 * Collect every section/component ASSET across the layer chain: the first root
 * owning the entry's .html wins the WHOLE entry. The one exception is declared:
 * `inherit: ['js']` (and/or 'scss') in the winner's json5 fills that lane from the
 * first LOWER full entry. A declared lane the folder also ships throws; one no
 * lower layer can fill warns and stays null. Sorted, for a stable bundle order.
 * @param {string[]} baseDirs - resolution bases, consumer dir first, then theme layers
 * @param {object} [options]
 * @param {function} [options.warn] - warning sink (default console.warn)
 * @returns {Array<{kind: string, id: string, scss: string|null, js: string|null}>}
 */
function collectSectionAssets(baseDirs, options = {}) {
  const warn = options.warn || logger.warn.bind(logger);
  const entries = new Map(); // `${kind}:${id}` → {kind, id, scss, js}
  const pending = new Map(); // `${kind}:${id}` → Set of inherit lanes still unfilled

  const walk = (root, dir, kind, prefix) => {
    const basename = KINDS[kind].basename;
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!item.isDirectory()) continue;
      const id = prefix ? `${prefix}/${item.name}` : item.name;
      if (!NAME_SHAPE.test(id)) continue;
      const entryDir = path.join(dir, item.name);
      const html = path.join(entryDir, `${basename}.html`);
      if (fs.existsSync(html)) {
        const key = `${kind}:${id}`;
        if (!entries.has(key)) {
          const scss = path.join(entryDir, `${basename}.scss`);
          const js = path.join(entryDir, `${basename}.js`);
          const entry = {
            kind,
            id,
            scss: fs.existsSync(scss) ? scss : null,
            js: fs.existsSync(js) ? js : null,
          };
          const lanes = readInheritLanes(entryDir, basename);
          for (const lane of lanes) {
            if (entry[lane]) {
              throw new Error(`[sections] ${entryDir}: declares inherit "${lane}" but ships its own ${basename}.${lane} — remove one`);
            }
          }
          entries.set(key, entry);
          if (lanes.length) pending.set(key, new Set(lanes));
        } else if (pending.has(key)) {
          // A LOWER layer's full entry at the same id — fill declared lanes
          // from the first layer that has each file (the chain continues past
          // layers lacking it).
          const lanes = pending.get(key);
          for (const lane of [...lanes]) {
            const file = path.join(entryDir, `${basename}.${lane}`);
            if (fs.existsSync(file)) {
              entries.get(key)[lane] = file;
              lanes.delete(lane);
            }
          }
          if (!lanes.size) pending.delete(key);
        }
      } else {
        walk(root, entryDir, kind, id);
      }
    }
  };

  for (const root of baseDirs) {
    for (const kind of Object.keys(KINDS)) {
      const dir = path.join(root, KINDS[kind].dirname);
      if (fs.existsSync(dir)) walk(root, dir, kind, '');
    }
  }

  for (const [key, lanes] of pending) {
    warn(`${key}: declares inherit ${[...lanes].join(', ')} but no lower layer owns the file — nothing inherited`);
  }

  return [...entries.values()].sort((a, b) => (a.kind + a.id).localeCompare(b.kind + b.id));
}

/**
 * The resolved library with meta, for the auto-generated showcase and schema docs
 * (docs/web/sections.md § Showcase & docs). `variants` is every entry's demo
 * variants flattened, one frame page each. Display strings are HTML-ESCAPED here,
 * `{` included, so templates print them verbatim: the data-cascade walkers liquify
 * any string holding {{. Demo args stay RAW and liquify at the tag's call site.
 * @param {object} options
 * @param {string[]} options.baseDirs - resolution bases, consumer dir first, then theme layers
 * @param {string} [options.consumerDir] - labeled 'consumer' when it wins
 * @param {function} [options.warn] - warning sink (default console.warn)
 * @returns {{ entries: Array<object>, groups: Array<{kind: string, category: string, entries: Array<object>}>, variants: Array<object>, galleries: Array<object> }}
 */
function buildSectionLibrary(options) {
  const warn = options.warn || logger.warn.bind(logger);
  const entries = new Map(); // `${kind}:${id}` → entry

  // Display-ready HTML text (see the JSDoc: the { escape makes the string
  // liquid-inert, which the data-cascade walkers require).
  const escapeHtml = (text) => String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/{/g, '&#123;');


  const normalizeMeta = (meta, label) => {
    const argsTable = Object.entries(meta.args || {}).map(([name, spec]) => ({
      name,
      type: typeof spec === 'string' ? spec : (spec && spec.type) || '',
      description: escapeHtml((isPlainObject(spec) && spec.description) || ''),
    }));
    let demo = [];
    if (meta.demo !== undefined) {
      if (!Array.isArray(meta.demo)) {
        warn(`showcase ${label}: demo must be an array of { label, args } variants — ignoring`);
      } else {
        const taken = new Map(); // base slug → how many variants claimed it
        demo = meta.demo.filter((variant) => {
          const ok = isPlainObject(variant) && typeof variant.label === 'string' && variant.label;
          if (!ok) warn(`showcase ${label}: demo variant without a label — dropped`);
          return ok;
        }).map((variant) => {
          // The label's slug, de-duplicated within the entry (two "Default"s become
          // default, default-2); a label with no letters or digits is `demo`
          const base = slugify(variant.label) || 'demo';
          const seen = (taken.get(base) || 0) + 1;
          taken.set(base, seen);
          return {
            ...variant,
            slug: seen === 1 ? base : `${base}-${seen}`,
            argsJson: variant.args && Object.keys(variant.args).length
              ? escapeHtml(JSON.stringify(variant.args, null, 2))
              : '',
          };
        });
      }
    }
    return {
      description: escapeHtml(meta.description || ''),
      argsTable,
      defaultsJson: meta.defaults && Object.keys(meta.defaults).length
        ? escapeHtml(JSON.stringify(meta.defaults, null, 2))
        : '',
      demo,
      inherit: Array.isArray(meta.inherit) ? meta.inherit : [],
    };
  };

  // The walk reads through the captured-read helper: this runs at
  // CONFIG time (the library is a global data value), so every dir it probes
  // becomes a dev config-reset target — including the entry folders a brand
  // has not authored yet.
  const walk = (source, dir, kind, prefix) => {
    const basename = KINDS[kind].basename;
    for (const item of reads.readdir(dir, { withFileTypes: true })) {
      if (!item.isDirectory()) continue;
      const id = prefix ? `${prefix}/${item.name}` : item.name;
      if (!NAME_SHAPE.test(id)) continue;
      const entryDir = path.join(dir, item.name);
      if (!reads.fileExists(path.join(entryDir, `${basename}.html`))) {
        walk(source, entryDir, kind, id);
        continue;
      }
      const key = `${kind}:${id}`;
      if (entries.has(key)) continue; // a higher layer already won
      let meta = {};
      const metaPath = path.join(entryDir, `${basename}.json5`);
      if (reads.fileExists(metaPath)) {
        try {
          meta = JSON5.parse(reads.read(metaPath));
        } catch (error) {
          warn(`showcase: unreadable ${metaPath} (${error.message}) — listing with empty meta`);
        }
      }
      // The gallery urls are computed HERE, once: the entry page's own
      // permalink, and one per demo variant for its frame. Every showcase
      // template reads them off the entry, so a kind's url space has ONE home.
      const gallery = KINDS[kind].gallery;
      const entry = { kind, id, source, gallery, url: `${gallery.base}/${id}`, ...normalizeMeta(meta, key) };
      entry.demo = entry.demo.map((variant) => ({ ...variant, url: `${entry.url}/frames/${variant.slug}` }));
      entries.set(key, entry);
    }
  };

  for (const root of options.baseDirs) {
    const source = root === options.consumerDir ? 'consumer' : path.basename(root);
    for (const kind of Object.keys(KINDS)) {
      const dir = path.join(root, KINDS[kind].dirname);
      if (reads.dirExists(dir)) walk(source, dir, kind, '');
    }
  }

  const sorted = [...entries.values()].sort((a, b) => (a.kind + a.id).localeCompare(b.kind + b.id));

  const groupMap = new Map(); // `${kind}:${category}` → group
  for (const entry of sorted) {
    const category = entry.id.includes('/') ? entry.id.split('/').slice(0, -1).join('/') : '';
    const key = `${entry.kind}:${category}`;
    if (!groupMap.has(key)) groupMap.set(key, { kind: entry.kind, category, entries: [] });
    groupMap.get(key).entries.push(entry);
  }
  const groups = [...groupMap.values()].sort((a, b) => (
    a.kind === b.kind ? a.category.localeCompare(b.category) : (a.kind === 'section' ? -1 : 1)
  ));

  // The frame pages' pagination data: every entry's demo variants,
  // flattened, each carrying the entry coordinates its own page needs.
  const variants = sorted.flatMap((entry) => entry.demo.map((variant) => ({
    kind: entry.kind,
    id: entry.id,
    source: entry.source,
    label: variant.label,
    slug: variant.slug,
    url: variant.url,          // the frame page's own permalink
    gallery: entry.gallery,    // …and the library it belongs to, for its title
    args: variant.args,
    stage_class: variant.stage_class,
  })));

  // The gallery url spaces themselves: the index pages select their
  // own out of this list, so a label or a url has ONE home for the whole
  // showcase (KINDS above).
  const galleries = Object.values(KINDS).map((kind) => kind.gallery);

  return { entries: sorted, groups, variants, galleries };
}

/**
 * Register the {% section %} and {% component %} tags on a LiquidJS engine, and
 * with them `{% hero_animation %}`: section MARKUP calls it, so registering the
 * family without it leaves a tag no engine can parse.
 * @param {object} engine - LiquidJS engine (Eleventy's, via amendLibrary)
 * @param {object} options
 * @param {string[]} options.baseDirs - resolution bases in precedence order:
 *   consumer dir first, then theme layers (each probed for
 *   _sections/_components/_hero)
 * @param {function} [options.warn] - warning sink (default console.warn)
 */
function registerSectionTags(engine, options) {
  const warn = options.warn || logger.warn.bind(logger);

  registerHeroAnimationTag(engine, { baseDirs: options.baseDirs });

  for (const [tagName, kind] of Object.entries(KINDS)) {
    const roots = options.baseDirs
      .map((dir) => path.join(dir, kind.dirname))
      .filter((dir) => fs.existsSync(dir));

    // Per-registration caches — roots are fixed for a build, so entries and
    // parsed templates never go stale within one; a new build re-registers.
    const entryCache = new Map(); // name → { templatePath, meta } | null
    const templateCache = new Map(); // abs path → parsed templates

    const resolveEntry = (name) => {
      if (entryCache.has(name)) return entryCache.get(name);
      let entry = null;
      for (const root of roots) {
        const dir = path.join(root, name);
        const templatePath = path.join(dir, `${kind.basename}.html`);
        if (!fs.existsSync(templatePath)) continue;
        let meta = {};
        const metaPath = path.join(dir, `${kind.basename}.json5`);
        if (fs.existsSync(metaPath)) {
          try {
            meta = JSON5.parse(fs.readFileSync(metaPath, 'utf8'));
          } catch (error) {
            warn(`${tagName} "${name}": unreadable ${kind.basename}.json5 (${error.message}) — treating as empty`);
          }
        }
        entry = { templatePath, meta };
        break;
      }
      entryCache.set(name, entry);
      return entry;
    };

    engine.registerTag(tagName, {
      parse(tagToken, remainTokens) {
        this.markup = String(tagToken.args || '').trim();
        this.bodyText = null;

        // Dual-form discrimination: block iff the matching end tag appears
        // before the next same-tag open in the remaining stream. Sound for
        // all legal inputs — YAML bodies never contain {% section %} tags.
        let isBlock = false;
        for (const token of remainTokens) {
          if (token.name === tagName) break;
          if (token.name === `end${tagName}`) { isBlock = true; break; }
        }
        if (!isBlock) return;

        const parts = [];
        while (remainTokens.length) {
          const token = remainTokens.shift();
          if (token.name === `end${tagName}`) {
            this.bodyText = parts.join('');
            return;
          }
          // Raw source capture — output tokens ({{ site.brand.name }}) ride
          // into the YAML verbatim and liquify at render, like every string arg.
          parts.push(typeof token.getText === 'function'
            ? token.getText()
            : token.input.slice(token.begin, token.end));
        }
        throw new Error(`{% ${tagName} %} block not closed with {% end${tagName} %}`);
      },

      * render(context, emitter) {
        const nameMatch = this.markup.match(/^"([^"]+)"|^'([^']+)'/);
        let name;
        let rest;
        if (nameMatch) {
          name = nameMatch[1] ?? nameMatch[2];
          rest = this.markup.slice(nameMatch[0].length);
        } else {
          // Expression name (the showcase's lane): everything up to the
          // first comma evaluates against the caller's scope and must yield
          // an id string. Bare paths only — a filter taking comma-separated
          // params needs a {% capture %} first.
          const comma = this.markup.indexOf(',');
          const expr = (comma === -1 ? this.markup : this.markup.slice(0, comma)).trim();
          if (!expr) throw new Error(`{% ${tagName} %} needs a name: {% ${tagName} "marketing/hero" %} (or an expression resolving to an id)`);
          name = yield this.liquid.evalValue(expr, context);
          if (typeof name !== 'string' || !name) {
            throw new Error(`{% ${tagName} ${expr} %}: the name expression must resolve to an entry id string — got ${JSON.stringify(name)}`);
          }
          rest = comma === -1 ? '' : this.markup.slice(comma);
        }
        if (!NAME_SHAPE.test(name)) throw new Error(`{% ${tagName} "${name}" %}: ids are kebab-case category paths (marketing/hero)`);

        const entry = resolveEntry(name);
        if (!entry) {
          throw new Error(`{% ${tagName} "${name}" %}: no ${kind.dirname}/${name}/${kind.basename}.html in any layer (${roots.join(', ') || 'no roots'})`);
        }

        // ---- gather passed args (inline XOR YAML remainder; slots ride either)
        const inlinePairs = parseInlineArgs(rest);
        const { yamlText, slots } = this.bodyText !== null
          ? (this.slotSplit ||= extractSlots(this.bodyText))
          : { yamlText: null, slots: [] };
        if (yamlText !== null && yamlText.trim() && inlinePairs.length) {
          throw new Error(`{% ${tagName} "${name}" %}: use inline args OR a YAML body, not both (slot blocks compose with either)`);
        }

        let passed = {};
        let dataArg;
        for (const { key, expr } of inlinePairs) {
          const evaluated = yield this.liquid.evalValue(expr, context);
          // Liquid's `nil` evaluates to a NullDrop object (its valueOf is null);
          // as a real null it removes the value, as an explicit null does elsewhere.
          const value = evaluated?.valueOf?.() === null ? null : evaluated;
          if (key === 'data') dataArg = value;
          else passed[key] = value;
        }
        if (yamlText !== null && yamlText.trim()) {
          const parsed = yaml.load(yamlText);
          if (parsed === null || parsed === undefined) {
            // whitespace-only body — nothing passed
          } else if (!isPlainObject(parsed)) {
            throw new Error(`{% ${tagName} "${name}" %}: the YAML body must be a mapping of args`);
          } else {
            ({ data: dataArg, ...passed } = parsed);
          }
        }
        if (dataArg !== undefined && dataArg !== null && !isPlainObject(dataArg)) {
          warn(`${tagName} "${name}": data must be an object — ignoring ${typeof dataArg}`);
          dataArg = undefined;
        }

        // ---- slots render NOW, in the caller's scope (site.*, captures,
        // omega_* tags) — finished HTML that merges outermost below, after
        // call-site liquification, so it never re-renders.
        const scope = typeof context.getAll === 'function' ? context.getAll() : context.environments;
        const slotValues = {};
        for (const slot of slots) {
          // Untrimmed — surrounding whitespace is cosmetic in HTML but load-
          // bearing for byte-exact conversions; whitespace-ONLY collapses to
          // '' so an empty slot reads as explicit-empty (kills a default).
          const rendered = yield this.liquid.parseAndRender(slot.source, scope);
          slotValues[slot.name] = rendered.trim() === '' ? '' : rendered;
        }

        // ---- schema validation (top level, warn-only)
        const schema = entry.meta.args;
        if (schema && !isPlainObject(schema)) {
          warn(`${tagName} "${name}": its args schema must be an object of { name: type }, so no arg is checked`);
        } else if (schema) {
          const known = Object.keys(schema);
          const incoming = { ...(dataArg || {}), ...passed, ...slotValues };
          for (const [key, value] of Object.entries(incoming)) {
            if (!known.includes(key)) {
              warn(`${tagName} "${name}": unknown arg "${key}"${suggest(key, known)}`);
            } else {
              const type = typeof schema[key] === 'string' ? schema[key] : schema[key]?.type;
              if (type && !matchesType(value, type)) {
                warn(`${tagName} "${name}": arg "${key}" should be ${type}`);
              }
            }
          }
        }

        // ---- defaults ← data ← named args, then call-site liquification,
        // then slots (outermost — already rendered)
        let args = mergeValue(entry.meta.defaults || {}, dataArg || {});
        args = mergeValue(args, passed);
        args = yield liquifyDeep(this.liquid, scope, args);
        Object.assign(args, slotValues);

        // ---- context-free render: { args } is the whole scope
        let templates = templateCache.get(entry.templatePath);
        if (!templates) {
          templates = this.liquid.parse(fs.readFileSync(entry.templatePath, 'utf8'), entry.templatePath);
          templateCache.set(entry.templatePath, templates);
        }
        emitter.write(yield this.liquid.render(templates, { args }));
      },
    });
  }

  // ---- {% composition %}…{% endcomposition %}: wraps a layout's default
  // composition, and page content (blank for every default page) picks the
  // branch. The non-blank branch renders the exact content line the wrap
  // replaced, parsed lazily once per engine.
  let contentParity = null;
  engine.registerTag('composition', {
    parse(tagToken, remainTokens) {
      this.tpls = [];
      let closed = false;
      while (remainTokens.length) {
        const token = remainTokens.shift();
        if (token.name === 'endcomposition') {
          closed = true;
          break;
        }
        this.tpls.push(this.liquid.parser.parseToken(token, remainTokens));
      }
      if (!closed) throw new Error('{% composition %} not closed with {% endcomposition %}');
    },

    * render(context, emitter) {
      const read = (key) => {
        try {
          return context.getSync([key]);
        } catch {
          return undefined;
        }
      };
      const content = read('content');
      const blank = typeof content !== 'string' || content.trim() === '';

      // A page that writes a body MEANS it: the body REPLACES the layout's default
      // composition, with no flag and no add-below. A page that wants the default
      // bands writes them, which is what `omega customize` hands it.
      if (!blank) {
        if (!contentParity) contentParity = this.liquid.parse('{{ content | omega_content_format }}');
        emitter.write(yield this.liquid.renderer.renderTemplates(contentParity, context));
        return;
      }

      emitter.write(yield this.liquid.renderer.renderTemplates(this.tpls, context));
      // Blank content still flows through (it is only whitespace) — byte-
      // parity with the replaced layout line, which emitted the chain's
      // newlines.
      if (typeof content === 'string') emitter.write(content);
    },
  });

  return engine;
}

module.exports = { registerSectionTags, collectSectionAssets, buildSectionLibrary, parseInlineArgs, levenshtein, KINDS, SECTION_DIRS };
