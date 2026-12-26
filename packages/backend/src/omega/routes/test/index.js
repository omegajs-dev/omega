import { redactDataForLog, redactHeadersForLog } from '../../helpers/log-redaction.js';

export default async ({ ctx, analytics }) => {

  // Send analytics event
  analytics.event('test', {});

  // Log
  ctx.log('Running test');
  ctx.log('ctx.request.body', redactDataForLog(ctx.request.body));
  ctx.log('ctx.request.query', redactDataForLog(ctx.request.query));
  ctx.log('ctx.request.headers', redactHeadersForLog(ctx.request.headers));
  ctx.log('ctx.request.data', redactDataForLog(ctx.request.data));
  ctx.log('ctx.data', redactDataForLog(ctx.data));

  // Return success
  return ctx.respond({timestamp: new Date().toISOString(), id: ctx.id});
};
