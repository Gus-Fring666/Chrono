import { auth } from '../firebase';

export class PaywallError extends Error {
  code: 'QUOTA_EXCEEDED' | 'PRO_REQUIRED';
  constructor(code: 'QUOTA_EXCEEDED' | 'PRO_REQUIRED', message: string) {
    super(message);
    this.code = code;
    this.name = 'PaywallError';
  }
}

/**
 * Drop-in replacement for fetch() against our own /api/* routes.
 * - Attaches the current user's Firebase ID token automatically.
 * - Throws a PaywallError when the server says "quota used up" or "Pro only",
 *   so callers can catch it and open the upgrade modal instead of showing
 *   a generic error toast.
 *
 * Usage:
 *   const res = await authedFetch('/api/prioritize', {
 *     method: 'POST',
 *     body: JSON.stringify({ tasks }),
 *   });
 */
export async function authedFetch(path: string, options: RequestInit = {}): Promise<Response> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('You must be signed in to do that.');
  }
  const idToken = await user.getIdToken();

  const res = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
      Authorization: `Bearer ${idToken}`,
    },
  });

  if (res.status === 403) {
    const body = await res.clone().json().catch(() => null);
    if (body?.code === 'QUOTA_EXCEEDED' || body?.code === 'PRO_REQUIRED') {
      // Let any mounted <PaywallModal /> know it should open, without having
      // to prop-drill a callback through every panel that calls the API.
      window.dispatchEvent(new CustomEvent('chrono:paywall', { detail: { code: body.code } }));
      throw new PaywallError(body.code, body.error || 'Upgrade required.');
    }
  }

  return res;
}
