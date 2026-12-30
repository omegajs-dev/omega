/**
 * The breaking-changes register (docs/shared/breaking-changes.md): the one parse
 * of its dated notes, where the installed copy lives (`omega migrate` ends on it),
 * and which entries a brand-root `omega update` names after it moved the manager
 * pin. omega's own `scripts/brand-check.js` reads the notes here too.
 */
const fs = require('node:fs');
const path = require('node:path');

const { resolveFrameworkPackage } = require('./framework-bin.js');

// Where each section starts
const SECTION_START = /^(?=## )/m;
// A dated section heading; the legacy sections carry no date and never match
const DATED_HEADING = /^## (\d{4}-\d{2}-\d{2}): (.+)$/;
// The heading's trailing issue link(s): ` ([#N](url))` or ` ([#N](url), [#M](url))`
const ISSUE_LINKS = /\s+\(\[#\d+\].*\)$/;

/**
 * The register the brand-root verbs point at: the copy inside the installed
 * manager. A brand-shaped root with no installed manager runs this bundled one
 * (the dispatcher's documented fallback), so its own copy is the one that matches.
 *
 * @param {string} brandRoot
 * @returns {string}
 */
function registerPath(brandRoot) {
  const installed = resolveFrameworkPackage(brandRoot, '@omega.js/manager');
  const root = installed ? fs.realpathSync(installed.dir) : path.join(__dirname, '..', '..');
  return path.join(root, 'docs', 'shared', 'breaking-changes.md');
}

/**
 * The dated sections, in file order (the register is newest first).
 *
 * @param {string} registerText - The register's markdown.
 * @returns {Array<{ date: string, title: string, heading: string, body: string }>} `title` has no
 *   issue link, `heading` is the whole line, `body` the text below it up to the next section.
 */
function registerNotes(registerText) {
  return registerText.split(SECTION_START).flatMap((section) => {
    const [heading] = section.split('\n', 1);
    const dated = DATED_HEADING.exec(heading);
    if (!dated) return [];

    return [{ date: dated[1], title: dated[2].replace(ISSUE_LINKS, ''), heading, body: section.slice(heading.length + 1) }];
  });
}

/**
 * The dated entries on or after a day, in file order.
 *
 * @param {string} registerText - The register's markdown.
 * @param {string} sinceIso - An ISO timestamp; only its UTC day counts.
 * @returns {Array<{ date: string, title: string }>}
 */
function dueEntries(registerText, sinceIso) {
  const since = sinceIso.slice(0, 10);
  return registerNotes(registerText)
    .filter((note) => note.date >= since)
    .map(({ date, title }) => ({ date, title }));
}

/**
 * The by-hand block's lines. `entries` null means the publish day of `from`
 * is unknown, so the block is the one line naming the file; an empty list prints nothing.
 *
 * @param {object} options
 * @param {string} options.from - The version the brand moved from.
 * @param {Array<{ date: string, title: string }>|null} options.entries - dueEntries, or null.
 * @param {string} options.file - The installed register's path.
 * @returns {string[]}
 */
function formatDueSteps({ from, entries, file }) {
  if (entries === null) return [`By-hand steps for every shape OMEGA changed since ${from}: ${file}`];
  if (entries.length === 0) return [];

  return [
    `By-hand steps since ${from} (${entries.length}):`,
    ...entries.map((entry) => `  ${entry.date}: ${entry.title}`),
    `Each entry's step is in: ${file}`,
  ];
}

module.exports = { registerPath, registerNotes, dueEntries, formatDueSteps };
