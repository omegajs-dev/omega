// The types of `@omega.js/extension/test`: devkit's door, passed on, and the words
// extension adds. Every value the door exports is declared here, and no other; the
// four words it wraps (`test`, `it`, `before`, `beforeEach`) keep Node's types.

import type { CDPSession, Page } from 'puppeteer';
import type { CallPage, InAppNoOptions, InAppPage, InAppSuite } from '@omega.js/devkit/test';

export * from '@omega.js/devkit/test';

export declare function inApp(layer: 'background', fn: InAppSuite): void;
export declare function inApp(layer: 'background', options: InAppNoOptions, fn: InAppSuite): void;
export declare function inApp(layer: 'view', fn: InAppSuite<InAppPage>): void;
export declare function inApp(
  layer: 'view',
  options: { context?: 'popup' | 'options' | 'sidepanel' },
  fn: InAppSuite<InAppPage>,
): void;
export declare function inApp(layer: 'boot', options: { view: string }, fn: InAppSuite<InAppPage>): void;

export declare function extension(): Promise<{
  id: string;
  manifest: any;
  popupUrl: string | null;
  optionsUrl: string | null;
  worker(): Promise<CDPSession>;
  page(): Promise<Page>;
}>;
export declare const callPage: CallPage;
export declare function evaluateInWorker(session: CDPSession, extId: string, expression: string): Promise<any>;
export declare function fixtureOnly(options?: { env?: Record<string, string | undefined> }): false | string;
