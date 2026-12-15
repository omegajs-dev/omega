/**
 * Initialize Bootstrap Tooltips
 * Finds all elements with data-bs-toggle="tooltip" and initializes them
 *
 * The ONE home: a theme imports it off the core layer, never a copy of its own.
 * `window.bootstrap` is already global when a theme's DOM-ready handler calls it.
 *
 * @param {ParentNode} [$root] - the subtree to scan; markup injected AFTER the
 *   page-load pass (the change-plan modal's feature bullets) passes its own
 *   container so only the new triggers are wired.
 */
export default function initializeTooltips($root = document) {
  const $tooltipTriggers = $root.querySelectorAll('[data-bs-toggle="tooltip"]');

  // If no tooltips found, exit early
  if ($tooltipTriggers.length === 0) {
    return;
  }

  // Log the number of tooltips being initialized
  console.log(`Initializing ${$tooltipTriggers.length} tooltips`);

  // Initialize each tooltip
  $tooltipTriggers.forEach(($el) => {
    new bootstrap.Tooltip($el);
  });
}
