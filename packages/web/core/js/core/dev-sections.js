// The dev palette's section registry: a page hands the palette controls that only
// make sense on that page, so it never grows dev chrome of its own. Order does
// not matter, since the palette renders on OPEN. Register from inside a
// `@dev-only` block ONLY, or this module ships to production.
//
// No window global: esbuild's `splitting: true` puts a module two entry points
// reach into the shared chunk, so the palette and the page see ONE registry.

// id → definition. A Map because re-registering an id must REPLACE, not stack.
const sections = new Map();

/**
 * Register one page-scoped palette section.
 *
 * @param {string} id - Stable id. Reusing the id of a palette built-in (e.g.
 *   `personas`) merges into that section rather than repeating its heading.
 * @param {object} definition
 * @param {string} definition.title - Heading, used only when the id is new.
 * @param {() => boolean} [definition.appliesTo] - Page condition, evaluated
 *   when the panel opens. Omitted means "everywhere".
 * @param {(doc: Document) => Node} definition.buildNode - Builds the controls.
 */
export function registerDevSection(id, definition) {
  // A section with no id cannot merge and a section with no builder renders
  // nothing — both are typos in a caller, not states a running page reaches.
  if (!id || typeof definition?.buildNode !== 'function') {
    throw new Error('[@omega.js/web:dev-sections] a section needs an id and a buildNode(doc)');
  }

  sections.set(id, {
    id,
    title: definition.title || id,
    appliesTo: definition.appliesTo || (() => true),
    buildNode: definition.buildNode,
  });
}

/**
 * Every registered section whose page condition passes, in registration order.
 * @returns {Array<object>}
 */
export function getDevSections() {
  return [...sections.values()].filter((entry) => entry.appliesTo());
}
