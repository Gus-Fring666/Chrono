import express, { Router } from 'express';
import crypto from 'crypto';
import Razorpay from 'razorpay';
import { requireAuth } from './billing';
import { getAdminDb } from './firebaseAdmin';
import { defaultSubscription, PRO_MONTHLY_PRICE_INR } from '../src/shared/entitlements';
import type { Subscription, SubscriptionStatus } from '../src/types';

let razorpayInstance: Razorpay | null = null;
function getRazorpay(): Razorpay {
  if (!razorpayInstance) {
    const keyId = process.env.RAZORPAY_KEY_ID;
    const keySecret = process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) throw new Error('RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET environment variables are missing.');
    razorpayInstance = new Razorpay({ key_id: keyId, key_secret: keySecret });
  }
  return razorpayInstance;
}

export const razorpayRouter = Router();

/**
 * Creates (or reuses) a Razorpay customer + subscription for the logged-in
 * user and returns the subscription_id for the client to open Razorpay's
 * Checkout widget with. Requires a "Chrono Pro" Plan to already exist in the
 * Razorpay Dashboard (RAZORPAY_PLAN_ID_PRO_MONTHLY) — see SETUP_MONETIZATION.md.
 *
 * Unlike Stripe Checkout, Razorpay Subscriptions don't have a hosted redirect
 * page — the client opens the Checkout widget directly with this subscription_id.
 */
razorpayRouter.post('/api/billing/razorpay/create-subscription', requireAuth, async (req, res) => {
  try {
    const uid = req.uid!;
    const db = getAdminDb();
    const userRef = db.collection('users').doc(uid);
    const snap = await userRef.get();
    const userData = snap.data() || {};
    const email: string | undefined = userData.email;
    const name: string | undefined = userData.name;
    const existingSub: Subscription = userData.subscription || defaultSubscription();

    const planId = process.env.RAZORPAY_PLAN_ID_PRO_MONTHLY;
    if (!planId) {
      return res.status(500).json({ error: 'Pricing is not configured yet. RAZORPAY_PLAN_ID_PRO_MONTHLY is missing.' });
    }

    const razorpay = getRazorpay();

    // Reuse the Razorpay customer if this user already has one.
    let customerId = existingSub.razorpayCustomerId || undefined;
    if (!customerId && email) {
      // fail_existing: '0' makes this idempotent — if a customer with this
      // contact/email already exists in Razorpay, it's returned instead of
      // throwing a "customer already exists" error.
      const customer = await razorpay.customers.create({
        name: name || email,
        email,
        fail_existing: 0,
      } as any);
      customerId = customer.id;
    }

    // total_count is required by Razorpay (no "bill forever" option like
    // Stripe) — 120 monthly cycles (10 years) comfortably covers a real
    // subscription lifetime; cancellation is handled separately below.
    const subscription = await razorpay.subscriptions.create({
      plan_id: planId,
      customer_notify: 1,
      total_count: 120,
      notes: { firebaseUid: uid },
      ...(customerId ? { customer_id: customerId } : {}),
    } as any);

    // Record the linkage right away so an abandoned checkout can still be
    // looked up later, and so we never create duplicate customers/subs on retry.
    await userRef.set(
      {
        subscription: {
          ...existingSub,
          provider: 'razorpay',
          razorpayCustomerId: customerId || existingSub.razorpayCustomerId || null,
          razorpaySubscriptionId: subscription.id,
          updatedAt: new Date().toISOString(),
        },
      },
      { merge: true }
    );

    res.json({ subscriptionId: subscription.id, keyId: process.env.RAZORPAY_KEY_ID });
  } catch (err: any) {
    console.error('[Razorpay] create-subscription failed:', err);
    res.status(500).json({ error: 'Could not start checkout. Please try again.' });
  }
});

/**
 * Creates a single-use, fixed-amount UPI QR code for a one-time Rs.149
 * "30-Day Pro Pass" - no recurring mandate, unlike create-subscription above.
 * The client displays the returned image_url inline; Firestore updates via
 * the webhook below once payment lands, and the client's realtime
 * useSubscription listener picks that up automatically.
 */
razorpayRouter.post('/api/billing/razorpay/create-qr-code', requireAuth, async (req, res) => {
  try {
    const uid = req.uid!;
    const razorpay = getRazorpay();

    // 15-minute expiry window - long enough to open a UPI app and pay,
    // short enough that a stale/abandoned QR image isn't sitting around.
    const closeBySeconds = Math.floor(Date.now() / 1000) + 15 * 60;

    const qrCode = await razorpay.qrCode.create({
      type: 'upi_qr',
      name: 'Chrono Pro - 30-Day Pass',
      usage: 'single_use',
      fixed_amount: true,
      payment_amount: PRO_MONTHLY_PRICE_INR * 100, // paise
      description: 'Chrono Pro 30-day access',
      close_by: closeBySeconds,
      notes: { firebaseUid: uid, purpose: 'pro_30_day_pass' },
    } as any);

    res.json({ id: qrCode.id, imageUrl: qrCode.image_url, closeBy: qrCode.close_by });
  } catch (err: any) {
    console.error('[Razorpay] create-qr-code failed:', err);
    // Razorpay returns these when the QR Codes product isn't enabled /
    // KYC-activated on the merchant account - not something a retry fixes.
    const desc: string = err?.error?.description || '';
    if (err?.error?.code === 'SERVER_ERROR' || desc.includes('not found on the server')) {
      return res.status(503).json({
        error: 'UPI QR is temporarily unavailable. Please use "Pay with UPI / Cards (Razorpay)" instead — it supports UPI too.',
      });
    }
    res.status(500).json({ error: 'Could not generate QR code. Please try again.' });
  }
});

/**
 * Cancels a user's Razorpay subscription at the end of the current billing
 * cycle (they keep Pro access until then). Razorpay has no hosted billing
 * portal like Stripe, so this is a small bespoke endpoint instead.
 */
razorpayRouter.post('/api/billing/razorpay/cancel-subscription', requireAuth, async (req, res) => {
  try {
    const uid = req.uid!;
    const db = getAdminDb();
    const userRef = db.collection('users').doc(uid);
    const snap = await userRef.get();
    const subscription: Subscription = snap.data()?.subscription || defaultSubscription();

    if (!subscription.razorpaySubscriptionId) {
      return res.status(400).json({ error: 'No Razorpay subscription found for this user.' });
    }

    const razorpay = getRazorpay();
    await razorpay.subscriptions.cancel(subscription.razorpaySubscriptionId, true /* cancel_at_cycle_end */);

    await userRef.set(
      { subscription: { ...subscription, cancelAtPeriodEnd: true, updatedAt: new Date().toISOString() } },
      { merge: true }
    );

    res.json({ success: true });
  } catch (err: any) {
    console.error('[Razorpay] cancel-subscription failed:', err);
    const desc: string = err?.error?.description || '';
    if (desc.toLowerCase().includes('cannot be cancelled')) {
      return res.status(400).json({
        error: 'This subscription has no active billing cycle to cancel yet. If you were charged, please contact support.',
      });
    }
    res.status(500).json({ error: 'Could not cancel your subscription. Please try again.' });
  }
});

function tierFromRazorpayStatus(status: string): SubscriptionStatus {
  switch (status) {
    case 'active':
    case 'charged':
      return 'active';
    case 'authenticated':
      // Mandate approved but first charge hasn't landed yet — don't grant
      // Pro access until an 'activated'/'charged' event actually confirms payment.
      return 'none';
    case 'pending':
    case 'halted':
      return 'past_due';
    case 'cancelled':
    case 'completed':
    case 'expired':
      return 'canceled';
    default:
      return 'none';
  }
}

/**
 * Grants a 30-day Pro pass when a one-time UPI QR payment is confirmed.
 * Unlike syncRazorpaySubscriptionToFirestore, this does NOT touch
 * razorpaySubscriptionId - a QR pass is not a recurring mandate, so that
 * field is intentionally left as whatever it already was (null, or a
 * dormant recurring sub if the user has one from before).
 */
async function grantQrPassToFirestore(qrEntity: any, paymentEntity: any) {
  const uid = qrEntity?.notes?.firebaseUid;
  if (!uid) {
    console.warn('[Razorpay] qr_code.credited webhook had no firebaseUid note, skipping.', qrEntity?.id);
    return;
  }

  const userRef = getAdminDb().collection('users').doc(uid);
  const existing: Subscription = (await userRef.get()).data()?.subscription || defaultSubscription();

  const now = Date.now();
  const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

  const next: Subscription = {
    ...existing,
    tier: 'pro',
    status: 'active',
    provider: 'razorpay_qr',
    razorpayCustomerId: existing.razorpayCustomerId ?? null,
    currentPeriodEnd: new Date(now + THIRTY_DAYS_MS).toISOString(),
    cancelAtPeriodEnd: false,
    updatedAt: new Date().toISOString(),
  };

  await userRef.set({ subscription: next }, { merge: true });
  console.log(
    `[Razorpay] Granted 30-day QR pass to user ${uid} via payment ${paymentEntity?.id ?? 'unknown'}, expires ${next.currentPeriodEnd}`
  );
}

async function syncRazorpaySubscriptionToFirestore(subscriptionEntity: any) {
  const uid = subscriptionEntity?.notes?.firebaseUid;
  if (!uid) {
    console.warn('[Razorpay] Webhook subscription had no firebaseUid note, skipping.', subscriptionEntity?.id);
    return;
  }

  const status = tierFromRazorpayStatus(subscriptionEntity.status);
  const isLive = status === 'active';
  // current_end is a Razorpay unix-seconds timestamp for the end of the
  // current billing cycle, present once a cycle has actually started.
  const currentEndSec: number | undefined = subscriptionEntity.current_end;

  const userRef = getAdminDb().collection('users').doc(uid);
  const existing: Subscription = (await userRef.get()).data()?.subscription || defaultSubscription();

  const next: Subscription = {
    tier: isLive ? 'pro' : 'free',
    status,
    provider: 'razorpay',
    // Preserved rather than nulled out, in case this same user also has a
    // dormant Stripe subscription on file from before they switched gateways.
    stripeCustomerId: existing.stripeCustomerId ?? null,
    stripeSubscriptionId: existing.stripeSubscriptionId ?? null,
    razorpayCustomerId: subscriptionEntity.customer_id || existing.razorpayCustomerId || null,
    razorpaySubscriptionId: subscriptionEntity.id,
    currentPeriodEnd: currentEndSec ? new Date(currentEndSec * 1000).toISOString() : existing.currentPeriodEnd,
    cancelAtPeriodEnd: status === 'canceled' ? existing.cancelAtPeriodEnd : false,
    updatedAt: new Date().toISOString(),
  };

  await userRef.set({ subscription: next }, { merge: true });
  console.log(`[Razorpay] Synced subscription for user ${uid}: tier=${next.tier} status=${next.status}`);
}

/**
 * Razorpay webhook. MUST receive the raw request body (not JSON-parsed) to
 * verify the signature, which is why this route is mounted with
 * express.raw() BEFORE the global express.json() middleware in server.ts —
 * same pattern as the Stripe webhook.
 *
 * Dashboard -> Settings -> Webhooks -> add endpoint -> /api/billing/razorpay/webhook
 * Events to enable: subscription.activated, subscription.charged,
 * subscription.pending, subscription.halted, subscription.cancelled,
 * subscription.completed
 */
export const razorpayWebhookRouter = Router();

razorpayWebhookRouter.post(
  '/api/billing/razorpay/webhook',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    const signature = req.headers['x-razorpay-signature'] as string | undefined;
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;

    if (!signature || !webhookSecret) {
      console.error('[Razorpay] Webhook missing signature or RAZORPAY_WEBHOOK_SECRET.');
      return res.status(400).send('Webhook not configured.');
    }

    const rawBody = req.body as Buffer;
    const expectedSignature = crypto.createHmac('sha256', webhookSecret).update(rawBody).digest('hex');

    if (expectedSignature !== signature) {
      console.error('[Razorpay] Webhook signature verification failed.');
      return res.status(400).send('Invalid signature.');
    }

    let event: any;
    try {
      event = JSON.parse(rawBody.toString('utf-8'));
    } catch (err) {
      console.error('[Razorpay] Webhook body was not valid JSON:', err);
      return res.status(400).send('Invalid payload.');
    }

    try {
      const entity = event?.payload?.subscription?.entity;
      switch (event.event) {
        case 'subscription.activated':
        case 'subscription.charged':
        case 'subscription.pending':
        case 'subscription.halted':
        case 'subscription.cancelled':
        case 'subscription.completed':
          if (entity) await syncRazorpaySubscriptionToFirestore(entity);
          break;
        case 'qr_code.credited': {
          const qrEntity = event?.payload?.qr_code?.entity;
          const paymentEntity = event?.payload?.payment?.entity;
          if (qrEntity) await grantQrPassToFirestore(qrEntity, paymentEntity);
          break;
        }
        default:
          // Ignore anything we don't care about (e.g. payment.* events on their
          // own - subscription.* and qr_code.credited already carry everything
          // we need).
          break;
      }
      res.json({ received: true });
    } catch (err) {
      console.error('[Razorpay] Webhook handler error:', err);
      res.status(500).send('Webhook handler failed.');
    }
  }
);
