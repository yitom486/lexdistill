"""Release gates for the independent GPUI channel. Requires Python 3.10+."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import time

ROOT = Path(__file__).resolve().parents[1]
REPO = "yitom486/lexdistill"
WORKFLOW = f"{REPO}/.github/workflows/gpui-preview.yml"
PREFIX = "gpui-v"
NUMBER = r"(0|[1-9][0-9]*)"


def parse_tag(tag):
    match = re.fullmatch(rf"gpui-v{NUMBER}\.{NUMBER}\.{NUMBER}-preview\.([1-9][0-9]*)", tag)
    if not match:
        raise ValueError(f"Invalid GPUI preview tag: {tag!r}")
    return tuple(map(int, match.groups()))


def version():
    cargo = (ROOT / "apps/native/Cargo.toml").read_text(encoding="utf-8")
    value, = re.findall(r'^version = "([^"]+)"$', cargo.split("[workspace]")[0], re.M)
    parse_tag(PREFIX + value)
    return value


def filenames(value):
    parse_tag(PREFIX + value)
    return [f"lexdistill-native-preview_{value}_amd64.deb",
            f"LexDistill-GPUI-{value}-x64-setup.exe"]


def check_pair(folder, value):
    paths = [folder / name for name in filenames(value)]
    if set(folder.iterdir()) != set(paths):
        raise ValueError("Expected exactly the Linux and Windows preview installers")
    for path, header in zip(paths, [b"!<arch>\n", b"MZ"]):
        if path.is_symlink() or not path.is_file():
            raise ValueError(f"Not a regular file: {path}")
        with path.open("rb") as f:
            if f.read(len(header)) != header:
                raise ValueError(f"Invalid package: {path}")
    return paths


def require_ci(runs, sha):
    latest = max((r for r in runs if r["head_sha"] == sha and r["head_branch"] == "master"
                  and r["event"] == "push"), key=lambda r: r["run_number"], default=None)
    if not latest or latest["status"] != "completed" or latest["conclusion"] != "success":
        raise ValueError("Latest master push CI for the preview commit must have passed")


def api(path):
    return json.loads(subprocess.check_output(["gh", "api", f"repos/{REPO}/{path}"], timeout=60))


def verify(path, sha):
    if not re.fullmatch("[0-9a-f]{40}", sha):
        raise ValueError("Expected a full commit SHA")
    subprocess.run(["gh", "attestation", "verify", str(path), "--repo", REPO,
                    "--signer-workflow", WORKFLOW, "--source-ref", "refs/heads/master",
                    "--source-digest", sha, "--deny-self-hosted-runners"], timeout=90, check=True)


def gate(tag):
    sha = os.environ["GITHUB_SHA"]
    if (tag != PREFIX + version() or os.environ["GITHUB_REPOSITORY"] != REPO
            or os.environ["GITHUB_REF"] != "refs/heads/master"
            or os.environ["GITHUB_EVENT_NAME"] != "workflow_dispatch"
            or api("commits/master")["sha"] != sha):
        raise ValueError("Only the current master commit and its exact preview tag can publish")
    require_ci(api(f"actions/workflows/ci.yml/runs?branch=master&event=push&head_sha={sha}")
               ["workflow_runs"], sha)
    if any(ref["ref"] == "refs/tags/" + tag for ref in api("git/matching-refs/tags/" + tag)):
        raise ValueError("Preview tag already exists. Never replace a published version.")
    return sha


def verify_download(path, tag):
    parse_tag(tag)
    release = api("releases/tags/" + tag)
    names = set(filenames(tag[len(PREFIX):]))
    if (release["tag_name"] != tag or not release["prerelease"] or release["draft"]
            or path.name not in names or not path.is_file() or path.is_symlink()
            or not names.issubset({a["name"] for a in release["assets"]})):
        raise ValueError("Expected an installer from a complete public GPUI preview")
    sha = api("commits/" + tag)["sha"]
    verify(path, sha)
    print(f"Verified {path.name} from {sha}")


def require_assets(release, paths):
    expected = {p.name: (p.stat().st_size, "sha256:" + hashlib.sha256(p.read_bytes()).hexdigest())
                for p in paths}
    actual = {a["name"]: (a["size"], a.get("digest")) for a in release["assets"]}
    if actual != expected or len(actual) != len(release["assets"]):
        raise ValueError("GitHub changed or lost an asset. Do not promote this draft.")


def publish(tag, folder):
    sha = gate(tag)
    packages = check_pair(folder, version())
    checksums = folder / "SHA256SUMS"
    lines = []
    for path in packages:
        # Allow GitHub to index the signed build attestation before verifying it.
        for attempt in range(4):
            try:
                verify(path, sha)
                break
            except subprocess.CalledProcessError:
                if attempt == 3:
                    raise
                time.sleep(6)
        lines.append(f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n")
    checksums.write_text("".join(lines), encoding="ascii")
    gate(tag)
    notes = (f"Linux x64 和 Windows x64 独立预览。提交 {sha}。\n\n"
             "仅供试用。旧客户端保留，进度不会同步，长期对话不会迁移。"
             "请先关闭运行中的预览客户端。Windows 包提供 GitHub 构建证明，未做 Authenticode 签名。\n\n"
             f"[安装、验签、更新与回退](https://github.com/{REPO}/blob/{sha}/docs/gpui-preview.md)")
    subprocess.run(["gh", "release", "create", tag, "--repo", REPO, "--target", sha,
                    "--title", f"LexDistill GPUI {version()}", "--notes", notes,
                    "--draft", "--prerelease", "--latest=false", *map(str, packages), str(checksums)],
                   check=True, timeout=240)
    draft, = [r for r in api("releases?per_page=100") if r["tag_name"] == tag and r["draft"]]
    if draft["target_commitish"] != sha or not draft["prerelease"]:
        raise ValueError("Unexpected release target")
    require_assets(draft, [*packages, checksums])
    if api("commits/master")["sha"] != sha:
        raise ValueError("Master moved during the upload")
    subprocess.run(["gh", "api", "--method", "PATCH", f"repos/{REPO}/releases/{draft['id']}",
                    "-F", "draft=false", "-F", "prerelease=true", "-f", "make_latest=false",
                    "--jq", ".html_url"], check=True, timeout=90)
    published = api("releases/tags/" + tag)
    if published["draft"] or not published["prerelease"] or api("commits/" + tag)["sha"] != sha:
        raise ValueError("Unexpected public release target")
    require_assets(published, [*packages, checksums])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("version", "gate", "check", "publish", "verify"))
    parser.add_argument("--tag")
    parser.add_argument("--file", type=Path)
    parser.add_argument("--dir", type=Path, default=Path("packages-preview"))
    args = parser.parse_args()
    if args.action in ("gate", "publish", "verify") and not args.tag:
        parser.error("--tag is required")
    if args.action == "verify":
        if not args.file:
            parser.error("--file is required")
        verify_download(args.file, args.tag)
    elif args.action == "version":
        print(version())
    elif args.action == "gate":
        gate(args.tag)
    elif args.action == "check":
        check_pair(args.dir, version())
    else:
        publish(args.tag, args.dir)
