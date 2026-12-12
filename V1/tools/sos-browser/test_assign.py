"""
Tests for Assignment prep's bridge side: d2l_detail.py (what an item needs,
found in D2L's own shapes) and workspace.py (her folder in Documents\\StudyOS).

No browser and no network. The workspace tests use a temporary ROOT, so
nothing lands in her Documents.

  py -3.11 test_assign.py
"""
from __future__ import annotations

import io
import sys
import tempfile
import zipfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import server  # noqa: E402
import d2l_detail as dd  # noqa: E402
import workspace as ws  # noqa: E402

server.JOBS_FILE = Path(tempfile.mkdtemp(prefix="sos-test-assign-")) / "jobs.json"

PASS = FAIL = 0


def t(name, cond, extra=""):
    global PASS, FAIL
    if cond:
        PASS += 1
        print("  ok   " + name)
    else:
        FAIL += 1
        print("  FAIL " + name + ("  " + str(extra) if extra else ""))


# ── Names: which files belong to which item ─────────────────────────────────
t("'Lab3Part2createtables' is Lab 3", dd.numbered("Lab3Part2createtables") == {"lab 3"}, dd.numbered("Lab3Part2createtables"))
t("'CS3305-A05-Queues' is Assignment 5, plus its word",
  dd.item_tokens("CS3305-A05-Queues") == {"assignment 5", "queues"}, dd.item_tokens("CS3305-A05-Queues"))
t("'Hw1' is Homework 1", dd.item_tokens("Hw1") == {"homework 1"})
t("'Assignment 1 Submission' keeps only its number", dd.item_tokens("Assignment 1 Submission") == {"assignment 1"})
a1 = dd.item_tokens("Assignment 1 Submission")
t("'Assignment5-Hints' names Assignment 5", dd.shares_token("Assignment5-Hints", dd.item_tokens("Assignment 5 Submission")))
t("'Assignment 10 Directions' does not name Assignment 1", not dd.shares_token("Assignment 10 Directions", a1))
t("'Lab 1 Directions' names another item", dd.names_other_item("Lab 1 Exercise Directions", a1))

topic = lambda title, ext=".pdf", typ="File": {"Title": title, "Url": f"/content/x/{title}{ext}", "TypeIdentifier": typ, "TopicId": 1}
t("directions are a spec", dd.classify(topic("Assignment 1 Directions"), a1) == "spec")
t("the module guide is a spec", dd.classify(topic("Module 1 Guide: Read this to find out everything"), a1) == "spec")
t("another item's directions are left out", dd.classify(topic("Lab 1 Exercise Directions"), a1) == "sibling")
t("slides are slides", dd.classify(topic("Chapter 1 Powerpoint Slides", ".pptx"), a1) == "slides")
t("a .sql beside it is a starter file", dd.classify(topic("Sample Create Tables", ".sql"), a1) == "starter")
t("a solution is never a source", dd.classify(topic("HW1_solution", ".docx"), dd.item_tokens("Hw1")) == "solution")
t("an answer key is never a source", dd.classify(topic("Quiz 2 Answer Key"), dd.item_tokens("Quiz 2")) == "solution")
t("a quick link is a link", dd.classify(topic("Assignment 1 Submission", ".d2l", "Link"), a1) == "link")

t("rcode from an ActivityId", dd.rcode_of("https://ids.brightspace.com/activities/dropbox/USGQProd-800983") == "usgqprod-800983")
t("quick link type and rcode, either case of rCode",
  dd.quicklink("/d2l/common/dialogs/quickLink/quickLink.d2l?ou=1&type=dropbox&rcode=USGQProd-4114084") == ("dropbox", "usgqprod-4114084"))
t("strip_html keeps lines and bullets", dd.strip_html("<p>Hi&nbsp;all</p><ul><li>One</li><li>Two</li></ul>") == "Hi all\n\n- One\n- Two",
  dd.strip_html("<p>Hi&nbsp;all</p><ul><li>One</li><li>Two</li></ul>"))

# ── One course, as D2L sends it ─────────────────────────────────────────────
NOW = dd._ms("2026-10-01T12:00:00.000Z")
COURSE = {
    "folders": [
        {"Id": 4444172, "Name": "Assignment 3 Submission", "DueDate": "2026-10-03T03:59:59.000Z",
         "Availability": {"EndDate": "2026-10-04T03:59:59.000Z"}, "IsHidden": False,
         "CustomInstructions": {"Text": "", "Html": "<p>Answer all <b>10</b> questions.</p>"},
         "Assessment": {"ScoreDenominator": 25, "Rubrics": []}, "Attachments": [{"FileId": 9, "FileName": "starter.zip", "Size": 10}],
         "ActivityId": "https://ids.brightspace.com/activities/dropbox/USGQProd-1", "GradeItemId": 55},
        {"Id": 4444173, "Name": "Lab 3 Submission", "DueDate": "2026-10-03T03:59:59.000Z", "IsHidden": False,
         "Assessment": {"ScoreDenominator": 20}, "ActivityId": "https://ids.brightspace.com/activities/dropbox/USGQProd-2", "GradeItemId": 56},
        {"Id": 1, "Name": "Far away", "DueDate": "2026-12-01T03:59:59.000Z", "IsHidden": False},
        {"Id": 2, "Name": "Hidden", "DueDate": "2026-10-02T03:59:59.000Z", "IsHidden": True},
    ],
    "quizzes": [{"QuizId": 7, "Name": "Quiz 3", "DueDate": "2026-10-05T03:59:59.000Z", "IsActive": True, "GradeItemId": 57,
                 "Description": {"Text": {"Text": "Covers chapters 5-6.", "Html": ""}, "IsDisplayed": True},
                 "SubmissionTimeLimit": {"IsEnforced": True, "S": 30}, "AttemptsAllowed": {"IsUnlimited": False, "NumberOfAttemptsAllowed": 2}}],
    "topics": [{"TopicId": 70, "ForumId": 5, "Name": "Week 3 Discussion", "DueDate": "2026-10-02T03:59:59.000Z", "IsHidden": False,
                "Description": {"Text": "Reply to two classmates.", "Html": ""}}],
    "toc": [{"Title": "Learning Modules", "ModuleId": 1, "Topics": [], "Modules": [
        {"Title": "Learning Module 3", "ModuleId": 3, "Description": {"Text": "Normalization week.", "Html": ""}, "Topics": [
            {"TopicId": 31, "Title": "Module 3 Guide", "Url": "/content/m3/guide.pdf", "TypeIdentifier": "File", "LastModifiedDate": "2026-09-20T00:00:00.000Z"},
            {"TopicId": 32, "Title": "Normalization PowerPoint Slides", "Url": "/content/m3/n.pptx", "TypeIdentifier": "File"},
            {"TopicId": 33, "Title": "Assignment 3 Directions", "Url": "/content/m3/a3.pdf", "TypeIdentifier": "File"},
            {"TopicId": 34, "Title": "Assignment 3 Submission", "Url": "/d2l/common/dialogs/quickLink/quickLink.d2l?ou=1&type=dropbox&rCode=USGQProd-1", "TypeIdentifier": "Link"},
            {"TopicId": 35, "Title": "Lab 3 Directions", "Url": "/content/m3/l3.pdf", "TypeIdentifier": "File"},
            {"TopicId": 36, "Title": "Lab3Part2createtables", "Url": "/content/m3/Lab3Part2createtables.sql", "TypeIdentifier": "File"},
            {"TopicId": 37, "Title": "Lab 3 Submission", "Url": "/d2l/common/dialogs/quickLink/quickLink.d2l?ou=1&type=dropbox&rcode=USGQProd-2", "TypeIdentifier": "Link"},
            {"TopicId": 38, "Title": "Assignment 3 solution", "Url": "/content/m3/a3s.pdf", "TypeIdentifier": "File"},
        ]}]},
        {"Title": "Grading", "ModuleId": 9, "Topics": [
            {"TopicId": 91, "Title": "Assignment Grading Guidelines", "Url": "/content/g/guide.html", "TypeIdentifier": "File"}]}],
    "news": [{"Id": 5, "Title": "Assignment 3 due date moved", "Body": {"Text": "Now due Friday."}, "StartDate": "2026-09-30T12:00:00.000Z", "IsPublished": True},
             {"Id": 4, "Title": "Old news", "Body": {"Text": "x"}, "StartDate": "2026-08-01T12:00:00.000Z"}],
    "grades": [{"GradeObjectIdentifier": "56", "PointsNumerator": 18, "PointsDenominator": 20}],
    "errors": [],
}
RAW = {"signedIn": True, "le": "1.80", "me": "123", "courses": {"4034316": COURSE}}
plan = dd.plan_detail(RAW, NOW, set(), "kennesaw.view.usg.edu")
by = {i["id"]: i for i in plan["items"]}
t("near items: due within the week, hidden and far ones left out", sorted(by) == ["db4444172", "db4444173", "qi7", "tp70"], sorted(by))
t("asking for a far item by id brings it in",
  "db1" in {i["id"] for i in dd.plan_detail(RAW, NOW, {"4034316:db1"}, "h.edu")["items"]})
a3 = by["db4444172"]
t("the quick link finds the item's module", (a3["module"] or {}).get("title") == "Learning Module 3")
roles = {s["title"]: s["role"] for s in a3["sources"]}
t("Assignment 3: its directions and the guide, spec first",
  a3["sources"][0]["role"] == "spec" and roles.get("Assignment 3 Directions") == "spec" and roles.get("Module 3 Guide") == "spec", roles)
t("Assignment 3: Lab 3's files and the solution are not its sources",
  "Lab 3 Directions" not in roles and "Lab3Part2createtables" not in roles and "Assignment 3 solution" not in roles, roles)
lab = by["db4444173"]
lroles = {s["title"]: s["role"] for s in lab["sources"]}
t("Lab 3: its own module via its own quick link, with its starter SQL",
  lroles.get("Lab 3 Directions") == "spec" and lroles.get("Lab3Part2createtables") == "starter", lroles)
t("instructions are read from HTML", "Answer all 10 questions." in a3["instructions"])
t("attachments are listed", a3["attachments"] == [{"fileId": "9", "name": "starter.zip", "size": 10}])
t("quiz: description, time limit and attempts", "chapters 5-6" in by["qi7"]["instructions"]
  and by["qi7"]["timeLimit"] == 30 and by["qi7"]["attempts"] == 2)
t("the item's D2L page", a3["url"].endswith("db=4444172&grpid=0&isprv=0&bp=0&ou=4034316"))
reqs = {(r["k"], r.get("key")) for r in plan["reqs"]}
t("follow-ups: a submission check per assignment, the posts of the discussion",
  ("sub", "4034316:db4444172") in reqs and ("posts", "4034316:tp70") in reqs)
t("follow-ups: the starter SQL and the guidelines page are read as text",
  ("text", "4034316:36") in reqs and ("text", "4034316:91") in reqs, reqs)
t("news: recent only", [n["id"] for n in plan["news"]["4034316"]] == ["5"])
t("an announcement names the item it is about", plan["news"]["4034316"][0]["items"] == ["db4444172"],
  plan["news"]["4034316"][0].get("items"))
t("modules come with D2L's ids", {"id": "3", "title": "Learning Module 3"} in plan["modules"]["4034316"], plan["modules"])
news = [{"title": "Assignment 7B Help", "text": "Office hours Friday."}, {"title": "Queues", "text": "Nice work everyone"},
        {"title": "Queues assignment due date extended", "text": ""}]
dd.mentions(news, [{"id": "db7", "title": "Assignment 7"}, {"id": "dbq", "title": "Queues"}])
t("'Assignment 7B Help' names Assignment 7", news[0]["items"] == ["db7"], news[0])
t("an item named by words needs a deadline word too", news[1]["items"] == [] and news[2]["items"] == ["dbq"], news)
t("camelCase splits", dd._split("FinalExam_review") == "final exam review" and dd._split("Lab3Part2createtables") == "lab 3 part 2 createtables")
exam = {"id": "qi9", "title": "CS3410_Fall_2026_FinalExam - Requires Respondus LockDown Browser + Webcam"}
news = [{"title": "Final Exam", "text": "The final exam is due by Thursday. You need the LockDown Browser and a webcam."},
        {"title": "Final project", "text": "The final project is due Friday."}]
dd.mentions(news, [exam])
t("an exam announcement names the exam", news[0]["items"] == ["qi9"], news[0])
t("one shared word is not enough", news[1]["items"] == [], news[1])
t("exam names", dd.phrases("FinalExam_review( Earn Extracredit -20points)") == {"final exam"}
  and dd.phrases("Midterm 1") == {"midterm exam"} and dd.phrases("Final grades are posted") == set())
news = [{"title": "Final Exam", "text": "Details of your final exam. Due Date: December 11th. Format: MC, TF."},
        {"title": "Final grades", "text": "Final grades are posted; the deadline for questions is Friday."}]
dd.mentions(news, [exam, {"id": "qi8", "title": "FinalExam_review( Earn Extracredit -20points)"}])
t("'final exam' alone names both final exam items", sorted(news[0]["items"]) == ["qi8", "qi9"], news[0])
t("'final grades' names neither", news[1]["items"] == [], news[1])

extra = {"res": {
    "sub|4034316:db4444172": {"data": []},
    "sub|4034316:db4444173": {"err": 403},
    "posts|4034316:tp70": {"n": 12, "mine": 1},
    "text|4034316:36": "CREATE TABLE t (id INT);",
    "text|4034316:91": "<h2>Grading</h2><p>Comments count 10%.</p>",
}}
items = {i["id"]: i for i in dd.finish_detail(plan, extra)}
t("nothing submitted yet: False", items["db4444172"]["submitted"] is False)
t("submission route closed, but graded: True", items["db4444173"]["submitted"] is True)
t("a quiz without a grade: unknown", items["qi7"]["submitted"] is None)
t("a discussion with her post: True", items["tp70"]["submitted"] is True)
t("guideline HTML arrives as text", any(x["guide"] and "Comments count 10%." in x["text"] for x in items["db4444172"]["texts"]))
t("starter SQL arrives with Lab 3", any("CREATE TABLE" in x["text"] for x in items["db4444173"]["texts"]))
t("every item has a fingerprint", all(len(i["hash"]) == 16 for i in items.values()))
t("internal fields are not sent", all("_grades" not in i and "guides" not in i for i in items.values()))
sub_one = [{"Entity": {}, "Status": 1, "Submissions": [{"Id": 1}]}]
t("a real EntityDropbox counts as submitted", dd.submitted({"tool": "assignment"}, sub_one, {}, None) is True)
t("an unsubmitted EntityDropbox does not",
  dd.submitted({"tool": "assignment"}, [{"Status": 0, "Submissions": []}], {}, None) is False)

# The fingerprint changes when the inputs do, and only then.
p2 = dd.plan_detail(RAW, NOW, set(), "h")
h1 = {i["id"]: i["hash"] for i in dd.finish_detail(p2, extra)}
COURSE["folders"][0]["DueDate"] = "2026-10-04T03:59:59.000Z"
p3 = dd.plan_detail(RAW, NOW, set(), "h")
h2 = {i["id"]: i["hash"] for i in dd.finish_detail(p3, extra)}
t("a moved due date changes the fingerprint", h1["db4444172"] != h2["db4444172"])
t("other items keep theirs", h1["db4444173"] == h2["db4444173"])

# ── The folder ──────────────────────────────────────────────────────────────
tmp = Path(tempfile.mkdtemp(prefix="sos-test-ws-"))
ws.ROOT = tmp / "StudyOS"
t("folder names are Windows-safe", ws.safe_part('A:/B*?"x". ') == "A B x" and ws.safe_part("CON") == "Untitled")
dest = ws.folder_for("Data Structures", "CS3305-A05-Queues")
t("the folder is Documents\\StudyOS\\<Class>\\<Item>", dest == ws.ROOT / "Data Structures" / "CS3305-A05-Queues")
t("paths outside ROOT are refused", ws.inside_root(tmp) is None and ws.inside_root(ws.ROOT / ".." / "x") is None
  and ws.inside_root(dest) == dest.resolve())

zbuf = io.BytesIO()
with zipfile.ZipFile(zbuf, "w") as z:
    z.writestr("src/Main.java", "class Main {}")
    z.writestr("../escape.txt", "no")
    z.writestr("/abs.txt", "no")
    z.writestr("C:/drive.txt", "no")
    z.writestr("README.txt", "read me")
stage = tmp / "stage"
stage.mkdir()
(stage / "0.bin").write_bytes(zbuf.getvalue())
(stage / "1.bin").write_bytes(b"%PDF-1.4 x")
out = ws.write_workspace(dest, "# Brief", "# Claude", [{"name": "starter.zip", "path": str(stage / "0.bin")},
                                                       {"name": "A05 Directions.pdf", "path": str(stage / "1.bin")}])
t("workspace written", out.get("ok") and out.get("first"), out)
t("instructor files go to from-d2l", (dest / "from-d2l" / "starter.zip").exists() and (dest / "from-d2l" / "A05 Directions.pdf").exists())
t("a zip is unpacked inside from-d2l", (dest / "from-d2l" / "starter" / "src" / "Main.java").exists())
t("starter files are copied to the top the first time", (dest / "src" / "Main.java").read_text() == "class Main {}")
t("zip members escaping the folder are refused, never written",
  len(out["refused"]) == 3 and not (tmp / "escape.txt").exists() and not (dest / "escape.txt").exists(), out["refused"])
t("BRIEF.md and CLAUDE.md are written", (dest / "BRIEF.md").read_text() == "# Brief" and (dest / "CLAUDE.md").read_text() == "# Claude")

(dest / "src" / "Main.java").write_text("class Main { int mine; }")
zbuf2 = io.BytesIO()
with zipfile.ZipFile(zbuf2, "w") as z:
    z.writestr("src/Main.java", "class Main { /* updated */ }")
(stage / "2.bin").write_bytes(zbuf2.getvalue())
out2 = ws.write_workspace(dest, "# Brief v2", "# Claude", [{"name": "starter.zip", "path": str(stage / "2.bin")}])
t("a refresh never overwrites her work", (dest / "src" / "Main.java").read_text() == "class Main { int mine; }" and not out2["first"])
t("the refreshed instructor copy is in from-d2l", "updated" in (dest / "from-d2l" / "starter" / "src" / "Main.java").read_text())
t("BRIEF.md is replaced", (dest / "BRIEF.md").read_text() == "# Brief v2")
t("a folder outside ROOT is never written", ws.write_workspace(tmp / "elsewhere", "", "", []).get("ok") is False
  and not (tmp / "elsewhere").exists())

# Check my draft reads her files only.
(dest / "src" / "Notes.md").write_text("my notes")
(dest / "bin").mkdir()
(dest / "bin" / "Main.class").write_bytes(b"\xca\xfe")
(dest / "out").mkdir()
(dest / "out" / "x.java").write_text("generated")
d = ws.draft_files(dest)
names = sorted(f["name"] for f in d["files"])
t("draft: her files, starters included", names == ["README.txt", "src/Main.java", "src/Notes.md"], names)
t("draft: never BRIEF/CLAUDE, from-d2l or build output",
  not any(n.startswith(("from-d2l", "bin", "out")) or n in ("BRIEF.md", "CLAUDE.md") for n in names))
docx = io.BytesIO()
with zipfile.ZipFile(docx, "w") as z:
    z.writestr("word/document.xml", "<w:document><w:body><w:p><w:r><w:t>Intro &amp; aims</w:t></w:r></w:p>"
               "<w:p><w:r><w:t>Second</w:t></w:r></w:p></w:body></w:document>")
(dest / "Essay.docx").write_bytes(docx.getvalue())
d = ws.draft_files(dest)
essay = next((f for f in d["files"] if f["name"] == "Essay.docx"), None)
t("draft: a Word file is read as its words", essay and essay["text"] == "Intro & aims\nSecond", essay)
t("draft: a folder outside ROOT is refused", ws.draft_files(tmp).get("ok") is False)

# ── Routes ──────────────────────────────────────────────────────────────────
t("open/draft refuse a path outside ROOT", server._assign_run("draft", {"path": str(tmp)}).get("ok") is False
  and server._assign_run("open", {"path": "C:\\Windows"}).get("ok") is False)
t("workspace refuses a bad item id", server._assign_run("workspace", {"host": "kennesaw.view.usg.edu", "ou": "1",
                                                                     "item": {"id": "zz1"}}).get("ok") is False)
calls = []


async def fake_fetch(host, ou, topics, atts, folder_n, dest_dir):
    calls.append([s["topicId"] for s in topics])
    dest_dir.mkdir(parents=True, exist_ok=True)
    out = []
    for i, s in enumerate(topics):
        p = dest_dir / f"{i}.bin"
        p.write_bytes(b"%PDF-1.4 y")
        out.append({"name": s["title"] + s["ext"], "path": str(p), "size": 10})
    return {"ok": True, "files": out}

real = dd.fetch_for_workspace
dd.fetch_for_workspace = fake_fetch
try:
    body = {"host": "kennesaw.view.usg.edu", "ou": "4034316", "className": "Databases",
            "item": {"id": "db4444172", "title": "Assignment 3 Submission", "sources": [
                {"topicId": "33", "title": "Assignment 3 Directions", "ext": ".pdf", "role": "spec", "modified": 5},
                {"topicId": "32", "title": "Slides", "ext": ".pptx", "role": "slides", "modified": 5}]},
            "brief": "# B", "claude": "# C"}
    r1 = server._assign_run("workspace", body)
    r2 = server._assign_run("workspace", body)
    t("the route downloads specs, never slides", calls[:1] == [["33"]], calls)
    t("an unchanged file is not downloaded twice", len(calls) == 1 and r2.get("ok"), (calls, r2))
    body["item"]["sources"][0]["modified"] = 6
    server._assign_run("workspace", body)
    t("a file changed on D2L is downloaded again", calls[-1] == ["33"] and len(calls) == 2)
    t("the folder is under ROOT", r1.get("ok") and Path(r1["path"]).resolve().is_relative_to(ws.ROOT.resolve()), r1)
finally:
    dd.fetch_for_workspace = real
t("route origin gate is StudyOS's", server.d2l_origin_allowed("https://tradeboard.vedapatel05.workers.dev")
  and not server.d2l_origin_allowed("https://evil.example"))

print(f"\n{PASS} passed, {FAIL} failed")
sys.exit(1 if FAIL else 0)
