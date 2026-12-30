/**
 * Schema for PUT /admin/users
 * All fields optional except uid, and the route refuses a call that sends none of them.
 * Each description is also the update_user MCP tool's (routeInputSchema()).
 */
import { ROLES } from '../../../routes/admin/users/utils.js';

export default() => ({
  uid: { type: 'string', required: true, description: 'The account to change, by its UID' },
  disabled: { type: 'boolean', description: 'true turns the account off: its sign-in, its open sessions and its API key. false turns it on again. true is refused while a payment service still charges the account: cancel its plan first' },
  plan: { type: 'string', description: 'The ID of a plan the brand sells by subscription, or "basic". It counts at once. "basic" is refused while a payment service still charges the account: cancel its plan first' },
  expires: { type: 'string', description: 'When the plan ends, with its time and offset (e.g. "2027-01-31T23:59:59Z")' },
  // Open, so that a role omega does not know reaches the route's refusal: a declared key's
  // unknown neighbor is stripped
  roles: { type: 'object', description: `The roles that change, each true or false, and one that is not named stays: ${ROLES.join(', ')}` },
});
