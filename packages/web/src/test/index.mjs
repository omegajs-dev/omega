// Public test API: what a brand's web suites load. It passes on everything
// devkit's door exports (describe, test and the helpers) and adds `require`,
// `loadModule` and `smokeCases`; a suite checks with node:assert/strict:
// const { describe, test, loadModule } = require('@omega.js/web/test');
import './own-home.js';
import { createRequire } from 'node:module';

// The framework's own module context: a brand cannot resolve its dependencies.
const frameworkRequire = createRequire(import.meta.url);

export * from '@omega.js/devkit/test';
export { frameworkRequire as require };
export { loadModule } from './load-module.js';
export { smokeCases } from './smoke.js';
