// The types of `@omega.js/devkit/test`, the door every framework's passes on:
// the kit's words keep the kit's types, and each devkit helper is typed from its
// JSDoc. Every value the door exports is declared here, and no other; the types it
// exports are the shapes the framework doors share.

import type { Mock, TestContext } from 'node:test';
import type { run, start } from 'workkit-core/test';

export * from 'workkit-core/test';

type Env = Record<string, string | undefined>;
type RunOptions = NonNullable<Parameters<typeof run>[2]>;
type Started = ReturnType<typeof start>;
// The names an editor completes; a list held in a plain string array passes too.
type ConsoleMethod = 'log' | 'info' | 'warn' | 'error' | 'debug' | (string & {});

// What a verb child runs on: its whole env (verbEnv's when left off) and its limit in ms.
interface VerbOptions {
  env?: Env;
  timeout: number;
}

interface CapturedWrites {
  stdout: string[];
  stderr: string[];
  writers: { stdout: Mock<typeof process.stdout.write>; stderr: Mock<typeof process.stderr.write> };
  stop(): void;
}

export declare function assertSuccess(response: unknown, message?: string): void;
export declare function assertError(response: unknown, status?: number, message?: string): void;

export declare function steps(): (fn: (t: TestContext) => unknown) => (t: TestContext) => Promise<void>;
export declare function happensWithin(
  t: TestContext,
  look: () => unknown,
  options?: { timeout?: number; interval?: number },
): Promise<boolean>;

export declare function ownEnv(vars?: Env | string[]): Record<string, string>;
export declare function withEnv<R>(vars: Env | string[], fn: () => R): R;
export declare function applyEnv(vars: Env | string[]): () => void;
export declare function changedEnvNames(before: Env): string[];

export declare function silenceConsole(t: TestContext): void;
export declare function captureConsole<M extends ConsoleMethod>(
  t: TestContext,
  methods: M[] | undefined,
  options: { raw: true },
): Record<M, any[][]>;
export declare function captureConsole(t: TestContext, methods?: ConsoleMethod[], options?: { raw?: false }): string[];
export declare function captureWrites(t: TestContext): CapturedWrites;
export declare function silentWatch(t: TestContext): { tell(file: string, event?: string): void; breakOff(): void };

export declare function freePort(): Promise<number>;
export declare function freePorts<Name extends string>(names: readonly Name[], options?: { apart?: number }): Promise<Record<Name, number>>;
export declare function parentPid(pid: number): number;

export declare function describeRun(result: {
  status: number | null;
  signal: string | null;
  timedOut: boolean;
  stderr: string;
}): string;
export declare function runOk(cmd: string, args: string[], options?: RunOptions): string;

export declare function withOrigin(dir: string, url: string): string;
export declare function trackedFiles(cwd: string, pathspecs: string[], options?: { untracked?: boolean }): string[];
export declare function writeTree(files: Record<string, string>, prefix: string): string;
export declare function writeLinkedTree(
  files: Record<string, string>,
  prefix: string,
  links: Record<string, string>,
): string;

export declare function marked(text: string, mark: string, name: string): boolean;
export declare function fileBlock(text: string, file: string): string;
export declare function marksOf(text: string, file: string): string[];
export declare function failureOf(text: string, name: string): string;
export declare function totals(text: string): { passed: number; failed: number } | null;

export declare const VERB_TIMEOUT: number;
export declare const VERB_CASE_TIMEOUT: number;
export declare function verbEnv(extra?: Env, drop?: (key: string) => boolean): Env;
export declare function startTestVerb(cli: string, cwd: string, args: string[], options: VerbOptions): Started;
export declare function runTestVerb(
  cli: string,
  cwd: string,
  args: string[],
  options: VerbOptions,
): Promise<{ status: number | null; pid: number; output: string; timedOut: boolean }>;
export declare function timedOutOutput(command: string, timeout: number, output: string): string;
export declare function machineEnv(home: string, extra?: Env, drop?: (key: string) => boolean): Env;
export declare function seededMachine(prefix: string): { root: string; home: string; list: string; bytes: Buffer };
export declare function askUntilEnded(
  t: TestContext,
  started: Started,
  handled: () => unknown,
  signal?: NodeJS.Signals,
): Started['done'];
export declare function runKitFixture(
  dir: string,
  paths?: string[],
  env?: Env,
): { status: number | null; output: string; lines: string[] };

export declare function stubModule(file: string, exports: unknown): () => void;
export declare function assertStubsLoaded(verbFile: string, modules: object[]): void;
export declare function bundledModule(t: TestContext, entry: string, frameworkRoot: string): Promise<any>;
export declare const PASTED_SECRETS: string[];
export declare function shownPieces(text: string, value: string): string[];
export declare function escapeRegex(text: string): string;

// The context of a case that runs inside an app: the engine's own, smaller than Node's.
export interface InAppCase {
  signal: AbortSignal;
  skip(reason?: string): void;
  after(fn: () => unknown): void;
}

interface InAppCaseOptions {
  timeout?: number;
  skip?: boolean | string;
}

// What every app hands an `inApp` function, beside its layer's own helpers.
export interface InAppWords {
  test<T>(name: string, run: (t: InAppCase) => T, check?: (value: Awaited<T>) => unknown): void;
  test<T>(
    name: string,
    options: InAppCaseOptions,
    run: (t: InAppCase) => T,
    check?: (value: Awaited<T>) => unknown,
  ): void;
  before(fn: () => unknown): void;
  after(fn: () => unknown): void;
  steps(): <F extends (t: InAppCase) => unknown>(run: F) => F;
  waitFor<T>(condition: () => T, options?: { timeout?: number; interval?: number }): Promise<Awaited<T>>;
  thrownBy(fn: () => Promise<unknown>): Promise<string | null>;
  thrownBy(fn: () => unknown): string | null;
}

// A page layer's helper: the page's own `window`, with whatever globals its scripts put there.
export interface InAppPage {
  page: Window & typeof globalThis & Record<string, any>;
}

// The options of an `inApp` call whose layer takes none: an empty object, and nothing else.
export type InAppNoOptions = Record<string, never>;

// The function an `inApp` call takes: it lists its cases and returns, never a promise.
export type InAppSuite<Helpers = {}> = (handed: InAppWords & Helpers) => void;

// A request a case's page made, as `requests()` and a route function read it.
export interface PageRequest {
  method: string;
  url: string;
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  body: any;
  kind: 'route' | 'beacon' | 'unrouted';
}

// What a route answers a request with.
export type PageAnswer =
  | { status?: number; json?: unknown; body?: string | Uint8Array; headers?: Record<string, string> }
  | { abort: true };

interface CasePageOptions {
  url?: string;
  html?: string;
  cookies?: Record<string, string>;
  routes?: Record<string, PageAnswer | ((request: PageRequest) => PageAnswer | Promise<PageAnswer>)>;
  timeZone?: string;
  media?: Record<string, string>;
  permissions?: string[];
}

// `casePage`, a fresh Chrome page of the running case's own. `page` is puppeteer's
// Page, typed loosely: a package that hands this word out may install no puppeteer.
export type CasePage = (options?: CasePageOptions) => Promise<{
  load(modules?: Record<string, string>, options?: { stubs?: Record<string, string> }): Promise<void>;
  call<A extends unknown[], R>(fn: (loaded: any, ...args: A) => R, ...args: A): Promise<Awaited<R>>;
  requests(key?: string): PageRequest[];
  clock: { pause(): Promise<void>; advance(ms: number): Promise<void> };
  page: any;
}>;

// `callPage`, which two frameworks' doors hand out: a puppeteer page or frame, and a call into it.
export type CallPage = <A extends unknown[], R>(
  page: { evaluate(fn: any, ...args: any[]): Promise<any> },
  fn: (...args: A) => R,
  ...args: A
) => Promise<Awaited<R>>;
