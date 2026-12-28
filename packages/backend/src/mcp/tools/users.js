/**
 * The built-in MCP tools for users: the caller's account and subscription, and the admin's user list, sync and disable.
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
    name: 'set_user_disabled',
    description: 'Disable or re-enable a user account at the Firebase Auth level. Disabling blocks sign-in and revokes refresh tokens (live sessions end at their next token refresh); disabled: false re-enables. Read the flag back via list_users.',
    role: 'admin',
    method: 'POST',
    path: '/omega/admin/users/disable',
    annotations: { title: 'Disable or re-enable a user', readOnlyHint: false, destructiveHint: false, idempotentHint: true },
  },
];
