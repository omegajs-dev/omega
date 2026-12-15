/**
 * Runtime icon upgrading, the browser half of the ONE icon system
 * (docs/shared/icons.md). The build inlines every icon the RENDERED page names;
 * this covers an `<i>` a page module builds later, or a class JS changes. Web
 * supplies only the transport: the site's OWN emitted set, one file per icon
 * asked for.
 *
 * Part of the boot runtime, not the `__main_assets__` layer: its imports must
 * resolve the same in the monorepo and in a published install, hence the relative
 * paths.
 */
import { ICONS_DIR, candidateRelPaths } from '@omega.js/client/modules/icon-core.js';
import { siteUrl } from '../core/js/libs/path-prefix.js';
import { createLogger } from '../core/js/libs/logger.js';

const logger = createLogger('icons');

// Where the build shipped the set (icon-core's ICONS_DIR, the same leaf
// @omega.js/devkit/icons emits under): the FA styles the brand's chain
// supplies, plus `flags/` for the second namespace.
export const ICON_BASE = `/assets/${ICONS_DIR}`;

/**
 * The web transport: one icon, from this site's own origin, in icon-core's
 * candidate order (the requested style, then `brands/`). A miss is LOUD in
 * development, because a silently empty box is how a typo reaches production, and
 * silent in production.
 *
 * @param {object} [options]
 * @param {boolean} [options.development] - whether to report misses
 * @returns {function(string, string): Promise<string|null>} (name, style) → SVG text
 */
export function createIconResolver({ development } = {}) {
  return async (name, style) => {
    const misses = [];

    for (const rel of candidateRelPaths(name, style)) {
      const url = siteUrl(`${ICON_BASE}/${rel}`);
      // Sequential by definition: brands/ is only ever asked for when the
      // requested style dir has no such file.
      const response = await fetch(url);
      if (response.ok) return response.text();
      misses.push(`${url} answered ${response.status}`);
    }

    if (development) {
      logger.error(`Missing icon "${style}/${name}" — ${misses.join('; ')}`);
    }
    return null;
  };
}
