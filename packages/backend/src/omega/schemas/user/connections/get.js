export default() => ({
  // `status` honors an admin's `uid`; `authorize` refuses it by name. Keep the field
  // declared and with no default: an undeclared key is stripped, so a stale caller's
  // value would never reach that 400.
  uid: { type: 'string' },
  provider: { type: 'string', required: true },
  // `status` only: the linked account's identity id. Without it, a user holding
  // several accounts of the provider gets every one listed
  id: { type: 'string' },
  action: { type: 'string', default: 'authorize', enum: ['authorize', 'status'] },
  // Where the callback page lands after this connect; absent means the page keeps its own
  // default. The VALUE rule (a path on this site, else a 400) lives in `_context.js`.
  returnUrl: { type: 'string' },
  redirect: { type: 'boolean', default: true },
  removeInvalidTokens: { type: 'boolean', default: true },
});
