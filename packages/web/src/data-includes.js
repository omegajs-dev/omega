/**
 * The `.json` data files of the layered `_includes` folders, which a template reads as
 * `site.data._includes.<path>` (the admin sidebar as `site.data._includes.admin.sections.sidebar`).
 */
const path = require('node:path');
const { readConfigFile } = require('@omega.js/config');
const reads = require('@omega.js/devkit/reads');

/**
 * Read every data file of the include roots, a higher layer's in place of a lower one's.
 *
 * One that cannot be read fails the build that would render without it, where a broken page
 * fails it. Thrown here, in the config build, it would end `omega dev`'s watch, which has to
 * go on: the next save of the file is what mends it.
 * @param {object} eleventyConfig
 * @param {string[]} includeRoots - the folders that exist, the strongest layer first
 * @returns {object} each file's content, under its path
 */
function readDataIncludes(eleventyConfig, includeRoots) {
  const dataIncludes = {};
  let unreadable = null;

  for (const root of [...includeRoots].reverse()) {
    for (const entry of reads.readdir(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
      const file = path.join(entry.parentPath, entry.name);
      const segments = path.relative(root, file).replace(/\.json$/, '').split(path.sep);
      let node = dataIncludes;
      for (const segment of segments.slice(0, -1)) node = node[segment] = node[segment] || {};
      try {
        node[segments.at(-1)] = readConfigFile(file);
      } catch (error) {
        unreadable ||= error;
      }
    }
  }

  if (unreadable) {
    eleventyConfig.on('eleventy.before', () => { throw unreadable; });
  }

  return dataIncludes;
}

module.exports = { readDataIncludes };
