/**
 * The page half of the live account suite: the account page's own module, loaded once the
 * client is up, as a built page loads it, since it reads the brand's config as it loads.
 */

/** Start the account page. */
export async function start() {
  const { default: startPage } = await import('../../../core/js/pages/dashboard/account/index.js');
  await startPage();
}
