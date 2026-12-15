# Builds site/scoutahead-extension.zip (top folder scoutahead-extension/) from extension/.
import os, zipfile
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
src, out = os.path.join(root, "extension"), os.path.join(root, "site", "scoutahead-extension.zip")
files = sorted(os.path.join(d, f) for d, _, fs in os.walk(src) for f in fs)
with zipfile.ZipFile(out + ".tmp", "w", zipfile.ZIP_DEFLATED) as z:
    for p in files:
        info = zipfile.ZipInfo("scoutahead-extension/" + os.path.relpath(p, src).replace(os.sep, "/"), date_time=(2026, 12, 15, 0, 0, 0))
        info.compress_type = zipfile.ZIP_DEFLATED
        info.external_attr = 0o644 << 16
        z.writestr(info, open(p, "rb").read())
os.replace(out + ".tmp", out)
print("built", out, len(files), "files")
