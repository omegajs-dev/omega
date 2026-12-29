/**
 * The file POST /admin/posts writes, the template filled, and the front matter PUT changes in
 * it. Every value is written as YAML here, so no sign a caller or an AI puts in one can break
 * the post.
 */
const { isDeepStrictEqual } = require('node:util');
const jetpack = require('fs-jetpack');
const powertools = require('node-powertools');
const { parseDocument, stringify } = require('yaml');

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
 * One field of a post as YAML. The title and the description are prose, so they are always in quotes.
 * @param {string} name - The field.
 * @param {*} value - Its value, as yamlValue() takes it.
 * @returns {string}
 */
function fieldValue(name, value) {
  return ['title', 'description'].includes(name) ? JSON.stringify(value) : yamlValue(value);
}

/**
 * A new post as its file holds it.
 * @param {object} data - The request's data, its own values filled in. It is not changed.
 * @returns {string} The front matter and the body.
 */
function renderPost(data) {
  const fields = ['layout', 'title', 'description', 'author', 'id', 'tags', 'categories', 'source'];

  return powertools.template(POST_TEMPLATE, {
    ...Object.fromEntries(fields.map((name) => [name, fieldValue(name, data[name])])),
    body: data.body,
  });
}

/**
 * A post's front matter with other values under `post:`, and every other sign as it was: a
 * comment, an order, a quote somebody chose.
 * @param {string} frontmatter - The text, as readPostFile() answers it.
 * @param {Object<string, *>} fields - Each value by its field. `null` takes the field out, and the value it has already changes nothing.
 * @returns {string} The text.
 */
function editFrontMatter(frontmatter, fields) {
  return Object.entries(fields).reduce((text, [name, value]) => editField(text, name, value), frontmatter);
}

// One field of editFrontMatter(). The parser says where each part of the text stands
function editField(text, name, value) {
  const parsed = parseDocument(text);
  const { key: postKey, value: post } = parsed.contents.items.find(({ key }) => key.value === 'post');
  const field = post.items.find(({ key }) => key.value === name);

  if (isSame(parsed.toJS().post[name], value)) {
    return text;
  }

  // In braces a comma or a bracket ends a plain text, so all of it stands in quotes
  const written = post.flow ? JSON.stringify(value) : fieldValue(name, value);

  if (!field) {
    return withNewField(text, { postKey, post }, `${name}: ${written}`);
  }

  const { head, tail } = aroundValue(text, field);

  // The last field of all stays as an empty one, or `post:` would hold nothing
  if (value === null && !post.flow && post.items.length > 1) {
    const before = head.slice(0, head.lastIndexOf('\n', field.key.range[0]));
    const next = tail.indexOf('\n');

    return `${before}${next === -1 ? '' : tail.slice(next)}`;
  }

  return `${head}${written}${tail}`;
}

// Whether a field says the value already, as a person reads it: 2026 and "2026" are one title, a
// single tag and a list of it one list, and nothing is an empty text
function isSame(stored, value) {
  if (Array.isArray(value)) {
    return isDeepStrictEqual([].concat(stored ?? []).map(String), value.map(String));
  }

  return String(stored ?? '').trim() === String(value ?? '').trim();
}

// The text before a field's value and after it. A value that stands on lines of its own, as a list
// does, gives its place to one on the field's own line, and a comment above it stays where it is
function aroundValue(text, { key, value }) {
  const colon = text.indexOf(':', key.range[1]) + 1;
  const [start, end] = value.range;
  // An anchor or a tag before the value is part of what a person wrote around it
  const [marks] = /^(?:\s*[&!]\S+)*/.exec(text.slice(colon, start));
  const gap = text.slice(colon + marks.length, start);
  const isBelow = gap.includes('\n');
  const rest = text.slice(start + text.slice(start, end).trimEnd().length);

  return {
    head: `${text.slice(0, colon + marks.length)}${isBelow ? ' ' : gap || ' '}`,
    tail: `${isBelow ? gap.trimEnd() : ''}${/^[^\s,}]/.test(rest) ? ' ' : ''}${rest}`,
  };
}

// A new field stands at the top of `post:`, indented as the fields under it
function withNewField(text, { postKey, post }, line) {
  if (post.flow) {
    const inside = post.range[0] + 1;

    return `${text.slice(0, inside)} ${line},${text.slice(inside)}`;
  }

  const [first] = post.items[0].key.range;
  const indent = text.slice(text.lastIndexOf('\n', first) + 1, first);
  const top = text.indexOf('\n', postKey.range[1]) + 1;
  const lineEnd = text[top - 2] === '\r' ? '\r\n' : '\n';

  return `${text.slice(0, top)}${indent}${line}${lineEnd}${text.slice(top)}`;
}

module.exports = { renderPost, editFrontMatter };
