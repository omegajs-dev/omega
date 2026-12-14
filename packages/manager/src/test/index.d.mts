// The types of `@omega.js/manager/test`: devkit's door, passed on, and the
// end-to-end harness a brand root's suites take. Every value the door exports is
// declared here, and no other.

import type { Browser, LaunchOptions, Page } from 'puppeteer';
import type { CallPage } from '@omega.js/devkit/test';

export * from '@omega.js/devkit/test';

export declare class E2eHarness {
  constructor(brandRoot: string, options?: { logDir?: string });
  brandRoot: string;
  targets: { backend: string | null; web: string | null };
  logDir: string;
  emulatorPorts: Record<string, number>;
  browser: Browser | null;
  sitePort: number | null;
  pageConsole: string[];
  readonly siteUrl: string | null;
  readonly childEnv: Record<string, string | undefined>;
  boot(): Promise<void>;
  launchBrowser(options?: LaunchOptions): Promise<Browser>;
  capturePageConsole(page: Page): void;
  preparePage(page: Page): Promise<void>;
  teardown(): Promise<void>;
}

export declare const E2E_CASE_TIMEOUT: number;
export declare function e2eSkipReason(env: Record<string, string | undefined>): string | false;
export declare const callPage: CallPage;
export declare function discoverTargets(brandRoot: string): { backend: string | null; web: string | null };
export declare function resolveLocalBin(name: string, fromDir: string): string;
export declare function resolveDevTarget(
  websiteDir: string,
  brandRoot?: string,
): { kind: 'framework'; name: string; dir: string };
