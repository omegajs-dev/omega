/** `searchableSite(search)`: the built pages of a site whose own top bar data asks for a search box, by their address. */
const path = require('node:path');
const { writeTree } = require('@omega.js/web/test');
const { buildSite, miniData } = require('./build.js');

/**
 * @param {{action?: string, name?: string, placeholder?: string}} search - The `search` of the site's `topbar.json`.
 * @returns {Promise<Map<string, string>>}
 */
function searchableSite(search) {
  const site = writeTree({ 'src/_includes/backend/sections/topbar.json': JSON.stringify({ search }) }, 'omega-searchable-site-');
  return buildSite(path.join(site, 'src'), miniData, {}, 'searchable-site');
}

module.exports = { searchableSite };
