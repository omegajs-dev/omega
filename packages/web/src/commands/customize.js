/**
 * `omega customize`: take ownership of framework content, one piece at a time.
 *
 * - `<url>` materializes a default PAGE into src/pages/ so it can diverge: the
 *   theme's composition as one-liners, or the thin page verbatim (customize.js).
 * - `<path>`, read from the folder the command runs in (`src/_includes/...`),
 *   materializes ONE shadowable FILE (section, include, css) there, with a
 *   provenance header naming the source layer.
 * - `--list` prints the layered override map: every shadowable file, its owning
 *   layer, and whether this consumer already shadows it.
 * - no argument lists the customizable default URLs and their lanes.
 */
const Logger = require('@omega.js/devkit/logger');
const { shownPath, shownFile } = require('@omega.js/devkit/typed-path');
const { consumerPaths, loadSiteData, brandLevels } = require('../consumer.js');
const { materialize, listCustomizable } = require('../customize.js');
const { buildOverrideMap, materializeOverride } = require('../overrides.js');

const logger = new Logger('customize');

// Section/include/css entries print grouped under these headings, in this order
const KIND_HEADINGS = [
  ['page', 'Pages (omega customize <url>)'],
  ['section', 'Sections & components (entry-resolved: the layer owning section.html wins the folder)'],
  ['include', 'Includes'],
  ['css', 'Stylesheets'],
];

/**
 * Print the layered override map.
 * @param {object} layering - layers.js's layer options
 * @param {object} options - { env }
 */
function printMap(layering, { env }) {
  const entries = buildOverrideMap(layering).map((entry) => ({ ...entry, path: shownPath(entry.path, { env }) }));
  const width = entries.reduce((max, entry) => Math.max(max, entry.path.length), 0);

  logger.log('The layered override map — own a path to override it (omega customize <path>):');
  for (const [kind, heading] of KIND_HEADINGS) {
    const group = entries.filter((entry) => entry.kind === kind);
    if (!group.length) continue;

    logger.log('');
    logger.log(heading);
    for (const entry of group) {
      // A file's row is its own path already; a page's is a URL, so its file is named
      const file = entry.kind === 'page' && entry.shadowed ? ` (${shownFile(entry.target, { env })})` : '';
      const state = entry.shadowed ? `shadowed by you${file}` : `from ${entry.layer}`;
      logger.log(`  ${entry.path.padEnd(width)}  ${state}`);
    }
  }
  logger.log('');
  logger.log('framework = the theme-agnostic core layer · theme:<id> = a theme layer · consumer = yours');
}

module.exports = async function (options) {
  options = options || {};
  const { env } = options;
  const paths = consumerPaths();
  const siteData = loadSiteData(paths.root, { env });
  const layering = { consumerDir: paths.src, siteData, ...brandLevels(paths.root, { env }) };
  const target = (options._ || [])[1];

  if (options.list) return printMap(layering, { env });

  if (!target) {
    const entries = listCustomizable(layering);
    logger.log('Customizable default pages (omega customize <url>):');
    for (const entry of entries) {
      const lane = entry.lane === 'composition' ? 'composition' : 'copy';
      const owned = entry.owned ? `  (already customized: ${shownFile(entry.owned, { env })})` : '';
      logger.log(`  ${entry.url.padEnd(28)} ${lane}${owned}`);
    }
    logger.log('');
    logger.log('composition = prefills the theme\'s section one-liners (you own the order + your args)');
    logger.log('copy        = verbatim thin copy (customize via frontmatter args; everything keeps flowing)');
    logger.log('');
    logger.log('Sections, includes and stylesheets are shadowable too: omega customize --list');
    return;
  }

  // A map path names a FILE to shadow; anything else is a page URL
  const asTyped = shownPath(target, { env });
  const found = materializeOverride({ path: target, asTyped, ...layering });
  if (found.status !== 'unknown') {
    const rel = shownFile(found.target, { env });

    if (found.status === 'exists') {
      logger.log(`Nothing to do: you already shadow ${rel}.`);
      return;
    }

    logger.log(`Materialized ${rel}: a copy of the ${found.layer} layer's file.`);
    if (!found.headed) logger.log('No provenance header: this format carries no comments.');
    if (found.kind === 'section' && !rel.endsWith('.html')) {
      logger.log('Sections resolve per ENTRY — shadow the entry\'s section.html too, or declare `inherit` in its json5.');
    }
    logger.log('Delete the file to return to the framework\'s.');
    return;
  }

  const result = materialize({ url: asTyped, ...layering });
  const rel = result.target ? shownFile(result.target, { env }) : null;

  switch (result.status) {
    case 'created':
      if (result.lane === 'composition') {
        logger.log(`Materialized ${rel} — the default composition as one-liners.`);
        logger.log('Sections keep flowing from the theme; the order and any args you add are yours.');
        logger.log('Args reference: /test/sections (dev builds). Delete the file to return to the default.');
      } else {
        logger.log(`Copied ${rel} verbatim — this page's theme layout isn't a pure composition (yet).`);
        logger.log('Customize via frontmatter args; everything keeps flowing from the theme.');
      }
      break;
    case 'exists':
      logger.log(`Nothing to do — ${rel} already exists.`);
      break;
    case 'owned':
      logger.log(`Nothing to do: you already own ${result.url} (${shownFile(result.ownedFile, { env })}).`);
      break;
    default: {
      const near = found.hint ? [shownPath(found.hint, { env })] : result.known.filter((known) => known.includes(result.url.replace(/^\//, ''))).slice(0, 5);
      const hint = near.length ? ` Did you mean ${near.map((each) => `"${each}"`).join(', ')}?` : '';
      const error = new Error(`No default page or shadowable file at "${asTyped}".${hint} Run \`omega customize --list\` to list everything you can own.`);
      error.refusal = true;
      throw error;
    }
  }
};
