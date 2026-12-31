import tempfile
import unittest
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
            deb = path / "lexdistill-native-preview_0.1.0~preview.1_amd64.deb"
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


if __name__ == "__main__":
    unittest.main()
