export default() => ({
  // An admin may pass `uid` to refresh at the provider on a user's behalf; no default, so
  // a set value means the caller passed one
  uid: { type: 'string' },
  provider: { type: 'string', required: true },
  // The linked account's identity id; optional while the user holds one account
  // of the provider, required once it holds several
  id: { type: 'string' },
});
