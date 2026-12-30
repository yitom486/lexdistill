#!/usr/bin/env bash
# Verify the GPUI preview on the Ubuntu 22.04 baseline, including weak imports.
set -euo pipefail
export LC_ALL=C
binary=${1:?Usage: bash scripts/check-native-linux.sh path/to/lexdistill-native}
versions=$(readelf --wide --version-info "$binary" |
  awk '$2 == "Name:" && $3 ~ /^GLIBC_/ {print $3}' | sort -Vu)
if [[ -z "$versions" ]]; then
  echo "Missing glibc version requirements in $binary" >&2
  exit 1
fi
unsupported=$(awk -F '[_.]' '
  !/^GLIBC_[0-9]+\.[0-9]+(\.[0-9]+)?$/ || $2+0 > 2 || ($2+0 == 2 && ($3+0 > 35 || ($3+0 == 35 && $4+0 > 0)))
' <<<"$versions")
if [[ -n "$unsupported" ]]; then
  printf 'Unsupported glibc requirements for Ubuntu 22.04:\n%s\n' "$unsupported" >&2
  exit 1
fi
# A linker can also emit DT_RELR without an explicit GLIBC_ABI_DT_RELR dependency.
dynamic=$(readelf --wide --dynamic "$binary")
if [[ "$dynamic" == *"(RELR)"* ]]; then
  echo 'DT_RELR is not supported on the Ubuntu 22.04 baseline.' >&2
  exit 1
fi
echo "Highest required glibc version: ${versions##*$'\n'}"
timeout 15 "$binary" --help | grep -F 'lexdistill-native'
if [[ ${2:-} == --no-display ]]; then
  exit 0
fi

# A visible X11 window can still present only black frames. Use a private
# display and profile so a real desktop cannot satisfy the pixel check.
xvfb-run -a -s '-screen 0 1280x900x24' /usr/bin/python3 - "$binary" <<'PY'
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

from PIL import ImageGrab

with tempfile.TemporaryDirectory(prefix="lexdistill-display-") as tmp:
    env = dict(os.environ, HOME=tmp, XDG_RUNTIME_DIR=tmp, XDG_SESSION_TYPE="x11")
    for key in ("WAYLAND_DISPLAY", "WAYLAND_SOCKET", "GPUI_HEADLESS", "XDG_CONFIG_HOME",
                "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME"):
        env.pop(key, None)
    command = [Path(sys.argv[1]).resolve(), "--data-dir", Path(tmp) / "study"]
    app = subprocess.Popen(command, env=env, cwd=tmp)
    try:
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if app.poll() is not None:
                sys.exit(f"Native preview exited before first paint (status {app.returncode}).")
            # Ignore edges and window decorations. A blank background or pointer
            # alone must not pass. No screenshots are written to disk.
            frame = ImageGrab.grab(bbox=(140, 140, 1140, 760), xdisplay=env["DISPLAY"])
            if frame.getcolors(64) is None:
                print("Native preview rendered content on X11.")
                break
            time.sleep(0.25)
        else:
            sys.exit("Native preview window stayed blank for 20 seconds.")
    finally:
        app.terminate()
        try:
            app.wait(timeout=5)
        except subprocess.TimeoutExpired:
            app.kill()
            app.wait()
PY
