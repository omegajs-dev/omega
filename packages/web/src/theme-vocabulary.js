/**
 * The CSS fall-through guard: a build-time WARNING when a theme skips the two
 * lanes of docs/shared/theming.md § "CSS fall-through".
 *
 * Framework pages a theme doesn't cover (auth, account, legal) render the shared
 * `omega-*` vocabulary. A theme that takes neither lane still builds, and those
 * pages render unstyled with zero signal. So does a theme that loads Bootstrap's
 * variables and not its rules. This check reads the COMPILED main bundle and the
 * files Sass loaded for it, so it sees what is true rather than guessing from source.
 */

// Libraries
const path = require('node:path');
const Logger = require('@omega.js/devkit/logger');

// Variables
const logger = new Logger('theme-vocabulary');

// The sentinels: one selector per fall-through surface, each guaranteed by BOTH
// lanes. A theme that deliberately RE-styles the vocabulary defines the same
// selectors and passes: the check asks only whether it is painted at all.
const SENTINELS = [
  { selector: '.omega-auth', partial: 'pages/auth', surface: 'auth pages (sign-in, sign-up, reset)' },
  { selector: '.omega-statgrid', partial: 'app/panels', surface: 'account/app panels' },
  { selector: '.omega-footer', partial: 'layout/footer', surface: 'the shared site footer' },
];

// A theme that DEFINES Bootstrap's body-bg custom property ships its own
// Bootstrap, so its lane is the floor: the whole-chain hatch would bring a
// second one. Core css only ever READS --bs-* properties, never defines this one.
const OWN_BOOTSTRAP = '--bs-body-bg:';

// Bootstrap's two halves, and base's config: the default skin's, which a sheet reads where the
// active theme has none. The variables are then not the theme's own.
const VALUES = '/bootstrap/_values.scss';
const RULES = '/bootstrap/_rules.scss';
const BASE_CONFIG = '/base/_config.scss';

/**
 * Warn once when the active theme lacks Bootstrap's rules, or else when it paints
 * none of the fall-through vocabulary.
 * @param {object} options
 * @param {string} options.css - the compiled MAIN css bundle
 * @param {URL[]} options.loadedUrls - the files Sass loaded for that bundle
 * @param {string[]} options.themeRoots - resolveThemeLayers output (active theme first,
 *   base last); a single root means base itself is active and the check is moot
 * @param {function} [options.warn] - warning sink (default the devkit logger)
 * @returns {{ theme: string, lane: 'rules'|'hatch'|'floor', missing: string[] }|null} null when silent
 */
function checkThemeVocabulary(options) {
  const { css, loadedUrls, themeRoots } = options;
  if (!css || !themeRoots || themeRoots.length < 2) return null;

  const theme = path.basename(themeRoots[0]);
  const warn = options.warn || logger.warn.bind(logger);

  // Alone: with no Bootstrap in the bundle, the advice below names the wrong lane.
  const loaded = (file) => loadedUrls.some(({ pathname }) => pathname.endsWith(file));
  if (loaded(VALUES) && !loaded(RULES) && !loaded(BASE_CONFIG)) {
    warn(
      `theme "${theme}" loads Bootstrap's variables and not its rules, so the site has no Bootstrap: `
      + `no grid, no buttons, no forms.\n`
      + `  missing from the compiled bundle: Bootstrap's rules (../bootstrap/rules)\n`
      + `  the fix: add \`@use '../bootstrap/rules';\` to themes/${theme}/_theme.scss, right under \`@use 'config' as *;\`\n`
      + `  contract: docs/shared/theming.md`,
    );
    return { theme, lane: 'rules', missing: ['../bootstrap/rules'] };
  }

  const missing = SENTINELS.filter((sentinel) => !css.includes(sentinel.selector));
  if (missing.length === 0) return null;

  const lane = css.includes(OWN_BOOTSTRAP) ? 'floor' : 'hatch';
  const fix = lane === 'hatch'
    ? `add \`@forward 'omega:theme';\` as the FIRST line of themes/${theme}/_theme.scss`
    : `import classy's token-pure floor EARLY in themes/${theme}/_theme.scss: ${missing.map((sentinel) => `@import '../classy/css/${sentinel.partial}';`).join(' ')}`;

  warn(
    `theme "${theme}" skips the CSS fall-through contract — framework pages (auth, account, legal) `
    + `will render UNSTYLED omega-* markup.\n`
    + `  missing from the compiled bundle: `
    + `${missing.map((sentinel) => `${sentinel.selector} (${sentinel.partial} → ${sentinel.surface})`).join(', ')}\n`
    + `  the missing piece: the ${lane === 'hatch' ? 'inheritance hatch (this theme ships no Bootstrap of its own)' : 'vocabulary floor (this theme ships its own Bootstrap)'}\n`
    + `  the fix: ${fix}\n`
    + `  contract: docs/shared/theming.md § "CSS fall-through — the two lanes"`,
  );

  return { theme, lane, missing: missing.map((sentinel) => sentinel.selector) };
}

module.exports = { checkThemeVocabulary };
