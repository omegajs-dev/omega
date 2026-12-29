/**
 * Production HTML minification, as an Eleventy transform. JSON-LD, inline
 * scripts and IE conditional comments are taken out first and put back after,
 * because @minify-html/node can mangle the first two and strips the third.
 *
 * The page's one reader (page-tags.js) says what is a comment or a script: one
 * that stands in an attribute is that attribute's value, a `<script` inside a
 * comment is comment text, and a `<!--` inside a script is script text.
 *
 * A page that fails to minify, or loses a placeholder, ships whole and
 * unminified: never a failed build.
 */
const { minify } = require('@minify-html/node');
const esbuild = require('esbuild');
const { BROWSER_TARGET } = require('@omega.js/devkit/browser-floor');
const { scriptJson } = require('@omega.js/client/modules/script-json.js');
const { attributesOf, mapTextBlocks } = require('./page-tags.js');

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

const JSON_LD_TYPE = 'application/ld+json';

// The types a browser runs as code. A script of any other type holds data, such as a JSON list,
// which esbuild takes for code with no effect and drops.
const CODE_TYPES = ['', 'module', 'text/javascript', 'application/javascript'];

// A `<script` after one of these makes a browser read past the script's own end. esbuild writes
// the `<` a page had as a code plain again, and takes care of `</script` alone.
const COMMENT_OPENING = /<!--/g;

// Tested on one whole comment, never searched for in a page
const CONDITIONAL_COMMENT = /^<!--\[if[\s\S]*<!\[endif\]-->$/i;

/** The word that stands in for one extracted block while the page is minified. */
function placeholderOf(index) {
  return `__OMEGA_BLOCK_${index}__`;
}

/**
 * Make one script of a page small: JSON-LD as JSON, code with esbuild and its opening
 * tag as it was.
 * @param {string} script - the whole element
 * @param {string} tag - its opening tag
 * @param {string} type - its type in lower case, '' for none
 * @returns {string} the script as it came when it holds other data, is empty or cannot be parsed
 */
function minifyScript(script, tag, type) {
  const body = script.slice(tag.length, script.lastIndexOf('</'));

  try {
    if (type === JSON_LD_TYPE) {
      return `<script type=${JSON_LD_TYPE}>${scriptJson(JSON.parse(body))}</script>`;
    }
    if (!CODE_TYPES.includes(type) || !body.trim()) {
      return script;
    }

    const minified = esbuild.transformSync(body, { minify: true, target: BROWSER_TARGET }).code.trimEnd();
    return `${tag}${minified.replace(COMMENT_OPENING, '\\u003c!--')}</script>`;
  } catch (error) {
    return script;
  }
}

/**
 * Drop a page's ordinary comments for good (keep_comments is off anyway), and put a
 * placeholder where each block stood that the minifier must not see.
 * @param {string} html
 * @returns {{ content: string, extracted: string[] }} the page, and each block as it goes back
 */
function extract(html) {
  const extracted = [];
  const hold = (block) => {
    extracted.push(block);
    return placeholderOf(extracted.length - 1);
  };

  const content = mapTextBlocks(html, (block, element, tag) => {
    if (!element) {
      return CONDITIONAL_COMMENT.test(block) ? hold(block) : '';
    }
    if (element !== 'script') {
      return block;
    }

    const attributes = new Map(attributesOf(tag));
    const type = (attributes.get('type') ?? '').trim().toLowerCase();
    return type === JSON_LD_TYPE || !attributes.has('src') ? hold(minifyScript(block, tag, type)) : block;
  });

  return { content, extracted };
}

/**
 * Swap the placeholders back for their blocks.
 * @param {string} html
 * @param {string[]} extracted
 * @returns {string}
 */
function restore(html, extracted) {
  return extracted.reduce((content, block, index) => {
    const placeholder = placeholderOf(index);
    if (!content.includes(placeholder)) {
      // The minifier ate the placeholder (a comment or raw-text context we
      // failed to see swallowed it), so the page cannot be trusted: throw, and
      // minifyHtml() ships it unminified rather than truncated
      throw new Error(`minify-html lost ${placeholder}`);
    }
    return content.replace(placeholder, () => block);
  }, html);
}

/**
 * Minify one rendered HTML page. Synchronous: mounted directly as an
 * Eleventy transform.
 * @param {string} html
 * @returns {string} minified page (or the input verbatim if minification throws)
 */
function minifyHtml(html) {
  try {
    const { content, extracted } = extract(html);

    return restore(minify(Buffer.from(content), MINIFY_OPTIONS).toString(), extracted);
  } catch (error) {
    return html;
  }
}

module.exports = { minifyHtml };
