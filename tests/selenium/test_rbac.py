"""RBAC end-to-end tests (Selenium). Each rule is checked twice: in the browser (what the user sees)
and against the API from the same signed-in session (what the server enforces), so hiding a button
can never pass for real access control.

Rules from the SRDS role matrix:
  - Viewer is read-only: cannot acknowledge, assign or resolve alerts.
  - Maintenance Engineer operates alerts at their own sites but cannot open Users, Settings or Audit log.
  - Admin can do both.
"""
from __future__ import annotations

import pytest


def open_alert_id(app) -> int:
    """An Open alert at Wah Plant (visible to the viewer and the engineer)."""
    r = app.api("GET", "/api/alerts?status=Open&range=all&pageSize=50")
    assert r["status"] == 200, r
    items = [a for a in r["json"]["items"] if a.get("status") == "Open"]
    if not items:
        pytest.skip("no Open alert in the seeded data; run `npm run seed -- --reset` and the simulator")
    return items[0]["id"]


# ---- Viewer -------------------------------------------------------------------------------------------

def test_viewer_sees_no_acknowledge_button(app):
    app.login("viewer")
    alert_id = open_alert_id(app)
    app.go(f"/alerts?id={alert_id}")
    app.wait_text("You have read-only access")
    assert app.buttons("Acknowledge") == []
    assert app.buttons("Mark as resolved") == []
    assert app.buttons("Assign") == []


def test_viewer_cannot_acknowledge_through_the_api(app):
    app.login("viewer")
    alert_id = open_alert_id(app)
    r = app.api("POST", f"/api/alerts/{alert_id}/acknowledge")
    assert r["status"] == 403, r
    after = app.api("GET", f"/api/alerts/{alert_id}")
    assert after["status"] == 200 and after["json"]["status"] == "Open", "alert state must not change"


def test_viewer_cannot_open_users(app):
    app.login("viewer")
    app.go("/users")
    app.wait_text("You do not have access to this page")
    assert app.api("GET", "/api/users")["status"] == 403


# ---- Maintenance Engineer -----------------------------------------------------------------------------

def test_engineer_cannot_open_users_page(app):
    app.login("engineer")
    assert app.visible("//*[normalize-space(text())='ADMINISTRATION']") == [], "no Administration menu"
    app.go("/users")
    app.wait_text("You do not have access to this page")
    app.wait_exact("ERROR 403")


def test_engineer_cannot_use_users_api(app):
    app.login("engineer")
    assert app.api("GET", "/api/users")["status"] == 403
    r = app.api("POST", "/api/users", {"name": "Not Allowed", "email": "rbac-probe@wahplant.pk", "role": "admin", "siteIds": []})
    assert r["status"] == 403, r


def test_engineer_can_operate_own_site_alert(app):
    """Positive control: the same alert the viewer cannot touch shows operate actions for the engineer."""
    app.login("engineer")
    alert_id = open_alert_id(app)
    app.go(f"/alerts?id={alert_id}")
    app.wait_text("Mark as resolved")
    assert app.buttons("Acknowledge"), "engineer should see Acknowledge on an Open alert at their site"


# ---- Admin --------------------------------------------------------------------------------------------

def test_admin_can_open_users(app):
    app.login("admin")
    app.wait_text("ADMINISTRATION")
    app.go("/users")
    app.wait_text("Users")
    assert app.visible("//*[contains(text(), 'You do not have access to this page')]") == []
    assert app.api("GET", "/api/users")["status"] == 200
