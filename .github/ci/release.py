"""Shared entry points for release planning, ZIP inspection and draft-only uploads."""
from pathlib import Path, PurePosixPath
import hashlib
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import zipfile

PROJECT = json.loads(Path(__file__).with_name("project.json").read_text(encoding="utf-8"))
VERSION = re.compile(r"(?:0|[1-9][0-9]{0,3})(?:\.(?:0|[1-9][0-9]{0,3})){2}")


def numbers(version):
    if not VERSION.fullmatch(version):
        raise ValueError("Expected a version such as 0.1.0, without a v prefix")
    return tuple(map(int, version.split(".")))


def require(condition, reason):
    if not condition:
        raise RuntimeError(reason)


def plan(event, ref, requested, mode, current):
    if event == "push" and ref.startswith("refs/tags/"):
        require(ref.startswith("refs/tags/v"), "Expected a vX.Y.Z tag")
        version, action = ref[len("refs/tags/v"):], "publish"
    elif event == "workflow_dispatch":
        if mode not in ("verify", "rehearse", "publish"):
            raise ValueError("Unknown mode")
        if mode != "verify" and (ref != "refs/heads/main" or not requested):
            raise ValueError("Use main and an explicit version for publishing or rehearsing")
        version, action = requested or current, mode
    else:
        version, action = current, "verify"
    numbers(version)
    if action == "publish" and numbers(version) < numbers(current):
        raise ValueError("Cannot release an older version")
    return version, action


def select(env):
    tags = subprocess.check_output(["git", "tag", "--merged", "HEAD", "-l", "v*"], text=True)
    versions = [tag[1:] for tag in tags.splitlines() if VERSION.fullmatch(tag[1:])]
    current = max([PROJECT["baseline"], *versions], key=numbers)
    version, action = plan(env["GITHUB_EVENT_NAME"], env["GITHUB_REF"],
                           env.get("INPUT_VERSION", ""), env.get("MODE", "verify"), current)
    print(f"Version {version}, mode={action}")
    with open(env["GITHUB_OUTPUT"], "a", encoding="utf-8") as out:
        print(f"version={version}", f"action={action}", sep="\n", file=out)


def digest(path):
    with path.open("rb") as src:
        return hashlib.file_digest(src, "sha256").hexdigest()


def filenames(version):
    numbers(version)
    return [name.format(version=version) for name in PROJECT["files"]]


def check_zip(path):
    with zipfile.ZipFile(path) as archive:
        seen = set()
        require(any(not e.is_dir() and e.file_size > 0 for e in archive.infolist()), "Empty package")
        for e in archive.infolist():
            name = e.filename
            parts = PurePosixPath(name).parts
            require(name.casefold() not in seen and not name.startswith("/") and
                    "\\" not in name and ":" not in name and ".." not in parts and
                    not stat.S_ISLNK(e.external_attr >> 16), f"Invalid ZIP path: {name}")
            require(not {".git", ".env", "__pycache__", "node_modules", ".venv"} & set(parts)
                    and not name.endswith((".pem", ".key", ".pfx", ".log", ".sqlite", ".sqlite3")),
                    f"Unexpected private or generated file: {name}")
            seen.add(name.casefold())
        require(archive.testzip() is None, "ZIP integrity check failed")


def collect(version, sha):
    names = filenames(version)
    packages = [p for p in Path("incoming").rglob("*") if not p.is_dir()]
    require(sorted(p.name for p in packages) == sorted(names), "Unexpected, duplicate or missing packages")
    folder = Path("out")
    folder.mkdir()
    for path in packages:
        require(path.is_file() and not path.is_symlink(), "Invalid artifact")
        check_zip(path)
        shutil.copyfile(path, folder / path.name)
    sums = "".join(f"{digest(folder / name)}  {name}\n" for name in names)
    base = "https://github.com/" + os.environ["GITHUB_REPOSITORY"]
    lines = [f"## {PROJECT['title']} {version}", ""]
    changelog = Path(".github/notes") / f"{version}.md"
    if changelog.is_file():
        require(not changelog.is_symlink(), "Unexpected symlink")
        lines.extend([changelog.read_text(encoding="utf-8").strip(), ""])
    for name, description in zip(names, PROJECT["files"].values()):
        lines.append(f"- [{name}]({base}/releases/download/v{version}/{name}) · {description}")
    lines += ["", PROJECT["help"], "", f"[构建提交 `{sha[:7]}`]({base}/commit/{sha}) · "
              f"[使用说明]({base}/blob/{sha}/README.md)", "", "## SHA-256", "", "```text", sums + "```", ""]
    (folder / "notes.md").write_text("\n".join(lines), encoding="utf-8")
    (folder / "SHA256SUMS.txt").write_text(sums, encoding="ascii")
    print(sums)


class GitHub:
    def __init__(self, repo):
        self.repo = repo

    def api(self, path, method="GET", data=None, pages=False):
        args = ["gh", "api", f"repos/{self.repo}/{path}", "--method", method]
        if pages:
            args += ["--paginate", "--slurp"]
        payload = None
        if data is not None:
            args += ["--input", "-"]
            payload = json.dumps(data)
        raw = subprocess.check_output(args, input=payload, text=True, timeout=90)
        return json.loads(raw) if raw.strip() else None

    def releases(self):
        return [r for page in self.api("releases?per_page=100", pages=True) for r in page]

    def tag_commit(self, tag):
        refs = self.api("git/matching-refs/tags/" + tag)
        for ref in refs:
            if ref["ref"] == "refs/tags/" + tag:
                obj = ref["object"]
                while obj["type"] == "tag":
                    obj = self.api("git/tags/" + obj["sha"])["object"]
                return obj["sha"]
        return None

    def upload(self, tag, path):
        # Never use --clobber. A retry can fill missing assets in our own draft.
        subprocess.run(["gh", "release", "upload", tag, "--repo", self.repo, str(path)],
                       check=True, timeout=480)


def check_assets(release, expected, *, partial=False):
    assets = release["assets"]
    found = {a["name"] for a in assets}
    require(len(assets) == len(found) and found <= expected.keys(), "Unexpected draft contents")
    for asset in assets:
        size, digest = expected[asset["name"]]
        require(asset["state"] == "uploaded" and asset["size"] == size
                and asset.get("digest") == digest, f"Asset mismatch: {asset['name']}")
    if not partial:
        require(found == expected.keys(), "Missing assets, refusing to publish")
    return found


def deploy(client, folder, version, sha, run, rehearsal, tag_push):
    numbers(version)
    tag = f"ci-rehearsal-{run}" if rehearsal else f"v{version}"
    files = [folder / name for name in filenames(version)]
    sums = "".join(f"{digest(p)}  {p.name}\n" for p in files)
    require((folder / "SHA256SUMS.txt").read_bytes() == sums.encode(), "Checksum manifest changed")
    files.append(folder / "SHA256SUMS.txt")
    expected = {p.name: (p.stat().st_size, "sha256:" + digest(p))
                for p in files}
    marker = f"<!-- release-actions {sha} {run} -->"
    body = (folder / "notes.md").read_text(encoding="utf-8").strip() + "\n\n" + marker
    title = f"{PROJECT['title']} {version}"
    if rehearsal:
        title = "仅供发布演练 · " + title

    def guard():
        require(client.api("commits/main")["sha"] == sha, "Only the current main commit can ship")
        target = client.tag_commit(tag)
        require(target == sha if tag_push else target is None, "Unexpected or moved tag")
        if not rehearsal:
            for prior in client.releases():
                name = prior["tag_name"]
                if not prior["draft"] and name.startswith("v") and VERSION.fullmatch(name[1:]):
                    require(numbers(version) > numbers(name[1:]), f"Version must be newer than {name}")

    def ours(release):
        require(release["draft"] and release["tag_name"] == tag
                and release["target_commitish"] == sha and release["name"] == title
                and release["body"].replace("\r\n", "\n").strip() == body,
                "Existing or edited release, refusing to overwrite")

    guard()
    matches = [r for r in client.releases() if r["tag_name"] == tag]
    require(len(matches) <= 1, "Ambiguous draft")
    release = matches[0] if matches else client.api("releases", "POST", {
        "tag_name": tag, "target_commitish": sha, "name": title, "body": body, "draft": True})
    ours(release)
    endpoint = f"releases/{release['id']}"
    found = check_assets(release, expected, partial=True)
    for path in files:
        if path.name not in found:
            client.upload(tag, path)
    draft = client.api(endpoint)
    ours(draft)
    check_assets(draft, expected)
    print(f"Server verified all {len(files)} assets for {tag}", flush=True)
    if rehearsal:
        # A rehearsal never creates a git tag. Delete only this run's intact private draft.
        client.api(endpoint, "DELETE")
        require(client.tag_commit(tag) is None, "Unexpected rehearsal tag")
        print("Rehearsal passed, temporary draft removed")
        return
    guard()
    published = client.api(endpoint, "PATCH", {"draft": False, "make_latest": "true"})
    require(not published["draft"] and client.tag_commit(tag) == sha,
            "Check the published tag before retrying")
    check_assets(published, expected)
    require(client.api("releases/latest")["id"] == release["id"], "Unexpected Latest release")
    print(published["html_url"])


if __name__ == "__main__":
    env = os.environ
    if sys.argv[1] == "plan":
        select(env)
        sys.exit()
    if sys.argv[1] == "collect":
        collect(sys.argv[2], env["GITHUB_SHA"])
        sys.exit()
    version, mode = sys.argv[1:]
    ref = env["GITHUB_REF"]
    pushed = env["GITHUB_EVENT_NAME"] == "push"
    if pushed:
        require(ref == "refs/tags/v" + version and mode == "publish", "Expected a version tag")
    else:
        require(env["GITHUB_EVENT_NAME"] == "workflow_dispatch" and ref == "refs/heads/main"
                and mode in ("publish", "rehearse"), "Expected manual release on main")
    deploy(GitHub(env["GITHUB_REPOSITORY"]), Path("out"), version, env["GITHUB_SHA"],
           env["GITHUB_RUN_ID"], mode == "rehearse", pushed)
