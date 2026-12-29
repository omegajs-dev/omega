/**
 * POST /marketing/contacts - Add marketing contact
 * Public endpoint to subscribe to newsletter, with admin options
 */
import { isCapturing } from '../../../libraries/capture-gate.js';
import recaptcha from '../../../libraries/recaptcha.js';
import { instanceEnv } from '../../../libraries/env.js';
import { validate as validateEmail, ALL_CHECKS } from '../../../libraries/email/validation.js';
import { summarizeResults } from '../../../libraries/email/marketing/summarize-results.js';
import { inferContact } from '../../../libraries/infer-contact.js';
import rateLimits from '../../../libraries/rate-limits.js';

const { MARKETING_RATE_LIMIT } = rateLimits;

export default async ({ ctx, data, analytics }) => {

  const isAdmin = ctx.user.roles?.admin;
  const env = instanceEnv(ctx.omega);

  // Extract parameters
  const email = (data.email || '').trim().toLowerCase();
  let firstName = (data.firstName || '').trim();
  let lastName = (data.lastName || '').trim();
  const source = data.source;

  // Admin-only options
  const tags = isAdmin ? data.tags : [];
  const skipValidation = isAdmin ? data.skipValidation : false;

  // Email validation: run free checks before reCAPTCHA/rate limit
  const shouldCallExternalAPIs = !isCapturing(ctx);

  // skipValidation (admin-only) reduces to just format + disposable
  // Admin gets full checks including mailbox verification when external APIs are enabled
  const checks = skipValidation
    ? ['format']
    : (isAdmin && shouldCallExternalAPIs ? ALL_CHECKS : undefined);

  const validation = await validateEmail(email, { checks, env, ctx });

  if (!validation.valid) {
    // For public requests, return generic success to prevent email enumeration
    if (!isAdmin) {
      return ctx.respond({ success: true });
    }

    const { format, localPart, disposable, corporate } = validation.checks;

    if (format && !format.valid) {
      return ctx.respond('Invalid email format', { code: 400 });
    }

    if (localPart && !localPart.valid) {
      return ctx.respond(`Blocked email local part: ${localPart.localPart}`, { code: 400 });
    }

    if (disposable && !disposable.valid) {
      return ctx.respond(`Disposable email domain not allowed: ${disposable.domain}`, { code: 400 });
    }

    if (corporate && !corporate.valid) {
      return ctx.respond(`Corporate/social-media domain not allowed: ${corporate.domain}`, { code: 400 });
    }

    // Name the failing check (admin-only branch: public callers already got a
    // generic success above, so email-enumeration protection is untouched)
    const failedCheck = Object.keys(validation.checks).find((name) => validation.checks[name]?.valid === false);
    return ctx.respond(`Email validation failed (${failedCheck})`, { code: 400 });
  }

  // Public access protection (after validation so we don't waste reCAPTCHA on garbage)
  if (!isAdmin) {
    // Verify reCAPTCHA (skip during automated tests). Never pre-check the token here:
    // verify() passes a brand with no RECAPTCHA_SECRET_KEY, the key being optional,
    // and an empty-token 403 ahead of it would reject all of that brand's subscribes.
    if (!ctx.isTesting()) {
      const recaptchaValid = await recaptcha.verify(data['g-recaptcha-response'], { env, ctx });
      if (!recaptchaValid) {
        return ctx.respond('Request could not be verified', { code: 403 });
      }
    }

    // Rate limit: an anti-abuse gate with an explicit limit, not a plan feature.
    // Counted per CALLER IP because the lane is public, and forKey() never moves a
    // signed-in user's own counters.
    try {
      await ctx.usage.forKey(ctx.request.geolocation.ip).consume('marketing-subscribe', 1, { limit: MARKETING_RATE_LIMIT });
    } catch (e) {
      // Only a rate limit is a rate limit: a 5xx from consume() (a Firestore
      // outage, a misconfigured catalog) must not come back as one
      if (e.code !== 429) {
        throw e;
      }

      return ctx.respond('Rate limit exceeded', { code: 429 });
    }
  }

  // Infer contact info if name not provided
  let nameInferred = null;
  let company = '';
  if (!firstName && !lastName) {
    nameInferred = await inferContact(email, ctx, { env });
    firstName = nameInferred.firstName;
    lastName = nameInferred.lastName;
    company = nameInferred.company;
  }

  // Add to providers
  let providerResults = {};

  if (!shouldCallExternalAPIs) {
    ctx.log('marketing/contacts: Skipping providers (OMEGA_ENVIRONMENT=testing, TEST_EXTENDED_MODE not set)');
  } else {
    const mailer = ctx.email;
    providerResults = await mailer.add({
      email,
      firstName,
      lastName,
      company,
      source,
    });
  }

  // Log result: the person at debug alone
  ctx.log(`marketing/contacts result: ${summarizeResults(providerResults)}, name ${nameInferred ? `inferred (${nameInferred.method})` : 'sent'}`);
  ctx.debug('marketing/contacts result:', {
    email,
    providers: providerResults,
    validation,
    nameInferred,
  });

  // Track analytics
  analytics.event('marketing/contacts', { action: 'add' });

  // Return response based on auth level
  if (isAdmin) {
    return ctx.respond({
      success: true,
      providers: providerResults,
      validation,
      nameInferred,
    });
  }

  // Public: generic response
  return ctx.respond({ success: true });
};
