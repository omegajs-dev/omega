import pushid from 'pushid';
import powertools from 'node-powertools';
import { resolvedBrandHost } from '@omega.js/config/brand-host';
import { onUnlessOff } from '@omega.js/config/env-when';

const reviewsOn = onUnlessOff('reviews.enabled');

// What a person wrote to the brand
export const privateBody = true;

/**
 * POST /user/feedback - Submit user feedback
 * Saves feedback to Firestore and optionally prompts for review
 */
export default async ({ ctx, omega, user, data }) => {
  const admin = omega.firebase.admin;

  // Require authentication
  if (!user.authenticated) {
    return ctx.respond('Authentication required', { code: 401 });
  }

  const docId = pushid();

  // Preprocess decision
  const decision = {
    promptReview: false,
    reviewURL: null,
  };

  // Prompt for review if user gave positive rating (like/love) and wrote meaningful positive feedback (50+ chars)
  const totalPositiveLength = (data.positive?.length || 0) + (data.comments?.length || 0);
  if (
    ['like', 'love'].includes(data.rating)
    && totalPositiveLength >= 50
  ) {
    decision.promptReview = true;
  }

  // Get review config from local config
  const reviews = { ...(omega.config.reviews || {}) };
  reviews.enabled = reviewsOn(omega.config);
  reviews.sites = reviews.sites || [];

  // If reviews are enabled and there are review sites, build the full review URL. A review
  // site files a brand under its web address, so a brand with none asks for no review.
  const host = resolvedBrandHost(omega.config);
  if (decision.promptReview && reviews.enabled && reviews.sites.length > 0 && host) {
    const site = powertools.random(reviews.sites);

    decision.reviewURL = `https://www.${site}/review/${host}`;
  } else {
    decision.promptReview = false;
  }

  // Their own words can hold an address: a debug line alone
  ctx.log('Feedback submitted', docId, { rating: data.rating, decision });
  ctx.debug('Feedback submitted: the words of', docId, data);

  // Save feedback to Firestore
  const write = await admin.firestore().doc(`feedback/${docId}`)
    .set({
      feedback: {
        rating: data.rating,
        positive: data.positive,
        negative: data.negative,
        comments: data.comments,
      },
      decision: decision,
      owner: user?.auth?.uid ?? null,
      metadata: {
        ...ctx.metadata({ tag: 'user/feedback' }),
        created: ctx.meta.startTime,
      },
    }, { merge: true })
    .catch((e) => e);

  if (write instanceof Error) {
    return ctx.respond(`Failed to save feedback: ${write.message}`, { code: 500 });
  }

  return ctx.respond({
    review: decision,
    originalRequest: {
      rating: data.rating,
      positive: data.positive,
      negative: data.negative,
      comments: data.comments,
    },
    // Never printed: it holds the person's own words
  }, { log: false });
};
