export default() => ({
  // Refused by name. Keep the field declared and with no default: an undeclared key is
  // stripped, so a caller's value would never reach that 400
  uid: { type: 'string' },
  provider: { type: 'string', required: true },
  // Where the callback page lands after this connect; absent means the page keeps its own
  // default. The VALUE rule (a path on this site, else a 400) lives in `_context.js`
  returnUrl: { type: 'string' },
  redirect: { type: 'boolean', default: true },
});
