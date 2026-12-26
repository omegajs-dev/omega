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
const { attributesOf, mapTags } = require('./page-tags.js');

// Only EMPTY <i> elements are icons. An `<i>` with content is emphasis (or an
// icon a previous pass already filled), and neither is this pass's business.
const CLOSE = '</i>';

/**
 * Inline every icon a rendered page names in its markup. An `<i>` written in an
 * attribute, a script or a comment is that text, and stays as it is.
 *
 * @param {string} html - the rendered page
 * @param {function(string, string): (string|null)} load - (name, style) → raw SVG
 * @param {function(string)} [onMissing] - called with `<style>/<name>` per unresolved icon
 * @returns {string} the page with its icons inlined
 */
function inlineIcons(html, load, onMissing) {
  const page = String(html);

  return mapTags(page, (tag, element, end) => {
    if (element !== 'i' || page.slice(end, end + CLOSE.length).toLowerCase() !== CLOSE) return tag;

    const attributes = new Map(attributesOf(tag));
    if (attributes.has('data-omega-fa') || !attributes.has('class')) return tag;

    const parsed = parseIconClasses(attributes.get('class').split(/\s+/).filter(Boolean));
    if (!parsed || !isValidIconName(parsed.name) || !isValidStyle(parsed.style)) return tag;

    const key = `${parsed.style}/${parsed.name}`;
    const opened = `${tag.slice(0, -1)} data-omega-fa="${key}"`;
    const svg = load(parsed.name, parsed.style);
    if (!svg) {
      if (onMissing) onMissing(key);
      return `${opened} data-omega-icon-missing="${key}">`;
    }

    return `${opened}>${injectSvgAttributes(svg)}`;
  });
}

module.exports = { inlineIcons };
