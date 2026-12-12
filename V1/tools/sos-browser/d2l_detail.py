"""
d2l_detail.py — everything StudyOS's Assignment prep needs about the graded
items due soon, in one read-only Chrome run.

WHAT IT READS, AND WHY THERE (measured on Veda's courses, 2026-12-12):
  - Instructors almost never fill D2L's own assignment fields (1 of 29 folders
    had instructions, none had attachments or a rubric; no quiz had
    instructions). The real specs sit in Content, in the SAME module as the
    item's quick link ("Assignment 1 Directions.pdf", "Lab3Part2createtables.sql",
    "Assignment5-Hints.pdf"), in the module's description, and in course-wide
    pages ("Assignment Grading Guidelines", "Output Formatting").
  - A quick link's rCode is the item's ActivityId tail
    ("…/activities/dropbox/USGQProd-800983" <-> "rCode=USGQProd-800983"), so an
    item maps to its module exactly. Titles are the fallback.
  - Whether she submitted: dropbox `mysubmissions` answers while the folder is
    open (403 once it closes); quiz attempts are 403 for a student, so a quiz
    counts as done when its grade appears; a discussion when one of the posts
    is hers.

Read only, like d2l.py: GET requests from inside the signed-in page, no HTML
scraping (a course file that happens to be HTML is a file, read as text).
Never submits or posts anything.

  python d2l_detail.py --host kennesaw.view.usg.edu --ou 4034316 [--id 4034316:db4444168]
"""
from __future__ import annotations

import argparse
import asyncio
import hashlib
import html as _html
import json
import re
import sys
import time
import urllib.parse

from playwright.async_api import async_playwright

import d2l
import driver
from driver import DriverError, close_quietly

DAY_MS = 24 * 3600 * 1000
AHEAD_DAYS = 7          # prep is built for what is due within a week
BEHIND_DAYS = 2         # just past due: still checked for a submission
MAX_ITEMS = 30
MAX_TEXT_FETCHES = 20
TEXT_CAP = 20000        # characters kept per course text file
TEXTS_TOTAL_CAP = 60000
DESC_CAP = 4000
NEWS_DAYS = 21
NEWS_CAP = 10

TEXT_EXT = {".sql", ".java", ".py", ".c", ".cpp", ".cc", ".h", ".hpp", ".cs", ".js", ".ts", ".txt",
            ".md", ".csv", ".json", ".xml", ".html", ".htm", ".asm", ".s", ".r", ".ipynb", ".yaml", ".yml"}
DOC_EXT = {".pdf", ".doc", ".docx", ".rtf", ".ppt", ".pptx", ".pps", ".ppsx"}
STARTER_EXT = TEXT_EXT | {".zip", ".jar", ".accdb", ".mdb", ".xlsx", ".xls", ".db", ".sqlite"}

SPEC_RE = re.compile(r"\b(direction|instruction|question|hint|requirement|rubric|guide|template|starter|"
                     r"handout|spec|prompt|worksheet|problem|exercise|project|assignment|lab|homework|hw)s?\b", re.I)
SLIDES_RE = re.compile(r"\b(slides?|powerpoint|ppt|lecture|chapter)\b", re.I)
GUIDE_RE = re.compile(r"(grading guideline|submission requirement|output format|rubric|"
                      r"assignment guideline|coding standard|style guide|how to submit)", re.I)


# ── Small helpers ────────────────────────────────────────────────────────────
def _ms(iso) -> int:
    iso = d2l._iso(iso)
    if not iso:
        return 0
    from datetime import datetime
    try:
        return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000)
    except ValueError:
        return 0


def strip_html(s: str) -> str:
    """Readable text from an instructor's HTML: block ends become line breaks,
    list items get a dash, entities are decoded, runs of blanks collapse."""
    t = str(s or "")
    t = re.sub(r"(?is)<(script|style)\b.*?</\1>", " ", t)
    t = re.sub(r"(?i)<br\s*/?>", "\n", t)
    t = re.sub(r"(?i)<li\b[^>]*>", "\n- ", t)
    t = re.sub(r"(?i)</(p|div|h[1-6]|tr|table|ul|ol|pre)>", "\n", t)
    t = re.sub(r"(?s)<[^>]+>", " ", t)
    t = _html.unescape(t).replace("\xa0", " ")
    t = re.sub(r"[ \t\r\f\v]+", " ", t)
    t = re.sub(r" *\n *", "\n", t)
    return re.sub(r"\n{3,}", "\n\n", t).strip()


def _text_of(rich) -> str:
    """D2L RichText ({Text, Html}) or nested ({Text: {Text, Html}}) -> plain text."""
    if isinstance(rich, dict):
        inner = rich.get("Text")
        if isinstance(inner, dict):
            return _text_of(inner)
        txt = str(inner or "").strip()
        return txt or strip_html(rich.get("Html") or "")
    return str(rich or "").strip()


def rcode_of(activity_id) -> str:
    """'https://ids.brightspace.com/activities/dropbox/USGQProd-800983' -> 'usgqprod-800983'."""
    s = str(activity_id or "").strip().rstrip("/")
    return s.rsplit("/", 1)[-1].lower() if s else ""


def quicklink(url: str) -> tuple[str, str]:
    """A Content quick link's (type, rcode), lowercased; ('', '') otherwise."""
    u = str(url or "")
    if "quicklink" not in u.lower():
        return "", ""
    q = urllib.parse.parse_qs(urllib.parse.urlsplit(u).query)
    low = {k.lower(): v for k, v in q.items()}
    return ((low.get("type") or [""])[0].lower(), (low.get("rcode") or [""])[0].lower())


# How instructors number their items in titles and file names. A "primary"
# number names one graded item ("Assignment 5", "Lab3", "A05", "Hw1"); a
# secondary one ("Part 2", "Chapter 18") only says where it sits.
PRIMARY = {"assignment": "assignment", "assign": "assignment", "asg": "assignment", "a": "assignment",
           "homework": "homework", "hw": "homework", "lab": "lab", "l": "lab", "project": "project",
           "proj": "project", "p": "project", "quiz": "quiz", "q": "quiz", "exam": "exam", "test": "test",
           "exercise": "exercise", "ex": "exercise", "ps": "problem set", "pset": "problem set",
           "program": "program", "prog": "program", "discussion": "discussion", "reflection": "reflection",
           "reflections": "reflection", "essay": "essay", "paper": "paper"}
STOPWORDS = {"assignment", "homework", "project", "exercise", "chapter", "module", "problem", "semester",
             "section", "spring", "summer", "submission", "submit", "dropbox", "folder", "directions",
             "instructions", "questions", "discussion", "learning", "slides", "lecture", "powerpoint", "guide"}
SOLUTION_RE = re.compile(r"\b(solution|solutions|answer key|answers|key)\b", re.I)


def _split(title: str) -> str:
    """'Lab3Part2createtables' -> 'lab 3 part 2 createtables'; 'CS3305-A05-Queues' -> 'cs 3305 a 05 queues';
    'FinalExam_review' -> 'final exam review'."""
    t = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", str(title or ""))
    t = re.sub(r"[_\-./()\[\]:,]+", " ", t).lower()
    t = re.sub(r"(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def numbered(title: str) -> set[str]:
    """The primary numbers in a title: {'lab 3'} for 'Lab3Part2createtables'."""
    return {f"{PRIMARY[w]} {int(n)}" for w, n in re.findall(r"\b([a-z]+) 0*(\d{1,3})\b", _split(title)) if w in PRIMARY}


PHRASE_RE = re.compile(r"\b(final|midterm|mid term)(?: (exam|test|project|paper|quiz))?\b")


def phrases(title: str) -> set[str]:
    """The names an announcement uses for a term's big items: 'final exam',
    'midterm exam', 'final project'. 'FinalExam_review' -> {'final exam'};
    'final' alone ('final grades') is not one."""
    out = set()
    for a, b in PHRASE_RE.findall(_split(title)):
        a = "midterm" if a.startswith("mid") else a
        if a == "final" and not b:
            continue
        out.add(f"{a} {b or 'exam'}")
    return out


def item_tokens(title: str) -> set[str]:
    """What the instructor calls an item in its files' names: its primary
    numbers, and its long words when it has no number ('Queues').
    'Assignment 1 Submission' -> {'assignment 1'}; 'CS3305-A05-Queues' ->
    {'assignment 5', 'queues'}; 'Hw1' -> {'homework 1'}."""
    nums = numbered(title)
    words = {w for w in re.findall(r"[a-z]{5,}", _split(title)) if w not in STOPWORDS}
    return nums | words


def shares_token(title: str, tokens: set[str]) -> bool:
    """A file names this item: a shared primary number, or (for an item named
    by words only) one of its long words."""
    nums = {t for t in tokens if " " in t}
    words = tokens - nums
    if nums:
        return bool(numbered(title) & nums)
    st = " " + _split(title) + " "
    return any((" " + w + " ") in st for w in words)


def names_other_item(title: str, tokens: set[str]) -> bool:
    """'Lab 1 Directions' beside 'Assignment 1': numbered, but for another item."""
    mine = {t for t in tokens if " " in t}
    theirs = numbered(title)
    return bool(theirs) and not (theirs & mine)


def _ext(topic: dict) -> str:
    return d2l._ext(topic)


def _kind(ext: str) -> str:
    if ext == ".pdf":
        return "pdf"
    if ext in DOC_EXT:
        return "office"
    if ext in TEXT_EXT:
        return "text"
    if ext in STARTER_EXT:
        return "binary"
    return "other"


# ── Items ────────────────────────────────────────────────────────────────────
def _rubrics(raw) -> list[dict]:
    out = []
    for r in [x for x in (raw if isinstance(raw, list) else []) if isinstance(x, dict)][:3]:
        crit = []
        for g in (r.get("CriteriaGroups") or [])[:4]:
            levels = [{"name": str(lv.get("Name") or "")[:60], "points": lv.get("Points")}
                      for lv in (g.get("Levels") or [])[:8]]
            for c in (g.get("Criteria") or [])[:20]:
                cells = [_text_of(cell.get("Description"))[:300] for cell in (c.get("Cells") or [])[:8]]
                pts = [lv["points"] for lv in levels if isinstance(lv.get("points"), (int, float))]
                crit.append({"name": str(c.get("Name") or "")[:160], "max": max(pts) if pts else None,
                             "levels": [{"name": lv["name"], "points": lv["points"], "desc": cells[i] if i < len(cells) else ""}
                                        for i, lv in enumerate(levels)]})
        out.append({"name": str(r.get("Name") or "Rubric")[:120], "criteria": crit})
    return out


def items_of(ou: str, c: dict) -> list[dict]:
    """Every graded item in one course that has a deadline. The same items,
    ids and dates as d2l.normalize (the deadlines check), plus what a prep needs."""
    out = []
    for f in c.get("folders") or []:
        if f.get("IsHidden"):
            continue
        avail = f.get("Availability") or {}
        due = d2l._iso(f.get("DueDate")) or d2l._iso(avail.get("EndDate"))
        if not due:
            continue
        a = f.get("Assessment") or {}
        out.append({
            "ou": ou, "tool": "assignment", "id": f"db{f.get('Id')}", "n": f.get("Id"),
            "title": str(f.get("Name") or "").strip()[:160], "due": due, "end": d2l._iso(avail.get("EndDate")),
            "points": a.get("ScoreDenominator"), "gradeId": str(f.get("GradeItemId") or ""),
            "rcode": rcode_of(f.get("ActivityId")),
            "instructions": _text_of(f.get("CustomInstructions"))[:DESC_CAP],
            "rubrics": _rubrics(a.get("Rubrics")),
            "attachments": [{"fileId": str(x.get("FileId")), "name": str(x.get("FileName") or "file")[:160],
                             "size": int(x.get("Size") or 0)} for x in (f.get("Attachments") or [])[:20]],
            "links": [{"name": str(x.get("LinkName") or x.get("Name") or "link")[:120], "href": str(x.get("Href") or "")[:400]}
                      for x in (f.get("LinkAttachments") or [])[:10]],
            "fileTypes": str(f.get("CustomAllowableFileTypes") or "")[:200],
        })
    for q in c.get("quizzes") or []:
        if q.get("IsActive") is False:
            continue
        due = d2l._iso(q.get("DueDate")) or d2l._iso(q.get("EndDate"))
        if not due:
            continue
        lim = q.get("SubmissionTimeLimit") or {}
        att = q.get("AttemptsAllowed") or {}
        instr = "\n\n".join(x for x in (_text_of(q.get("Instructions")), _text_of(q.get("Description"))) if x)
        out.append({
            "ou": ou, "tool": "quiz", "id": f"qi{q.get('QuizId')}", "n": q.get("QuizId"),
            "title": str(q.get("Name") or "").strip()[:160], "due": due, "end": d2l._iso(q.get("EndDate")),
            "points": None, "gradeId": str(q.get("GradeItemId") or ""), "rcode": rcode_of(q.get("ActivityId")),
            "instructions": instr[:DESC_CAP], "rubrics": [], "attachments": [], "links": [],
            "timeLimit": lim.get("S") if lim.get("IsEnforced") else None,
            "attempts": None if att.get("IsUnlimited") else att.get("NumberOfAttemptsAllowed"),
        })
    for t in c.get("topics") or []:
        if t.get("IsHidden") or t.get("_forumHidden"):
            continue
        due = d2l._iso(t.get("DueDate")) or d2l._iso(t.get("EndDate"))
        if not due:
            continue
        out.append({
            "ou": ou, "tool": "discussion", "id": f"tp{t.get('TopicId')}", "n": t.get("TopicId"),
            "forumId": t.get("ForumId") or t.get("_forumId"),
            "title": str(t.get("Name") or "").strip()[:160], "due": due, "end": d2l._iso(t.get("EndDate")),
            "points": t.get("ScoreOutOf"), "gradeId": str(t.get("GradeItemId") or ""),
            "rcode": rcode_of(t.get("ActivityId")),
            "instructions": _text_of(t.get("Description"))[:DESC_CAP],
            "rubrics": _rubrics(t.get("Rubrics")),
            "attachments": [], "links": [],
        })
    return out


def near(items: list[dict], now_ms: int, wanted: set[str]) -> list[dict]:
    """The items worth a prep or a submission check: due from BEHIND_DAYS ago
    to AHEAD_DAYS ahead, plus any asked for by id ("<ou>:<id>")."""
    lo, hi = now_ms - BEHIND_DAYS * DAY_MS, now_ms + AHEAD_DAYS * DAY_MS
    pick = [i for i in items if f"{i['ou']}:{i['id']}" in wanted or lo <= _ms(i["due"]) <= hi]
    pick.sort(key=lambda i: _ms(i["due"]))
    return pick[:MAX_ITEMS]


# ── Content: where the item's files are ──────────────────────────────────────
def flatten_toc(modules: list) -> list[dict]:
    """Visible modules, each {id, title, path, desc, topics}, in course order."""
    flat = []

    def walk(m, path):
        if m.get("IsHidden"):
            return
        title = str(m.get("Title") or "").strip()
        here = (path + " > " + title) if path else title
        topics = [t for t in (m.get("Topics") or []) if not t.get("IsHidden")]
        flat.append({"id": str(m.get("ModuleId")), "title": title[:160], "path": here[:300],
                     "desc": _text_of(m.get("Description"))[:DESC_CAP], "topics": topics})
        for s in m.get("Modules") or []:
            walk(s, here)

    for m in modules or []:
        walk(m, "")
    return flat


def locate(item: dict, flat: list[dict]):
    """The module holding the item's quick link (exact), else the module whose
    topics share the item's name tokens most."""
    want = {"assignment": "dropbox", "quiz": "quiz", "discussion": "discuss"}.get(item["tool"])
    if item.get("rcode"):
        for m in flat:
            for t in m["topics"]:
                typ, rc = quicklink(t.get("Url"))
                if rc and rc == item["rcode"] and (not want or typ.startswith(want[:4])):
                    return m
    toks = item_tokens(item["title"])
    if not toks:
        return None
    best, score = None, 0
    for m in flat:
        s = sum(1 for t in m["topics"]
                if not SOLUTION_RE.search(_split(t.get("Title"))) and shares_token(t.get("Title"), toks))
        if s > score:
            best, score = m, s
    return best


def classify(topic: dict, tokens: set[str]) -> str:
    """spec | starter | slides | sibling | solution | link | other.

    A solution or answer key is never a source: it goes neither to the AI nor
    into her folder. A file numbered for another item ('Lab 1 Directions' in
    Assignment 1's module) is that item's, not this one's."""
    title = str(topic.get("Title") or "")
    is_file = topic.get("TypeIdentifier") == "File" or topic.get("ActivityType") == 1
    if not is_file:
        return "link"
    if SOLUTION_RE.search(_split(title)):
        return "solution"
    ext = _ext(topic)
    named = shares_token(title, tokens) if tokens else False
    if not named and names_other_item(title, tokens):
        return "sibling"
    if ext in STARTER_EXT and ext not in DOC_EXT and ext not in (".html", ".htm", ".txt", ".md"):
        return "starter"
    if ext in (".ppt", ".pptx", ".pps", ".ppsx") and not named:
        return "slides"
    if SLIDES_RE.search(title) and not named and not re.search(r"direction|instruction|question|hint", title, re.I):
        return "slides"
    if named or SPEC_RE.search(title):
        return "spec"
    return "other"


def sources_for(item: dict, module) -> list[dict]:
    """The item's own files: its module's file topics (spec first), at most 14."""
    if not module:
        return []
    toks = item_tokens(item["title"])
    rank = {"spec": 0, "starter": 1, "other": 2, "slides": 3}
    out = []
    for t in module["topics"]:
        role = classify(t, toks)
        if role in ("link", "sibling", "solution"):
            continue
        ext = _ext(t)
        out.append({"topicId": str(t.get("TopicId")), "title": str(t.get("Title") or "").strip()[:160],
                    "ext": ext, "kind": _kind(ext), "role": role, "modified": d2l._modified_ms(t.get("LastModifiedDate"))})
    out.sort(key=lambda s: rank.get(s["role"], 9))
    return out[:14]


def guidelines(flat: list[dict]) -> list[dict]:
    """Course-wide pages about how work is graded or handed in (text/HTML only)."""
    out = []
    for m in flat:
        for t in m["topics"]:
            ext = _ext(t)
            if _kind(ext) != "text":
                continue
            if GUIDE_RE.search(str(t.get("Title") or "")) or GUIDE_RE.search(m["title"]):
                out.append({"topicId": str(t.get("TopicId")), "title": str(t.get("Title") or "").strip()[:160],
                            "ext": ext, "modified": d2l._modified_ms(t.get("LastModifiedDate"))})
    return out[:4]


def module_list(flat: list[dict]) -> list[dict]:
    """Modules that hold files, for a quiz's "which modules does it cover".
    The ids are D2L's, the ones StudyOS's course-files import maps to its own
    modules (d2l-files.js, map.files[ou].mods)."""
    return [{"id": m["id"], "title": m["title"]} for m in flat
            if any(_kind(_ext(t)) in ("pdf", "office") for t in m["topics"])][:60]


def mentions(news: list[dict], items: list[dict]) -> None:
    """Tags each announcement with the near items it names ('Assignment 7B
    help' names 'Assignment 7'). Numbers decide when an item has one; an item
    named by words alone needs two of its words (all, when it has fewer) and
    a deadline word. 'Final exam', 'midterm' and 'final project' decide like
    numbers: 'Final project due' is not about 'CS3410_Fall_2026_FinalExam'."""
    for n in news:
        hay = n["title"] + " " + n["text"]
        st = " " + _split(hay) + " "
        said = phrases(hay)
        hits = []
        for it in items:
            toks = item_tokens(it["title"])
            big = phrases(it["title"])
            if big:
                ok = bool(big & said) or (any(" " in t for t in toks) and shares_token(hay, toks))
            elif not toks:
                continue
            elif any(" " in t for t in toks):
                ok = shares_token(hay, toks)
            else:
                shared = sum(1 for w in toks if (" " + w + " ") in st)
                ok = shared >= min(2, len(toks)) and re.search(r"\b(due|deadline|extend|extension|moved|postpone|rubric|requirement|change)", hay, re.I)
            if ok:
                hits.append(it["id"])
        n["items"] = hits[:6]


def item_url(host: str, item: dict) -> str:
    n, ou = item.get("n"), item["ou"]
    if item["tool"] == "assignment":
        return f"https://{host}/d2l/lms/dropbox/user/folder_submit_files.d2l?db={n}&grpid=0&isprv=0&bp=0&ou={ou}"
    if item["tool"] == "quiz":
        return f"https://{host}/d2l/lms/quizzing/user/quiz_summary.d2l?qi={n}&ou={ou}"
    return f"https://{host}/d2l/le/{ou}/discussions/topics/{n}/View"


def submitted(item: dict, sub, grades: dict, posts) -> bool | None:
    """True / False when D2L says; None when it cannot be told."""
    g = grades.get(item.get("gradeId") or "")
    if item["tool"] == "assignment":
        if isinstance(sub, list):
            # EntityDropbox blocks: Status 1 Submitted, 3 Published (graded).
            done = any((not isinstance(x, dict)) or bool(x.get("Submissions")) or x.get("Status") in (1, 3)
                       for x in sub)
            return True if done or g else False
    elif item["tool"] == "discussion":
        if isinstance(posts, dict) and "mine" in posts:
            return True if posts["mine"] > 0 else (True if g else False)
    return True if g else None


def fingerprint(item: dict) -> str:
    """Changes when anything the prep was made from changes."""
    keep = {k: item.get(k) for k in ("due", "end", "title", "instructions", "points", "attachments", "links", "rubrics")}
    keep["module"] = (item.get("module") or {}).get("desc", "")
    keep["sources"] = [(s["topicId"], s.get("modified")) for s in item.get("sources") or [] if s["role"] != "slides"]
    keep["texts"] = [(x["topicId"], len(x.get("text") or "")) for x in item.get("texts") or []]
    return hashlib.sha1(json.dumps(keep, sort_keys=True, default=str).encode("utf-8")).hexdigest()[:16]


def news_of(c: dict, now_ms: int) -> list[dict]:
    out = []
    for n in c.get("news") or []:
        if n.get("IsHidden") or n.get("IsPublished") is False:
            continue
        at = _ms(n.get("StartDate")) or _ms(n.get("CreatedDate"))
        if not at or now_ms - at > NEWS_DAYS * DAY_MS or at > now_ms + DAY_MS:
            continue
        out.append({"id": str(n.get("Id")), "title": str(n.get("Title") or "").strip()[:200],
                    "text": _text_of(n.get("Body"))[:1500], "at": at})
    out.sort(key=lambda x: -x["at"])
    return out[:NEWS_CAP]


# ── Plan, then finish ────────────────────────────────────────────────────────
def plan_detail(raw: dict, now_ms: int, wanted: set[str], host: str) -> dict:
    """From the first read: the near items, what each needs, and the follow-up
    requests (submissions, posts, text files) for the second read. Pure."""
    plan = {"items": [], "news": {}, "errors": {}, "modules": {}, "reqs": [], "le": raw.get("le")}
    for ou, c in (raw.get("courses") or {}).items():
        if c.get("errors"):
            plan["errors"][ou] = c["errors"]
        grades = {str(g.get("GradeObjectIdentifier")): {"num": g.get("PointsNumerator"), "den": g.get("PointsDenominator")}
                  for g in (c.get("grades") or []) if g.get("PointsNumerator") is not None}
        flat = flatten_toc(c.get("toc") or [])
        plan["modules"][ou] = module_list(flat)
        guide = guidelines(flat)
        mine = near(items_of(ou, c), now_ms, wanted)
        for it in mine:
            mod = locate(it, flat)
            it["module"] = {"id": mod["id"], "title": mod["title"], "path": mod["path"], "desc": mod["desc"]} if mod else None
            it["sources"] = sources_for(it, mod)
            it["guides"] = guide
            it["url"] = item_url(host, it)
            it["_grades"] = grades
            plan["items"].append(it)
        plan["news"][ou] = news_of(c, now_ms)
        mentions(plan["news"][ou], mine)
    # Follow-up reads, capped: one submission check per near item, and the
    # small text files (starter SQL, an HTML page) the prep reads as text.
    texts, seen = 0, set()
    for it in plan["items"]:
        key = f"{it['ou']}:{it['id']}"
        if it["tool"] == "assignment":
            plan["reqs"].append({"k": "sub", "key": key, "ou": it["ou"], "n": it["n"]})
        elif it["tool"] == "discussion" and it.get("forumId"):
            plan["reqs"].append({"k": "posts", "key": key, "ou": it["ou"], "f": it["forumId"], "n": it["n"]})
        for s in [x for x in it["sources"] if x["kind"] == "text" and x["role"] != "slides"] + it["guides"]:
            tk = it["ou"] + ":" + s["topicId"]
            if tk in seen or texts >= MAX_TEXT_FETCHES:
                continue
            seen.add(tk)
            texts += 1
            plan["reqs"].append({"k": "text", "key": tk, "ou": it["ou"], "t": s["topicId"]})
    return plan


def finish_detail(plan: dict, extra: dict, me: str = "") -> list[dict]:
    """Merges the second read into the items. Pure."""
    res = (extra or {}).get("res") or {}
    out = []
    for it in plan["items"]:
        key = f"{it['ou']}:{it['id']}"
        sub = res.get("sub|" + key)
        posts = res.get("posts|" + key)
        grades = it.pop("_grades", {})
        texts, total = [], 0
        for s in [x for x in it["sources"] if x["kind"] == "text" and x["role"] != "slides"] + it["guides"]:
            raw = res.get("text|" + it["ou"] + ":" + s["topicId"])
            if not isinstance(raw, str) or not raw.strip() or total >= TEXTS_TOTAL_CAP:
                continue
            body = strip_html(raw) if s["ext"] in (".html", ".htm") else raw
            body = body[:min(TEXT_CAP, TEXTS_TOTAL_CAP - total)]
            total += len(body)
            texts.append({"topicId": s["topicId"], "title": s["title"], "text": body,
                          "guide": s in it["guides"]})
        it["texts"] = texts
        g = grades.get(it.get("gradeId") or "")
        it["graded"] = bool(g)
        it["submitted"] = submitted(it, sub.get("data") if isinstance(sub, dict) and "data" in sub else None,
                                    grades, posts if isinstance(posts, dict) else None)
        it["hash"] = fingerprint(it)
        it.pop("guides", None)
        it.pop("n", None)
        it.pop("forumId", None)
        out.append(it)
    return out


COLLECT_JS = r"""
async ({ ous }) => {
  const get = async (path) => {
    const r = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    const ct = r.headers.get('content-type') || '';
    if (!r.ok || ct.indexOf('json') === -1) return { err: r.status || 'not-json' };
    return { data: await r.json() };
  };
  const ver = await get('/d2l/api/versions/');
  if (ver.err) return { signedIn: false, err: 'versions ' + ver.err };
  const latest = (code) => { const p = (ver.data || []).find((x) => x.ProductCode === code); return p ? p.LatestVersion : null; };
  const lp = latest('lp'), le = latest('le');
  const me = await get('/d2l/api/lp/' + lp + '/users/whoami');
  if (me.err) return { signedIn: false, err: 'whoami ' + me.err };
  const courses = {};
  for (const ou of ous) {
    const base = '/d2l/api/le/' + le + '/' + ou;
    const c = { folders: [], quizzes: [], topics: [], toc: [], news: [], grades: [], errors: [] };
    const f = await get(base + '/dropbox/folders/');
    if (f.err) c.errors.push('dropbox ' + f.err); else c.folders = f.data || [];
    let next = base + '/quizzes/';
    for (let page = 0; next && page < 10; page++) {
      const q = await get(next);
      if (q.err) { c.errors.push('quizzes ' + q.err); break; }
      c.quizzes = c.quizzes.concat((q.data && q.data.Objects) || []);
      next = q.data && q.data.Next ? new URL(q.data.Next, location.origin).pathname + new URL(q.data.Next, location.origin).search : null;
    }
    const fo = await get(base + '/discussions/forums/');
    if (fo.err) c.errors.push('forums ' + fo.err);
    else for (const forum of (fo.data || []).slice(0, 40)) {
      const t = await get(base + '/discussions/forums/' + forum.ForumId + '/topics/');
      if (t.err) continue;
      (t.data || []).forEach((tp) => { tp._forumHidden = !!forum.IsHidden; tp._forumId = forum.ForumId; c.topics.push(tp); });
    }
    const toc = await get(base + '/content/toc');
    if (toc.err) c.errors.push('toc ' + toc.err); else c.toc = (toc.data && toc.data.Modules) || [];
    const n = await get(base + '/news/');
    if (!n.err) c.news = n.data || [];
    const g = await get(base + '/grades/values/myGradeValues/');
    if (!g.err) c.grades = g.data || [];
    courses[ou] = c;
  }
  return { signedIn: true, le, me: String((me.data || {}).Identifier || ''), courses };
}
"""

EXTRA_JS = r"""
async ({ le, me, reqs }) => {
  const res = {};
  const base = (ou) => '/d2l/api/le/' + le + '/' + ou;
  for (const q of reqs) {
    try {
      if (q.k === 'sub') {
        const r = await fetch(base(q.ou) + '/dropbox/folders/' + q.n + '/submissions/mysubmissions/', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
        res['sub|' + q.key] = r.ok ? { data: await r.json() } : { err: r.status };
      } else if (q.k === 'posts') {
        const r = await fetch(base(q.ou) + '/discussions/forums/' + q.f + '/topics/' + q.n + '/posts/', { credentials: 'same-origin', headers: { Accept: 'application/json' } });
        if (!r.ok) { res['posts|' + q.key] = { err: r.status }; continue; }
        const list = await r.json();
        res['posts|' + q.key] = { n: (list || []).length, mine: (list || []).filter((p) => String(p.PostingUserId) === String(me)).length };
      } else if (q.k === 'text') {
        const r = await fetch(base(q.ou) + '/content/topics/' + q.t + '/file', { credentials: 'same-origin' });
        const len = +(r.headers.get('content-length') || 0);
        if (!r.ok || len > 400000) { res['text|' + q.key] = null; continue; }
        const body = await r.text();
        res['text|' + q.key] = body.length > 400000 ? null : body;
      }
    } catch (e) { res[q.k + '|' + q.key] = { err: String(e && e.message || e).slice(0, 80) }; }
  }
  return { res };
}
"""


def _wanted(ids) -> set[str]:
    out = set()
    for x in ids or []:
        m = re.fullmatch(r"(\d{1,12}):((?:db|qi|tp)\d{1,12})", str(x).strip())
        if m:
            out.add(m.group(1) + ":" + m.group(2))
    return out


async def detail(host: str, ous, ids=(), now_ms: int | None = None) -> dict:
    """The near graded items of each course, with their files, texts, whether
    she submitted, and each course's recent announcements. Read only."""
    host, ous = d2l.check_host(host), d2l.check_ous(ous)
    wanted = _wanted(ids)
    now_ms = now_ms or int(time.time() * 1000)
    with driver._RunLock(d2l.LOCK):
        async with async_playwright() as pw:
            ctx, page = await d2l._open_signed(pw, host)
            try:
                raw = await page.evaluate(COLLECT_JS, {"ous": ous})
                if not raw or not raw.get("signedIn"):
                    return {"ok": False, "kind": "signin_needed",
                            "error": "Brightspace is signed out on this PC.", "detail": (raw or {}).get("err")}
                plan = plan_detail(raw, now_ms, wanted, host)
                extra = await page.evaluate(EXTRA_JS, {"le": raw.get("le"), "me": raw.get("me"), "reqs": plan["reqs"]}) \
                    if plan["reqs"] else {}
            finally:
                await close_quietly(ctx)
    return {"ok": True, "at": int(time.time() * 1000), "host": host, "items": finish_detail(plan, extra),
            "news": plan["news"], "modules": plan["modules"], "errors": plan["errors"]}


# ── Instructor files for the workspace folder ────────────────────────────────
async def fetch_for_workspace(host: str, ou: str, topics: list, attachments: list, folder_n, dest) -> dict:
    """Downloads an item's course files (topics) and assignment attachments, as
    they are, into `dest` (the bridge's staging folder). One Chrome run.
    Returns {"ok", "files": [{name, path, size} | {name, error}]}."""
    host, ou = d2l.check_host(host), d2l.check_ous([ou])[0]
    topics = [t for t in (topics or []) if re.fullmatch(r"\d{1,12}", str(t.get("topicId", "")))][:20]
    attachments = [a for a in (attachments or []) if re.fullmatch(r"\d{1,12}", str(a.get("fileId", "")))][:20]
    if folder_n is not None and not re.fullmatch(r"\d{1,12}", str(folder_n)):
        raise DriverError("bad_input", "bad assignment id")
    dest.mkdir(parents=True, exist_ok=True)
    out = []
    with driver._RunLock(d2l.LOCK):
        async with async_playwright() as pw:
            ctx, page = await d2l._open_signed(pw, host)
            try:
                raw = await page.evaluate(d2l.TOC_JS, {"ous": []})
                if not raw or not raw.get("signedIn"):
                    return {"ok": False, "kind": "signin_needed", "error": "Brightspace is signed out on this PC."}
                le = raw.get("le")
                jobs = [(f"https://{host}/d2l/api/le/{le}/{ou}/content/topics/{t['topicId']}/file",
                         d2l._safe_name(str(t.get("title") or "file"), str(t.get("ext") or "").lower()))
                        for t in topics]
                jobs += [(f"https://{host}/d2l/api/le/{le}/{ou}/dropbox/folders/{folder_n}/attachments/{a['fileId']}",
                          d2l._safe_name(re.sub(r"\.[^.]*$", "", str(a.get("name") or "file")),
                                         (re.search(r"\.[A-Za-z0-9]{1,5}$", str(a.get("name") or "")) or [""])[0].lower()))
                         for a in attachments if folder_n is not None]
                for i, (url, name) in enumerate(jobs):
                    try:
                        r = await ctx.request.get(url, timeout=180000)
                        if not r.ok:
                            out.append({"name": name, "error": f"D2L answered {r.status}"})
                            continue
                        body = await r.body()
                        if len(body) > d2l.MAX_FILE_BYTES:
                            out.append({"name": name, "error": "larger than 40 MB, open it on D2L"})
                            continue
                        path = dest / f"{i}.bin"
                        path.write_bytes(body)
                        out.append({"name": name, "path": str(path), "size": len(body)})
                    except Exception as e:           # noqa: BLE001
                        out.append({"name": name, "error": str(e)[:200]})
            finally:
                await close_quietly(ctx)
    return {"ok": True, "files": out}


def main():
    ap = argparse.ArgumentParser(description="StudyOS: what Assignment prep needs from Brightspace (read only)")
    ap.add_argument("--host", required=True)
    ap.add_argument("--ou", action="append", required=True)
    ap.add_argument("--id", action="append", default=[], help="<ou>:<db|qi|tp><n>, outside the 7-day window")
    a = ap.parse_args()
    try:
        out = asyncio.run(detail(a.host, a.ou, a.id))
    except DriverError as e:
        out = {"ok": False, "kind": e.kind, "error": e.message}
    print(json.dumps(out, ensure_ascii=False, indent=1), flush=True)
    sys.exit(0 if out.get("ok") else 1)


if __name__ == "__main__":
    main()
