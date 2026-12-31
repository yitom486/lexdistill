import hashlib
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

import gpui_preview as preview


class PreviewTests(unittest.TestCase):
    def test_tag(self):
        for tag in ("v0.4.0", "gpui-v0.1.0", "gpui-v0.1.0-preview.0",
                    "gpui-v0.1.0-preview.01", "gpui-v0.1.0-preview.1/../oops"):
            with self.assertRaises(ValueError):
                preview.parse_tag(tag)
        self.assertGreater(preview.parse_tag("gpui-v0.1.0-preview.10"),
                           preview.parse_tag("gpui-v0.1.0-preview.9"))

    def test_only_exact_pair(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)
            version = "0.1.0-preview.1"
            deb = path / "lexdistill-native-preview_0.1.0-preview.1_amd64.deb"
            setup = path / "LexDistill-GPUI-0.1.0-preview.1-x64-setup.exe"
            deb.write_bytes(b"!<arch>\n")
            with self.assertRaises(ValueError):
                preview.check_pair(path, version)
            setup.write_bytes(b"MZ")
            preview.check_pair(path, version)
            for other in ("latest.json", "LexDistill-GPUI-0.1.0-preview.2-x64-setup.exe"):
                (path / other).touch()
                with self.assertRaises(ValueError):
                    preview.check_pair(path, version)
                (path / other).unlink()
            setup.write_bytes(b"")
            with self.assertRaises(ValueError):
                preview.check_pair(path, version)

    def test_master_ci_only(self):
        run = dict(head_sha="a"*40, head_branch="master", event="push",
                   status="completed", conclusion="success", run_number=17)
        preview.require_ci([run], run["head_sha"])
        for changes in (dict(head_sha="b"*40), dict(event="workflow_dispatch"),
                        dict(head_branch="rc/preview"), dict(status="queued"),
                        dict(conclusion="failure")):
            with self.assertRaises(ValueError):
                preview.require_ci([dict(run, **changes)], run["head_sha"])
        with self.assertRaises(ValueError):
            preview.require_ci([run, dict(run, run_number=18, conclusion="failure")],
                               run["head_sha"])


    def test_publish_verifies_both_packages_and_never_updates_latest(self):
        tag = preview.PREFIX + preview.version()
        sha = "a"*40
        with tempfile.TemporaryDirectory() as tmp, patch.object(preview, "gate", return_value=sha), \
                patch.object(preview, "verify") as check, patch.object(preview.subprocess, "run") as run:
            folder = Path(tmp)
            for name, data in zip(preview.filenames(preview.version()), (b"!<arch>\n", b"MZ")):
                (folder / name).write_bytes(data)
            check.side_effect = [None, ValueError("Wrong signer")]
            with self.assertRaises(ValueError):
                preview.publish(tag, folder)
            run.assert_not_called()
            check.side_effect = None
            check.reset_mock()
            def remote(path):
                if path.startswith("commits/"):
                    return {"sha":sha}
                assets = [dict(name=f.name, size=f.stat().st_size,
                               digest="sha256:"+hashlib.sha256(f.read_bytes()).hexdigest())
                          for f in folder.iterdir()]
                public = path.startswith("releases/tags/")
                info = dict(assets=assets, tag_name=tag, draft=not public, prerelease=True,
                            id=123, target_commitish=sha)
                return info if public else [info]
            with patch.object(preview, "api", side_effect=remote):
                preview.publish(tag, folder)
            self.assertEqual(check.call_count, 2)
            cmd = run.call_args_list[0].args[0]
            self.assertIn("--draft", cmd)
            self.assertIn("make_latest=false", run.call_args_list[1].args[0])
            self.assertEqual(cmd[:4], ["gh", "release", "create", tag])
            self.assertIn("--prerelease", cmd)
            self.assertIn("--latest=false", cmd)
            self.assertEqual(cmd[cmd.index("--target")+1], sha)
            self.assertEqual(len((folder / "SHA256SUMS").read_text().splitlines()), 2)

    def test_draft_renamed_or_corrupted_by_host_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "example~preview.deb"
            path.write_bytes(b"abc")
            asset = dict(name=path.name, size=3, digest="sha256:"+hashlib.sha256(b"abc").hexdigest())
            preview.require_assets({"assets":[asset]}, [path])
            for changes in (dict(name="example.preview.deb"), dict(digest=None), dict(size=4)):
                with self.assertRaises(ValueError):
                    preview.require_assets({"assets":[dict(asset, **changes)]}, [path])

    def test_reject_tag_reuse_and_master_movement(self):
        sha = "1"*40
        tag = "gpui-v" + preview.version()
        run = dict(head_sha=sha, head_branch="master", event="push",
                   status="completed", conclusion="success", run_number=17)
        with patch.dict(preview.os.environ, GITHUB_SHA=sha, GITHUB_REPOSITORY=preview.REPO,
                        GITHUB_REF="refs/heads/master", GITHUB_EVENT_NAME="workflow_dispatch"), \
                patch.object(preview, "api") as api:
            api.side_effect = [{"sha":"2"*40}]
            with self.assertRaises(ValueError):
                preview.gate(tag)
            api.side_effect = [{"sha":sha}, {"workflow_runs":[run]}, [{"ref":"refs/tags/"+tag}]]
            with self.assertRaises(ValueError):
                preview.gate(tag)
            api.side_effect = [{"sha":sha}, {"workflow_runs":[run]}, []]
            self.assertEqual(preview.gate(tag), sha)

    def test_download_cannot_verify_an_unrelated_release(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(preview, "api") as api, \
                patch.object(preview, "verify") as verify:
            tag = "gpui-v0.1.0-preview.3"
            names = preview.filenames("0.1.0-preview.3")
            path = Path(tmp) / names[0]
            path.touch()
            info = dict(tag_name=tag, prerelease=True, draft=False,
                        assets=[{"name": name} for name in names])
            api.return_value = dict(info, prerelease=False)
            with self.assertRaises(ValueError):
                preview.verify_download(path, tag)
            verify.assert_not_called()
            api.side_effect = [info, {"sha":"a"*40}]
            with patch("builtins.print"):
                preview.verify_download(path, tag)
            verify.assert_called_once_with(path, "a"*40)


if __name__ == "__main__":
    unittest.main()
