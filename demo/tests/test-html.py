"""Parses the real index.html: tag balance + upload control attributes."""
import sys
from html.parser import HTMLParser
from pathlib import Path

VOID = {"input", "br", "meta", "link", "img", "hr", "source", "track", "wbr",
        "area", "base", "col", "embed", "param"}

class P(HTMLParser):
    def __init__(self):
        super().__init__()
        self.stack, self.errors = [], []
        self.uploads, self.btns = [], []
    def handle_starttag(self, tag, attrs):
        d = dict(attrs)
        if tag == "input" and d.get("id") == "upload-input":
            self.uploads.append(d)
        if tag == "button" and d.get("id") == "attach-btn":
            self.btns.append(d)
        if tag not in VOID:
            self.stack.append(tag)
    def handle_endtag(self, tag):
        if tag in VOID:
            return
        if not self.stack or self.stack[-1] != tag:
            self.errors.append(f"mismatch </{tag}> (stack tail {self.stack[-3:]})")
        else:
            self.stack.pop()

ROOT = Path(__file__).resolve().parents[2]
html = (ROOT / "index.html").read_text(encoding="utf-8")
p = P()
p.feed(html)
p.close()

n_ok = n_fail = 0
def check(name, cond, detail=""):
    global n_ok, n_fail
    if cond:
        n_ok += 1
        print(f"  ok  {name}")
    else:
        n_fail += 1
        print(f"FAIL  {name}  {detail}")

check("HTML tags balanced", not p.errors and not p.stack, f"errors={p.errors} unclosed={p.stack}")
check("exactly one #upload-input", len(p.uploads) == 1, str(p.uploads))
u = p.uploads[0] if p.uploads else {}
acc = u.get("accept", "")
check("accept keeps image/* and video/* (regression)", "image/*" in acc and "video/*" in acc, acc)
check("accept adds text/*", "text/*" in acc, acc)
for ext in (".txt", ".md", ".py", ".js", ".json", ".csv", ".sh", ".yaml", ".html", ".css"):
    check(f"accept lists {ext}", ext in acc, acc)
check("input still hidden", "hidden" in u, str(u))
check("input still type=file", u.get("type") == "file", str(u))
check("exactly one #attach-btn", len(p.btns) == 1)
b = p.btns[0] if p.btns else {}
check("button label mentions text", b.get("aria-label") == "Attach image, video, or text file", str(b))
check("button title matches label", b.get("title") == b.get("aria-label"), str(b))
check("app.js still the entry script", 'src="./src/app.js"' in html)

print(f"\nHTML tests: {n_ok} passed, {n_fail} failed")
sys.exit(1 if n_fail else 0)
