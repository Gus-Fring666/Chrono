// Single source of truth for what each plan gets.
// Imported by BOTH the client (Vite) and the server (tsx) so the limits
// can never drift out of sync between frontend display and backend enforcement.
//
// IMPORTANT: The server is the only thing that actually enforces these limits.
// Anything read on the client (e.g. "3 of 5 AI calls used today") is for UX only
// and must never be trusted as the source of truth.

import type { PlanTier, Subscription, UsageInfo } from '../types';

export const FREE_DAILY_AI_CALLS = 5;

// Voice notes are stored as base64 in Firestore docs (see README roadmap item
// about migrating to Firebase Storage) so we cap free-tier count to keep
// document sizes/costs sane until that migration happens.
export const FREE_MAX_VOICE_NOTES = 3;

export const PRO_MONTHLY_PRICE_INR = 149; // display only — actual price lives in Stripe
export const PRO_MONTHLY_PRICE_USD = 4;

export interface PlanLimits {
  dailyAiCalls: number | 'unlimited';
  maxVoiceNotes: number | 'unlimited';
  productivityCoach: boolean;
}

export const PLAN_LIMITS: Record<PlanTier, PlanLimits> = {
  free: {
    dailyAiCalls: FREE_DAILY_AI_CALLS,
    maxVoiceNotes: FREE_MAX_VOICE_NOTES,
    // Coach is available to free users too - it consumes the shared daily
    // AI-call quota (enforceAiQuota) instead of being hard Pro-gated.
    productivityCoach: true,
  },
  pro: {
    dailyAiCalls: 'unlimited',
    maxVoiceNotes: 'unlimited',
    productivityCoach: true,
  },
};

/** A subscription counts as "pro" only while Stripe considers it active/trialing. */
export function isEntitledToPro(subscription: Subscription | null | undefined): boolean {
  if (!subscription) return false;
  if (subscription.tier !== 'pro') return false;
  const statusOk = subscription.status === 'active' || subscription.status === 'trialing';
  if (!statusOk) return false;

  // One-time passes (UPI QR or Stripe card pass) have no recurring billing
  // system to flip their status on expiry, unlike Stripe/Razorpay
  // subscriptions - so they must be time-boxed explicitly here. Recurring
  // providers are untouched by this check.
  if (
    (subscription.provider === 'razorpay_qr' || subscription.provider === 'stripe_pass') &&
    subscription.currentPeriodEnd
  ) {
    const expired = new Date(subscription.currentPeriodEnd).getTime() < Date.now();
    if (expired) return false;
  }

  return true;
}

export function effectiveTier(subscription: Subscription | null | undefined): PlanTier {
  return isEntitledToPro(subscription) ? 'pro' : 'free';
}

export function limitsFor(subscription: Subscription | null | undefined): PlanLimits {
  return PLAN_LIMITS[effectiveTier(subscription)];
}

export function todayStamp(): string {
  return new Date().toISOString().split('T')[0];
}

/** Freshly-registered users start here. */
export function defaultSubscription(): Subscription {
  return {
    tier: 'free',
    status: 'none',
    provider: null,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    razorpayCustomerId: null,
    razorpaySubscriptionId: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    updatedAt: new Date().toISOString(),
  };
}

export function defaultUsage(): UsageInfo {
  return {
    date: todayStamp(),
    aiCallsUsed: 0,
  };
}

/** How many AI calls a user has left today, or 'unlimited'. Display-only. */
export function aiCallsRemaining(
  subscription: Subscription | null | undefined,
  usage: UsageInfo | null | undefined
): number | 'unlimited' {
  const limits = limitsFor(subscription);
  if (limits.dailyAiCalls === 'unlimited') return 'unlimited';
  const usedToday = usage && usage.date === todayStamp() ? usage.aiCallsUsed : 0;
  return Math.max(0, limits.dailyAiCalls - usedToday);
}
