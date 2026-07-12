import express, { Router } from 'express';
import { requireAuth } from './billing';
import { getAdminDb } from './firebaseAdmin';
import { defaultSubscription, PRO_MONTHLY_PRICE_USD } from '../src/shared/entitlements';
import type { Subscription } from '../src/types';

/**
 * One-time "30-day Pro pass" paid by card via Stripe Checkout (mode=payment).
 * This is the card twin of the existing Razorpay UPI QR pass: no recurring
 * mandate, entitlement is time-boxed by isEntitledToPro() in entitlements.ts.
 *
 * It exists so the app can take card payments with Emergent's built-in Stripe
 * TEST key (which supports one-time checkout only). The moment real
 * STRIPE_SECRET_KEY + STRIPE_PRICE_ID_PRO_MONTHLY values are configured, the
 * frontend automatically switches back to the original recurring-subscription
 * flow in stripeRoutes.ts (see /api/billing/config below) - nothing here
 * replaces that code.
 */

const PASS_DURATION_MS = 30 * 24 * 60 * 60 * 1000;

function stripeApiBase(): string {
  const key = process.env.STRIPE_API_KEY || '';
  // Emergent test keys route through the Emergent Stripe-compatible proxy.
  return key.includes('sk_test_emergent')
    ? 'https://integrations.emergentagent.com/stripe/v1'
    : 'https://api.stripe.com/v1';
}

async function stripeRequest(method: 'GET' | 'POST', path: string, params?: Record<string, string>): Promise<any> {
  const key = process.env.STRIPE_API_KEY;
  if (!key) throw new Error('STRIPE_API_KEY environment variable is missing.');

  const res = await fetch(`${stripeApiBase()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(method === 'POST' ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
    },
    body: method === 'POST' && params ? new URLSearchParams(params).toString() : undefined,
  });

  const data: any = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error(data?.error?.message || `Stripe API request failed (${res.status})`);
  }
  return data;
}

export const stripePassRouter = Router();

/** Tells the frontend which Stripe flow is currently configured. */
stripePassRouter.get('/api/billing/config', (_req, res) => {
  const stripe =
    process.env.STRIPE_SECRET_KEY && process.env.STRIPE_PRICE_ID_PRO_MONTHLY
      ? 'subscription'
      : process.env.STRIPE_API_KEY
      ? 'pass'
      : 'unconfigured';
  res.json({ stripe, passPriceUsd: PRO_MONTHLY_PRICE_USD, passDays: 30 });
});

stripePassRouter.post('/api/billing/stripe/create-pass-checkout', requireAuth, async (req, res) => {
  try {
    const uid = req.uid!;
    const originHeader = req.headers.origin as string | undefined;
    const referer = req.headers.referer as string | undefined;
    const origin = originHeader || (referer ? new URL(referer).origin : null);
    if (!origin) return res.status(400).json({ error: 'Missing request origin.' });

    // Amount is defined server-side only - never trusted from the client.
    const session = await stripeRequest('POST', '/checkout/sessions', {
      mode: 'payment',
      'payment_method_types[0]': 'card',
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][product_data][name]': 'Chrono Pro - 30-day pass',
      'line_items[0][price_data][unit_amount]': String(Math.round(PRO_MONTHLY_PRICE_USD * 100)),
      'line_items[0][quantity]': '1',
      success_url: `${origin}/?stripe_pass_session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/`,
      'metadata[firebaseUid]': uid,
      'metadata[purpose]': 'pro_pass_30d',
      'metadata[webhook_url]': `${origin}/api/webhook/stripe`,
    });

    const now = new Date().toISOString();
    await getAdminDb().collection('payment_transactions').doc(session.id).set({
      sessionId: session.id,
      uid,
      provider: 'stripe_pass',
      purpose: 'pro_pass_30d',
      amount: PRO_MONTHLY_PRICE_USD,
      currency: 'usd',
      status: session.status || 'open',
      paymentStatus: session.payment_status || 'initiated',
      createdAt: now,
      updatedAt: now,
    });

    res.json({ url: session.url, sessionId: session.id });
  } catch (err: any) {
    console.error('[StripePass] create-pass-checkout failed:', err);
    res.status(500).json({ error: 'Could not start checkout. Please try again.' });
  }
});

/**
 * Idempotently records the session state and grants the 30-day pass exactly
 * once when payment_status flips to 'paid'. Runs in a Firestore transaction
 * so a webhook and a frontend poll arriving together can't double-grant.
 */
async function applyPassSession(session: any): Promise<{ granted: boolean; alreadyProcessed: boolean }> {
  const db = getAdminDb();
  const txRef = db.collection('payment_transactions').doc(session.id);
  let granted = false;
  let alreadyProcessed = false;

  await db.runTransaction(async (tx) => {
    granted = false;
    alreadyProcessed = false;

    const txSnap = await tx.get(txRef);
    const record = txSnap.data();
    const uid: string | undefined = record?.uid || session.metadata?.firebaseUid;
    if (!uid) throw new Error(`No uid recorded for checkout session ${session.id}`);

    if (record?.paymentStatus === 'paid') {
      alreadyProcessed = true;
      return;
    }

    const userRef = db.collection('users').doc(uid);
    const userSnap = await tx.get(userRef);
    const now = new Date().toISOString();

    tx.set(
      txRef,
      {
        sessionId: session.id,
        uid,
        provider: 'stripe_pass',
        status: session.status,
        paymentStatus: session.payment_status,
        updatedAt: now,
      },
      { merge: true }
    );

    if (session.payment_status === 'paid') {
      const existing: Subscription = userSnap.data()?.subscription || defaultSubscription();
      const next: Subscription = {
        ...existing,
        tier: 'pro',
        status: 'active',
        provider: 'stripe_pass',
        currentPeriodEnd: new Date(Date.now() + PASS_DURATION_MS).toISOString(),
        cancelAtPeriodEnd: false,
        updatedAt: now,
      };
      tx.set(userRef, { subscription: next }, { merge: true });
      granted = true;
    }
  });

  if (granted) console.log(`[StripePass] Granted 30-day Pro pass via session ${session.id}`);
  return { granted, alreadyProcessed };
}

/** Polled by the frontend after returning from Stripe Checkout. */
stripePassRouter.get('/api/billing/stripe/pass-status/:sessionId', requireAuth, async (req, res) => {
  try {
    const { sessionId } = req.params;
    if (!/^cs_[A-Za-z0-9_]+$/.test(sessionId)) {
      return res.status(400).json({ error: 'Invalid session id.' });
    }

    const db = getAdminDb();
    const txSnap = await db.collection('payment_transactions').doc(sessionId).get();
    if (!txSnap.exists || txSnap.data()?.uid !== req.uid) {
      return res.status(404).json({ error: 'Payment session not found.' });
    }

    const session = await stripeRequest('GET', `/checkout/sessions/${sessionId}`);
    const { granted, alreadyProcessed } = await applyPassSession(session);

    res.json({
      status: session.status,
      paymentStatus: session.payment_status,
      isPro: granted || alreadyProcessed || session.payment_status === 'paid',
    });
  } catch (err: any) {
    console.error('[StripePass] pass-status failed:', err);
    res.status(500).json({ error: 'Could not check payment status. Please try again.' });
  }
});

/**
 * Webhook target for the one-time pass flow (Emergent's proxy posts checkout
 * events to the webhook_url passed in session metadata). The event payload is
 * never trusted for entitlement - the session is always re-fetched from the
 * Stripe API before granting anything, and applyPassSession is idempotent.
 * Mounted with express.raw BEFORE the global express.json(), same as the
 * other payment webhooks.
 */
export const stripePassWebhookRouter = Router();

stripePassWebhookRouter.post(
  '/api/webhook/stripe',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    try {
      const event = JSON.parse(req.body.toString('utf-8'));
      const sessionId: string | undefined = event?.data?.object?.id || event?.session_id;
      if (sessionId && String(sessionId).startsWith('cs_')) {
        const session = await stripeRequest('GET', `/checkout/sessions/${sessionId}`);
        await applyPassSession(session);
      }
      res.json({ received: true });
    } catch (err) {
      console.error('[StripePass] webhook failed:', err);
      res.status(400).json({ error: 'Webhook handling failed.' });
    }
  }
);
