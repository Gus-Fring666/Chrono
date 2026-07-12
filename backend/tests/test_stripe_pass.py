"""Backend API contract tests for the Stripe 30-day Pro pass flow."""
import os
import pytest
import requests

BASE_URL = os.environ.get("REACT_APP_BACKEND_URL", "https://chrono-ai-app.preview.emergentagent.com").rstrip("/")


@pytest.fixture(scope="module")
def api_client():
    s = requests.Session()
    s.headers.update({"Content-Type": "application/json"})
    return s


# ---------- Public billing config ----------
class TestBillingConfig:
    def test_billing_config_returns_pass_mode(self, api_client):
        r = api_client.get(f"{BASE_URL}/api/billing/config")
        assert r.status_code == 200
        data = r.json()
        assert data.get("stripe") == "pass"
        assert data.get("passPriceUsd") == 4
        assert data.get("passDays") == 30


# ---------- Authed endpoints must reject unauthenticated calls ----------
class TestStripePassAuthGuards:
    def test_create_pass_checkout_requires_auth(self, api_client):
        r = api_client.post(f"{BASE_URL}/api/billing/stripe/create-pass-checkout", json={})
        assert r.status_code == 401
        body = r.json()
        assert body.get("code") == "AUTH_REQUIRED"
        assert "Authorization" in (body.get("error") or "")

    def test_pass_status_requires_auth(self, api_client):
        r = api_client.get(f"{BASE_URL}/api/billing/stripe/pass-status/cs_test_abc")
        assert r.status_code == 401
        body = r.json()
        assert body.get("code") == "AUTH_REQUIRED"

    def test_pass_status_requires_auth_with_bad_token(self, api_client):
        r = api_client.get(
            f"{BASE_URL}/api/billing/stripe/pass-status/cs_test_abc",
            headers={"Authorization": "Bearer not-a-real-token"},
        )
        # requireAuth should fail closed - either AUTH_INVALID or AUTH_REQUIRED
        assert r.status_code in (401, 500)


# ---------- Webhook is public, tolerates junk payloads ----------
class TestStripeWebhook:
    def test_webhook_ignores_non_checkout_events(self, api_client):
        r = api_client.post(
            f"{BASE_URL}/api/webhook/stripe",
            data='{"foo":"bar"}',
            headers={"Content-Type": "application/json"},
        )
        assert r.status_code == 200
        assert r.json() == {"received": True}

    def test_webhook_ignores_empty_body(self, api_client):
        r = api_client.post(
            f"{BASE_URL}/api/webhook/stripe",
            data="{}",
            headers={"Content-Type": "application/json"},
        )
        # Empty body should still be tolerated (no sessionId to look up)
        assert r.status_code == 200
        assert r.json() == {"received": True}

    def test_webhook_bad_json_returns_400(self, api_client):
        r = api_client.post(
            f"{BASE_URL}/api/webhook/stripe",
            data="not-json-at-all",
            headers={"Content-Type": "application/json"},
        )
        # JSON.parse throws -> caught -> 400
        assert r.status_code == 400
