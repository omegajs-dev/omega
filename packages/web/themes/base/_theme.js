// A theme module: the host calls the default export with { omega, options }.
// Base ships structure and no behavior. This file exists so the import
// `core/js/main.js` makes of `__theme__/_theme.js` always resolves: every theme
// chain ends here, so a theme that carries no js still builds. A theme with
// behavior ships its own `_theme.js` and wins the walk ahead of this one.
export default async function ({ omega, options }) {}
