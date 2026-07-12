import express, { Router } from 'express';
import Stripe from 'stripe';
import { requireAuth } from './billing';
import { getAdminDb } from './firebaseAdmin';
import { defaultSubscription } from '../src/shared/entitlements';
import type { Subscription } from '../src/types';

let stripeInstance: Stripe | null = null;
function getStripe(): Stripe {
  if (!stripeInstance) {
    const key = process.env.STRIPE_SECRET_KEY;
    if (!key) throw new Error('STRIPE_SECRET_KEY environment variable is missing.');
    stripeInstance = new Stripe(key);
  }
  return stripeInstance;
}

export const stripeRouter = Router();

/**
 * Creates a Stripe Checkout Session for the logged-in user and returns the
 * URL to redirect them to. Requires STRIPE_PRICE_ID_PRO_MONTHLY (create this
 * price in the Stripe Dashboard first).
 */
stripeRouter.post('/api/billing/create-checkout-session', requireAuth, async (req, res) => {
  try {
    const uid = req.uid!;
    const db = getAdminDb();
    const userRef = db.collection('users').doc(uid);
    const snap = await userRef.get();
    const userData = snap.data() || {};
    const email: string | undefined = userData.email;
    const existingSub: Subscription = userData.subscription || defaultSubscription();

    const stripe = getStripe();
    const priceId = process.env.STRIPE_PRICE_ID_PRO_MONTHLY;
    if (!priceId) {
      return res.status(500).json({ error: 'Pricing is not configured yet. STRIPE_PRICE_ID_PRO_MONTHLY is missing.' });
    }

    // Reuse the Stripe customer if this user already has one (e.g. re-subscribing).
    let customerId = existingSub.stripeCustomerId || undefined;
    if (!customerId) {
      const customer = await stripe.customers.create({
        email,
        metadata: { firebaseUid: uid },
      });
      customerId = customer.id;
    }

    const clientUrl = process.env.CLIENT_URL || 'http://localhost:3000';

    const session = await stripe.checkout.sessions.create({
      mode: 'subscription',
      customer: customerId,
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${clientUrl}/?checkout=success`,
      cancel_url: `${clientUrl}/?checkout=cancelled`,
      client_reference_id: uid,
      metadata: { firebaseUid: uid },
      subscription_data: { metadata: { firebaseUid: uid } },
    });

    // Store the customer id right away so a user who abandons checkout can
    // still be looked up later, and so we never create duplicate customers.
    await userRef.set(
      { subscription: { ...existingSub, stripeCustomerId: customerId, updatedAt: new Date().toISOString() } },
      { merge: true }
    );

    res.json({ url: session.url });
  } catch (err: any) {
    console.error('[Stripe] create-checkout-session failed:', err);
    res.status(500).json({ error: 'Could not start checkout. Please try again.' });
  }
});

/**
 * Lets a Pro user manage/cancel their subscription via Stripe's hosted
 * billing portal instead of you having to build cancel/upgrade UI yourself.
 */
stripeRouter.post('/api/billing/create-portal-session', requireAuth, async (req, res) => {
  try {
    const uid = req.uid!;
    const db = getAdminDb();
    const snap = await db.collection('users').doc(uid).get();
    const subscription: Subscription = snap.data()?.subscription || defaultSubscription();

    if (!subscription.stripeCustomerId) {
      return res.status(400).json({ error: 'No billing account found for this user yet.' });
    }

    const stripe = getStripe();
    const clientUrl = process.env.CLIENT_URL || 'http://localhost:3000';
    const portalSession = await stripe.billingPortal.sessions.create({
      customer: subscription.stripeCustomerId,
      return_url: `${clientUrl}/`,
    });

    res.json({ url: portalSession.url });
  } catch (err: any) {
    console.error('[Stripe] create-portal-session failed:', err);
    res.status(500).json({ error: 'Could not open billing portal. Please try again.' });
  }
});

function tierFromStripeStatus(status: Stripe.Subscription.Status): Subscription['status'] {
  switch (status) {
    case 'active':
      return 'active';
    case 'trialing':
      return 'trialing';
    case 'past_due':
    case 'unpaid':
      return 'past_due';
    case 'canceled':
    case 'incomplete_expired':
      return 'canceled';
    default:
      return 'none';
  }
}

async function syncSubscriptionToFirestore(subscription: Stripe.Subscription) {
  const uid = subscription.metadata?.firebaseUid;
  if (!uid) {
    console.warn('[Stripe] Webhook subscription had no firebaseUid metadata, skipping.', subscription.id);
    return;
  }

  const status = tierFromStripeStatus(subscription.status);
  const isLive = status === 'active' || status === 'trialing';
  const currentPeriodEndSec = (subscription as any).current_period_end as number | undefined;

  const userRef = getAdminDb().collection('users').doc(uid);
  const existing: Subscription = (await userRef.get()).data()?.subscription || defaultSubscription();

  const next: Subscription = {
    tier: isLive ? 'pro' : 'free',
    status,
    provider: 'stripe',
    stripeCustomerId: typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id,
    stripeSubscriptionId: subscription.id,
    // Preserved rather than nulled out — a user could in theory have a dormant
    // Razorpay subscription on file from before they switched to Stripe.
    razorpayCustomerId: existing.razorpayCustomerId ?? null,
    razorpaySubscriptionId: existing.razorpaySubscriptionId ?? null,
    currentPeriodEnd: currentPeriodEndSec ? new Date(currentPeriodEndSec * 1000).toISOString() : null,
    cancelAtPeriodEnd: subscription.cancel_at_period_end,
    updatedAt: new Date().toISOString(),
  };

  await userRef.set({ subscription: next }, { merge: true });
  console.log(`[Stripe] Synced subscription for user ${uid}: tier=${next.tier} status=${next.status}`);
}

/**
 * Stripe webhook. MUST receive the raw request body (not JSON-parsed) to
 * verify the signature, which is why this route is mounted with
 * express.raw() BEFORE the global express.json() middleware in server.ts.
 *
 * Dashboard -> Developers -> Webhooks -> add endpoint -> /api/billing/webhook
 * Events to send: checkout.session.completed, customer.subscription.updated,
 * customer.subscription.deleted
 */
export const stripeWebhookRouter = Router();

stripeWebhookRouter.post(
  '/api/billing/webhook',
  express.raw({ type: 'application/json' }),
  async (req, res) => {
    const signature = req.headers['stripe-signature'];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;

    if (!signature || !webhookSecret) {
      console.error('[Stripe] Webhook missing signature or STRIPE_WEBHOOK_SECRET.');
      return res.status(400).send('Webhook not configured.');
    }

    let event: Stripe.Event;
    try {
      event = getStripe().webhooks.constructEvent(req.body, signature, webhookSecret);
    } catch (err: any) {
      console.error('[Stripe] Webhook signature verification failed:', err.message);
      return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    try {
      switch (event.type) {
        case 'checkout.session.completed': {
          const session = event.data.object as Stripe.Checkout.Session;
          if (session.subscription) {
            const sub = await getStripe().subscriptions.retrieve(session.subscription as string);
            await syncSubscriptionToFirestore(sub);
          }
          break;
        }
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted': {
          const sub = event.data.object as Stripe.Subscription;
          await syncSubscriptionToFirestore(sub);
          break;
        }
        default:
          // Ignore anything we don't care about.
          break;
      }
      res.json({ received: true });
    } catch (err) {
      console.error('[Stripe] Webhook handler error:', err);
      res.status(500).send('Webhook handler failed.');
    }
  }
);
