/**
 * Who may call a route. A guard throws a coded refusal, which the request pipeline answers,
 * so a route asks in one line before it does anything else.
 */
const { errorWithCode } = require('@omega.js/client/modules/error-with-code.js');

/**
 * Let an admin alone through, in every environment.
 *
 * @param {object} user - The caller, the `User` the pipeline resolved.
 * @throws {Error} A `code: 401` error for a signed-out caller, a `code: 403` one for anybody but an admin.
 */
function requireAdmin(user) {
  if (!user.authenticated) {
    throw errorWithCode('Authentication required', 401);
  }

  if (!user.roles.admin) {
    throw errorWithCode('Admin access required', 403);
  }
}

module.exports = { requireAdmin };
