import _ from 'lodash';
import powertools from 'node-powertools';
import { errorWithCode } from '@omega.js/client/modules/error-with-code.js';

// The name or the address a query looks for
export const privateBody = true;

/**
 * POST /admin/firestore/query - Query Firestore collections
 * Admin-only endpoint to run complex queries
 */
export default async ({ ctx, omega, user, data }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  // Require admin
  if (!user.roles.admin) {
    return ctx.respond('Admin required.', { code: 403 });
  }

  const queries = powertools.arrayify(data.queries).map((query) => ({ ...query, filter: parseFilters(query?.filter) }));

  ctx.log('main(): Queries', queries.map(describeQuery));
  ctx.debug('main(): Queries', queries);

  // Run all queries
  const docs = [];

  const runQuery = async (query) => {
    query.where = powertools.arrayify(query.where || []);
    query.orderBy = powertools.arrayify(query.orderBy || []);

    if (!query.collection) {
      return;
    }

    let collection = admin.firestore().collection(query.collection);

    // Apply where clauses
    for (const where of query.where) {
      collection = collection.where(where.field, where.operator, where.value);
    }

    // Apply orderBy
    for (const order of query.orderBy) {
      collection = collection.orderBy(order.field, order.order);
    }

    // Apply pagination
    if (query.limit) {
      collection = collection.limit(query.limit);
    }
    if (query.startAt) {
      collection = collection.startAt(query.startAt);
    }
    if (query.startAfter) {
      collection = collection.startAfter(query.startAfter);
    }
    if (query.endAt) {
      collection = collection.endAt(query.endAt);
    }
    if (query.endBefore) {
      collection = collection.endBefore(query.endBefore);
    }

    const snapshot = await collection.get();

    snapshot.forEach((doc) => {
      const exists = docs.find((item) => item.path === doc.ref.path);

      if (!exists && checkFilter(doc.data(), query.filter)) {
        docs.push({
          path: doc.ref.path,
          data: doc.data(),
        });
      }
    });
  };

  // Run all queries in parallel
  const ran = await Promise.all(queries.map(runQuery))
    .catch((e) => e);

  if (ran instanceof Error) {
    return ctx.respond(ran.message, { code: 500 });
  }

  return ctx.respond(docs);
};

// A query as a log line may carry it: its collection and its fields, never a value it looks for
function describeQuery({ collection, where, filter }) {
  const fields = [
    ...powertools.arrayify(where || []).map((clause) => clause?.field),
    ...filter.flatMap((entry) => entry.fields),
  ];

  return `${collection} by ${fields.join(', ') || '(none)'}`;
}

// A query's filters, each `matches` parsed before anything runs: one the parser refuses is the caller's fault
function parseFilters(filters) {
  return powertools.arrayify(filters || []).map(({ field, matches }) => {
    try {
      return { fields: `${field}`.split(' || '), regex: powertools.regexify(matches || '') };
    } catch (e) {
      throw errorWithCode(`Invalid filter matches "${matches}": write a regular expression as /pattern/flags (${e.message})`, 400);
    }
  });
}

function checkFilter(data, filters) {
  for (const { fields, regex } of filters) {
    let innerPassed = false;

    for (const field of fields) {
      const value = _.get(data, field, undefined);

      if (typeof value === 'undefined') {
        innerPassed = false;
        continue;
      } else if (typeof value === 'string' && value.match(regex)) {
        innerPassed = true;
        break;
      }
    }

    if (!innerPassed) {
      return false;
    }
  }

  return true;
}
