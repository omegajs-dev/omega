/**
 * What stands in place of the admin database explorer's table: that its documents load, or why
 * there are none to list.
 */

/** Take the table away while other documents load. */
export function showDocsLoading() {
  const $loading = document.getElementById('docs-loading');
  const $empty = document.getElementById('docs-empty');
  const $table = document.getElementById('docs-table');
  const $footer = document.getElementById('docs-footer');

  if ($loading) $loading.classList.remove('d-none');
  if ($empty) $empty.classList.add('d-none');
  if ($table) $table.classList.add('d-none');
  if ($footer) $footer.classList.add('d-none');
}

/**
 * Take the table away and say why it is.
 * @param {string} message
 */
export function showDocsEmpty(message) {
  const $loading = document.getElementById('docs-loading');
  const $empty = document.getElementById('docs-empty');
  const $table = document.getElementById('docs-table');
  const $footer = document.getElementById('docs-footer');

  if ($loading) $loading.classList.add('d-none');
  if ($table) $table.classList.add('d-none');
  if ($footer) $footer.classList.add('d-none');

  if ($empty) {
    $empty.classList.remove('d-none');
    $empty.textContent = message || 'No documents found';
  }
}
