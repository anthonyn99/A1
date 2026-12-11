"""
Tests for d2l.py (the Brightspace course pages check and course files) and
its bridge routes.

No browser and no network: normalize() is fed D2L's JSON shapes, and the
route's cache is driven with d2l.verify stubbed out. Writes nothing on disk.

  py -3.11 test_d2l.py
"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import tempfile as _tempfile  # noqa: E402
import server  # noqa: E402
import d2l  # noqa: E402

# Never touch the real job journal (see test_server.py, "THE TEST MUST NEVER").
server.JOBS_FILE = Path(_tempfile.mkdtemp(prefix="sos-test-d2l-")) / "jobs.json"

PASS = FAIL = 0


def t(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  ok   " + name)
    else:
        FAIL += 1
        print("  FAIL " + name + ("  " + str(extra) if extra else ""))


# ── normalize(): D2L's own shapes -> one deadline per item ─────────────────
RAW = {"signedIn": True, "courses": {"4034534": {
    "folders": [
        {"Id": 1, "Name": "A05 Queues", "DueDate": None,
         "Availability": {"StartDate": None, "EndDate": "2026-10-06T03:59:00.000Z"}, "IsHidden": False},
        {"Id": 2, "Name": "Lab 4", "DueDate": "2026-10-17T03:59:00.000Z", "Availability": None, "IsHidden": False},
        {"Id": 3, "Name": "Draft (hidden)", "DueDate": "2026-10-20T03:59:00.000Z", "IsHidden": True},
        {"Id": 4, "Name": "Ungraded practice", "DueDate": None, "Availability": None, "IsHidden": False},
    ],
    "quizzes": [
        {"QuizId": 9, "Name": "Midterm Exam", "DueDate": None, "EndDate": "2026-10-17T03:59:00.000Z", "IsActive": True},
        {"QuizId": 10, "Name": "Old quiz", "DueDate": "2026-09-01T03:59:00.000Z", "IsActive": False},
    ],
    "topics": [
        {"TopicId": 77, "Name": "Module 2 Response", "EndDate": "2026-09-07T03:00:00.000Z", "IsHidden": False},
        {"TopicId": 78, "Name": "In a hidden forum", "DueDate": "2026-09-07T03:00:00.000Z", "_forumHidden": True},
    ],
    "errors": [],
}}}
rows = d2l.normalize(RAW)
by = {r["id"]: r for r in rows}
t("dropbox: Availability End is the deadline when there is no due date",
  by.get("db1", {}).get("due") == "2026-10-06T03:59:00.000Z")
t("dropbox: a due date wins", by.get("db2", {}).get("due") == "2026-10-17T03:59:00.000Z")
t("hidden dropbox, undated dropbox and inactive quiz are left out",
  "db3" not in by and "db4" not in by and "qi10" not in by, sorted(by))
t("quiz: end date as the deadline", by.get("qi9", {}).get("tool") == "quiz")
t("discussion topic kept, one in a hidden forum left out",
  "tp77" in by and "tp78" not in by)
t("every row names its course", all(r["ou"] == "4034534" for r in rows))

# ── input checks ────────────────────────────────────────────────────────────
t("host is normalised from a URL", d2l.check_host("https://kennesaw.view.usg.edu/d2l/home") == "kennesaw.view.usg.edu")
for bad in ["", "javascript:alert(1)", "a b.com", "localhost"]:
    try:
        d2l.check_host(bad)
        t(f"bad host refused: {bad!r}", False)
    except d2l.DriverError:
        t(f"bad host refused: {bad!r}", True)
t("course ids: digits only, capped", d2l.check_ous(["1", "x", "2;drop"] + [str(i) for i in range(40)])[:1] == ["1"]
  and len(d2l.check_ous([str(i) for i in range(40)])) == 20)

# ── the route: origin gate and one cached result ───────────────────────────
t("StudyOS's origin may ask", server.d2l_origin_allowed("https://tradeboard.vedapatel05.workers.dev"))
t("localhost dev may ask", server.d2l_origin_allowed("http://localhost:8080"))
t("any other site may not", not server.d2l_origin_allowed("https://evil.example"))
t("no origin may not", not server.d2l_origin_allowed(None))

calls = []


async def fake_verify(host, ous, headful=False):
    calls.append((host, tuple(ous)))
    return {"ok": True, "at": 1, "host": host, "items": [], "errors": {}}

real_verify = d2l.verify
d2l.verify = fake_verify
try:
    body = {"host": "kennesaw.view.usg.edu", "ous": ["2", "1"]}
    a = server._d2l_run("verify", body)
    b = server._d2l_run("verify", {"host": "kennesaw.view.usg.edu", "ous": ["1", "2"]})
    t("a second ask within 6 h is served from the cache", len(calls) == 1 and b.get("cached") is True, calls)
    server._d2l_run("verify", {**body, "force": True})
    t("force reads again", len(calls) == 2)
    server._d2l_run("verify", {"host": "kennesaw.view.usg.edu", "ous": ["3"]})
    t("the cache holds one entry, never grows", len(server._d2l_cache) == 1)
    t("a bad host is an error, not a crash",
      server._d2l_run("verify", {"host": "x", "ous": ["1"]}).get("kind") == "bad_host")
finally:
    d2l.verify = real_verify


# ── auto_login(): saved sign-in, number pushed to the phone ────────────────
# A fake Microsoft page (a small state machine) and a fake keyring; nothing
# real is opened, stored or sent.
HOST = "kennesaw.view.usg.edu"
VAULT: dict = {}
SENT: list = []


class FakeKeyring:
    def get_password(self, s, u): return VAULT.get((s, u))
    def set_password(self, s, u, v): VAULT[(s, u)] = v
    def delete_password(self, s, u): VAULT.pop((s, u), None)


class Loc:
    def __init__(self, page, name): self.page, self.name = page, name
    @property
    def first(self): return self
    async def count(self): return 0
    async def click(self, timeout=0): self.page.click(self.name)
    async def check(self, timeout=0): self.page.checked = True
    async def fill(self, v): self.page.fill(self.name, v)
    async def inner_text(self): return " 42 "
    async def input_value(self):
        if self.name == "password": return self.page.typed[-1] if self.page.typed else ""
        return self.page.email


class Page:
    SHOWS = {"email": {"email", "submit"}, "email_err": {"email", "submit", "username_error"},
             "password": {"password", "submit"},
             "pw_error": {"password", "submit", "password_error"}, "number": {"number"},
             "kmsi": {"kmsi_marker", "kmsi_dont_ask", "kmsi_yes"}, "done": set(), "stuck": set()}

    def __init__(self, accept=True, number_waits=3, wipe_first=False, known=True):
        self.state, self.url = "email", "https://login.microsoftonline.com/x"
        self.accept, self.number_waits = accept, number_waits
        self.email, self.typed, self.checked = "", [], False
        self.wipe_first, self.known, self.submits = wipe_first, known, 0

    def has(self, name): return name in self.SHOWS[self.state]
    def fill(self, name, v):
        if name == "email":
            if self.wipe_first: self.wipe_first = False   # the page's script wiped it
            else: self.email = v
        else: self.typed.append(v)
    def click(self, name):
        if self.state in ("email", "email_err") and name == "submit":
            self.submits += 1
            self.state = "password" if self.email and self.known else "email_err"
        elif self.state == "password" and name == "submit":
            self.state = "number" if self.accept else "pw_error"
        elif self.state == "kmsi" and name == "kmsi_yes":
            self.state, self.url = "done", f"https://{HOST}/d2l/home"
    async def wait_for_timeout(self, ms):
        if self.state == "number":
            self.number_waits -= 1
            if self.number_waits <= 0: self.state = "kmsi"
    def locator(self, *_a, **_k): return self
    def filter(self, **_k): return self
    async def count(self): return 0


class FakePW:
    async def __aenter__(self): return self
    async def __aexit__(self, *a): return False


class NoLock:
    def __init__(self, *_a): pass
    def __enter__(self): return self
    def __exit__(self, *a): return False


async def fake_resolve(page, cands, _i):
    return {"locator": Loc(page, cands)} if cands and page.has(cands) else None


def run_login(page, **kw):
    async def _open(pw, host, *, visible, headless=None): return object(), page
    async def _closed(ctx): pass
    async def _in(p, host): return p.state == "done"
    saved = (d2l._keyring, d2l._selectors, d2l.notify, d2l._open, d2l.async_playwright,
             d2l.close_quietly, d2l._signed_in, d2l.driver.resolve, d2l.driver._RunLock)
    d2l._keyring = lambda: FakeKeyring()
    d2l._selectors = lambda: {k: k for k in ("email", "password", "submit", "password_error", "username_error",
                                              "number", "approve_wait", "kmsi_marker", "kmsi_dont_ask", "kmsi_yes")}
    d2l.notify = lambda title, body: SENT.append((title, body)) or True
    d2l._open, d2l.async_playwright, d2l.close_quietly, d2l._signed_in = _open, FakePW, _closed, _in
    d2l.driver.resolve, d2l.driver._RunLock = fake_resolve, NoLock
    try:
        return asyncio.run(d2l.auto_login(HOST, **kw))
    finally:
        (d2l._keyring, d2l._selectors, d2l.notify, d2l._open, d2l.async_playwright,
         d2l.close_quietly, d2l._signed_in, d2l.driver.resolve, d2l.driver._RunLock) = saved


real_keyring = d2l._keyring
d2l._keyring = lambda: FakeKeyring()
try:
    t("no saved login: nothing opens", run_login(Page()).get("kind") == "no_login")
    st = d2l.save_login(HOST, "student@students.kennesaw.edu", "s3cret-pw")
    t("save replies with a masked email, never the password",
      st.get("saved") and "s3cret" not in str(st) and st.get("email", "").startswith("st…@"), st)
    srv = server._d2l_run("credentials", {"op": "status", "host": HOST})
    t("the credentials route never returns the password", "s3cret" not in str(srv) and srv.get("saved"), srv)

    page = Page()
    SENT.clear()
    out = run_login(page, force=True)
    t("signs in: email, password, number, stay signed in", out.get("ok") and page.state == "done", out)
    t("the password is typed exactly once", page.typed == ["s3cret-pw"], page.typed)
    t("the number goes to the phone, once, then a sign-in confirmation",
      SENT == [("D2L sign-in", "Enter 42 in Microsoft Authenticator"), ("D2L sign-in", "Signed in to D2L")], SENT)
    t("no push carries the password", all("s3cret" not in a + b for a, b in SENT))
    t("'don't ask again' is ticked", page.checked)
    page = Page()
    page.state, page.url = "done", f"https://{HOST}/d2l/home"
    SENT.clear()
    out = run_login(page, force=True)
    t("already signed in: no push at all", out.get("ok") and SENT == [], SENT)

    SENT.clear()
    out = run_login(Page())
    t("within 6 h of the last try, nothing opens", out.get("kind") == "recent" and not SENT, out)

    page = Page(accept=False)
    SENT.clear()
    out = run_login(page, force=True)
    t("a rejected password stops at once", out.get("kind") == "login_bad" and page.typed == ["s3cret-pw"], out)
    t("and marks the saved login bad", d2l.login_status(HOST).get("bad") is True)
    t("and tells the phone to save it again", len(SENT) == 1 and "rejected" in SENT[0][1], SENT)
    SENT.clear()
    out = run_login(Page(), force=True)
    t("a bad login never retries, even forced", out.get("kind") == "login_bad" and not SENT, out)
    login_calls = []
    real_login = d2l.login
    async def _manual(host): login_calls.append(host); return {"ok": True}
    d2l.login = _manual
    try:
        server._d2l_run("login", {"host": HOST})
    finally:
        d2l.login = real_login
    t("Sign in to D2L with a bad login opens the manual window", login_calls == [HOST])

    d2l.save_login(HOST, "student@students.kennesaw.edu", "s3cret-pw")
    page = Page()
    page.state = "stuck"
    real_to, d2l.SIGNIN_TIMEOUT_S = d2l.SIGNIN_TIMEOUT_S, 0.3
    SENT.clear()
    try:
        out = run_login(page, force=True)
    finally:
        d2l.SIGNIN_TIMEOUT_S = real_to
    t("a stuck page times out and says so", out.get("kind") == "signin_timeout" and len(SENT) == 1, out)

    # 2026-12-10, live: Microsoft wiped the email typed while it loaded, Next
    # went with an empty box, and "Enter a valid email" was taken for a bad login.
    page = Page(wipe_first=True)
    SENT.clear()
    out = run_login(page, force=True)
    t("an email wiped while loading is typed again, never submitted empty",
      out.get("ok") and page.submits == 1 and page.typed == ["s3cret-pw"], (out, page.submits))
    t("and the login is not marked bad", not d2l.login_status(HOST).get("bad"))
    page = Page()
    page.state = "email_err"                  # error shown over an empty box
    out = run_login(page, force=True)
    t("an error over an empty email box is not a rejection", out.get("ok") and not d2l.login_status(HOST).get("bad"), out)
    page = Page(known=False)
    SENT.clear()
    out = run_login(page, force=True)
    t("an error with the saved email in the box is a rejection",
      out.get("kind") == "login_bad" and page.typed == [] and "email" in SENT[0][1], (out, SENT))

    d2l.forget_login(HOST)
    t("forget removes it", not d2l.login_status(HOST).get("saved") and not VAULT)
finally:
    d2l._keyring = real_keyring


# ── Course files: normalize_toc() + the files route ────────────────────────
def topic(tid, title, url, kind="File", **kw):
    return {"TopicId": tid, "Title": title, "Url": url, "TypeIdentifier": kind,
            "LastModifiedDate": "2026-09-01T12:00:00.000Z", **kw}

TOC = {"signedIn": True, "courses": {
    "4034534": {"modules": [
        {"ModuleId": 1, "Title": "Welcome", "Topics": [topic(9, "Getting Started", "/c/Getting Started.html")]},
        {"ModuleId": 2, "Title": "Textbook", "Topics": [topic(10, "Book", "/c/Book.pdf")]},
        {"ModuleId": 3, "Title": "Learning Modules", "Topics": [], "Modules": [
            {"ModuleId": 4, "Title": "Module 1 (8/24-9/6)", "Topics": [], "Modules": [
                {"ModuleId": 5, "Title": "3. Recursion (Chapter 18)", "Topics": [
                    topic(11, "Ch 18 slides", "/c/18slide.pptx"),
                    topic(12, "Videos", "https://youtube.com/x", kind="Link"),
                ], "Modules": [
                    {"ModuleId": 6, "Title": "Instructor notes", "Topics": [topic(13, "Notes", "/c/Notes.docx")]},
                ]},
                {"ModuleId": 7, "Title": "4. Stacks", "Topics": [
                    topic(14, "Ch 18 slides again", "/c/18slide.pptx"),
                    topic(15, "Polish", "/c/Polish%20Notations.pdf"),
                    topic(16, "Draft", "/c/draft.pdf", IsHidden=True),
                    topic(17, "Data", "/c/data.xlsx"),
                ]},
            ]},
        ]},
        {"ModuleId": 8, "Title": "Hidden", "IsHidden": True, "Topics": [topic(18, "Secret", "/c/s.pdf")]},
    ]},
    "99": {"err": "toc 403"},
}}
toc = d2l.normalize_toc(TOC)
c = toc["4034534"]
names = [m["title"] for m in c["modules"]]
t("the first module that holds files is the one mirrored (not the folders above it)",
  names == ["Textbook", "3. Recursion (Chapter 18)", "4. Stacks"], names)
rec = c["modules"][1]
t("a sub-module's files fold into it", [f["topicId"] for f in rec["files"]] == ["11", "13"], rec)
st = c["modules"][2]
t("a file linked from two modules is listed once, under the first; hidden left out",
  [f["topicId"] for f in st["files"]] == ["15"], st)
t("extension read from the Url, URL-decoded", st["files"][0]["ext"] == ".pdf")
t("fname is the file's own name on D2L, for spotting a hand upload",
  rec["files"][0]["fname"] == "18slide" and st["files"][0]["fname"] == "polish notations", (rec, st))
t("modified is epoch ms", rec["files"][0]["modified"] == 1788264000000, rec["files"][0])
reasons = sorted(s["reason"] for s in c["skipped"])
t("links, web pages and spreadsheets are skipped with why",
  reasons == ["link", "spreadsheet", "web page"], reasons)
t("hidden modules are left out", all(f["topicId"] != "18" for m in c["modules"] for f in m["files"]))
t("a course D2L refused reports its error", toc["99"].get("error") == "toc 403")

stage = Path(_tempfile.mkdtemp(prefix="sos-test-d2l-stage-"))
server.STAGING = stage
FETCHED = []


async def fake_fetch(host, ou, files, dest):
    FETCHED.append((ou, [f["topicId"] for f in files]))
    dest.mkdir(parents=True, exist_ok=True)
    (dest / "0.pdf").write_bytes(b"%PDF-1 a")
    (dest / "1.pptx").write_bytes(b"PK slides")
    return {"ok": True, "files": [
        {"topicId": "15", "name": "Polish.pdf", "path": str(dest / "0.pdf"), "size": 8},
        {"topicId": "11", "name": "Ch 18 slides.pptx", "path": str(dest / "1.pptx"), "size": 9},
        {"topicId": "20", "error": "D2L answered 403"},
    ]}

real_fetch, real_pdf = d2l.fetch_files, server._pdf_of
d2l.fetch_files = fake_fetch
server._pdf_of = lambda path, name: b"%PDF-converted"
try:
    out = server._d2l_run("files", {"host": HOST,
                                    "ou": "4034534", "files": [{"topicId": "15"}, {"topicId": "11"}, {"topicId": "20"}]})
    t("files route answers ok with a token", out.get("ok") and len(out.get("token", "")) == 32, out)
    fs = out.get("files", [])
    t("slides come back as a PDF name", fs[1].get("name") == "Ch 18 slides.pdf" and fs[1].get("i") == 1, fs)
    t("a failed file is reported, not fatal", fs[2].get("error") == "D2L answered 403")
    tok = out["token"]
    got = server._take_staged(tok, 1)
    t("a staged file is handed over with its PDF bytes", got and got[0] == b"%PDF-converted", got)
    t("and deleted at once", not (stage / tok / "1.pdf").exists())
    t("asking twice gets nothing", server._take_staged(tok, 1) is None)
    server._take_staged(tok, 0)
    t("the batch folder goes when the last file is taken", not (stage / tok).exists() and tok not in server._staged)
    out2 = server._d2l_run("files", {"host": "kennesaw.view.usg.edu", "ou": "4034534", "files": [{"topicId": "15"}]})
    server._staged[out2["token"]]["at"] -= server.STAGE_TTL_S + 1
    server._sweep_staging()
    t("an uncollected batch is swept after an hour", not (stage / out2["token"]).exists() and out2["token"] not in server._staged)
    t("a bad course id is an error, not a crash",
      server._d2l_run("files", {"host": "kennesaw.view.usg.edu", "ou": "x", "files": []}).get("ok") is False)
    server._sweep_staging(everything=True)
    t("startup sweep empties the staging folder", not stage.exists())
finally:
    d2l.fetch_files, server._pdf_of = real_fetch, real_pdf

print(f"\n{PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
