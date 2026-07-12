import type { Request, Response, NextFunction } from 'express';
import { getAdminAuth, getAdminDb } from './firebaseAdmin';
import { limitsFor, todayStamp, defaultSubscription, defaultUsage } from '../src/shared/entitlements';
import type { Subscription, UsageInfo } from '../src/types';

// Augment Express's Request type so `req.uid` is recognized downstream.
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      uid?: string;
    }
  }
}

/**
 * Verifies the Firebase ID token sent by the client in the Authorization
 * header. Every route that touches Gemini (i.e. costs us money) or any
 * other paid feature must sit behind this.
 *
 * Client usage:
 *   const idToken = await auth.currentUser.getIdToken();
 *   fetch('/api/prioritize', { headers: { Authorization: `Bearer ${idToken}` }, ... })
 */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization || '';
  const match = header.match(/^Bearer (.+)$/);
  if (!match) {
    return res.status(401).json({ error: 'Missing Authorization header.', code: 'AUTH_REQUIRED' });
  }
  try {
    const decoded = await getAdminAuth().verifyIdToken(match[1]);
    req.uid = decoded.uid;
    next();
  } catch (err) {
    console.error('[Auth] Token verification failed:', err);
    return res.status(401).json({ error: 'Invalid or expired session. Please sign in again.', code: 'AUTH_INVALID' });
  }
}

/**
 * Enforces the daily AI-call quota for the authenticated user, atomically,
 * server-side. Must run AFTER requireAuth. On success it increments the
 * counter and calls next(); on failure it responds 403 directly and the
 * route handler never runs, so no Gemini call — and no cost — is incurred.
 *
 * This is intentionally a Firestore transaction, not a read-then-write,
 * so two rapid-fire requests from the same user can't both slip through
 * on a stale read of "4 of 5 used".
 */
export async function enforceAiQuota(req: Request, res: Response, next: NextFunction) {
  const uid = req.uid;
  if (!uid) {
    return res.status(401).json({ error: 'Not authenticated.', code: 'AUTH_REQUIRED' });
  }

  const db = getAdminDb();
  const userRef = db.collection('users').doc(uid);

  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(userRef);

      const subscription: Subscription = (snap.exists && snap.data()?.subscription) || defaultSubscription();
      const rawUsage: UsageInfo = (snap.exists && snap.data()?.usage) || defaultUsage();
      const usage: UsageInfo = rawUsage.date === todayStamp() ? rawUsage : defaultUsage();

      const limits = limitsFor(subscription);

      if (limits.dailyAiCalls !== 'unlimited' && usage.aiCallsUsed >= limits.dailyAiCalls) {
        // Thrown errors inside a transaction abort it cleanly (no partial write).
        throw Object.assign(new Error('QUOTA_EXCEEDED'), { code: 'QUOTA_EXCEEDED' });
      }

      const nextUsage: UsageInfo = { date: usage.date, aiCallsUsed: usage.aiCallsUsed + 1 };
      tx.set(userRef, { usage: nextUsage, subscription }, { merge: true });
    });
    next();
  } catch (err: any) {
    if (err?.code === 'QUOTA_EXCEEDED') {
      return res.status(403).json({
        error: `You've used today's free AI actions. Upgrade to Pro for unlimited AI features.`,
        code: 'QUOTA_EXCEEDED',
      });
    }
    console.error('[Billing] Quota check failed:', err);
    return res.status(500).json({ error: 'Could not verify your plan. Please try again.' });
  }
}

/** Gate for features that are Pro-only regardless of daily quota (e.g. Coach). */
export async function requirePro(req: Request, res: Response, next: NextFunction) {
  const uid = req.uid;
  if (!uid) {
    return res.status(401).json({ error: 'Not authenticated.', code: 'AUTH_REQUIRED' });
  }
  try {
    const db = getAdminDb();
    const snap = await db.collection('users').doc(uid).get();
    const subscription: Subscription = (snap.exists && snap.data()?.subscription) || defaultSubscription();
    const limits = limitsFor(subscription);
    if (!limits.productivityCoach) {
      return res.status(403).json({
        error: 'Chrono-Coach is a Pro feature. Upgrade to unlock it.',
        code: 'PRO_REQUIRED',
      });
    }
    next();
  } catch (err) {
    console.error('[Billing] Pro check failed:', err);
    return res.status(500).json({ error: 'Could not verify your plan. Please try again.' });
  }
}
