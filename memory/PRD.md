# Chrono AI — PRD / Agent Memory

## Original problem statement
Chrono AI: AI-powered productivity web app (tasks, daily planning, Pomodoro,
goals, calendar, voice notes, AI coach via Gemini). React 19 + TS + Vite +
Express (single server.ts, port 3000), Firebase Auth + Firestore, dual billing
(Stripe international + Razorpay India incl. UPI QR one-time pass), PWA.
Uploaded as chrono-with-payments.zip. Long-term goal: Capacitor native wrap for
Play Store. Latest user request (this session): "Add the Stripe integration to
my app."

## Architecture in this environment
- /app/frontend — the entire Chrono app (Express + Vite middleware, port 3000,
  supervisor program "frontend" runs `tsx server.ts` via yarn start)
- /app/backend — thin FastAPI proxy (port 8001) forwarding ALL requests to
  localhost:3000 so the ingress /api routing works (EXPRESS_TARGET in .env)
- Firebase project: chrono-8ebda (client config hardcoded in src/firebase.ts)

## What's been implemented (June 12, 2026 session)
- Codebase set up and running in preview (Vite allowedHosts enabled for dev)
- Stripe one-time "30-day Pro pass" flow using Emergent test key
  (STRIPE_API_KEY=sk_test_emergent → Emergent Stripe proxy
  https://integrations.emergentagent.com/stripe/v1):
  - server/stripePassRoutes.ts: POST /api/billing/stripe/create-pass-checkout,
    GET /api/billing/stripe/pass-status/:sessionId (idempotent Firestore-
    transaction grant), POST /api/webhook/stripe (re-fetches session, never
    trusts payload), GET /api/billing/config (tells frontend which Stripe mode)
  - payment_transactions Firestore collection records every checkout
  - types.ts: PaymentProvider += 'stripe_pass'; entitlements.ts time-boxes
    stripe_pass like razorpay_qr (30-day expiry)
  - PaywallModal: config-driven Stripe button (pass vs subscription), return
    polling via ?stripe_pass_session_id, pass price note; BillingSettingsPanel
    handles stripe_pass (expiry text + Renew Pro Pass button)
  - Existing recurring Stripe subscription code (stripeRoutes.ts) UNTOUCHED —
    auto-reactivates when STRIPE_SECRET_KEY + STRIPE_PRICE_ID_PRO_MONTHLY set
- Tested: iteration_1.json — backend 7/7, frontend flows 100%

## Credentials status (all in /app/frontend/.env — June 12, 2026)
- ALL CONFIGURED & E2E-VERIFIED: FIREBASE_SERVICE_ACCOUNT_BASE64 (chrono-8ebda),
  GEMINI_API_KEY, VITE_GOOGLE_CLIENT_ID, real Stripe test keys (subscription
  mode $4/mo — full payment E2E passed: checkout → webhook → Pro badge),
  Razorpay test keys (subscription creation verified; widget flow works),
  CLIENT_URL=preview URL (no production Cloud Run URL yet — must be swapped
  when deployed, along with re-pointing Stripe/Razorpay dashboard webhooks)
- Webhooks registered by user in both dashboards → Stripe webhook confirmed
  firing (synced tier=pro in Firestore)
- KNOWN ACCOUNT LIMITATION: Razorpay QR Codes API returns 404 even on direct
  calls — the QR Codes product is not enabled on the user's Razorpay account.
  Code is fine; user must enable QR Codes in Razorpay dashboard/support. Until
  then 'Scan UPI QR' shows a graceful error.
- Minor UX note: paywall headline price is ₹149/mo hardcoded (Stripe sub is
  $4/mo) — cosmetic, flagged by testing agent, not fixed (pass-mode note was
  added earlier; subscription-mode dual-currency display is P2)

## Test account
e2e-test-chrono@example.com / TestPass123! (real Firebase project)

## Payments audit (June 12, 2026 — second session)
- VERIFIED LIVE: Stripe checkout, billing portal, real Stripe webhook
  (subscription.updated event → signature verified → Firestore synced);
  Razorpay subscription creation + widget; Razorpay webhook HMAC verification
  (signed qr_code.credited grants 30-day pass in Firestore, tampered signature
  rejected 400 — simulated end-to-end with fresh user qr-test-chrono@example.com)
- Earlier "webhook signature failed" log lines were from our own pytest
  security suite (expected rejections), NOT real failures
- Razorpay QR creation still fails with Razorpay-side SERVER_ERROR: requires
  completed KYC + QR Codes product activation on the merchant account, and QR
  is only truly functional in LIVE mode (web-confirmed). Code path is correct.
  UX improved: 503 with message steering users to Razorpay checkout (also UPI).
- cancel-subscription now returns a clear message when Razorpay refuses
  ("no billing cycle") instead of a generic error.
- Security posture: prices/plan ids server-side only; all billing endpoints
  behind Firebase ID-token auth; both webhooks raw-body signature-verified;
  idempotent grants; funds settle to the user's own Stripe/Razorpay accounts.

## Deployment readiness (June 12, 2026)
- deployment_agent: PASS. Fixed its one blocker: Firebase client config moved
  from hardcoded src/firebase.ts to VITE_FIREBASE_* env vars in frontend/.env.
  App re-verified working after the change.
- User plan: deploy to Emergent production → attach custom domain (Entri flow)
  → then give me the final URL for Capacitor server.url + update CLIENT_URL +
  re-point Stripe/Razorpay dashboard webhooks to it.
- Razorpay QR: user is enabling the QR Codes product in their Razorpay
  dashboard (steps provided); re-verify create-qr-code endpoint once done and
  remind about adding the qr_code.credited webhook event.

## Launch adjustments (June 20, 2026)
- Stripe UI-disabled per user: clicking the Stripe button in PaywallModal shows
  an amber "currently in building mode — use Razorpay" notice
  (data-testid="stripe-building-notice") instead of starting checkout. ALL
  Stripe backend code/webhooks remain intact — re-enable by pointing the
  button back to handleStripeUpgradeDisabled (the preserved original handler).
  Fixed a hooks-order crash introduced during this change (useState was below
  an early return) — verified in-browser.
- Vercel/Netlify: no built-in Emergent integration; path = Save to GitHub →
  connect repo. Caveat: Express backend needs serverless adaptation there.
- Emergent production deploy attempt FAILED (Cloud Build build_image error).
  Local `yarn build` passes cleanly (vite + server.cjs + PWA), so failure is
  pipeline-side; not yet debugged (user pivoted to Vercel/Netlify).

## AI integrations audit (June 19, 2026)
- PRODUCT CHANGE (user request): Chrono-Coach is no longer hard Pro-gated —
  it now consumes the shared 5/day free AI credits (requirePro → enforceAiQuota
  on /api/productivity-coach; free.productivityCoach=true in entitlements).
  Verified: free user gets 5 real Gemini coach answers, 6th returns
  QUOTA_EXCEEDED → friendly quota chat message + paywall opens; header shows
  "0 AI left". Pro users unlimited (unchanged). requirePro kept in billing.ts
  (currently unused) in case a hard-gated feature returns.
- ROOT CAUSE of "systems taking a breather": user's own account is NOT Pro.
  Coach endpoint correctly returned 403 PRO_REQUIRED, but ProductivityCoach's
  generic catch displayed the misleading fallback text. FIXED: PaywallError now
  renders a proper "Chrono-Coach is a Pro feature" chat message (paywall modal
  opens simultaneously). Verified in-browser with free-test user.
- ALL 5 AI endpoints verified returning real Gemini output for Pro users:
  /api/productivity-coach (9s, tasks+planner blocks for the user's exact exam
  scenario), /api/generate-day, /api/suggest-goals, /api/suggest-task-time,
  /api/prioritize. Model fallback chain (gemini-3.5-flash → 3.1-flash-lite →
  flash-latest) all exist for this key.
- Test accounts: free-test-chrono@example.com / TestPass123! (FREE tier, for
  paywall testing)

## Code review pass (June 19, 2026)
- APPLIED: XSS fix (DOMPurify sanitization on Chrono-Coach dangerouslySetInnerHTML,
  ALLOWED_TAGS strong/em/br) — verified rendering unchanged; index-as-key fixes
  (planner hour rows keyed by timeLabel, AI goal suggestions composite key);
  empty catch blocks now log context (GCalContext, DailyGoalsPanel,
  DailyPlannerPanel, useSpeechRecognition benign ones commented); inline motion
  objects hoisted to module constants (PanelTransition, TodoListPanel);
  GCal context value memoized. tsc clean; app + panels + coach verified live.
- FALSE POSITIVES (not changed, verified correct): hook dependency warnings in
  useTaskReminders/useSubscription/useDailyStreak/GCalContext — flagged "deps"
  were TS types, module imports, stable setters, or functions defined inside
  the effect; actual dep arrays are complete.
- DEFERRED (documented, high regression risk vs. verified payment flows):
  GCal token storage migration localStorage→httpOnly cookies (would require
  proxying all Calendar calls through backend; GIS tokens are 1h, no refresh
  token stored); splitting large components (DailyGoalsPanel/App/TodoListPanel/
  ProductivityCoach); server.ts + razorpayRoutes complexity refactors.

## Prioritized backlog
- P0: User supplies FIREBASE_SERVICE_ACCOUNT_BASE64 → full E2E payment test
- P0 (original brief): Capacitor native wrap — needs production URL from user
  (live remote mode, server.url), package id com.chrono.ai, icons/splash from
  public/icons/icon-512.png, @capacitor/status-bar #8E1616, safe-area CSS
- P1: Real app icons (placeholders now), FCM push notifications
- P2: Growth loop (referrals, shareable weekly stats card, public SEO Pomodoro
  page), Play Store prerequisites (privacy policy URL, console accounts)
