"""Records a captioned walkthrough of Acoustic Sense (WebM) with Playwright + Chrome.

Run with db, broker, `npm run dev` and the simulator running, right after `npm run seed -- --reset`:
    python scripts/record-walkthrough.py
Needs: pip install playwright imageio-ffmpeg  and  python -m playwright install ffmpeg
Convert to MP4:  <imageio ffmpeg> -i docs/video/raw/acoustic-sense-walkthrough.webm -c:v libx264 -crf 18 -pix_fmt yuv420p docs/video/acoustic-sense-walkthrough.mp4
"""
import glob, os, re, shutil, time
from playwright.sync_api import sync_playwright

BASE = "http://localhost:3000"
MAIL = r"D:\acoustic_sense\dev-mail"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "docs", "video", "raw")
W, H = 1440, 900
ADMIN = ("hamza.ranjha@acousticsense.local", os.environ["DEMO_PASSWORD"])  # demo password from env, never hard-coded
NEW = ("Nadia Hassan", f"nadia.hassan{int(time.time()) % 10000}@wahplant.pk", "Gearbox&Bearing-77")
failures = []

OVERLAY = r"""
(() => {
  if (window.__wtInit) return; window.__wtInit = true;
  const mk = () => {
    if (!document.body || document.getElementById('__wt_cursor')) return;
    const c = document.createElement('div'); c.id = '__wt_cursor';
    c.style.cssText = 'position:fixed;z-index:2147483647;left:-40px;top:-40px;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(20,184,166,.35);border:2px solid #0f766e;pointer-events:none;transition:transform .12s';
    document.body.appendChild(c);
    const cap = document.createElement('div'); cap.id = '__wt_cap';
    cap.style.cssText = 'position:fixed;z-index:2147483646;left:50%;bottom:28px;transform:translateX(-50%);max-width:1100px;padding:14px 26px;border-radius:14px;background:rgba(11,18,32,.92);color:#fff;font:600 19px/1.45 system-ui,Segoe UI,sans-serif;text-align:center;box-shadow:0 10px 30px rgba(0,0,0,.35);pointer-events:none;opacity:0;transition:opacity .35s';
    document.body.appendChild(cap);
    const st = document.createElement('style'); st.textContent = 'nextjs-portal{display:none!important}'; document.head.appendChild(st);
  };
  document.addEventListener('mousemove', e => { const c = document.getElementById('__wt_cursor'); if (c) { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; } }, true);
  document.addEventListener('mousedown', () => { const c = document.getElementById('__wt_cursor'); if (c) c.style.transform = 'scale(.7)'; }, true);
  document.addEventListener('mouseup', () => { const c = document.getElementById('__wt_cursor'); if (c) c.style.transform = ''; }, true);
  window.__wtCap = (html) => { mk(); const cap = document.getElementById('__wt_cap'); if (!cap) return; if (!html) { cap.style.opacity = 0; return; } cap.innerHTML = html; cap.style.opacity = 1; };
  new MutationObserver(mk).observe(document.documentElement, { childList: true, subtree: true });
  if (document.readyState !== 'loading') mk(); else document.addEventListener('DOMContentLoaded', mk);
})();
"""

CARD = """<html><body style="margin:0;height:100vh;display:grid;place-items:center;background:#0b1220;color:#fff;font-family:system-ui,Segoe UI,sans-serif;
background-image:repeating-linear-gradient(90deg,rgba(255,255,255,.05) 0 1px,transparent 1px 22px)">
<div style="text-align:center;max-width:1000px">
<div style="display:inline-flex;align-items:center;gap:14px;font-size:30px;font-weight:700">
<span style="display:grid;place-items:center;width:52px;height:52px;border-radius:12px;background:rgba(20,184,166,.18);color:#14b8a6;font-size:30px">∿</span>Acoustic Sense</div>
<h1 style="font-size:58px;line-height:1.1;margin:34px 0 0;letter-spacing:-1px">{title}</h1>
<p style="font-size:24px;color:rgba(255,255,255,.7);margin-top:22px;line-height:1.5">{sub}</p>
<p style="font-size:16px;color:rgba(255,255,255,.45);margin-top:46px">{foot}</p></div></body></html>"""


def run():
    with sync_playwright() as p:
        br = p.chromium.launch(channel="chrome", headless=True)
        ctx = br.new_context(viewport={"width": W, "height": H}, record_video_dir=OUT, record_video_size={"width": W, "height": H}, device_scale_factor=1)
        ctx.add_init_script(OVERLAY)
        pg = ctx.new_page()
        pg.set_default_timeout(20000)

        def cap(html, hold=0.0):
            try:
                pg.evaluate("h => window.__wtCap && window.__wtCap(h)", html)
            except Exception:
                pass
            if hold:
                pause(hold)

        def pause(s):
            pg.wait_for_timeout(int(s * 1000))

        def vis(loc):
            return loc.locator("visible=true").first

        def move_to(loc):
            loc = vis(loc)
            loc.scroll_into_view_if_needed()
            b = loc.bounding_box()
            if b:
                pg.mouse.move(b["x"] + b["width"] / 2, b["y"] + b["height"] / 2, steps=25)
            pause(0.35)
            return loc

        def click(loc, after=0.8):
            loc = move_to(loc)
            loc.click()
            pause(after)

        def type_in(loc, text, delay=55):
            loc = move_to(loc)
            loc.click()
            loc.fill("")
            loc.press_sequentially(text, delay=delay)
            pause(0.3)

        def scroll(dy, steps=6):
            for _ in range(steps):
                pg.mouse.wheel(0, dy / steps)
                pause(0.12)
            pause(0.6)

        def card(title, sub, foot="", hold=5):
            pg.set_content(CARD.format(title=title, sub=sub, foot=foot))
            pause(hold)

        def scene(name, fn):
            try:
                cap("")
                fn()
            except Exception as e:  # keep recording; report afterwards
                failures.append(f"{name}: {str(e).splitlines()[0][:160]}")
                print("SCENE FAILED", name, e)

        def login(email, pw):
            pg.goto(BASE + "/login")
            type_in(pg.get_by_label("Email"), email, 30)
            type_in(pg.get_by_label("Password", exact=True), pw, 30)
            click(pg.get_by_role("button", name="Sign in"), 0.5)

        # ---------------------------------------------------------------- scenes
        def s_intro():
            card("Project walkthrough", "Edge-AI acoustic health monitoring for industrial machines.<br>ESP32-S3 nodes &middot; MQTT &middot; real-time web dashboard",
                 "Final Year Project &middot; COMSATS University Islamabad, Wah Campus &middot; 2026", 6)

        def s_login():
            pg.goto(BASE + "/login")
            cap("<b>Sign in.</b> Accounts are role-based (Admin, Maintenance Engineer, Viewer) and approved by an administrator.", 3)
            type_in(pg.get_by_label("Email"), ADMIN[0])
            type_in(pg.get_by_label("Password", exact=True), ADMIN[1])
            click(pg.get_by_role("button", name="Sign in"), 0.5)
            pg.wait_for_url(BASE + "/")
            pause(2.5)

        def s_dashboard():
            cap("<b>Dashboard.</b> Fleet health at a glance: 19 healthy, 3 warning, 1 anomaly, 1 offline.", 4)
            move_to(pg.get_by_text("Pump P-101").first)
            cap("Nodes send only an anomaly score and a heartbeat &mdash; <b>raw audio never leaves the node</b>. Cards update live over MQTT &rarr; server &rarr; browser.", 5)
            scroll(500)
            cap("Every machine card shows its live status, score and a 24-hour trend.", 3.5)
            scroll(-500)

        def s_machine():
            click(pg.get_by_text("Pump P-101").first, 2)
            cap("<b>Machine detail.</b> The anomaly score crosses the calibrated threshold (dashed line).", 4.5)
            scroll(450)
            cap("Edge node card: firmware, int8 autoencoder model, ~38 ms inference, Wi-Fi signal and pending offline logs.", 4.5)
            scroll(-450)

        def s_alerts():
            pg.goto(BASE + "/alerts?id=131")
            pg.get_by_text("Alert #A-2311").first.wait_for()
            pause(1)
            cap("<b>Alert centre.</b> Alert #A-2311 &mdash; Pump P-101 anomaly: score above threshold for 9 consecutive windows.", 4.5)
            click(pg.get_by_role("button", name=re.compile(r"^Assign")), 0.8)
            click(pg.get_by_role("option", name=re.compile("Faaiz")), 1.5)
            cap("Assigned to Faaiz Khan &mdash; he is notified in-app and by email.", 2.5)
            click(pg.get_by_role("button", name="Acknowledge"), 1.5)
            cap("<b>Acknowledge</b>, then <b>resolve with a maintenance record</b>.", 2)
            sel = move_to(pg.get_by_label("Action taken"))
            sel.select_option("Bearing lubricated")
            pause(0.6)
            type_in(pg.get_by_label("Notes"), "Grease on drive-end bearing was dry. Re-lubricated.", 25)
            type_in(pg.get_by_label("Downtime (min)"), "25")
            click(pg.get_by_label("Recalibrate threshold after fix"), 0.5)
            click(pg.get_by_role("button", name="Mark as resolved"), 2)
            cap("Every action is recorded with user and time in the activity list and the audit log.", 4)

        def s_nodes():
            pg.goto(BASE + "/nodes")
            pg.get_by_text("AS-N-007").first.wait_for()
            pause(1)
            cap("<b>Nodes.</b> Fleet of ESP32-S3 edge devices: online status, firmware, signal strength and offline backlog.", 4.5)
            move_to(pg.get_by_role("row").filter(has_text="AS-N-007").get_by_text("AS-N-007"))
            pg.goto(BASE + "/nodes/AS-N-007")
            pg.get_by_text("Offline log sync history").first.wait_for()
            pause(1)
            cap("Node detail: uptime timeline, RSSI history and the <b>offline log sync</b> history &mdash; nodes buffer events when the network drops.", 5)
            scroll(500)
            pause(1.5)

        def s_reports():
            pg.goto(BASE + "/reports")
            vis(pg.get_by_role("button", name="Generate report")).wait_for()
            pause(1)
            cap("<b>Reports.</b> Alert summary, machine health, maintenance and node uptime &mdash; with CSV export and print-to-PDF.", 3.5)
            click(pg.get_by_role("button", name="Generate report"), 3)
            cap("Mean time to acknowledge and to resolve, alerts by severity and by machine.", 4.5)
            scroll(500)
            pause(1.5)

        def s_signup():
            click(pg.get_by_role("button", name=re.compile("Hamza Ranjha")), 0.8)
            click(pg.get_by_role("menuitem", name="Sign out", exact=True), 2)
            cap("<b>Self-registration.</b> A new engineer can request access from the sign-in page.", 3)
            click(pg.get_by_role("link", name="Request access"), 2)
            type_in(pg.get_by_label("Full name"), NEW[0])
            type_in(pg.get_by_label("Work email"), NEW[1], 30)
            cap("Live password checks: minimum 10 characters, not a common password, not your name or email.", 0)
            type_in(pg.get_by_label("Password", exact=True), "password123", 80)
            pause(2)
            type_in(pg.get_by_label("Password", exact=True), NEW[2], 45)
            type_in(pg.get_by_label("Confirm password"), NEW[2], 25)
            click(pg.get_by_label("Wah Plant"), 0.4)
            type_in(pg.get_by_label("Why do you need access?"), "Vibration analyst for line A", 25)
            click(pg.get_by_label(re.compile("I understand this system")), 0.6)
            cap("Sign-up never grants more than Viewer or any site &mdash; the requested site is only a suggestion for the Admin.", 3)
            t0 = time.time() - 1
            click(pg.get_by_role("button", name="Request access"), 2.5)
            cap("A single-use verification link (valid 24 h) is emailed. In this demo, emails are written to the dev-mail folder.", 4)
            link = None
            for _ in range(40):
                for f in sorted(glob.glob(os.path.join(MAIL, "*.eml")), key=os.path.getmtime, reverse=True):
                    if os.path.getmtime(f) < t0:
                        break
                    m = re.search(r"/verify-email\?token=([A-Za-z0-9_-]+)", open(f, encoding="utf8").read())
                    if m and NEW[1] in open(f, encoding="utf8").read():
                        link = BASE + "/verify-email?token=" + m.group(1)
                        break
                if link:
                    break
                time.sleep(0.25)
            pg.goto(link)
            pause(1.5)
            cap("Email verified &mdash; the request now waits for an administrator.", 3.5)
            login(NEW[1], NEW[2])
            pg.wait_for_url("**/pending")
            pause(1)
            cap("Signing in before approval shows only this <b>Waiting for approval</b> screen &mdash; no plant data.", 4)
            click(pg.get_by_role("button", name="Sign out"), 1.5)

        def s_approve():
            login(*ADMIN)
            pg.wait_for_url(BASE + "/")
            pause(2)
            move_to(pg.get_by_role("link", name=re.compile("^Users")))
            cap("The Admin is notified: the bell and the <b>Users</b> badge show the new request.", 3.5)
            click(pg.get_by_role("link", name=re.compile("^Users")), 1)
            click(pg.get_by_role("tab", name=re.compile("Pending requests")), 1.5)
            cap("<b>Pending requests</b>: name, verified email, requested sites and the applicant's note.", 3.5)
            click(pg.get_by_role("row").filter(has_text=NEW[1]).get_by_role("button", name="Approve"), 1)
            dlg = pg.get_by_role("dialog")
            move_to(dlg.get_by_label("Role")).select_option("engineer")
            pause(0.8)
            cap("The Admin chooses the role and site access when approving.", 3)
            click(dlg.get_by_role("button", name="Approve access"), 2.5)
            cap("Approved &mdash; the user gets an email and can now sign in, seeing only Wah Plant.", 3.5)

        def s_settings_audit():
            pg.goto(BASE + "/settings?tab=security")
            vis(pg.get_by_label("Self-registration", exact=True)).wait_for()
            pause(1)
            move_to(pg.get_by_label("Self-registration", exact=True))
            cap("<b>Settings &gt; Security</b>: password policy, lockout, session timeout and self-registration (Off / Request access / Invite only).", 5)
            pg.goto(BASE + "/audit")
            pg.get_by_role("row").nth(2).wait_for()
            pause(1)
            cap("<b>Audit log</b>: sign-ins, approvals, alert actions and settings changes &mdash; who, what, when and from which IP.", 5)

        def s_security():
            card("Security built in", "argon2id passwords &middot; 15-min access tokens + rotating refresh tokens<br>Server-side role &amp; site checks on every API &middot; CSRF, CSP, rate limits, lockout",
                 "88 automated tests &middot; Next.js 16 &middot; PostgreSQL &middot; MQTT &middot; Server-Sent Events", 6)

        def s_outro():
            card("Thank you", "Acoustic Sense &mdash; hear machine faults before they happen.", "COMSATS University Islamabad, Wah Campus &middot; FYP 2026", 5)

        for name, fn in [("intro", s_intro), ("login", s_login), ("dashboard", s_dashboard), ("machine", s_machine), ("alerts", s_alerts),
                         ("nodes", s_nodes), ("reports", s_reports), ("signup", s_signup), ("approve", s_approve),
                         ("settings+audit", s_settings_audit), ("security", s_security), ("outro", s_outro)]:
            print("scene", name, flush=True)
            scene(name, fn)

        video = pg.video
        ctx.close()
        path = video.path()
        br.close()
        final = os.path.join(OUT, "acoustic-sense-walkthrough.webm")
        shutil.move(path, final)
        print("VIDEO", final)
    print("failures:", failures or "none")


if __name__ == "__main__":
    shutil.rmtree(OUT, ignore_errors=True)
    run()
