/**
 * Production HTML minification, as an Eleventy transform. JSON-LD, inline
 * scripts and IE conditional comments are extracted first and restored after,
 * because @minify-html/node can mangle the first two and strips the third.
 *
 * Ordinary comments go FIRST, scanning left to right: a `<script` inside a
 * comment is comment text, and a `<!--` inside a script is script text. The
 * extraction regexes alone cannot tell, and the minifier then eats tags.
 *
 * A page that fails to minify, or loses a placeholder, ships whole and
 * unminified: never a failed build.
 */
const { minify } = require('@minify-html/node');
const esbuild = require('esbuild');
const { BROWSER_TARGET } = require('@omega.js/devkit/browser-floor');

// The option set. minify_js stays OFF: inline scripts are
// extracted and esbuild-minified instead (minify-html's JS pass is buggy).
const MINIFY_OPTIONS = {
  keep_closing_tags: false,
  keep_comments: false,
  keep_html_and_head_opening_tags: false,
  keep_spaces_between_attributes: false,
  keep_ssi_comments: false,
  minify_css: true,
  minify_js: false,
  remove_bangs: false,
  remove_processing_instructions: false,
};

const JSON_LD_REGEX = /<script[^>]*type=(?:["']?application\/ld\+json["']?)[^>]*>([\s\S]*?)<\/script>/gi;
// Inline scripts only: no src attribute, not JSON-LD (already extracted)
const INLINE_SCRIPT_REGEX = /<script(?![^>]*type=(?:["']?application\/ld\+json["']?))(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi;
const CONDITIONAL_COMMENT_REGEX = /<!--\[if[\s\S]*?<!\[endif\]-->/gi;
// One left-to-right scan: whichever of a comment, a script or a style starts
// first owns everything up to its own close. Conditional comments are not
// ordinary comments (the lookahead leaves them for step 3).
const COMMENT_OR_RAW_TEXT_REGEX = /<!--(?!\[if)[\s\S]*?-->|<script\b[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>/gi;

/**
 * Drop every ordinary HTML comment, leaving script and style bodies alone.
 * @param {string} html
 * @returns {string}
 */
function stripComments(html) {
  return html.replace(COMMENT_OR_RAW_TEXT_REGEX, (match) => (match.startsWith('<!--') ? '' : match));
}

/**
 * Replace every regex match with an indexed placeholder token.
 * @param {string} html
 * @param {RegExp} regex
 * @param {string} token - placeholder stem, e.g. 'JSON_LD'
 * @param {function} capture - (match, ...groups) → string stored for restore
 * @returns {{ content: string, extracted: string[] }}
 */
function extract(html, regex, token, capture) {
  const extracted = [];
  const content = html.replace(regex, (...args) => {
    extracted.push(capture(...args));
    return `__OMEGA_${token}_${extracted.length - 1}__`;
  });
  return { content, extracted };
}

/**
 * Swap placeholder tokens back for their stored strings.
 * @param {string} html
 * @param {string} token
 * @param {string[]} extracted
 * @returns {string}
 */
function restore(html, token, extracted) {
  return extracted.reduce((content, block, index) => {
    const placeholder = `__OMEGA_${token}_${index}__`;
    if (!content.includes(placeholder)) {
      // The minifier ate the placeholder (a comment or raw-text context we
      // failed to see swallowed it), so the page cannot be trusted: throw, and
      // minifyHtml() ships it unminified rather than truncated (#762)
      throw new Error(`minify-html lost ${placeholder}`);
    }
    return content.replace(placeholder, () => block);
  }, html);
}

/**
 * Minify one rendered HTML page. Synchronous — mounted directly as an
 * Eleventy transform.
 * @param {string} html
 * @returns {string} minified page (or the input verbatim if minification throws)
 */
function minifyHtml(html) {
  try {
    // 0. Ordinary comments out for good (keep_comments is off anyway), so no
    //    extraction below can match markup a comment merely talks about
    const stripped = stripComments(html);

    // 1. JSON-LD out (minified as JSON, not HTML)
    const jsonLd = extract(stripped, JSON_LD_REGEX, 'JSON_LD', (match, body) => {
      try {
        return `<script type=application/ld+json>${JSON.stringify(JSON.parse(body))}</script>`;
      } catch (error) {
        return match;
      }
    });

    // 2. Inline scripts out (esbuild-minified; attributes preserved)
    const scripts = extract(jsonLd.content, INLINE_SCRIPT_REGEX, 'SCRIPT', (match, attrs, body) => {
      if (!body.trim()) {
        return match;
      }
      try {
        const minified = esbuild.transformSync(body, { minify: true, target: BROWSER_TARGET }).code.trimEnd();
        return `<script${attrs}>${minified}</script>`;
      } catch (error) {
        return match;
      }
    });

    // 3. IE conditional comments out (keep_comments: false would eat them)
    const conditionals = extract(scripts.content, CONDITIONAL_COMMENT_REGEX, 'IE_COMMENT', (match) => match);

    let minified = minify(Buffer.from(conditionals.content), MINIFY_OPTIONS).toString();

    minified = restore(minified, 'IE_COMMENT', conditionals.extracted);
    minified = restore(minified, 'SCRIPT', scripts.extracted);
    minified = restore(minified, 'JSON_LD', jsonLd.extracted);
    return minified;
  } catch (error) {
    return html;
  }
}

module.exports = { minifyHtml };
