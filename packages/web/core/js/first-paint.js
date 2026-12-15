/**
 * First-paint script: the one seam that runs BEFORE the main bundle, a deferred
 * module of its own loaded from core/head.html.
 *
 * It starts the motion engine when the DOM is ready. Behind the main bundle,
 * every `[data-omega-reveal]` would stay invisible for the whole download: a
 * blank hero on a cold cache.
 *
 * KEEP THIS SMALL, and never import `@omega.js/client` itself here: it would drag
 * the whole runtime in and rebuild that problem. The motion subpath is
 * standalone by design.
 */
import { createMotion } from '@omega.js/client/modules/motion.js';

const motion = createMotion();

// start() owns its own timing: it scans immediately when the DOM is parsed
// (which, for a deferred module, is now) and defers to DOMContentLoaded if the
// document is somehow still loading. It is idempotent, and a MutationObserver
// picks up anything rendered later.
motion.start();

// Handed to the web runtime, which adopts it as `omega.motion` for
// programmatic access (omega.motion.scan(el)). One engine per page: the
// runtime adopts this instance rather than starting a second.
window.__omegaMotion = motion;
