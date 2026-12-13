// The NODE half of the fixture (the `default` export condition): an ESM-only
// dependency that needs a require of its own, as yargs-parser does. With an
// `import.meta.url` of `undefined`, `createRequire(import.meta.url)` throws
// ERR_INVALID_ARG_VALUE before a single line of app code runs.
//
// `viaRequire` requires a BUILT-IN, never a file beside this one: in a bundled
// copy a relative path resolves against the bundle's directory, so it would test
// where the output landed instead of whether the require works at all.
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

export const flavor = 'node';
export const fileUrl = import.meta.url;
export const viaRequire = typeof require('node:path').join === 'function';
export const marker = 'ESM_ONLY_FIXTURE_NODE';
