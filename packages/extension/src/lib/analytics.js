// The extension's own lifecycle event: `app_launch`, the same one desktop's main
// process fires. Each surface carries its own session, so each counts a launch.
//
// Never add `extension_install` here: the web landing page owns it, since that
// page knows a store visit turned into an install.

// The page contexts that count as a launch. The OPTIONS page is not one:
// opening settings is not launching the extension, and counting it would
// inflate the launch count with a maintenance visit (Ian's ruling).
export const LAUNCH_CONTEXTS = ['popup', 'sidepanel', 'page'];

/**
 * Count this context's launch, when it is a launch context. Never throws at a
 * boot: analytics is a side effect of the surface opening, not a condition of it.
 * @param {object} omega - the page context's Omega instance
 * @returns {void}
 */
export function trackAppLaunch(omega) {
  if (!LAUNCH_CONTEXTS.includes(omega.context)) {
    return;
  }

  try {
    omega.analytics.event('app_launch');
  } catch (e) {
    // The client logs its own failures; a launch is not the place to raise.
  }
}
