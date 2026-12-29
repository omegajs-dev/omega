export default() => ({
  // Refused by name. Keep the field declared and with no default: an undeclared key is
  // stripped, so a caller's value would never reach that 400
  uid: { type: 'string' },
  // Both required, with a 400 of the route's own. The provider comes from the encrypted state
  code: { type: 'string' },
  encryptedState: { type: 'string' },
});
