"""
workspace.py — one folder per graded item on Veda's PC, for Assignment prep.

  Documents\\StudyOS\\<Class>\\<Item>\\
      BRIEF.md      the prep (StudyOS writes it; replaced on every refresh)
      CLAUDE.md     the item for Claude Code, in tutor mode (also replaced)
      from-d2l\\     the instructor's files, as D2L has them (refreshable)
      ...           her own work, which StudyOS never overwrites

RULES THAT KEEP HER WORK SAFE:
  - Only BRIEF.md, CLAUDE.md and from-d2l\\ are StudyOS's. Nothing else in the
    folder is ever overwritten or deleted.
  - Starter files (a zip's contents, a .sql, a .java) are also copied to the
    top level ONCE, the first time, and only where no file of that name exists.
  - A zip is unpacked member by member: absolute paths, "..", drive letters and
    links are refused, and caps on count and size stop a zip bomb.
  - Every path the browser names is resolved and must sit inside ROOT.

The bridge's routes (server.py, /api/assign/*) call these; the downloads
themselves are d2l_detail.fetch_for_workspace.
"""
from __future__ import annotations

import ctypes
import json
import os
import re
import shutil
import subprocess
import zipfile
from pathlib import Path

ZIP_MAX_FILES = 500
ZIP_MAX_BYTES = 200 * 1024 * 1024
DRAFT_MAX_FILE = 60_000          # characters read from one file
DRAFT_MAX_TOTAL = 200_000        # characters for the whole draft check
DRAFT_MAX_FILES = 80
DRAFT_EXT = {".java", ".py", ".c", ".cpp", ".cc", ".h", ".hpp", ".cs", ".js", ".ts", ".jsx", ".tsx", ".sql",
             ".txt", ".md", ".html", ".css", ".json", ".xml", ".yaml", ".yml", ".asm", ".s", ".r", ".m",
             ".kt", ".go", ".rs", ".rb", ".php", ".sh", ".ps1", ".ipynb", ".csv", ".docx"}
SKIP_DIRS = {"from-d2l", ".git", ".idea", ".vscode", "bin", "obj", "out", "target", "build", "dist",
             "node_modules", "__pycache__", ".gradle", "venv", ".venv", ".settings"}
OURS = {"BRIEF.md", "CLAUDE.md"}
STARTER_EXT = {".java", ".py", ".c", ".cpp", ".cc", ".h", ".hpp", ".cs", ".js", ".ts", ".sql", ".txt", ".csv",
               ".json", ".xml", ".asm", ".s", ".r", ".ipynb", ".md", ".html", ".css", ".accdb", ".mdb", ".db",
               ".sqlite", ".jar", ".xlsx"}
RESERVED = {"con", "prn", "aux", "nul", *(f"com{i}" for i in range(1, 10)), *(f"lpt{i}" for i in range(1, 10))}


def documents() -> Path:
    """Her Documents folder, wherever Windows keeps it (OneDrive moves it)."""
    if os.name == "nt":
        try:
            buf = ctypes.create_unicode_buffer(260)
            if ctypes.windll.shell32.SHGetFolderPathW(None, 5, None, 0, buf) == 0 and buf.value:  # CSIDL_PERSONAL
                return Path(buf.value)
        except Exception:                # noqa: BLE001
            pass
    return Path.home() / "Documents"


ROOT = documents() / "StudyOS"


def safe_part(name: str, fallback: str = "Untitled") -> str:
    """One folder or file name Windows accepts, readable, at most 80 characters."""
    s = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', " ", str(name or "")).strip()
    s = re.sub(r"\s+", " ", s)[:80].rstrip(" .")
    if not s or s.split(".")[0].lower() in RESERVED:
        s = fallback
    return s


def folder_for(class_name: str, title: str) -> Path:
    return ROOT / safe_part(class_name, "Class") / safe_part(title, "Item")


def inside_root(path, root: Path | None = None) -> Path | None:
    """`path` resolved, if it is ROOT or below it; else None."""
    base = (root or ROOT).resolve()
    try:
        p = Path(str(path or "")).resolve()
    except (OSError, ValueError):
        return None
    return p if p == base or base in p.parents else None


def safe_unzip(zpath: Path, dest: Path) -> dict:
    """Unpack a zip under `dest`, refusing anything that would land outside it."""
    dest.mkdir(parents=True, exist_ok=True)
    base = dest.resolve()
    out, refused, total = [], [], 0
    try:
        zf = zipfile.ZipFile(zpath)
    except (zipfile.BadZipFile, OSError) as e:
        return {"ok": False, "error": f"not a zip file: {e}"[:200], "files": [], "refused": []}
    with zf:
        members = [m for m in zf.infolist() if not m.is_dir()]
        for m in members[:ZIP_MAX_FILES]:
            name = m.filename.replace("\\", "/")
            parts = [p for p in name.split("/") if p not in ("", ".")]
            # Unix mode bits of a symlink (0o120000) ride in the top of external_attr.
            is_link = (m.external_attr >> 16) & 0o170000 == 0o120000
            if (not parts or name.startswith("/") or ".." in parts or re.match(r"^[A-Za-z]:", name)
                    or is_link or "__MACOSX" in parts):
                refused.append(name[:200])
                continue
            target = (base.joinpath(*[safe_part(p, "file") for p in parts])).resolve()
            if base not in target.parents:
                refused.append(name[:200])
                continue
            total += m.file_size
            if total > ZIP_MAX_BYTES:
                refused.append(name[:200] + " (zip over 200 MB)")
                break
            target.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(m) as src, open(target, "wb") as dst:
                shutil.copyfileobj(src, dst, 1 << 20)
            out.append(str(target.relative_to(base)))
        if len(members) > ZIP_MAX_FILES:
            refused.append(f"{len(members) - ZIP_MAX_FILES} more files (over {ZIP_MAX_FILES})")
    return {"ok": True, "files": out, "refused": refused}


def _has_own_work(dest: Path) -> bool:
    """Any file of hers at the top of the folder, or in a subfolder of her own."""
    if not dest.exists():
        return False
    for p in dest.iterdir():
        if p.name in OURS or p.name in SKIP_DIRS:
            continue
        return True
    return False


def write_workspace(dest: Path, brief_md: str, claude_md: str, files: list[dict]) -> dict:
    """Write the folder. files: [{name, path}] already downloaded to staging.
    Returns what landed where."""
    if not inside_root(dest):
        return {"ok": False, "error": "that folder is outside Documents\\StudyOS"}
    first = not _has_own_work(dest)
    d2l_dir = dest / "from-d2l"
    d2l_dir.mkdir(parents=True, exist_ok=True)
    landed, starters, refused = [], [], []
    for f in files or []:
        src = Path(f["path"])
        name = safe_part(f.get("name") or src.name, "file")
        target = d2l_dir / name
        try:
            shutil.copyfile(src, target)
        except OSError as e:
            refused.append(f"{name}: {e}"[:200])
            continue
        landed.append(name)
        ext = target.suffix.lower()
        if ext == ".zip":
            z = safe_unzip(target, d2l_dir / safe_part(target.stem, "zip"))
            refused += z.get("refused") or []
            if first and z.get("ok"):
                for rel in z["files"]:
                    s = d2l_dir / safe_part(target.stem, "zip") / rel
                    t = dest / rel
                    if not t.exists():
                        t.parent.mkdir(parents=True, exist_ok=True)
                        shutil.copyfile(s, t)
                        starters.append(rel)
        elif first and ext in STARTER_EXT and not (dest / name).exists():
            shutil.copyfile(target, dest / name)
            starters.append(name)
    (dest / "BRIEF.md").write_text(brief_md or "", encoding="utf-8")
    (dest / "CLAUDE.md").write_text(claude_md or "", encoding="utf-8")
    return {"ok": True, "path": str(dest), "files": landed, "starters": starters, "refused": refused[:20], "first": first}


def _docx_text(path: Path) -> str:
    """The words of a Word file (paragraphs on their own lines), no Office needed."""
    try:
        with zipfile.ZipFile(path) as z:
            xml = z.read("word/document.xml").decode("utf-8", "replace")
    except (KeyError, zipfile.BadZipFile, OSError):
        return ""
    xml = re.sub(r"</w:p>", "\n", xml)
    xml = re.sub(r"<w:tab/>", "\t", xml)
    text = re.sub(r"<[^>]+>", "", xml)
    import html as _h
    return re.sub(r"\n{3,}", "\n\n", _h.unescape(text)).strip()


def draft_files(dest: Path) -> dict:
    """Her work in the folder, as text, for Check my draft: source and text
    files and Word documents, skipping StudyOS's own files, the instructor's
    from-d2l\\ and build output. Capped."""
    if not inside_root(dest) or not dest.is_dir():
        return {"ok": False, "error": "no such folder in Documents\\StudyOS"}
    out, skipped, total = [], [], 0
    for root, dirs, names in os.walk(dest):
        dirs[:] = sorted(d for d in dirs if d not in SKIP_DIRS and not d.startswith("."))
        for n in sorted(names):
            p = Path(root) / n
            rel = str(p.relative_to(dest)).replace("\\", "/")
            if rel in OURS:
                continue
            ext = p.suffix.lower()
            if ext not in DRAFT_EXT:
                skipped.append(rel)
                continue
            if len(out) >= DRAFT_MAX_FILES or total >= DRAFT_MAX_TOTAL:
                skipped.append(rel + " (over the limit)")
                continue
            try:
                text = _docx_text(p) if ext == ".docx" else p.read_text(encoding="utf-8", errors="replace")
            except OSError:
                skipped.append(rel)
                continue
            text = text[:min(DRAFT_MAX_FILE, DRAFT_MAX_TOTAL - total)]
            if not text.strip():
                continue
            total += len(text)
            out.append({"name": rel, "text": text})
    return {"ok": True, "files": out, "skipped": skipped[:40], "chars": total}


def _vscode() -> str:
    for c in (shutil.which("code"), os.path.join(os.environ.get("LOCALAPPDATA", ""), "Programs", "Microsoft VS Code", "Code.exe"),
              os.path.join(os.environ.get("ProgramFiles", ""), "Microsoft VS Code", "Code.exe")):
        if c and os.path.exists(c):
            return c
    return ""


def open_folder(dest: Path, app: str = "code") -> dict:
    """Open the folder in VS Code (coding) or File Explorer."""
    if not inside_root(dest) or not dest.is_dir():
        return {"ok": False, "error": "no such folder in Documents\\StudyOS"}
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    code = _vscode() if app == "code" else ""
    try:
        if code:
            # code.cmd is a batch file: run it through cmd only as the CLI shim needs.
            args = ["cmd", "/c", code, str(dest)] if code.lower().endswith(".cmd") else [code, str(dest)]
            subprocess.Popen(args, creationflags=flags, close_fds=True)
            return {"ok": True, "opened": "vscode"}
        subprocess.Popen(["explorer", str(dest)], close_fds=True)
        return {"ok": True, "opened": "explorer"}
    except OSError as e:
        return {"ok": False, "error": str(e)[:200]}


def read_state(dest: Path) -> dict:
    """What a refresh needs to skip unchanged downloads: from-d2l\\.studyos.json."""
    try:
        return json.loads((dest / "from-d2l" / ".studyos.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def write_state(dest: Path, state: dict) -> None:
    try:
        (dest / "from-d2l").mkdir(parents=True, exist_ok=True)
        (dest / "from-d2l" / ".studyos.json").write_text(json.dumps(state), encoding="utf-8")
    except OSError:
        pass
