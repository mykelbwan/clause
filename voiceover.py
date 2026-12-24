import json, subprocess, sys, urllib.request

text = sys.argv[1]
output_file = sys.argv[2]
voice = sys.argv[3] if len(sys.argv) > 3 else "af_heart"

req = urllib.request.Request(
    "http://localhost:8880/v1/audio/speech",
    data=json.dumps({
        "model": "kokoro",
        "input": text,
        "voice": voice,
        "response_format": "mp3",
        "speed": 1.0
    }).encode("utf-8"),
    headers={"Content-Type": "application/json"},
)

with urllib.request.urlopen(req) as resp, open(output_file, "wb") as f:
    f.write(resp.read())

duration = subprocess.check_output([
    "ffprobe", "-v", "error", "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1", output_file
]).decode().strip()

print(f"Saved {output_file} ({float(duration):.2f}s)")