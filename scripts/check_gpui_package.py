"""Build the Windows setup and exercise both installers on clean hosted runners."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time

from gpui_preview import ROOT, filenames, version

WINDOWS = sys.platform == "win32"
NAME = "LexDistill GPUI Preview"


def run(*args):
    subprocess.run(args, check=True, timeout=180)


def probe(exe):
    def read(*args, data=b""):
        return subprocess.check_output([str(exe), *args], input=data, timeout=30)
    if read("--version").decode().strip() != f"lexdistill-native {version()}":
        raise ValueError("Installed client has a different version")
    if json.loads(read("--pdf-text-stdio", data=b"invalid")) != {"Err": "Invalid"}:
        raise ValueError("Installed PDF worker did not reject invalid data")


def setup_windows(binary, installer):
    nsis = shutil.which("makensis") or Path(os.environ["ProgramFiles(x86)"]) / "NSIS/makensis.exe"
    run(nsis, "/V2", f"/DVERSION={version()}", f"/DOUTPUT={installer}",
        f"/DBINARY={binary}", ROOT / "apps/native/windows/preview.nsi")


def main():
    if os.getenv("RUNNER_ENVIRONMENT") != "github-hosted" or not (WINDOWS or sys.platform == "linux"):
        raise SystemExit("Installer tests require a clean GitHub-hosted Windows or Linux runner")
    target = ROOT / "apps/native/target"
    binary = (target / "x86_64-pc-windows-msvc/release/lexdistill-native.exe" if WINDOWS
              else target / "release/lexdistill-native")
    probe(binary)
    out = ROOT / "packages-preview"
    out.mkdir()
    installer = out / filenames(version())[int(WINDOWS)]
    if WINDOWS:
        dest = Path(os.environ["LOCALAPPDATA"]) / "Programs" / NAME
        data = Path(os.environ["APPDATA"])
        setup_windows(binary, installer)
    else:
        dest = Path("/usr/bin")
        data = Path.home() / ".local/share"
        run("bash", "scripts/package-native-linux.sh", binary, out)
    exe = dest / binary.name
    original = data / "com.lexdistill.desktop"
    trial = data / "com.lexdistill.native"
    if exe.exists() or (WINDOWS and dest.exists()) or original.exists() or trial.exists():
        raise ValueError("Runner already has a client or profile")
    for folder in (original, trial):
        folder.mkdir(parents=True)
        (folder / "keep").write_text(folder.name)
    try:
        # Reinstall to exercise replacement of a closed client without erasing user data.
        for _ in range(2):
            if WINDOWS:
                run(installer, "/S")
            else:
                run("sudo", "dpkg", "--install", installer)
            probe(exe)
            if binary.read_bytes() != exe.read_bytes():
                raise ValueError("The installer changed the verified program")
        if not WINDOWS:
            run("bash", "scripts/check-native-linux.sh", exe)
    finally:
        if WINDOWS:
            if (dest / "Uninstall.exe").exists():
                run(dest / "Uninstall.exe", "/S")
                for _ in range(100):
                    if not dest.exists():
                        break
                    time.sleep(0.2)
        elif exe.exists():
            run("sudo", "dpkg", "--remove", "lexdistill-native-preview")
        for folder in (original, trial):
            marker = folder / "keep"
            if marker.read_text() != folder.name:
                raise ValueError("Installer modified a profile")
            marker.unlink()
            folder.rmdir()
    if exe.exists() or (WINDOWS and dest.exists()):
        raise ValueError("Preview was not removed")
    print(f"Installed, started, reinstalled and removed {installer.name}. Both profiles preserved.")


if __name__ == "__main__":
    main()
