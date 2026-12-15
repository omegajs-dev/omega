// Public test API: what a brand's web suites load. It passes on everything
// devkit's door exports (describe, test and the helpers) and adds `require`, `casePage`,
// `PAGE_CONFIG`, `loadModule` and `smokeCases`; a suite checks with node:assert/strict:
// const { describe, test, casePage, PAGE_CONFIG } = require('@omega.js/web/test');
// `test`, `it`, `before`, `beforeEach` skip a case when `casePage()` finds no Chrome (devkit's missing-app).
import './own-home.js';
import { createRequire } from 'node:module';
import * as devkit from '@omega.js/devkit/test';
import { skipMissingApp } from '@omega.js/devkit/test/missing-app';

// The framework's own module context: a brand cannot resolve its dependencies.
const frameworkRequire = createRequire(import.meta.url);

export * from '@omega.js/devkit/test';
export const { test, it, before, beforeEach } = skipMissingApp(devkit);
export { frameworkRequire as require };
export { PAGE_CONFIG } from '@omega.js/devkit/test/page-config';
export { casePage } from './case-page.js';
export { loadModule } from './load-module.js';
export { smokeCases } from './smoke.js';
