import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { Subscription, UsageInfo } from '../types';
import { defaultSubscription, defaultUsage, isEntitledToPro, aiCallsRemaining, limitsFor } from '../shared/entitlements';

interface SubscriptionState {
  loading: boolean;
  subscription: Subscription;
  usage: UsageInfo;
  isPro: boolean;
  provider: Subscription['provider'];
  aiCallsRemaining: number | 'unlimited';
  limits: ReturnType<typeof limitsFor>;
}

/**
 * Realtime view of the user's plan. This is for UI purposes only (badges,
 * "3 of 5 AI calls left today", disabling buttons proactively) — the actual
 * enforcement always happens server-side in server/billing.ts, so this data
 * being briefly stale or even tampered with client-side can't be exploited.
 */
export function useSubscription(userId: string | undefined) {
  const [state, setState] = useState<SubscriptionState>({
    loading: true,
    subscription: defaultSubscription(),
    usage: defaultUsage(),
    isPro: false,
    provider: null,
    aiCallsRemaining: 5,
    limits: limitsFor(defaultSubscription()),
  });

  useEffect(() => {
    if (!userId) {
      setState((s) => ({ ...s, loading: false }));
      return;
    }

    const unsubscribe = onSnapshot(
      doc(db, 'users', userId),
      (snap) => {
        const data = snap.data();
        const subscription: Subscription = data?.subscription || defaultSubscription();
        const usage: UsageInfo = data?.usage || defaultUsage();
        setState({
          loading: false,
          subscription,
          usage,
          isPro: isEntitledToPro(subscription),
          provider: subscription.provider,
          aiCallsRemaining: aiCallsRemaining(subscription, usage),
          limits: limitsFor(subscription),
        });
      },
      (err) => {
        console.error('[useSubscription] Firestore listener failed:', err);
        setState((s) => ({ ...s, loading: false }));
      }
    );

    return () => unsubscribe();
  }, [userId]);

  return state;
}
