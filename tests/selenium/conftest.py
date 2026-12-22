"""Selenium end-to-end fixtures for the RBAC suite.

Runs against a running stack (docker compose) through Nginx over HTTPS:
  BASE_URL             default https://localhost (in the compose e2e profile: https://nginx)
  DEMO_PASSWORD        the password the seed gave every demo account (required, never hard-coded)
  SELENIUM_REMOTE_URL  e.g. http://selenium:4444/wd/hub; when unset a local headless Chrome is used
  CHROME_HOST_RULES    optional Chrome --host-resolver-rules, e.g. "MAP localhost nginx" (compose e2e profile)
  E2E_ADMIN / E2E_ENGINEER / E2E_VIEWER   demo account e-mails (defaults match scripts/seed.ts)
"""
from __future__ import annotations

import json
import os
from pathlib import Path

import pytest
from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.support import expected_conditions as EC
from selenium.webdriver.support.ui import WebDriverWait

BASE_URL = os.environ.get("BASE_URL", "https://localhost").rstrip("/")
REMOTE = os.environ.get("SELENIUM_REMOTE_URL", "")
ARTIFACTS = Path(os.environ.get("E2E_ARTIFACTS", "reports/selenium"))
USERS = {
    "admin": os.environ.get("E2E_ADMIN", "hamza.ranjha@acousticsense.local"),
    "engineer": os.environ.get("E2E_ENGINEER", "faaiz.khan@acousticsense.local"),  # Wah Plant only
    "viewer": os.environ.get("E2E_VIEWER", "usman.ali@acousticsense.local"),  # Wah Plant only
}


def demo_password() -> str:
    pw = os.environ.get("DEMO_PASSWORD", "")
    if not pw:
        pytest.exit("Set DEMO_PASSWORD (the value used by `npm run seed`) before running the Selenium suite.", returncode=2)
    return pw


@pytest.fixture
def driver(request):
    opts = webdriver.ChromeOptions()
    opts.add_argument("--headless=new")
    opts.add_argument("--window-size=1440,900")
    opts.add_argument("--no-sandbox")
    opts.add_argument("--disable-dev-shm-usage")
    opts.accept_insecure_certs = True  # demo stack uses a self-signed certificate
    # In the compose e2e profile the browser must use the same origin as a human (APP_URL, e.g.
    # https://localhost) or the app's CSRF origin check rightly blocks the sign-in. This maps that host
    # to the nginx container without touching DNS or the app.
    rules = os.environ.get("CHROME_HOST_RULES", "")
    if rules:
        opts.add_argument(f"--host-resolver-rules={rules}")
    d = webdriver.Remote(command_executor=REMOTE, options=opts) if REMOTE else webdriver.Chrome(options=opts)
    d.set_page_load_timeout(60)
    yield d
    failed = getattr(request.node, "rep_call", None)
    if failed is not None and failed.failed:
        ARTIFACTS.mkdir(parents=True, exist_ok=True)
        d.save_screenshot(str(ARTIFACTS / f"{request.node.name}.png"))
    d.quit()


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    outcome = yield
    rep = outcome.get_result()
    setattr(item, f"rep_{rep.when}", rep)


class App:
    """Small page helper: real UI sign-in, visible-text checks and same-origin API calls."""

    def __init__(self, driver):
        self.d = driver
        self.wait = WebDriverWait(driver, 30)

    def go(self, path: str):
        self.d.get(BASE_URL + path)

    def login(self, role: str):
        self.go("/login")
        email = self.wait.until(EC.visibility_of_element_located((By.CSS_SELECTOR, "input[type=email]")))
        email.clear()
        email.send_keys(USERS[role])
        pw = self.d.find_element(By.CSS_SELECTOR, "input[autocomplete=current-password]")
        pw.send_keys(demo_password())
        self.d.find_element(By.CSS_SELECTOR, "button[type=submit]").click()
        self.wait.until(lambda d: "/login" not in d.current_url)
        self.wait_text("Dashboard")

    def visible(self, xpath: str):
        return [e for e in self.d.find_elements(By.XPATH, xpath) if e.is_displayed()]

    def wait_text(self, text: str):
        """Waits until `text` is visible (Next.js keeps the previous route mounted but hidden)."""
        xp = f"//*[contains(normalize-space(text()), {json.dumps(text)})]"
        self.wait.until(lambda _: self.visible(xp))

    def wait_exact(self, text: str):
        """Waits for an element whose whole text is `text` (also when React split it into several text nodes)."""
        xp = f"//*[normalize-space(.)={json.dumps(text)}]"
        self.wait.until(lambda _: self.visible(xp))

    def buttons(self, label: str):
        return self.visible(f"//button[starts-with(normalize-space(.), {json.dumps(label)})]")

    def api(self, method: str, path: str, body: dict | None = None) -> dict:
        """fetch() from the signed-in page: same cookies and CSRF header as the real UI."""
        return self.d.execute_async_script(
            """
            const [method, path, body, done] = arguments;
            fetch(path, {method, credentials: "same-origin",
                         headers: {"x-requested-with": "acoustic-sense", "content-type": "application/json"},
                         body: body ? JSON.stringify(body) : undefined})
              .then(async r => done({status: r.status, json: await r.json().catch(() => null)}))
              .catch(e => done({status: 0, json: String(e)}));
            """,
            method,
            path,
            body,
        )


@pytest.fixture
def app(driver):
    return App(driver)
