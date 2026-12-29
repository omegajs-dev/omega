/**
 * The file POST /admin/posts writes: the template, filled. Every value of its front matter is
 * written as YAML here, so no sign a caller or an AI puts in one can break the post.
 */
const jetpack = require('fs-jetpack');
const powertools = require('node-powertools');
const { stringify } = require('yaml');

const POST_TEMPLATE = jetpack.read(`${__dirname}/templates/post.html`);

/**
 * One front matter value. A text stands plain where YAML reads that same text back, and in
 * quotes where it would not (`a: b`, `yes`, `2026-01-01`). JSON is YAML, so it is the quotes.
 * @param {*} value - A text, a number, a list or null.
 * @returns {string} The value on one line. Undefined stays undefined.
 */
function yamlValue(value) {
  if (typeof value !== 'string') {
    return JSON.stringify(value);
  }

  // The website's build reads YAML 1.1, where more words than in 1.2 are no text
  const written = stringify(value, { compat: 'yaml-1.1', lineWidth: 0 }).trimEnd();

  return written === value ? value : JSON.stringify(value);
}

/**
 * A new post as its file holds it.
 * @param {object} data - The request's data, its own values filled in. It is not changed.
 * @returns {string} The front matter and the body.
 */
function renderPost(data) {
  return powertools.template(POST_TEMPLATE, {
    layout: yamlValue(data.layout),
    // Prose, so these two are always in quotes
    title: JSON.stringify(data.title),
    description: JSON.stringify(data.description),
    author: yamlValue(data.author),
    id: yamlValue(data.id),
    tags: yamlValue(data.tags),
    categories: yamlValue(data.categories),
    source: yamlValue(data.source),
    body: data.body,
  });
}

module.exports = { renderPost };
