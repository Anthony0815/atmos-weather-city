from pathlib import Path
import hashlib
root = Path(__file__).resolve().parent
src = (root / "weather-3d-city-src.html").read_text(encoding="utf-8")
out = src
for name in ("weather-scene-city.js", "weather-gl-city.js", "weather-app.js"):
    code = (root / name).read_text(encoding="utf-8")
    tag = f'<script src="{name}"></script>'
    if tag not in out:
        raise RuntimeError(f"missing script tag: {name}")
    out = out.replace(tag, f"<!-- {name} -->\n<script>\n{code.strip()}\n</script>", 1)
if "<script src=" in out:
    raise RuntimeError("external script tag still present")
path = root / "weather-3d-city.html"
path.write_text(out, encoding="utf-8", newline="\n")
print(f"built {path.name}: {path.stat().st_size:,} bytes")
print("sha256", hashlib.sha256(path.read_bytes()).hexdigest())
