/**
 * The fields hook (PreToolUse Write|Edit): it refuses a write that stores a document,
 * or looks for one, under another name than the one omega's list gives that field.
 * Run: npm test -- scripts/agent-plugins-fields.test.js
 */
const assert = require('node:assert/strict');
const { describe, test, describeRun } = require('@omega.js/devkit/test');
const fs = require('fs');
const path = require('path');

const { ROOT, readJson, project, brand, doneWhenBrand, monorepo, write, install, onWrite, binOf } = require('./agent-plugins-fixtures');

const HOOKS = path.join(ROOT, 'agent-plugins', 'claude', 'hooks');
const FIELDS_HOOK = path.join(HOOKS, 'fields', 'run.sh');

// The SHIPPED list, so a change to omega's own reaches the hook here, and where a
// framework's build leaves its copy.
const LIST = path.join(ROOT, 'packages', 'config', 'src', 'records.json');
const INSTALLED_LIST = 'dist/vendor/config/records.json';

const ROUTE = 'targets/backend/src/routes/essays/get.js';
const RULES = 'targets/backend/firestore.rules';
const LOOKUP = "const essays = await admin.firestore().collection('essays').where('userId', '==', user.uid).get();\n";
const RIGHT = LOOKUP.replace('userId', 'owner');

const fields = (filePath, options) => onWrite(FIELDS_HOOK, filePath, options);

/** A brand with a website and a backend, the framework installed with `list`. */
const fieldsBrand = (list = fs.readFileSync(LIST)) => {
  const dir = doneWhenBrand();
  install(dir, 'backend', { [INSTALLED_LIST]: list });
  return dir;
};

/** A route's line that stores a document through `call`, the text up to its object. */
const stored = (call, body) => `${call}{\n  id,\n  metadata: { created: now, updated: now },\n  ${body},\n  title: data.title,\n});\n`;
const DOCUMENT = 'await admin.firestore().doc(`essays/${id}`).set(';

const refuses = (result, what) => assert.strictEqual(result.status, 2, `${what} was let through: ${describeRun(result)}`);
const passes = (result, what) => assert.strictEqual(result.status, 0, `${what} was refused: ${describeRun(result)}`);

/** That a write was refused, and the refusal says `wrong` is called `right`. */
function refusesName(result, wrong, right, what) {
  refuses(result, what);
  assert.ok(result.stderr.includes(`names ${wrong}, which is called ${right} in every OMEGA database.`), `the refusal of ${what} names ${wrong} and ${right}: ${result.stderr}`);
}

describe('agent-plugins-fields', () => {
  test('fields: a route that looks for a person as userId is refused, naming the file, the name and the right one', () => {
    const result = fields(path.join(fieldsBrand(), ROUTE), { content: LOOKUP });

    refusesName(result, 'userId', 'owner', 'the lookup');
    for (const named of ['omega:fields:', 'src/routes/essays/get.js', 'packages/config/src/records.json', 'docs/backend/firestore.md']) {
      assert.ok(result.stderr.includes(named), `the refusal does not name ${named}: ${result.stderr}`);
    }
  });

  test('fields: a list sorted by another name is refused as a lookup is, in Firestore and in the Realtime Database', () => {
    const file = path.join(fieldsBrand(), ROUTE);

    refusesName(fields(file, { content: "const newest = await admin.firestore().collection('essays').orderBy('createdAt', 'desc').limit(20).get();\n" }), 'createdAt', 'metadata.created', 'orderBy');
    refusesName(fields(file, { content: "const mine = await admin.database().ref('sessions/app').orderByChild('uid').equalTo(uid).get();\n" }), 'uid', 'owner', 'orderByChild');
  });

  test('fields: an Edit that brings another name into the first level of a stored document is refused with the right one', () => {
    const file = write(fieldsBrand(), ROUTE, stored(DOCUMENT, 'owner: user.uid'));

    for (const [body, wrong, right] of [
      ['userId: user.uid', 'userId', 'owner'],
      ['userId', 'userId', 'owner'],
      ['user: user.uid', 'user', 'owner'],
      ['"uid": id', 'uid', 'owner'],
      ['owner: user.uid,\n  createdAt: now', 'createdAt', 'metadata.created'],
    ]) {
      refusesName(fields(file, { edit: { old_string: 'owner: user.uid', new_string: body } }), wrong, right, body);
    }
  });

  test('fields: so it is by each call that stores a document, on a document, a batch and a transaction', () => {
    const dir = fieldsBrand();

    for (const call of [
      'await admin.firestore().doc(`essays/${id}`).create(',
      "await admin.firestore().collection('essays').add(",
      'await admin.firestore().doc(`essays/${id}`).update(',
      'await essayRef.set(',
      'batch.set(ref, ',
      'transaction.update(ref, ',
    ]) {
      const file = write(dir, ROUTE, stored(call, 'owner: user.uid'));

      refusesName(fields(file, { edit: { old_string: 'owner: user.uid', new_string: 'userId: user.uid' } }), 'userId', 'owner', call);
    }
  });

  test('fields: a store on a name that only ends like a document\'s passes, and on a document\'s own it is refused', () => {
    const file = path.join(fieldsBrand(), ROUTE);

    for (const call of ['formRef.set(', 'loginFormRef.update(', 'inputRef.set(', 'pdfDoc.add(', 'xmlDoc.create(', 'logWriter.add(', 'csvWriter.create(']) {
      passes(fields(file, { content: `${call}{ created, userId });\n` }), call);
    }
    for (const call of [
      'ref.set(', 'docRef.set(', 'userRef.set(', 'userDocRef.set(', 'platformRef.set(', 'formDocRef.set(', 'doc.update(', 'orderDoc.update(', 'essaysCollection.add(',
      'batch.set(ref, ', 'transaction.set(ref, ', '_transaction.update(ref, ', 'writer.set(ref, ', 'bulkWriter.create(ref, ',
    ]) {
      refusesName(fields(file, { content: `${call}{ userId });\n` }), 'userId', 'owner', call);
    }
  });

  test('fields: a rule and an index that name a person otherwise are refused, and the same with owner passes', () => {
    const dir = fieldsBrand();

    for (const [rel, text, wrong] of [
      [RULES, (name) => `match /essays/{id} {\n  allow read: if resource.data.${name} == request.auth.uid;\n}\n`, 'uid'],
      [RULES, (name) => `allow create: if getIncomingData().${name} == request.auth.uid;\n`, 'userId'],
      ['targets/backend/firestore.indexes.json', (name) => `{ "indexes": [{ "collectionGroup": "essays", "fields": [{ "fieldPath": "${name}", "order": "ASCENDING" }] }] }\n`, 'userId'],
      ['targets/backend/database.rules.json', (name) => `{\n  "rules": {\n    "clubs": { "$id": { ".read": "data.child('${name}').val() == auth.uid" } }\n  }\n}\n`, 'uid'],
    ]) {
      const file = path.join(dir, rel);

      passes(fields(file, { content: text('owner') }), `${rel} with owner`);
      refusesName(fields(file, { content: text(wrong) }), wrong, 'owner', `${rel} with ${wrong}`);
    }
  });

  test('fields: the right names, a call that stores no document, and a name with no person\'s id beside it pass', () => {
    const file = path.join(fieldsBrand(), ROUTE);

    for (const content of [
      stored(DOCUMENT, 'owner: user.uid'),
      stored(DOCUMENT, 'owner: user.uid,\n  seller: buyer.uid'),
      stored(DOCUMENT, 'owner: uid,\n  auth: { uid }'),
      'return ctx.respond({ uid: user.uid });\n',
      'await ctx.email.remove(email, { uid });\n',
      "const { data: found } = await gmail.users.messages.list({ userId: 'me' });\n",
      stored(DOCUMENT, "owner: user.uid,\n  author: 'Ada'"),
      "omega.storage().set('last', { uid });\n",
    ]) {
      passes(fields(file, { content }), content.trim());
    }
  });

  test('fields: a name that is right in another meaning passes, and is refused with a person\'s id beside it', () => {
    const file = path.join(fieldsBrand(), ROUTE);
    const asked = (name, value) => `const found = await admin.firestore().collection('payouts').where('${name}', '==', ${value}).get();\n`;

    for (const content of [
      stored(DOCUMENT, "owner: user.uid,\n  accountId: 'acct_1',\n  account_id: payout.account"),
      stored(DOCUMENT, 'owner: user.uid,\n  docId: post.id,\n  doc_id: post.id,\n  _id: post.id'),
      stored(DOCUMENT, 'owner: user.uid,\n  usageCount: 0,\n  usageCounts: {}'),
      asked('accountId', 'payout.account'),
      asked('docId', 'post.id'),
    ]) {
      passes(fields(file, { content }), content.trim());
    }

    refusesName(fields(file, { content: stored(DOCUMENT, 'accountId: user.uid') }), 'accountId', 'owner', 'a stored accountId');
    refusesName(fields(file, { content: asked('account_id', 'user.uid') }), 'account_id', 'owner', 'a lookup by account_id');
    refusesName(fields(file, { content: stored(DOCUMENT, 'owner: user.uid,\n  usages: {}') }), 'usages', 'usage', 'a stored usages');
  });

  test('fields: a push into the Realtime Database stores a record, and a push to a list stores none', () => {
    const file = path.join(fieldsBrand(), ROUTE);

    for (const pushed of [
      (name) => `await admin.database().ref('sessions/app').push({ ${name}: user.uid, platform });\n`,
      (name) => `await admin.database().ref('sessions/app').push().set({ ${name}: user.uid });\n`,
    ]) {
      passes(fields(file, { content: pushed('owner') }), pushed('owner').trim());
      refusesName(fields(file, { content: pushed('uid') }), 'uid', 'owner', pushed('uid').trim());
    }
    passes(fields(file, { content: 'list.push({ userId: user.uid });\n' }), 'a list');
  });

  test('fields: a person\'s id is seen through a fallback, a choice and String()', () => {
    const file = path.join(fieldsBrand(), ROUTE);

    for (const value of ['user?.auth?.uid ?? null', 'String(user.uid)', 'isIn ? user.uid : null']) {
      refusesName(fields(file, { content: stored(DOCUMENT, `owner,\n  user: ${value}`) }), 'user', 'owner', `user: ${value}`);
    }
    for (const value of ['user?.name ?? null', 'getName(user.uid)', "isIn ? user.name : ''"]) {
      passes(fields(file, { content: stored(DOCUMENT, `owner,\n  user: ${value}`) }), `user: ${value}`);
    }
  });

  test('fields: a rule that names a field in a text of its own, by get(), in brackets or in a list of keys, is read like any other', () => {
    const file = path.join(fieldsBrand(), RULES);

    for (const [rule, wrong] of [
      [(name) => `allow read: if request.auth.uid == resource.data.get('${name}', '');\n`, 'author'],
      [(name) => `allow read: if resource.data['${name}'] == request.auth.uid;\n`, 'uid'],
      [(name) => `allow create: if request.resource.data.keys().hasAll(['title', '${name}']);\n`, 'uid'],
    ]) {
      passes(fields(file, { content: rule('owner') }), rule('owner').trim());
      refusesName(fields(file, { content: rule(wrong) }), wrong, 'owner', rule(wrong).trim());
    }
  });

  test('fields: an index of the Realtime Database on another name is refused', () => {
    const file = path.join(fieldsBrand(), 'targets/backend/database.rules.json');
    const indexed = (name) => `{\n  "rules": {\n    "clubs": { ".indexOn": ["${name}"] }\n  }\n}\n`;

    passes(fields(file, { content: indexed('owner') }), 'an index on owner');
    refusesName(fields(file, { content: indexed('uid') }), 'uid', 'owner', 'an index on uid');
  });

  test('fields: a comment and a Markdown file pass', () => {
    const dir = fieldsBrand();

    passes(fields(path.join(dir, ROUTE), { content: `// ${LOOKUP}/**\n * ${LOOKUP} */\n${RIGHT}` }), 'a comment');
    passes(fields(path.join(dir, 'targets/backend/src/routes/essays/notes.md'), { content: LOOKUP }), 'a Markdown file');
  });

  test('fields: a file that holds one can still be changed, by an Edit or a whole Write that adds none or takes it out, and a second one is refused', () => {
    const file = write(fieldsBrand(), ROUTE, LOOKUP);
    const twice = `${LOOKUP}${LOOKUP.replaceAll('essays', 'stories')}`;

    passes(fields(file, { edit: { old_string: "collection('essays')", new_string: "collection('stories')" } }), 'an Edit of the line that holds it');
    passes(fields(file, { edit: { old_string: LOOKUP, new_string: RIGHT } }), 'an Edit that takes it out');
    passes(fields(file, { content: `${LOOKUP}return ctx.respond({ essays });\n` }), 'a Write that keeps it');
    passes(fields(file, { content: RIGHT }), 'a Write that takes it out');

    refuses(fields(file, { edit: { old_string: LOOKUP, new_string: twice } }), 'an Edit that adds a second');
    refuses(fields(file, { content: twice }), 'a Write that adds a second');
  });

  test("fields: omega's own source, a brand's page script and a backend's suite are held to it", () => {
    const own = monorepo();
    write(own, 'packages/config/src/records.json', fs.readFileSync(LIST));
    const dir = fieldsBrand();

    for (const file of [
      path.join(own, 'packages/backend/src/omega/routes/essays/get.js'),
      path.join(dir, 'targets/web/src/assets/js/pages/essays.js'),
      path.join(dir, 'targets/backend/test/essays.test.js'),
    ]) {
      refusesName(fields(file, { content: LOOKUP }), 'userId', 'owner', file);
    }
  });

  test('fields: a field added to the list is held to at once', () => {
    const list = readJson(LIST);
    list.fields.phase = { holds: 'Where an essay stands.', insteadOf: ['stage'] };
    const byStage = { content: "const drafts = await admin.firestore().collection('essays').where('stage', '==', 'draft').get();\n" };

    passes(fields(path.join(fieldsBrand(), ROUTE), byStage), 'the name with the list as it ships');
    refusesName(fields(path.join(fieldsBrand(JSON.stringify(list)), ROUTE), byStage), 'stage', 'phase', 'the name with the longer list');
  });

  test('fields: a project without omega, a brand with nothing installed, an omega with no list and a missing jq fail open', () => {
    const plain = project({ name: 'somebody-else', dependencies: { react: '^19.0.0' } });
    passes(fields(path.join(plain, 'src/essays.js'), { content: LOOKUP }), 'a project without omega');

    passes(fields(path.join(brand(), ROUTE), { content: LOOKUP }), 'a brand with nothing installed');

    const older = doneWhenBrand();
    install(older, 'backend', { 'package.json': '{ "name": "@omega.js/backend", "version": "0.1.0" }\n', 'dist/vendor/config/index.js': '// an older shape\n' });
    passes(fields(path.join(older, ROUTE), { content: LOOKUP }), 'an omega with no such list');

    // A PATH carrying every other tool a hook uses, and not jq
    const env = { PATH: binOf(['env', 'bash', 'cat', 'dirname', 'basename', 'head', 'grep', 'sed', 'awk', 'tr', 'wc']) };
    passes(fields(path.join(fieldsBrand(), ROUTE), { content: LOOKUP, env }), 'a machine without jq');
  });

  test('fields: hooks.json runs the hook before a Write or an Edit', () => {
    const { PreToolUse } = readJson(path.join(HOOKS, 'hooks.json')).hooks;
    const commands = PreToolUse.find(({ matcher }) => matcher === 'Write|Edit').hooks.map(({ command }) => command);

    assert.ok(commands.some((command) => command.endsWith('/hooks/fields/run.sh')), `the hook is not registered: ${commands.join(', ')}`);
  });
});
