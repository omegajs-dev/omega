// Libraries
import authPages from '__main_assets__/js/libs/auth/index.js';
import omega from '@omega.js/web/runtime';
import { WAKEUP_ROUTE } from '@omega.js/client/modules/request.js';

// Module
export default () => {
  return new Promise(async function (resolve, reject) {
    // Warm the backend the moment the page loads: the `/omega/user/signup` POST
    // that ends this flow is the visitor's first real hit, and a cold function is
    // a wait of many seconds. Fire-and-forget and unauthenticated: the backend
    // answers a wakeup before it loads a route or authenticates.
    omega.request(WAKEUP_ROUTE, { wakeup: true });

    await authPages();

    // Resolve
    return resolve();
  });
}
