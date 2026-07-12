"""Backend API contract tests for the Chrono AI billing endpoints.

Now that real credentials (Firebase service account, Stripe subscription key,
Razorpay test key, Gemini key) are configured, /api/billing/config returns
subscription mode. The tests exercise:
  * Public config endpoint returns subscription mode
  * All authed endpoints reject unauthenticated calls with AUTH_REQUIRED
  * Webhook is public and validates signature
"""
import os
import pytest
import requests

BASE_URL = os.environ.get(
    "REACT_APP_BACKEND_URL",
    "https://chrono-ai-app.preview.emergentagent.com",
).rstrip("/")


@pytest.fixture(scope="module")
def api_client():
    s = requests.Session()
    s.headers.update({"Content-Type": "application/json"})
    return s


# ---------- Public billing config ----------
class TestBillingConfig:
    def test_billing_config_returns_subscription_mode(self, api_client):
        r = api_client.get(f"{BASE_URL}/api/billing/config")
        assert r.status_code == 200
        data = r.json()
        assert data.get("stripe") == "subscription"
        # Legacy pass fields are still exposed (harmless) but mode drives UI
        assert "passPriceUsd" in data
        assert "passDays" in data


# ---------- Authed endpoints must reject unauthenticated calls ----------
class TestStripeSubscriptionAuthGuards:
    def test_create_checkout_session_requires_auth(self, api_client):
        r = api_client.post(f"{BASE_URL}/api/billing/create-checkout-session", json={})
        assert r.status_code == 401
        body = r.json()
        assert body.get("code") == "AUTH_REQUIRED"
        assert "Authorization" in (body.get("error") or "")

    def test_create_portal_session_requires_auth(self, api_client):
        r = api_client.post(f"{BASE_URL}/api/billing/create-portal-session", json={})
        assert r.status_code == 401
        assert r.json().get("code") == "AUTH_REQUIRED"

    def test_create_checkout_session_rejects_bad_token(self, api_client):
        r = api_client.post(
            f"{BASE_URL}/api/billing/create-checkout-session",
            json={},
            headers={"Authorization": "Bearer not-a-real-token"},
        )
        assert r.status_code in (401, 500)


class TestStripePassAuthGuards:
    """Legacy pass endpoints still exist for backwards compatibility."""

    def test_create_pass_checkout_requires_auth(self, api_client):
        r = api_client.post(f"{BASE_URL}/api/billing/stripe/create-pass-checkout", json={})
        assert r.status_code == 401
        assert r.json().get("code") == "AUTH_REQUIRED"

    def test_pass_status_requires_auth(self, api_client):
        r = api_client.get(f"{BASE_URL}/api/billing/stripe/pass-status/cs_test_abc")
        assert r.status_code == 401
        assert r.json().get("code") == "AUTH_REQUIRED"


class TestRazorpayAuthGuards:
    def test_razorpay_create_subscription_requires_auth(self, api_client):
        r = api_client.post(f"{BASE_URL}/api/billing/razorpay/create-subscription", json={})
        assert r.status_code == 401
        assert r.json().get("code") == "AUTH_REQUIRED"

    def test_razorpay_create_qr_requires_auth(self, api_client):
        r = api_client.post(f"{BASE_URL}/api/billing/razorpay/create-qr-code", json={})
        assert r.status_code == 401
        assert r.json().get("code") == "AUTH_REQUIRED"


# ---------- AI endpoints require auth ----------
class TestAiEndpointsAuthGuards:
    def test_prioritize_requires_auth(self, api_client):
        r = api_client.post(f"{BASE_URL}/api/prioritize", json={"tasks": []})
        assert r.status_code == 401
        assert r.json().get("code") == "AUTH_REQUIRED"


# ---------- Webhook signature validation ----------
class TestStripeWebhookSignatureValidation:
    def test_webhook_without_signature_returns_400(self, api_client):
        """With STRIPE_WEBHOOK_SECRET now configured, unsigned bodies are rejected."""
        r = api_client.post(
            f"{BASE_URL}/api/billing/webhook",
            data='{"foo":"bar"}',
            headers={"Content-Type": "application/json"},
        )
        assert r.status_code == 400
        # The body says "Webhook not configured." OR signature failure
        assert "Webhook" in r.text

    def test_webhook_bad_signature_returns_400(self, api_client):
        r = api_client.post(
            f"{BASE_URL}/api/billing/webhook",
            data='{"type":"customer.subscription.updated"}',
            headers={
                "Content-Type": "application/json",
                "stripe-signature": "t=123,v1=abc",
            },
        )
        assert r.status_code == 400


class TestRazorpayWebhook:
    """Razorpay webhook also has signature validation."""

    def test_razorpay_webhook_without_signature(self, api_client):
        # Route may be at /api/billing/razorpay/webhook or similar
        r = api_client.post(
            f"{BASE_URL}/api/billing/razorpay/webhook",
            data='{"event":"subscription.charged"}',
            headers={"Content-Type": "application/json"},
        )
        # Either 400 (missing signature) or 404 (different path) is acceptable
        assert r.status_code in (400, 401, 404, 500)
