#!/usr/bin/env python3
"""Write factory-kit.json: the length and SHA-256 of every factory sample.

The production test downloads each factory sample from the DRUM over SDS and
compares it with this list. The samples' source of truth is drum-firmware:
this script converts its WAVs with make_factory_uf2.wav_to_pcm, the same
function that builds the factory image, so the hashes match the PCM stored
on the DRUM.

Usage (repos side by side in ~/Code/dato/):
  python3 drum/samples/make-factory-kit-json.py [../drum-firmware]
"""

import hashlib
import json
import pathlib
import re
import subprocess
import sys

here = pathlib.Path(__file__).resolve().parent
firmware = pathlib.Path(sys.argv[1] if len(sys.argv) > 1
                        else here.parents[2] / "drum-firmware").resolve()
sys.path.insert(0, str(firmware / "tools"))
from make_factory_uf2 import wav_to_pcm  # noqa: E402

# The last drum-firmware commit that changed the samples, not HEAD: stable
# across unrelated firmware commits.
commit = subprocess.run(
    ["git", "-C", str(firmware), "log", "-1", "--format=%h", "--",
     "samples/factory_kit"],
    check=True, capture_output=True, text=True).stdout.strip()

slots = {}
for wav in sorted((firmware / "samples/factory_kit").glob("*.wav")):
  slot = int(re.match(r"(\d+)", wav.stem).group(1))
  pcm = wav_to_pcm(wav)
  slots[str(slot)] = {"name": wav.stem, "bytes": len(pcm),
                      "sha256": hashlib.sha256(pcm).hexdigest()}

out = here / "factory-kit.json"
out.write_text(json.dumps({
  "source": f"drum-firmware samples/factory_kit at {commit}",
  "slots": slots,
}, indent=2) + "\n")
print(f"{out}: {len(slots)} samples from drum-firmware {commit}")
