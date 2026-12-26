"""Build the Windows download from a clean checkout and an exported Next.js site."""
import json
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DIST = ROOT / "dist"
PUBLIC = {
    "启动网站.bat", "配置 AI.bat", "准备完整本地转写环境.bat",
    "LICENSE", "CREDITS.md", "SECURITY.md", "docs/asr-glossary.md",
    "backend/.env.example", "backend/data/demo_seed.json",
    "backend/requirements.txt", "backend/requirements-sensevoice-windows.txt",
    "frontend/package.json", "frontend/package-lock.json",
    "scripts/configure-ai.ps1", "scripts/configure-ai.zh-CN.json", "scripts/launch-site.ps1",
    "scripts/prepare-local-asr.ps1", "scripts/install-sensevoice-cuda.ps1",
    "scripts/prefetch-asr-models.py", "scripts/extract-douyin-media.mjs",
}
GUIDE = """知录 {version} · Windows 10 / 11
1. 安装 64 位 Python 3.11 或更高版本（推荐 3.13），确保能在终端运行 python。
2. 完整解压到可写目录，双击「启动网站.bat」。首次启动需联网安装依赖。
3. 可跳过 AI 配置。之后双击「配置 AI.bat」可修改。启用 AI 后相关文本会发给所选服务商。
4. 浏览器打开 http://127.0.0.1:3000 后可先试用内置示例。关闭前后端命令窗口可停止服务。
5. 完整转写另需 FFmpeg，双击「准备完整本地转写环境.bat」可查看并确认模型下载计划。
6. 抖音实验功能另需 Node.js 22 和 Edge 或 Chrome。在 frontend 目录运行 npm ci --omit=dev。
请仅处理获授权的公开内容。升级前请备份 backend/data 及 backend/.env，切勿公开上传。
使用指南 https://github.com/Enzo19150326743/zhilu/blob/main/docs/installation.md
"""
# Import the extracted package in a fresh interpreter, without the source tree on sys.path.
SMOKE = """
import sys
from fastapi.testclient import TestClient
from app.main import app
from app.paths import BACKEND_DIR
from pathlib import Path
assert BACKEND_DIR == Path.cwd()
with TestClient(app) as client:
    health = client.get('/api/health').raise_for_status().json()
    assert health['status'] == 'ok' and health['version'] == sys.argv[1], health
    demos = client.get('/api/demo').raise_for_status().json()['demos']
    assert demos
    for demo in demos:
        client.get('/api/demo/' + demo['demo_id']).raise_for_status()
"""


def read(path):
    if path.resolve() != path or not path.is_file():
        raise ValueError(f"Missing or linked file: {path}")
    data = path.read_bytes()
    if path.suffix in (".bat", ".ps1"):
        data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
    return data


def contents(version):
    tracked = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode().split("\0")
    if PUBLIC.difference(tracked):
        raise ValueError(f"Missing public files: {PUBLIC.difference(tracked)}")
    code = {name for name in tracked if re.fullmatch(r"backend/app/(?:\w+/)*\w+\.py", name)}
    files = {name: read(ROOT / name) for name in PUBLIC | code}
    config = "backend/app/config.py"
    files[config], count = re.subn(rb'(?m)^APP_VERSION = "[0-9.]+"(?=\r?$)',
                                  f'APP_VERSION = "{version}"'.encode(), files[config])
    if count != 1:
        raise ValueError("Cannot set application version")
    for name in ("frontend/package.json", "frontend/package-lock.json"):
        manifest = json.loads(files[name])
        manifest["version"] = version
        if "packages" in manifest:
            manifest["packages"][""]["version"] = version
        files[name] = json.dumps(manifest, indent=2).encode()
    files["使用说明.txt"] = GUIDE.format(version=version).replace("\n", "\r\n").encode("utf-8-sig")

    site = ROOT / "frontend/out"
    for path in site.rglob("*"):
        if path.is_dir() and not path.is_symlink():
            continue
        name = path.relative_to(site).as_posix()
        if name not in {"index.html", "index.txt", "404.html", "favicon.svg"} and not re.fullmatch(
            r"_next/static/[\w./-]+\.(?:js|css|woff2?)", name
        ):
            raise ValueError(f"Unexpected export file: {name}")
        files["frontend/site/" + name] = read(path)
    if not any(b"http://127.0.0.1:8000" in data for name, data in files.items() if name.endswith(".js")):
        raise ValueError("Export the frontend for the local API first")
    return files


def package(version):
    if not re.fullmatch(r"(?:0|[1-9][0-9]{0,3})(?:\.(?:0|[1-9][0-9]{0,3})){2}", version):
        raise ValueError("Use X.Y.Z without a v prefix")
    files = contents(version)
    packages = DIST / "packages"
    packages.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=DIST) as tmp:
        output = Path(tmp) / f"zhilu-{version}-windows.zip"
        with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
            for name in sorted(files):
                archive.writestr(name, files[name])
        extracted = Path(tmp) / "checked"
        with zipfile.ZipFile(output) as archive:
            if archive.namelist() != sorted(files) or archive.testzip() is not None:
                raise ValueError("ZIP validation failed")
            archive.extractall(extracted)
        for name, original in files.items():
            if (extracted / name).read_bytes() != original:
                raise ValueError(f"Extraction mismatch: {name}")
        site = extracted / "frontend/site"
        for asset in re.findall(r'(?:src|href)="/([^"?]+)', (site / "index.html").read_text("utf-8")):
            if not (site / asset).is_file():
                raise ValueError(f"Missing static file: {asset}")
        subprocess.run([sys.executable, "-BE", "-c", SMOKE, version], cwd=extracted / "backend",
                       check=True, timeout=60)
        # The remaining Windows checks use this extraction. Only the original ZIP is uploaded.
        checked = DIST / "checked"
        if checked.exists():
            if not (checked / ".zhilu-test").is_file() or checked.is_symlink():
                raise ValueError(f"Refusing to replace unrelated directory: {checked}")
            shutil.rmtree(checked)
        (extracted / ".zhilu-test").touch()
        extracted.rename(checked)
        output.replace(packages / output.name)
        print(f"{output.name} checked ({len(files)} files)")


if __name__ == "__main__":
    package(sys.argv[1])
