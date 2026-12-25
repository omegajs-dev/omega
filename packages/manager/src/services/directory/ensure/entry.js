/**
 * Push the brand's directory entry to the parent project's Firestore at
 * brands/{brand.id}: identity plus the blocks the brand declares. An unchanged
 * config performs zero writes.
 *
 * MERGE-write, unlike the server service's replace, on purpose: whatever the hub
 * keeps on the same document survives every push. A section the brand drops from
 * config is still removed, because the write names every section the framework
 * owns, with a value or not.
 */
const { ensureDoc } = require('../../../lib/ensure-doc.js');
const { OWNED_SECTIONS, buildEntry } = require('../lib/blocks.js');

module.exports = async function ensureEntry(context) {
  const { brandConfig } = context;
  const path = `brands/${brandConfig.brand.id}`;
  const desired = buildEntry(brandConfig);

  return ensureDoc(context, {
    path,
    label: `the directory entry ${path} (${Object.keys(desired).join(', ')})`,
    desired,
    fields: OWNED_SECTIONS,
  });
};
