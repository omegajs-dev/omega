/**
 * labels: the cut of an element's own words. Sentry names an element by its place in the page
 * (`body > td.cell[title="..."]`), for a click as for the largest paint, and quotes its
 * `aria-label`, `title` and `alt` there: texts a person reads, an email among them.
 */

// A label where it is quoted, up to the element's next part or its end
const QUOTED_LABEL = /\[(?:aria-label|title|alt)="[\s\S]*?"\](?=\[| > |$)/g;

/**
 * A text without the labels it quotes.
 *
 * @param {string} text - an element's place in the page, or any other text
 * @returns {string}
 */
function withoutLabels(text) {
  return text.replace(QUOTED_LABEL, '');
}

module.exports = { withoutLabels };
