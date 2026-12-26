"""Offline release contracts. No tokens, network calls or writes outside temporary folders."""
import hashlib
import io
from pathlib import Path
import zipfile
from contextlib import redirect_stdout
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import release as publish
import release as version


ORIGINAL_NAMES = list(publish.PROJECT["files"])
SHA, OTHER = "a" * 40, "b" * 40
MAIN = "refs/heads/main"
VER = "1.10.0"
TAG = "v" + VER


class MemoryGitHub:
    def __init__(self):
        self.head, self.tag = SHA, None
        self.latest = {"id": 7, "tag_name": "v1.9.0"}
        self.release = None
        self.writes = []
        self.after_upload = lambda: None

    def releases(self):
        return ([dict(self.latest, draft=False)] if self.latest else []) + ([self.release] if self.release else [])

    def tag_commit(self, tag):
        return self.tag

    def api(self, path, method="GET", data=None):
        if method != "GET":
            self.writes.append(method)
        if (method, path) == ("GET", "commits/main"):
            return {"sha": self.head}
        if (method, path) == ("GET", "releases/latest"):
            return self.latest
        if (method, path) == ("POST", "releases") and not self.release and data["draft"]:
            self.release = dict(data, id=8, assets=[], html_url="https://example.invalid/release")
        elif path == "releases/8" and self.release:
            if method == "GET":
                self.after_upload()
            elif method == "DELETE" and self.release["draft"]:
                self.release = None
            elif method == "PATCH" and data == {"draft": False, "make_latest": "true"}:
                self.release["draft"] = False
                self.latest = self.release
                self.tag = self.release["target_commitish"]
            else:
                raise AssertionError(method)
        else:
            raise AssertionError((method, path))
        return self.release

    def upload(self, tag, path):
        assert self.release["draft"] and self.release["tag_name"] == tag
        self.writes.append(path.name)
        content = path.read_bytes()
        self.release["assets"].append(dict(name=path.name, state="uploaded", size=len(content),
            digest="sha256:" + hashlib.sha256(content).hexdigest()))


class ReleaseTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.api = MemoryGitHub()
        config = patch.dict(publish.PROJECT, files={"example-{version}.zip": "", "sample-{version}.zip": ""})
        config.start()
        self.addCleanup(config.stop)
        self.names = publish.filenames(VER)
        sums = []
        for name in self.names:
            content = name.encode()
            (self.root / name).write_bytes(content)
            sums.append(f"{hashlib.sha256(content).hexdigest()}  {name}\n")
        (self.root / "SHA256SUMS.txt").write_bytes("".join(sums).encode())
        (self.root / "notes.md").write_text("听字更新", encoding="utf8")

    def deploy(self, mode="publish", pushed=False, run="9"):
        with redirect_stdout(io.StringIO()):
            publish.deploy(self.api, self.root, VER, SHA, run, mode == "rehearse", pushed)

    def test_publish_and_rehearse(self):
        for mode, final in [("publish", "PATCH"), ("rehearse", "DELETE")]:
            with self.subTest(mode=mode):
                self.api = MemoryGitHub()
                self.deploy(mode)
                self.assertEqual(self.api.writes, ["POST", *self.names, "SHA256SUMS.txt", final])
                if mode == "publish":
                    self.assertEqual((self.api.tag, self.api.latest["tag_name"]), (SHA, TAG))
                else:
                    self.assertIsNone(self.api.tag)
                    self.assertIsNone(self.api.release)
                    self.assertEqual(self.api.latest["id"], 7)

    def test_old_version_wrong_commit_or_bad_local_assets_never_write(self):
        for latest, head in [("v1.11.0", SHA), (TAG, SHA), ("v1.9.0", OTHER)]:
            self.api.head, self.api.latest["tag_name"] = head, latest
            with self.assertRaises(RuntimeError):
                self.deploy()
        self.api.head = SHA
        file = self.root / self.names[0]
        file.write_bytes(b"changed")
        with self.assertRaises(RuntimeError):
            self.deploy()
        file.unlink()
        with self.assertRaises(FileNotFoundError):
            self.deploy()
        self.assertEqual(self.api.writes, [])

    def test_bad_remote_assets_block_publication(self):
        for damage in ("missing", "digest", "size", "state", "duplicate", "extra"):
            self.api = MemoryGitHub()
            def corrupt():
                assets = self.api.release["assets"]
                if damage == "missing": assets.pop()
                elif damage == "extra": assets.append({"name": "unknown.zip"})
                elif damage == "duplicate": assets.append(assets[0])
                else: assets[0][damage] = "wrong"
            self.api.after_upload = corrupt
            with self.subTest(damage=damage), self.assertRaises(RuntimeError):
                self.deploy()
            self.assertTrue(self.api.release["draft"])
            self.assertNotIn("PATCH", self.api.writes)

    def interrupt(self):
        def upload(tag, path):
            if path.name == self.names[1]:
                raise TimeoutError("upload interrupted")
            MemoryGitHub.upload(self.api, tag, path)
        with patch.object(self.api, "upload", upload), self.assertRaises(TimeoutError):
            self.deploy()
        self.assertEqual(self.api.writes, ["POST", self.names[0]])
        self.api.writes.clear()

    def test_resume_only_own_intact_draft(self):
        self.interrupt()
        with self.assertRaises(RuntimeError):
            self.deploy(run="another-run")
        self.api.release["draft"] = False
        with self.assertRaises(RuntimeError):
            self.deploy()
        self.api.release["draft"] = True
        self.assertEqual(self.api.writes, [])
        self.deploy()
        self.assertEqual(self.api.writes, [self.names[1], "SHA256SUMS.txt", "PATCH"])

    def test_tag_checked_before_and_after_upload(self):
        self.api.tag = OTHER
        with self.assertRaises(RuntimeError):
            self.deploy(pushed=True)
        self.assertFalse(self.api.writes)
        self.api.tag = SHA
        self.api.after_upload = lambda: setattr(self.api, "tag", OTHER)
        with self.assertRaises(RuntimeError):
            self.deploy(pushed=True)
        self.assertNotIn("PATCH", self.api.writes)

    def test_dispatch_and_tag_selection(self):
        for mode in ("verify", "rehearse", "publish"):
            self.assertEqual(version.plan("workflow_dispatch", MAIN, VER, mode, "1.3.0"), (VER, mode))
        self.assertEqual(version.plan("push", "refs/tags/" + TAG, "", "verify", VER), (VER, "publish"))
        self.assertEqual(version.plan("pull_request", MAIN, VER, "publish", "1.3.0"), ("1.3.0", "verify"))
        for ref, requested in [("refs/heads/topic", VER), (MAIN, ""), (MAIN, "1.2.3\naction=publish")]:
            with self.assertRaises(ValueError):
                version.plan("workflow_dispatch", ref, requested, "publish", VER)

    def test_first_release_and_matching_pushed_tag(self):
        self.api.latest = None
        self.api.tag = SHA
        self.deploy(pushed=True)
        self.assertFalse(self.api.release["draft"])

    def test_rejects_private_files_and_invalid_members(self):
        file = self.root / "bad.zip"
        for name in ("a/.env", "output/keys.pem", "../other", "tree/.git/HEAD", "db.sqlite"):
            with zipfile.ZipFile(file, "w") as z:
                z.writestr(name, b"sample")
            with self.subTest(name=name), self.assertRaises(RuntimeError):
                publish.check_zip(file)

    def test_project_asset_names(self):
        names = [name.format(version=VER) for name in ORIGINAL_NAMES]
        self.assertTrue(names)
        for name in names:
            self.assertRegex(name, r"^[A-Za-z0-9._-]+[.]zip$")
            self.assertIn(VER, name)
