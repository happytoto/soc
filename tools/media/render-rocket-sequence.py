#!/usr/bin/env python3
"""Build a public 5-second master and its three image sequences from a licensed studio clip."""
import argparse
from datetime import datetime, timezone
from fractions import Fraction
import hashlib
import json
from pathlib import Path
import shutil
import struct
import subprocess
import tempfile

FPS = 60
FRAMES = 300
SECONDS = 5


def run(*args):
    subprocess.run([str(arg) for arg in args], check=True)


def command(*args):
    return ["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *args]


def probe(path, count=False):
    args = ["ffprobe", "-v", "error", "-select_streams", "v:0"]
    if count:
        args.append("-count_frames")
    args.extend(["-show_entries", "stream=width,height,avg_frame_rate,nb_read_frames,duration:format=duration", "-of", "json", str(path)])
    return json.loads(subprocess.check_output(args))


def picture_size(path):
    data = path.read_bytes()
    if path.suffix == ".webp":
        if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
            raise ValueError("Invalid WebP: " + str(path))
        kind = data[12:16]
        if kind == b"VP8 ":
            if data[23:26] != b"\x9d\x01\x2a":
                raise ValueError("Invalid WebP key frame")
            w, h = struct.unpack_from("<HH", data, 26)
            return w & 16383, h & 16383
        if kind == b"VP8X":
            return int.from_bytes(data[24:27], "little") + 1, int.from_bytes(data[27:30], "little") + 1
        if kind == b"VP8L" and data[20] == 47:
            bits = int.from_bytes(data[21:25], "little")
            return (bits & 16383) + 1, ((bits >> 14) & 16383) + 1
        raise ValueError("Unreadable WebP: " + str(path))
    if data[:2] != b"\xff\xd8":
        raise ValueError("Invalid JPEG")
    index = 2
    while index + 8 < len(data) and data[index] == 255:
        marker = data[index + 1]
        if marker in (192, 193, 194):
            h, w = struct.unpack_from(">HH", data, index + 5)
            return w, h
        length = int.from_bytes(data[index + 2:index + 4], "big")
        if length < 2:
            break
        index += length + 2
    raise ValueError("Unreadable JPEG: " + str(path))


def make(source, output):
    input_info = probe(source)
    original = input_info["streams"][0]
    duration = float(original.get("duration") or input_info["format"]["duration"])
    rate = float(Fraction(original["avg_frame_rate"]))
    if not 1 <= duration <= 40 or not 1 <= rate <= 240:
        raise ValueError("Input clip has an unexpected duration or frame rate")
    if max(original["width"], original["height"]) > 8192 or min(original["width"], original["height"]) < 256:
        raise ValueError("Input clip dimensions are outside the supported range")
    if output.exists():
        raise FileExistsError("Choose a new output directory to avoid overwriting existing work")
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".rocket-sequence-", dir=output.parent) as temp:
        root = Path(temp) / "sequence"
        for folder in ("4k", "web", "mobile"):
            (root / folder).mkdir(parents=True)
        master = root / "rocket-core-4k.mp4"
        normalized_rate = rate * duration / SECONDS
        interpolate = normalized_rate < FPS - .01
        timing = [f"setpts=(PTS-STARTPTS)*{SECONDS / duration:.12f}", "tpad=stop_mode=clone:stop_duration=0.4"]
        if interpolate:
            timing.append("framerate=fps=60:interp_start=0:interp_end=255:scene=8.2")
        else:
            timing.append("fps=60")
        timing.extend(["scale=3840:2160:force_original_aspect_ratio=decrease:flags=lanczos", "pad=3840:2160:(ow-iw)/2:(oh-ih)/2:color=0x050505", "setsar=1", "format=yuv420p"])
        run(*command("-i", source, "-an", "-sn", "-dn", "-vf", ",".join(timing), "-frames:v", FRAMES, "-c:v", "libx264", "-preset", "veryfast", "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-map_metadata", "-1", master))
        checked = probe(master, count=True)
        video = checked["streams"][0]
        if (video["width"], video["height"], Fraction(video["avg_frame_rate"]), int(video["nb_read_frames"])) != (3840, 2160, FPS, FRAMES):
            raise ValueError("The final master does not match the requested format")
        if abs(float(checked["format"]["duration"]) - SECONDS) > .002:
            raise ValueError("The master must be five seconds long")
        # Generate all three quality levels from the exact same decoded frames.
        graph = "[0:v]split=3[k][a][b];[a]scale=1440:810:flags=lanczos[w];[b]scale=768:432:flags=lanczos[m]"
        run(*command("-i", master, "-filter_complex_threads", "2", "-filter_complex", graph,
                "-map", "[k]", "-c:v", "mjpeg", "-q:v", "3", "-threads", "2", "-start_number", "1", "-f", "image2", root / "4k/%04d.jpg",
                "-map", "[w]", "-c:v", "libwebp", "-quality", "84", "-compression_level", "3", "-start_number", "1", "-f", "image2", root / "web/%04d.webp",
                "-map", "[m]", "-c:v", "libwebp", "-quality", "79", "-compression_level", "3", "-start_number", "1", "-f", "image2", root / "mobile/%04d.webp"))
        tiers = {}
        for name, ext, w, h in (("4k", "jpg", 3840, 2160), ("web", "webp", 1440, 810), ("mobile", "webp", 768, 432)):
            folder = root / name
            files = [folder / f"{n:04d}.{ext}" for n in range(1, FRAMES + 1)]
            if set(folder.iterdir()) != set(files) or not all(picture_size(p) == (w, h) for p in files):
                raise ValueError(f"Unexpected {name} frame count, filename or resolution")
            digests = {hashlib.sha256(p.read_bytes()).digest() for p in files}
            if len(digests) < 24:
                raise ValueError(f"Source lacks expected motion in {name} frames")
            tiers[name] = {"width": w, "height": h, "extension": ext, "pattern": f"{name}/%04d.{ext}",
                           "bytes": sum(p.stat().st_size for p in files), "distinctFiles": len(digests)}
        shutil.copyfile(root / "web/0001.webp", root / "poster.webp")
        manifest = {
            "version": 1, "fps": FPS, "duration": SECONDS, "frames": FRAMES, "start": 1, "digits": 4,
            "poster": "poster.webp", "master": "rocket-core-4k.mp4", "tiers": tiers,
            "source": {"width": original["width"], "height": original["height"], "fps": original["avg_frame_rate"], "duration": duration},
            "processing": {"resize": "Lanczos", "frameRateConversion": "interpolated" if interpolate else "sampled",
                           "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        }
        (root / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        root.rename(output)
        print(json.dumps(manifest, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    make(args.source, args.output)
