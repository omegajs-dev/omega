/*
  The self-test fixture: a minimal consumer backend, used ONLY when the framework tests
  itself with OMEGA_TEST_BOOT_PROJECT pointed here (docs/backend/test-boot-layer.md).
  Mirrors a real consumer's src/index.js.
*/
const omega = require('@omega.js/backend');

omega.initialize({});

module.exports = omega.functions;
