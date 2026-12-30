/**
 * The built-in MCP tools for users: the caller's account and subscription, and the admin's user list, sync and update.
 */
module.exports = [
  {
    name: 'get_user',
    description: 'Get the currently authenticated user info. To look up a specific user, use list_users with their uid or email instead (admin only).',
    role: 'user',
    method: 'GET',
    path: '/omega/user',
    annotations: { title: 'Get authenticated user info', readOnlyHint: true },
  },
  {
    name: 'get_subscription',
    description: 'Get subscription info for a user. Defaults to the authenticated user, or pass a uid to look up another user (admin only).',
    role: 'user',
    method: 'GET',
    path: '/omega/user/subscription',
    annotations: { title: 'Get subscription info', readOnlyHint: true },
  },
  {
    name: 'sync_users',
    description: 'Sync user data across systems (marketing contacts, etc). Processes users in batches.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/users/sync',
    annotations: { title: 'Sync users across systems', readOnlyHint: false, destructiveHint: false, openWorldHint: true },
  },
  {
    name: 'list_users',
    description: 'List users (newest first) with the Firebase Auth join the client cannot read: providers, disabled flag, email verification, last sign-in. Supports email/uid prefix search and cursor pagination. With uid or email it reads that one user, with the whole stored record but no API key and no token.',
    role: 'admin',
    method: 'GET',
    path: '/omega/admin/users',
    annotations: { title: 'List users with auth records', readOnlyHint: true },
  },
  {
    name: 'update_user',
    description: 'Change a user\'s plan, the day it ends or their roles, or turn their account off and on. Only the fields sent change. A plan given here counts at once, a cancelled one too, and charges nothing: somebody who pays goes on paying for the old plan, and the payment service\'s next event sets it back. disabled: true ends the sign-in, the open sessions and the API key at once, false gives them back. plan: "basic" and disabled: true are refused while a payment service still charges the user: call cancel_subscription first.',
    role: 'admin',
    method: 'PUT',
    path: '/omega/admin/users',
    annotations: { title: 'Change a user\'s plan, roles or sign-in', readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
];
