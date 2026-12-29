// The types of `@omega.js/backend/test`: devkit's door, passed on, and the words
// backend adds. Every value the door exports is declared here, and no other. The
// instance, its Context and the brand's config are `any`: no declaration types them.

import type { RulesTestContext } from '@firebase/rules-unit-testing';

export * from '@omega.js/devkit/test';

type Admin = typeof import('firebase-admin');
type RulesFirestore = ReturnType<RulesTestContext['firestore']>;

interface HttpResponse {
  success: boolean;
  status: number;
  data: any;
  error: any;
}

interface RequestOptions {
  headers?: Record<string, string>;
  timeout?: number;
}

interface HttpVerbs {
  get(route: string, params?: object, options?: RequestOptions): Promise<HttpResponse>;
  post(route: string, body?: object, options?: RequestOptions): Promise<HttpResponse>;
  put(route: string, body?: object, options?: RequestOptions): Promise<HttpResponse>;
  delete(route: string, body?: object, options?: RequestOptions): Promise<HttpResponse>;
}

interface HttpClient extends HttpVerbs {
  as(accountType: string): HttpVerbs;
  withPrivateKey(privateKey: string): HttpVerbs;
  setAuth(type: 'none'): void;
  setAuth(type: 'privateKey', credentials: { privateKey: string }): void;
  setAuth(type: 'adminKey', credentials: { key: string }): void;
  setAuth(type: 'bearer', credentials: { token: string }): void;
}

interface Account {
  uid: string;
  email: string;
  privateKey: string | null;
  exists: boolean;
}

interface FirestoreHelper {
  get(docPath: string): Promise<any>;
  exists(docPath: string): Promise<boolean>;
  set(docPath: string, data: object, options?: FirebaseFirestore.SetOptions): Promise<void>;
  delete(docPath: string): Promise<void>;
  collection(collectionPath: string): FirebaseFirestore.CollectionReference;
}

interface RulesClient {
  asUser(uid: string, claims?: object): RulesFirestore;
  asAccount(accountType: string): RulesFirestore;
  asAnonymous(): RulesFirestore;
  expectSuccess<T>(operation: Promise<T>): Promise<T>;
  expectFailure(operation: Promise<any>): Promise<any>;
  clearData(): Promise<void>;
  cleanup(): Promise<void>;
}

interface ProductMeta {
  id: string;
  name: string;
  type: string;
  stripeProductId: string;
  frequency: string | null;
  interval: string | null;
  unitAmount: number;
  trial: any;
}

interface EndedJob {
  id: string;
  status: string;
  progress: any;
  result: any;
  error: string | null;
}

interface JobOptions {
  uid?: string;
  files?: Record<string, string | Buffer>;
}

interface Emulator {
  http: HttpClient;
  accounts: Record<string, Account> | null;
  firestore: FirestoreHelper;
  cron: { run(functionName: string): Promise<void> };
  jobs: { run(name: string, data?: object, options?: JobOptions): Promise<EndedJob> };
  admin: Admin;
  omega: any;
  ctx: any;
  rules: RulesClient | null;
  config: any;
  payments: { stripeProductIds: Record<string, string>; products: Record<string, ProductMeta> };
}

export declare function emulator(): Promise<Emulator>;
export declare const LANE_ENV: string;
