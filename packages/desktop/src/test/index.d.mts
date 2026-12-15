// The types of `@omega.js/desktop/test`: devkit's door, passed on, and the words
// desktop adds. Every value the door exports is declared here, and no other; the
// four words it wraps (`test`, `it`, `before`, `beforeEach`) keep Node's types.

import type { InAppNoOptions, InAppPage, InAppSuite } from '@omega.js/devkit/test';

export * from '@omega.js/devkit/test';

// What the harness app's main process hands a `main` call: its booted instance, and a new empty folder at each call.
interface MainHelpers {
  omega: any;
  scratchDir(): string;
}

// What the target's own booted main process hands a `boot` call with no view.
interface BootHelpers {
  omega: any;
  projectRoot: string;
  appRoot: string;
  frameworkDistRoot: string;
  distSnapshotBefore: any;
  require: NodeJS.Require;
}

export declare function inApp(layer: 'main', fn: InAppSuite<MainHelpers>): void;
export declare function inApp(layer: 'main', options: InAppNoOptions, fn: InAppSuite<MainHelpers>): void;
export declare function inApp(layer: 'renderer', fn: InAppSuite<InAppPage>): void;
export declare function inApp(layer: 'renderer', options: InAppNoOptions, fn: InAppSuite<InAppPage>): void;
export declare function inApp(layer: 'boot', fn: InAppSuite<BootHelpers>): void;
export declare function inApp(layer: 'boot', options: InAppNoOptions, fn: InAppSuite<BootHelpers>): void;
export declare function inApp(layer: 'boot', options: { view: string }, fn: InAppSuite<InAppPage>): void;

export declare function secondLaunch(options: {
  afterLine: string;
  env?: Record<string, string | undefined>;
}): Promise<Array<{ role: 'primary' | 'duplicate'; code: number | null; signal: string | null }>>;
export declare function fixtureOnly(options?: { env?: Record<string, string | undefined> }): false | string;
