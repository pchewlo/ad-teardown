"""Transcribe ad videos with faster-whisper.

Usage: transcribe.py <media_dir> <out.json> <file> [<file> ...]
Resumable: files already in out.json are skipped.
Run through uv so nothing needs installing:
  uv run --with faster-whisper --with 'av<14' python scripts/transcribe.py ...
"""
import json
import os
import sys

from faster_whisper import WhisperModel

# Whisper hallucinates these on music-only tracks.
JUNK = {"", "the", "bye", "thank you", "thanks for watching", "you"}

media, out, files = sys.argv[1], sys.argv[2], sys.argv[3:]
res = json.load(open(out)) if os.path.exists(out) else {}
todo = [f for f in files if f not in res]
if not todo:
    sys.exit(0)

model = WhisperModel(os.environ.get("WHISPER_MODEL", "mobiuslabsgmbh/faster-whisper-large-v3-turbo"),
                     device="cpu", compute_type="int8")
for i, f in enumerate(todo, 1):
    try:
        segs, info = model.transcribe(os.path.join(media, f), vad_filter=True, beam_size=5)
        text = " ".join(s.text.strip() for s in segs).strip()
        if text.strip(" .!").lower() in JUNK:
            text = ""
        res[f] = {"lang": info.language, "text": text}
    except Exception as e:  # no audio track, corrupt file
        res[f] = {"text": "", "error": str(e)[:200]}
    json.dump(res, open(out, "w"), indent=1, ensure_ascii=False)
    print(f"  speech {i}/{len(todo)} {f}: {res[f]['text'][:70]}", file=sys.stderr, flush=True)
