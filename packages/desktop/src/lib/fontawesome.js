// FontAwesome: the icon server behind every `<i class="fa-solid fa-play">` a renderer
// shows. Roots, best first: OMEGA_FONTAWESOME_ROOT, the brand's own Pro install, the
// free floor (docs/desktop/fontawesome.md). Pro is never a dependency of this package:
// its license forbids it.
//
// Lookups are sanitized, so the IPC channel can never read outside the icon
// directories. What a valid name or style is lives in @omega.js/client's icon-core, the
// module web's build uses too.

const path = require('path');
const jetpack = require('fs-jetpack');
const {
  PACKAGES,
  isValidIconName,
  isValidStyle,
  injectSvgAttributes,
  candidateRelPaths,
  buildAliasMap,
} = require('@omega.js/client/modules/icon-core.js');

const LoggerLite = require('./logger-lite.js');
const ipc = require('./ipc.js');

const logger = new LoggerLite('fontawesome');

const fontawesome = {
  _initialized: false,
  _omega: null,
  _roots: [],
  _aliasMap: null,
  _cache: new Map(),

  initialize(omega) {
    if (fontawesome._initialized) {
      return;
    }

    fontawesome._omega = omega;
    fontawesome._roots = fontawesome._resolveRoots();

    fontawesome._registerIpc();

    fontawesome._initialized = true;
  },

  // The icon package roots ({svgs,metadata} live under each), best first. The order
  // after the env root is icon-core's PACKAGES, the chain web builds use too. The free
  // set stays in under a brand set, so a partial Pro supply never loses an icon.
  _resolveRoots({ env = process.env } = {}) {
    const roots = [];

    const envRoot = env.OMEGA_FONTAWESOME_ROOT;
    if (envRoot) {
      if (jetpack.exists(path.join(envRoot, 'svgs')) === 'dir') {
        logger.log(`brand icon set active — OMEGA_FONTAWESOME_ROOT=${envRoot}`);
        roots.push(envRoot);
      } else {
        logger.warn(`OMEGA_FONTAWESOME_ROOT has no svgs/ dir — ignored (${envRoot}).`);
      }
    }

    for (const pkg of PACKAGES) {
      try {
        const root = path.dirname(require.resolve(`${pkg}/package.json`));
        if (roots.length === 0 && pkg === PACKAGES[0]) {
          logger.log('Font Awesome Pro npm set active.');
        }
        roots.push(root);
      } catch (e) {
        // Pro is brand-supplied and usually absent; a missing FREE set is
        // a real problem.
        if (pkg === PACKAGES[PACKAGES.length - 1]) {
          logger.warn(`${pkg} not resolvable — icon lookups may return null.`);
        }
      }
    }

    if (roots.length === 0) {
      logger.warn('no Font Awesome set resolvable — icon lookups will return null.');
    }
    return roots;
  },

  _registerIpc() {
    if (!ipc._initialized) {
      return;
    }

    ipc.handle('desktop:fontawesome:get', ({ name, style } = {}) => ({
      svg: fontawesome.get(name, style),
    }));
  },

  // Resolve an icon to its inline-SVG string ('play' → '<svg …>…</svg>').
  // Unknown names, invalid slugs, and unknown styles all return null — a
  // missing icon is a content problem, not a crash.
  get(name, style = 'solid') {
    if (!isValidIconName(name) || !isValidStyle(style)) {
      return null;
    }

    const key = `${style}/${name}`;
    if (fontawesome._cache.has(key)) {
      return fontawesome._cache.get(key);
    }

    const svg = fontawesome._read(name, style)
      || fontawesome._read(fontawesome._alias(name), style);
    if (!svg) {
      logger.warn(`unknown icon '${key}'.`);
    }

    fontawesome._cache.set(key, svg);
    return svg;
  },

  has(name, style = 'solid') {
    return fontawesome.get(name, style) !== null;
  },

  // Read one icon through icon-core's candidate order (style dir, then the
  // brands fallback), across the root chain best-first. Null name (no
  // alias) or no resolved roots → null.
  _read(name, style) {
    if (!name) {
      return null;
    }
    for (const root of fontawesome._roots) {
      for (const rel of candidateRelPaths(name, style)) {
        const raw = jetpack.read(path.join(root, 'svgs', rel), 'utf8');
        if (raw) {
          return injectSvgAttributes(raw);
        }
      }
    }
    return null;
  },

  // Alias slug → canonical slug from the richest metadata in the root
  // chain, built once per app run ('search' → 'magnifying-glass').
  _alias(name) {
    if (!fontawesome._aliasMap) {
      let map = new Map();
      for (const root of fontawesome._roots) {
        const raw = jetpack.read(path.join(root, 'metadata', 'icon-families.json'), 'utf8');
        if (!raw) {
          continue;
        }
        try {
          map = buildAliasMap(JSON.parse(raw));
        } catch (e) {
          logger.warn('could not parse icon-families.json — aliases disabled.');
        }
        break;
      }
      fontawesome._aliasMap = map;
    }
    return fontawesome._aliasMap.get(name) || null;
  },

  // Tear down IPC + caches (idempotent).
  disable() {
    if (ipc._initialized) {
      ipc.unhandle('desktop:fontawesome:get');
    }
    fontawesome._cache.clear();
    fontawesome._aliasMap = null;
    fontawesome._initialized = false;
  },
};

module.exports = fontawesome;
