/**
 * The layered override map: what `omega customize --list` prints and what
 * `omega customize <path>` materializes, read from the SAME layer chains the
 * build resolves through (./layers.js), never a second table of layer order.
 * Every file's path in it is spelled from the target's folder
 * (`src/_includes/...`), where the command runs, so the string `--list` prints
 * is the string `omega customize <path>` takes and the place the copy lands.
 * The default pages come by URL from ./customize.js's listCustomizable.
 */
const fs = require('node:fs');
const path = require('node:path');
const { resolveTyped, respell } = require('@omega.js/devkit/typed-path');
const { collectProviders, resolveThemeLayers } = require('./layers.js');
const { listCustomizable } = require('./customize.js');
const { PATHS } = require('./paths.js');

// The one sheet the sass build RESOLVES by layer (assets.js). A page or layout
// sheet loads from every layer, so a copy would duplicate its rules, and a partial
// resolves against the file importing it, so a copy never loads.
const CSS_MAIN = /^main\.scss$/;
// Section entries are folders of these four files.
const SECTION_ENTRY = /^(?:.*\/)?(section|component)\.(html|scss|js|json5)$/;

/**
 * The ordered layer roots per lane, labelled by owning layer.
 * @param {object} options
 * @param {string} options.consumerDir - the consumer's src dir
 * @param {object} [options.siteData] - resolved config (theme.id names the active theme)
 * @returns {Array<{ kind: string, subdirs: string[], prefix: string, roots: Array<{dir: string, layer: string}>, filter: RegExp|undefined }>}
 */
function overrideLanes({ consumerDir, siteData }) {
  const themeRoots = resolveThemeLayers({
    activeTheme: siteData?.theme?.id,
    consumerDir,
    themesDir: PATHS.themes,
  }).map((dir) => ({ dir, layer: `theme:${path.basename(dir)}` }));

  const consumer = { dir: consumerDir, layer: 'consumer' };
  const consumerAssets = { dir: path.join(consumerDir, 'assets'), layer: 'consumer' };
  const core = { dir: PATHS.core, layer: 'framework' };

  return [
    // Resolved per ENTRY: the layer owning section.html wins the folder (docs/web/sections.md)
    { kind: 'section', subdirs: ['_sections', '_components'], prefix: '', roots: [consumer, ...themeRoots], filter: SECTION_ENTRY },
    { kind: 'include', subdirs: ['_includes'], prefix: '', roots: [consumer, ...themeRoots, core], filter: undefined },
    // main.scss layers across the whole chain — the one sheet a consumer copy
    // takes over rather than joins
    { kind: 'css', subdirs: ['css'], prefix: 'assets/', roots: [consumerAssets, ...themeRoots, core], filter: CSS_MAIN },
  ];
}

/**
 * Every shadowable file, with its owning layer and whether the consumer
 * already shadows it.
 * @param {object} options
 * @param {string} options.consumerDir - the consumer's src dir
 * @param {object} [options.siteData]
 * @returns {Array<object>} entries — { kind, path, layer, shadowed, source, shadows, target }
 */
function buildOverrideMap({ consumerDir, siteData }) {
  const entries = [];

  for (const lane of overrideLanes({ consumerDir, siteData })) {
    const layerOf = new Map();
    for (const root of lane.roots) {
      for (const subdir of lane.subdirs) layerOf.set(path.join(root.dir, subdir), root.layer);
    }

    for (const subdir of lane.subdirs) {
      const dirs = lane.roots.map((root) => path.join(root.dir, subdir));

      for (const [rel, providers] of collectProviders(dirs, lane.filter)) {
        const stack = providers.map(({ dir, file }) => ({ layer: layerOf.get(dir), file }));
        const target = path.join(consumerDir, lane.prefix, subdir, rel);
        const framework = stack.find((provider) => provider.layer !== 'consumer') || null;

        entries.push({
          kind: lane.kind,
          path: respell(target, consumerDir, path.dirname(consumerDir)),
          layer: stack[0].layer,
          shadowed: stack[0].layer === 'consumer',
          // What a materialize would copy: the file the consumer would shadow
          source: framework && framework.file,
          shadows: stack.slice(1).map((provider) => provider.layer),
          target,
        });
      }
    }
  }

  // Pages keep their own lane — URL-addressable, two materialize modes
  for (const page of listCustomizable({ consumerDir, siteData })) {
    entries.push({
      kind: 'page',
      path: page.url,
      layer: page.owned ? 'consumer' : 'framework',
      shadowed: Boolean(page.owned),
      lane: page.lane,
      source: null,
      shadows: [],
      target: page.owned || null,
    });
  }

  return entries.sort((a, b) => a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path));
}

/**
 * The provenance header for a materialized file, in the file's own comment
 * syntax. JSON carries no comments, so it gets none.
 * The first line opens with the `omega:consumer-override:` marker on purpose
 * ([#452](https://github.com/Omega-JS-Stack/omega/issues/452)): a materialize
 * IS the deliberate consumer copy, so the omega:guard hook — which reads the
 * first five lines — has to see it declared without anybody typing it back in.
 * @param {object} entry - a map entry
 * @param {string[]} [notes] - extra lines
 * @returns {string} the header (empty when the format has no comment form)
 */
function provenanceHeader(entry, notes = []) {
  const lines = [
    `omega:consumer-override: materialized by omega customize ${entry.path} — a copy of the ${entry.layer} layer's file.`,
    'This consumer file now SHADOWS it. Delete it to return to the framework\'s.',
    ...notes,
  ];
  const extension = path.extname(entry.path);

  if (['.html', '.liquid', '.md'].includes(extension)) {
    return `{% comment %}\n${lines.map((line) => `  ${line}`).join('\n')}\n{% endcomment %}\n`;
  }
  if (['.scss', '.css', '.js', '.json5'].includes(extension)) {
    return `${lines.map((line) => `// ${line}`).join('\n')}\n`;
  }
  return '';
}

/**
 * Materialize ONE shadowable file into the consumer tree. Idempotent: an
 * existing consumer file is never overwritten — the caller is told it exists.
 * @param {object} options
 * @param {string} options.path - a map path as typed, read from the target's folder (`src/_includes/...`)
 * @param {string} [options.asTyped] - the text the user typed, when a brand root re-spelled it into `path`
 * @param {string} options.consumerDir
 * @param {object} [options.siteData]
 * @returns {object} { status: 'created'|'exists'|'unknown', ... }; `hint` on an unknown one is
 *   the map path either text names read from `src/`, or the typed one from the target's folder, or null
 */
function materializeOverride({ path: typed, asTyped = typed, consumerDir, siteData }) {
  const root = path.dirname(consumerDir);
  const files = buildOverrideMap({ consumerDir, siteData }).filter((candidate) => candidate.kind !== 'page');
  const readFrom = (text, dir) => files.find((candidate) => candidate.target === resolveTyped(text, dir));
  const entry = readFrom(typed, root);

  if (!entry) {
    const meant = readFrom(typed, consumerDir) || readFrom(asTyped, consumerDir) || readFrom(asTyped, root);
    return { status: 'unknown', hint: meant ? meant.path : null };
  }
  if (entry.shadowed || fs.existsSync(entry.target)) return { ...entry, status: 'exists' };

  // Sections resolve per entry: shadowing an asset lane alone changes nothing
  // unless the winning section.html moves too (or declares inherit).
  const notes = entry.kind === 'section' && !/\.html$/.test(entry.path)
    ? [
      'Sections resolve per ENTRY: the layer owning section.html wins the whole',
      'folder. Shadow the entry\'s .html too, or declare `inherit` in its json5.',
    ]
    : [];

  const header = provenanceHeader(entry, notes);
  fs.mkdirSync(path.dirname(entry.target), { recursive: true });
  fs.writeFileSync(entry.target, header + fs.readFileSync(entry.source, 'utf8'));

  return { ...entry, status: 'created', headed: Boolean(header) };
}

module.exports = { buildOverrideMap, materializeOverride, overrideLanes };
