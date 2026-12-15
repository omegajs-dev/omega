/**
 * Build-time icon inlining, the build half of the ONE icon system
 * (docs/shared/icons.md): fills every empty `<i>` in the RENDERED page whose
 * classes name an icon with that icon's SVG.
 *
 * The markup must stay BYTE-IDENTICAL to what @omega.js/client's icon-renderer
 * produces, and its `data-omega-fa` stamp tells the runtime watcher
 * (runtime/icons.js) this element is done. A name with no file is left EMPTY and
 * marked `data-omega-icon-missing`: never a crash, never a wrong glyph.
 */

const { parseIconClasses, isValidIconName, isValidStyle, injectSvgAttributes } = require('@omega.js/client/modules/icon-core.js');

// Only EMPTY <i> elements are icons. An `<i>` with content is emphasis (or an
// icon a previous pass already filled), and neither is this pass's business.
const EMPTY_I_PATTERN = /<i\b([^>]*)><\/i>/gi;
const CLASS_ATTR_PATTERN = /(?:^|\s)class="([^"]*)"/i;

/**
 * Inline every icon a rendered page names.
 *
 * @param {string} html - the rendered page
 * @param {function(string, string): (string|null)} load - (name, style) → raw SVG
 * @param {function(string)} [onMissing] - called with `<style>/<name>` per unresolved icon
 * @returns {string} the page with its icons inlined
 */
function inlineIcons(html, load, onMissing) {
  return String(html).replace(EMPTY_I_PATTERN, (tag, attrs) => {
    if (attrs.includes('data-omega-fa=')) return tag;

    const classAttr = CLASS_ATTR_PATTERN.exec(attrs);
    if (!classAttr) return tag;

    const parsed = parseIconClasses(classAttr[1].split(/\s+/).filter(Boolean));
    if (!parsed || !isValidIconName(parsed.name) || !isValidStyle(parsed.style)) return tag;

    const key = `${parsed.style}/${parsed.name}`;
    const svg = load(parsed.name, parsed.style);
    if (!svg) {
      if (onMissing) onMissing(key);
      return `<i${attrs} data-omega-fa="${key}" data-omega-icon-missing="${key}"></i>`;
    }

    return `<i${attrs} data-omega-fa="${key}">${injectSvgAttributes(svg)}</i>`;
  });
}

module.exports = { inlineIcons };
