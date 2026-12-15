/*
  Initialize
*/
const omega = require('@omega.js/backend');

omega.initialize({
});

/*
  Routes: add custom ones below. The built-in routes (auth, payments,
  newsletters, usage, etc.) are registered automatically by OMEGA Backend.
*/

module.exports = omega.functions;
