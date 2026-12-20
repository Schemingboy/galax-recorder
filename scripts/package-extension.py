"""Run python scripts/package-extension.py at the repo root to package the committed extension.
Use Git objects so ignored recordings and local changes never enter the ZIP.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import zipfile


def git(*args):
    return subprocess.check_output(["git", "-c", "core.autocrlf=false", *args])


def package():
    commit = git("rev-parse", "HEAD").decode().strip()
    version = json.loads(git("show", f"{commit}:extension/manifest.json"))["version"]
    if not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise SystemExit("Expected a numeric X.Y.Z manifest version")
    lock = json.loads(git("show", f"{commit}:package-lock.json"))
    if {lock["version"], lock["packages"][""]["version"],
            json.loads(git("show", f"{commit}:package.json"))["version"]} != {version}:
        raise SystemExit("Manifest, package and lockfile versions differ")
    ref = os.getenv("GITHUB_REF", "")
    if ref.startswith("refs/tags/") and ref != f"refs/tags/v{version}":
        raise SystemExit(f"Tag {ref} does not match v{version}")

    # Only explicit file exceptions in the repository's delivery allowlist are safe to ship.
    rules = git("show", f"{commit}:.gitignore").decode().splitlines()
    names = sorted(line[2:] for line in rules if line.startswith("!/") and not line.endswith("/")
                   and (line.startswith(("!/extension/", "!/docs/"))
                        or line[2:] in {"README.md", "LICENSE", "CHANGELOG.md"}))
    paths = ["extension", "docs", "README.md", "LICENSE", "CHANGELOG.md"]
    tracked = git("ls-tree", "-r", "--name-only", commit, "--", *paths).decode().splitlines()
    if sorted(tracked) != names:
        raise SystemExit(f"Review delivery allowlist: {sorted(set(tracked) ^ set(names))}")

    output = Path("dist") / commit[:12] / f"shiyin-v{version}.zip"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_bytes(git("archive", "--format=zip", commit, "--", *paths))
    with zipfile.ZipFile(output) as archive:
        if sorted(f.filename for f in archive.infolist() if not f.is_dir()) != names:
            raise SystemExit("ZIP contents differ from delivery allowlist")
        for name in names:
            if archive.read(name) != git("show", f"{commit}:{name}"):
                raise SystemExit(f"Content mismatch: {name}")

    digest = hashlib.sha256(output.read_bytes()).hexdigest()
    print(f"{output} | {len(names)} verified files | SHA-256 {digest}")
    if os.getenv("GITHUB_ACTIONS") == "true":
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as outputs:
            print(f"zip={output.as_posix()}", file=outputs)
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
            print(f"### {output.name}\n\n已核对 {len(names)} 个文件 · {commit}\n\nSHA-256 {digest}", file=summary)


if __name__ == "__main__":
    package()
