"""Tests for clip_images.py and its route. Writes only to a temp folder.

Run:  python test_clip_images.py
"""

import base64
import http.client
import json
import os
import shutil
import tempfile
import threading
import time
from http.server import ThreadingHTTPServer
from pathlib import Path

import clip_images
import server

passed = failed = 0


def t(name, cond, detail=""):
    global passed, failed
    if cond:
        passed += 1
        print("  ok  ", name)
    else:
        failed += 1
        print("  FAIL", name, detail)


tmp = Path(tempfile.mkdtemp(prefix="clip-images-"))
server.JOBS_FILE = tmp / "jobs.json"            # never the real journal
clip_images.ROOT = tmp / "copied-images"


def url(data, mime="image/png"):
    return f"data:{mime};base64," + base64.b64encode(data).decode()


PNG = b"\x89PNG\r\n\x1a\n" + b"one"
JPG = b"\xff\xd8\xff" + b"two"

r = clip_images.save([url(PNG), url(JPG, "image/jpeg"), url(PNG)])
t("each image gets a path, in order", r["ok"] and [Path(p).suffix for p in r["paths"]] == [".png", ".jpg", ".png"], r)
t("the files hold the images", Path(r["paths"][0]).read_bytes() == PNG and Path(r["paths"][1]).read_bytes() == JPG)
t("the same image is one file", r["paths"][0] == r["paths"][2] and len(list(clip_images.ROOT.iterdir())) == 2)
t("forward slashes only", "\\" not in "".join(r["paths"]))
t("copying again writes nothing new", clip_images.save([url(PNG)])["paths"] == r["paths"][:1]
  and len(list(clip_images.ROOT.iterdir())) == 2)

r = clip_images.save([url(b"MZ not an image"), url(PNG), url(b"<svg/>", "image/svg+xml"), "https://x.example/a.png", 5,
                      "data:image/png;base64,!!!"])
t("anything but a real image is refused, the rest is kept", [bool(p) for p in r["paths"]] == [False, True, False, False, False, False], r)
big, clip_images.MAX_BYTES = clip_images.MAX_BYTES, 8
t("an image over the size cap is refused", clip_images.save([url(PNG)])["paths"] == [None])
clip_images.MAX_BYTES = big
t("too many images are refused", not clip_images.save([url(PNG)] * (clip_images.MAX_IMAGES + 1))["ok"])
t("no images is an error", not clip_images.save([])["ok"] and not clip_images.save(None)["ok"])

old = time.time() - (clip_images.KEEP_DAYS + 1) * 86400
ours, hers = clip_images.ROOT / ("a" * 20 + ".png"), clip_images.ROOT / "my photo.png"
for f in (ours, hers):
    f.write_bytes(PNG)
    os.utime(f, (old, old))
clip_images.save([url(PNG)])
t("an old copied image is removed", not ours.exists())
t("a file it did not make stays", hers.exists())

srv = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
threading.Thread(target=srv.serve_forever, daemon=True).start()


def post(origin, body, length=None):
    c = http.client.HTTPConnection("127.0.0.1", srv.server_address[1], timeout=5)
    c.putrequest("POST", "/api/clip-images")
    if origin:
        c.putheader("Origin", origin)
    c.putheader("Content-Length", str(len(body) if length is None else length))
    c.endheaders()
    if length is None:
        c.send(body)
    res = c.getresponse()
    out = res.status, json.loads(res.read())
    c.close()
    return out


good = json.dumps({"images": [url(PNG)]}).encode()
for o in ("https://anthonyn99.github.io", "https://tradeboard.vedapatel05.workers.dev"):
    st, j = post(o, good)
    t(f"{o} may save", st == 200 and j["ok"] and Path(j["paths"][0]).is_file(), j)
t("another site is refused", post("https://evil.example", good)[0] == 403)
t("no Origin is refused", post(None, good)[0] == 403)
t("a file page is refused", post("null", good)[0] == 403)
t("a huge request is refused before it is read",
  post("https://anthonyn99.github.io", b"", clip_images.MAX_BODY + 1)[0] == 413)

srv.shutdown()
shutil.rmtree(tmp, ignore_errors=True)
print(f"\n{passed} passed, {failed} failed")
raise SystemExit(1 if failed else 0)
