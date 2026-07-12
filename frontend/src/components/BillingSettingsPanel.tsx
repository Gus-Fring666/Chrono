import React, { useState } from 'react';
import { CreditCard, Loader2, Sparkles, X } from 'lucide-react';
import { authedFetch } from '../lib/apiClient';
import { useSubscription } from '../hooks/useSubscription';

interface BillingSettingsPanelProps {
  userId: string | undefined;
  open: boolean;
  onClose: () => void;
}

function formatBillingDate(value: string) {
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date(value));
}

export default function BillingSettingsPanel({ userId, open, onClose }: BillingSettingsPanelProps) {
  const { loading, subscription, usage, limits } = useSubscription(userId);
  const [portalLoading, setPortalLoading] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  if (!open || !userId) return null;

  const handleUpgrade = () => {
    onClose();
    window.dispatchEvent(new CustomEvent('chrono:paywall', { detail: { code: null } }));
  };

  const handleManageBilling = async () => {
    setPortalLoading(true);
    setError('');
    setNotice('');
    try {
      const res = await authedFetch('/api/billing/create-portal-session', { method: 'POST' });
      const data = await res.json();
      if (data.url) {
        window.location.href = data.url;
      } else {
        setError(data.error || 'Could not open billing portal. Please try again.');
      }
    } catch (err: any) {
      setError(err.message || 'Something went wrong. Please try again.');
    } finally {
      setPortalLoading(false);
    }
  };

  const handleCancelSubscription = async () => {
    setCancelling(true);
    setError('');
    setNotice('');
    try {
      const res = await authedFetch('/api/billing/razorpay/cancel-subscription', { method: 'POST' });
      const data = await res.json();
      if (data.success) {
        setNotice("Your subscription has been scheduled to cancel \u2014 you'll keep Pro until the period ends.");
        setConfirmingCancel(false);
      } else {
        setError(data.error || 'Could not schedule cancellation. Please try again.');
      }
    } catch (err: any) {
      setError(err.message || 'Something went wrong. Please try again.');
    } finally {
      setCancelling(false);
    }
  };

  const periodEnd = subscription.currentPeriodEnd ? formatBillingDate(subscription.currentPeriodEnd) : null;
  const isRequestInFlight = portalLoading || cancelling;

  return (
    <div className="fixed inset-0 z-[10000] bg-black/70 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="bg-[#2A1010] border border-[#442020] rounded-[24px] p-6 md:p-8 w-full max-w-[440px] shadow-2xl relative">
        <button
          onClick={onClose}
          className="absolute top-4 right-4 text-white/50 hover:text-white transition"
          aria-label="Close"
        >
          <X size={20} />
        </button>

        {loading ? (
          <div className="flex items-center gap-3 text-white">
            <Loader2 size={20} className="animate-spin text-orange-400" />
            <span className="text-sm text-white/70">Loading billing details...</span>
          </div>
        ) : subscription.tier === 'free' ? (
          <>
            <div className="flex items-center gap-3 mb-2">
              <div className="p-2 rounded-full bg-orange-500/20">
                <Sparkles size={22} className="text-orange-400" />
              </div>
              <h2 className="text-lg font-semibold text-white">You're on the Free plan</h2>
            </div>

            {limits.dailyAiCalls !== 'unlimited' && (
              <p className="text-sm text-white/60 mb-5">
                {usage.aiCallsUsed} of {limits.dailyAiCalls} AI actions used today
              </p>
            )}

            <button
              onClick={handleUpgrade}
              className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-medium flex items-center justify-center gap-2 transition"
            >
              <Sparkles size={18} />
              Upgrade to Pro
            </button>
          </>
        ) : (
          <>
            <div className="flex items-center gap-3 mb-2">
              <div className="p-2 rounded-full bg-orange-500/20">
                <CreditCard size={22} className="text-orange-400" />
              </div>
              <h2 className="text-lg font-semibold text-white">You're on Chrono Pro {'\u2728'}</h2>
            </div>

            <div className="flex flex-col gap-2 mb-5">
              <p className="text-sm text-white/70">
                Status: <span className="text-white capitalize">{subscription.status}</span>
              </p>
              {periodEnd && subscription.cancelAtPeriodEnd && (
                <p className="text-sm text-amber-300">
                  Your plan ends on {periodEnd} {'\u2014'} you'll keep Pro access until then.
                </p>
              )}
              {periodEnd && !subscription.cancelAtPeriodEnd && (subscription.provider === 'razorpay_qr' || subscription.provider === 'stripe_pass') && (
                <p className="text-sm text-white/60">
                  Expires on {periodEnd} {'\u2014'} one-time pass, doesn't auto-renew.
                </p>
              )}
              {periodEnd && !subscription.cancelAtPeriodEnd && subscription.provider !== 'razorpay_qr' && subscription.provider !== 'stripe_pass' && (
                <p className="text-sm text-white/60">Renews on {periodEnd}</p>
              )}
            </div>

            {error && <p className="text-red-400 text-sm mb-3">{error}</p>}
            {notice && <p className="text-orange-300 text-sm mb-3">{notice}</p>}

            {subscription.provider === 'stripe' && (
              <button
                onClick={handleManageBilling}
                disabled={isRequestInFlight}
                className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 disabled:opacity-60 text-white font-medium flex items-center justify-center gap-2 transition"
              >
                {portalLoading ? <Loader2 size={18} className="animate-spin" /> : <CreditCard size={18} />}
                {portalLoading ? 'Opening billing portal...' : 'Manage Billing'}
              </button>
            )}

            {subscription.provider === 'razorpay' && !subscription.cancelAtPeriodEnd && !confirmingCancel && (
              <button
                onClick={() => setConfirmingCancel(true)}
                disabled={isRequestInFlight}
                className="w-full py-3 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-60 text-white font-medium flex items-center justify-center gap-2 transition border border-white/15"
              >
                Cancel Subscription
              </button>
            )}

            {(subscription.provider === 'razorpay_qr' || subscription.provider === 'stripe_pass') && (
              <button
                data-testid="renew-pass-button"
                onClick={handleUpgrade}
                className="w-full py-3 rounded-xl bg-orange-500 hover:bg-orange-600 text-white font-medium flex items-center justify-center gap-2 transition"
              >
                <Sparkles size={18} />
                {subscription.provider === 'razorpay_qr' ? 'Renew with UPI QR' : 'Renew Pro Pass'}
              </button>
            )}

            {confirmingCancel && (
              <div className="rounded-2xl border border-white/10 bg-white/5 p-4">
                <p className="text-sm text-white/75 mb-4">
                  Are you sure? You'll keep Pro access until your current billing period ends, then drop to Free.
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setConfirmingCancel(false)}
                    disabled={isRequestInFlight}
                    className="py-2.5 rounded-xl bg-white/10 hover:bg-white/15 disabled:opacity-60 text-white text-sm font-medium transition border border-white/15"
                  >
                    No, keep my plan
                  </button>
                  <button
                    onClick={handleCancelSubscription}
                    disabled={isRequestInFlight}
                    className="py-2.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 disabled:opacity-60 text-amber-100 text-sm font-medium flex items-center justify-center gap-2 transition border border-amber-300/20"
                  >
                    {cancelling ? <Loader2 size={16} className="animate-spin" /> : null}
                    {cancelling ? 'Cancelling...' : 'Yes, cancel'}
                  </button>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
