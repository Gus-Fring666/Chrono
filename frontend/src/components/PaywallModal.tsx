import React, { useEffect, useState } from 'react';
import { Sparkles, X, Check, Loader2 } from 'lucide-react';
import { authedFetch } from '../lib/apiClient';
import { PRO_MONTHLY_PRICE_INR, PRO_MONTHLY_PRICE_USD } from '../shared/entitlements';

declare global {
  interface Window {
    Razorpay: any;
  }
}

interface PaywallModalProps {
  userId: string | undefined;
}

const PRO_PERKS = [
  'Unlimited AI task prioritization & daily planning',
  'Unlimited Chrono-Coach mentor sessions',
  'Unlimited Voice Notes',
  'Priority Gemini model routing (fewer fallbacks)',
];

/**
 * Mount this ONCE near the root of the app (e.g. in App.tsx, alongside
 * everything already rendered when a user is logged in). It stays invisible
 * until:
 *   - the server rejects a request with QUOTA_EXCEEDED / PRO_REQUIRED
 *     (dispatched as a 'chrono:paywall' window event by authedFetch), or
 *   - something calls window.dispatchEvent(new CustomEvent('chrono:paywall'))
 *     directly, e.g. from an "Upgrade" button in settings.
 */
export default function PaywallModal({ userId }: PaywallModalProps) {
  const [open, setOpen] = useState(false);
  const [reasonCode, setReasonCode] = useState<'QUOTA_EXCEEDED' | 'PRO_REQUIRED' | null>(null);
  const [loadingProvider, setLoadingProvider] = useState<'stripe' | 'razorpay' | 'qr' | null>(null);
  const [error, setError] = useState('');
  const [razorpayNotice, setRazorpayNotice] = useState('');
  const [qrView, setQrView] = useState<{ imageUrl: string; closeBy: number } | null>(null);
  const [qrExpired, setQrExpired] = useState(false);
  const [stripeMode, setStripeMode] = useState<'subscription' | 'pass' | 'unconfigured'>('subscription');
  const [passNotice, setPassNotice] = useState('');
  const [stripeBuildingNotice, setStripeBuildingNotice] = useState(false);

  // Which Stripe flow the server is configured for (recurring subscription
  // vs one-time 30-day pass via the Emergent test key).
  useEffect(() => {
    fetch('/api/billing/config')
      .then((r) => r.json())
      .then((cfg) => setStripeMode(cfg.stripe || 'subscription'))
      .catch(() => {});
  }, []);

  // Returning from a one-time pass checkout: poll until the payment is
  // confirmed server-side (the poll itself is what grants Pro idempotently).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const sessionId = params.get('stripe_pass_session_id');
    if (!sessionId) return;
    window.history.replaceState({}, '', window.location.pathname);
    setOpen(true);
    setPassNotice('Confirming your payment…');

    let attempts = 0;
    let cancelled = false;
    const poll = async () => {
      attempts += 1;
      try {
        const res = await authedFetch(`/api/billing/stripe/pass-status/${sessionId}`);
        const data = await res.json();
        if (cancelled) return;
        if (data.paymentStatus === 'paid') {
          setPassNotice('Payment successful — your 30-day Pro pass is active! 🎉');
          return;
        }
        if (data.status === 'expired') {
          setPassNotice('');
          setError('That checkout session expired. Please try again.');
          return;
        }
      } catch {
        // transient — keep polling
      }
      if (cancelled) return;
      if (attempts < 8) {
        setTimeout(poll, 2500);
      } else {
        setPassNotice('');
        setError("We couldn't confirm the payment yet. If you paid, Pro will activate shortly.");
      }
    };
    poll();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail;
      setReasonCode(detail?.code || null);
      setOpen(true);
    };
    window.addEventListener('chrono:paywall', handler);
    return () => window.removeEventListener('chrono:paywall', handler);
  }, []);

  // If a mounted <PaywallModal /> is showing the QR view and the realtime
  // subscription listener (useSubscription, wired via App.tsx passing isPro
  // down — see note below) flips to Pro, this modal should auto-close instead
  // of leaving a stale QR on screen. This component doesn't call useSubscription
  // itself today, so implement this by listening for a lightweight custom event
  // instead: dispatch 'chrono:pro-activated' from anywhere already watching
  // subscription state. If App.tsx already renders <PaywallModal /> beside a
  // component using useSubscription, wire that component to call
  // window.dispatchEvent(new CustomEvent('chrono:pro-activated')) inside a
  // useEffect keyed on `isPro` transitioning to true — do that in the same
  // component in App.tsx that already tracks `isPro` for the header PRO badge,
  // not inside PaywallModal itself.
  useEffect(() => {
    const handler = () => {
      setQrView(null);
      setOpen(false);
    };
    window.addEventListener('chrono:pro-activated', handler);
    return () => window.removeEventListener('chrono:pro-activated', handler);
  }, []);

  useEffect(() => {
    if (!qrView) return;
    const msRemaining = qrView.closeBy * 1000 - Date.now();
    if (msRemaining <= 0) {
      setQrExpired(true);
      return;
    }
    const timer = setTimeout(() => setQrExpired(true), msRemaining);
    return () => clearTimeout(timer);
  }, [qrView]);

  if (!open || !userId) return null;

  const headline =
    reasonCode === 'PRO_REQUIRED'
      ? 'Chrono-Coach is a Pro feature'
      : reasonCode === 'QUOTA_EXCEEDED'
      ? "You've used today's free AI actions"
      : 'Upgrade to Chrono Pro';

  // Stripe payments are intentionally disabled for launch — clicking the card
  // option shows a "building mode" notice instead of starting a checkout.
  const handleStripeUpgrade = () => {
    setError('');
    setPassNotice('');
    setStripeBuildingNotice(true);
  };

  const handleStripeUpgradeDisabled = async () => {
    setLoadingProvider('stripe');
    setError('');
    try {
      const endpoint =
        stripeMode === 'pass'
          ? '/api/billing/stripe/create-pass-checkout'
          : '/api/billing/create-checkout-session';
      const res = await authedFetch(endpoint, { method: 'POST' });
      const data = await res.json();
      if (data.url) {
        window.location.href = data.url;
      } else {
        setError(data.error || 'Could not start checkout. Please try again.');
      }
    } catch (err: any) {
      setError(err.message || 'Something went wrong. Please try again.');
    } finally {
      setLoadingProvider(null);
    }
  };

  const handleRazorpayUpgrade = async () => {
    setLoadingProvider('razorpay');
    setError('');
    setRazorpayNotice('');
    try {
      const res = await authedFetch('/api/billing/razorpay/create-subscription', { method: 'POST' });
      const data = await res.json();
      if (!data.subscriptionId || !data.keyId) {
        setError(data.error || 'Could not start checkout. Please try again.');
        setLoadingProvider(null);
        return;
      }

      const RazorpayCtor = window.Razorpay;
      if (!RazorpayCtor) {
        setError('Payments are not available right now — please refresh and try again.');
        setLoadingProvider(null);
        return;
      }

      const rzp = new RazorpayCtor({
        key: data.keyId,
        subscription_id: data.subscriptionId,
        name: 'Chrono',
        description: 'Chrono Pro — monthly',
        theme: { color: '#ff510d' },
        handler: () => {
          // The subscription only actually flips to "active" once Razorpay's
          // webhook confirms the first charge (a moment after this callback
          // fires) — useSubscription's realtime listener will pick that up
          // and the PRO badge will update on its own, no reload needed.
          setRazorpayNotice("Payment received — activating your Pro plan, this can take a few seconds…");
          setLoadingProvider(null);
        },
        modal: {
          ondismiss: () => setLoadingProvider(null),
        },
      });

      rzp.on('payment.failed', () => {
        setError('Payment failed. Please try again or use a different method.');
        setLoadingProvider(null);
      });

      rzp.open();
    } catch (err: any) {
      setError(err.message || 'Something went wrong. Please try again.');
      setLoadingProvider(null);
    }
  };

  const handleShowUpiQr = async () => {
    setLoadingProvider('qr');
    setError('');
    setQrExpired(false);
    try {
      const res = await authedFetch('/api/billing/razorpay/create-qr-code', { method: 'POST' });
      const data = await res.json();
      if (data.imageUrl) {
        setQrView({ imageUrl: data.imageUrl, closeBy: data.closeBy });
      } else {
        setError(data.error || 'Could not generate a QR code. Please try again.');
      }
    } catch (err: any) {
      setError(err.message || 'Something went wrong. Please try again.');
    } finally {
      setLoadingProvider(null);
    }
  };

  return (
    <div className="fixed inset-0 z-[10000] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-[#2A1010] border border-[#442020] rounded-[24px] p-6 md:p-8 w-full max-w-[440px] shadow-2xl relative">
        <button
          onClick={() => setOpen(false)}
          className="absolute top-4 right-4 text-white/50 hover:text-white transition"
          aria-label="Close"
        >
          <X size={20} />
        </button>

        <div className="flex items-center gap-3 mb-2">
          <div className="p-2 rounded-full bg-orange-500/20">
            <Sparkles size={22} className="text-orange-400" />
          </div>
          <h2 className="text-lg font-semibold text-white">{headline}</h2>
        </div>

        <p className="text-sm text-white/60 mb-5">
          Upgrade to Chrono Pro for unlimited AI-powered planning — no more daily limits.
        </p>

        <ul className="flex flex-col gap-2 mb-6">
          {PRO_PERKS.map((perk) => (
            <li key={perk} className="flex items-start gap-2 text-sm text-white/85">
              <Check size={16} className="text-orange-400 mt-0.5 shrink-0" />
              <span>{perk}</span>
            </li>
          ))}
        </ul>

        <div className="flex items-end justify-between mb-5">
          <div>
            <span className="text-2xl font-bold text-white">₹{PRO_MONTHLY_PRICE_INR}</span>
            <span className="text-white/50 text-sm"> / month</span>
            {stripeMode === 'pass' && (
              <p data-testid="pass-price-note" className="text-xs text-white/50 mt-1">
                or ${PRO_MONTHLY_PRICE_USD} one-time by card — 30-day Pro pass, no auto-renew
              </p>
            )}
          </div>
        </div>

        {error && <p data-testid="paywall-error" className="text-red-400 text-sm mb-3">{error}</p>}
        {razorpayNotice && <p className="text-orange-300 text-sm mb-3">{razorpayNotice}</p>}
        {passNotice && <p data-testid="stripe-pass-notice" className="text-orange-300 text-sm mb-3">{passNotice}</p>}

        {qrView ? (
          <div className="flex flex-col items-center gap-3 mb-2">
            {qrExpired ? (
              <div className="text-center py-6">
                <p className="text-sm text-white/70 mb-3">This QR code has expired.</p>
                <button
                  onClick={handleShowUpiQr}
                  className="text-sm text-orange-400 hover:text-orange-300 underline"
                >
                  Generate a new one
                </button>
              </div>
            ) : (
              <>
                <img
                  src={qrView.imageUrl}
                  alt="Scan to pay with any UPI app"
                  className="w-52 h-52 rounded-xl bg-white p-2"
                />
                <p className="text-xs text-white/60 text-center">
                  Scan with GPay, PhonePe, Paytm, or any UPI app. One-time payment,
                  no auto-renew — this activates the moment payment lands.
                </p>
                <button
                  onClick={() => setQrView(null)}
                  className="text-xs text-white/50 hover:text-white/80 underline"
                >
                  Use a different payment method
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            <button
              onClick={handleRazorpayUpgrade}
              disabled={loadingProvider !== null}
              className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-white font-medium flex items-center justify-center gap-2 transition"
            >
              {loadingProvider === 'razorpay' ? <Loader2 size={18} className="animate-spin" /> : <Sparkles size={18} />}
              {loadingProvider === 'razorpay' ? 'Opening checkout…' : 'Pay with UPI / Cards (Razorpay)'}
            </button>

            <button
              onClick={handleShowUpiQr}
              disabled={loadingProvider !== null}
              className="w-full py-3 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-60 text-white font-medium flex items-center justify-center gap-2 transition border border-white/15"
            >
              {loadingProvider === 'qr' ? <Loader2 size={18} className="animate-spin" /> : null}
              {loadingProvider === 'qr' ? 'Generating QR…' : 'Scan UPI QR (one-time, no auto-renew)'}
            </button>

            <button
              data-testid="stripe-pay-button"
              onClick={handleStripeUpgrade}
              disabled={loadingProvider !== null}
              className="w-full py-3 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-60 text-white font-medium flex items-center justify-center gap-2 transition border border-white/15"
            >
              {loadingProvider === 'stripe' ? <Loader2 size={18} className="animate-spin" /> : null}
              {loadingProvider === 'stripe'
                ? 'Redirecting to checkout…'
                : stripeMode === 'pass'
                ? 'Pay with card (Stripe) — 30-day pass'
                : 'Pay with international card (Stripe)'}
            </button>
            {stripeBuildingNotice && (
              <div
                data-testid="stripe-building-notice"
                className="rounded-xl border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm text-amber-300"
              >
                🚧 Card payments (Stripe) are currently in building mode and will be available soon.
                Please use <span className="font-semibold text-white">Pay with UPI / Cards (Razorpay)</span> to upgrade for now.
              </div>
            )}
          </div>
        )}

        <button
          onClick={() => setOpen(false)}
          className="w-full py-2 mt-2 text-white/50 hover:text-white/80 text-sm transition"
        >
          Maybe later
        </button>
      </div>
    </div>
  );
}
