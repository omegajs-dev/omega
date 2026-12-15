// The types of `@omega.js/web/test`: devkit's door, passed on, and the words web
// adds. Every value the door exports is declared here, and no other; the four words
// it wraps (`test`, `it`, `before`, `beforeEach`) keep Node's types.

import type { CasePage } from '@omega.js/devkit/test';

export * from '@omega.js/devkit/test';

// The browser objects a module is loaded over, each optional, in place until the case ends.
interface Browser {
  omega?: any;
  document?: any;
  window?: any;
}

declare const frameworkRequire: NodeJS.Require;
export { frameworkRequire as require };

export declare const casePage: CasePage;
export declare const PAGE_CONFIG: Record<string, any>;
export declare function loadModule(
  modulePath: string,
  browser?: Browser,
  options?: { stubs?: Record<string, string> },
): Promise<any>;
export declare function smokeCases(): void;
