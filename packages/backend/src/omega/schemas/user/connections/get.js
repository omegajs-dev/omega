export default() => ({
  // An admin may pass `uid` to check at the provider on a user's behalf
  uid: { type: 'string' },
  provider: { type: 'string', required: true },
  // The linked account's identity id. Without it, a user holding several
  // accounts of the provider gets every one listed
  id: { type: 'string' },
  // The authorize route's alone, refused here by name. Keep the field declared: an
  // undeclared key is stripped, so a caller's value would never reach that 400
  returnUrl: { type: 'string' },
  removeInvalidTokens: { type: 'boolean', default: true },
});
