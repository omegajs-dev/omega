// Libraries
import authPages from '__main_assets__/js/libs/auth/index.js';
import omega from '@omega.js/web/runtime';
import { WAKEUP_ROUTE } from '@omega.js/client/modules/request.js';

// Module
export default () => {
  return new Promise(async function (resolve, reject) {
    // Warm the backend the moment the page loads: the page after a sign-in tells it
    // so (`/omega/user/activity`), and that POST would hit a cold function.
    // Fire-and-forget and unauthenticated: the backend answers a wakeup
    // before it loads a route or authenticates.
    omega.request(WAKEUP_ROUTE, { wakeup: true });

    await authPages();

    // Resolve
    return resolve();
  });
}
