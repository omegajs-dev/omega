// The framework's smoke cases over this target's production build, which
// `npx omega test` runs first: pages written, a themed 404, the main bundle on
// disk, every internal link resolving, every page auditing clean.
const { smokeCases } = require('@omega.js/web/test');

smokeCases();
