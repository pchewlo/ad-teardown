# ad-teardown

Point it at a company, or a list of them, and it pulls every Facebook and Instagram ad they've run from Meta's public [Ad Library](https://www.facebook.com/ads/library/), transcribes the videos, reads the text on screen and writes up their ad strategy.

```sh
git clone https://github.com/pchewlo/ad-teardown && cd ad-teardown && npm install
npx playwright install chromium
node bin/ad-teardown.mjs "Acme Coffee"
```

For several companies, list them or put one per line in a file:

```sh
node bin/ad-teardown.mjs "Acme Coffee" "Globex" "Initech"
node bin/ad-teardown.mjs --file competitors.txt
```

Each one gets its own folder. No Facebook login or API key needed.

## What you get

In `out/acme-coffee/`:

| File | What's in it |
| --- | --- |
| `teardown.md` | The strategy: what the longest-running ads share, hooks, angles, proof, offers, formats, what to copy |
| `gallery.html` | Every ad with its media, copy and transcript. Filter, search, sort by days running |
| `transcripts.md` | Copy, spoken words and on-screen text for each ad, in one file to read or paste into a model |
| `stats.md` | Counts by format, CTA and month, top landing pages, the ten longest-running ads |
| `index.csv` | One row per ad |
| `media/` | Original images and videos |

The teardown leans on days running. An advertiser keeps paying for ads that work, so the long-runners show you what converts.

## How it works

1. **Find the advertiser.** Searches the Ad Library for the name and keeps the pages that match. Check with `--list-pages`, or pass `--page <id>` to choose.
2. **Scrape.** Logged out, the Ad Library only shows about 30 ads per view, so the scraper keeps halving the date range until each window fits, then splits the busiest days by format and status.
3. **Download** every image and video, and skip repeat videos running under different ad IDs.
4. **Speech** through [faster-whisper](https://github.com/SYSTRAN/faster-whisper) (large-v3-turbo), run with `uv` so there's nothing to install.
5. **On-screen text** through Apple's Vision framework: one frame a second, each caption kept once.
6. **Teardown** by sending the stats and every ad, longest-running first, to `claude -p` with [prompts/teardown.md](prompts/teardown.md). Edit that file to change what the write-up covers, then rerun with `--no-scrape`. Set `AD_TEARDOWN_MODEL` to pick the model.

## Requirements

- Node 20+
- [uv](https://docs.astral.sh/uv/) for transcription (optional; skip with `--no-speech`)
- macOS with Xcode command line tools for on-screen text (optional; skip with `--no-ocr`)
- [Claude Code](https://claude.com/claude-code) for the teardown (optional). Without it, `teardown-prompt.md` is saved so you can paste it into any model.

## Options

```
-f, --file <path> Read companies from a file, one per line (# for comments)
--page <id>      Use this advertiser page ID instead of searching (repeatable, one company)
--list-pages     Show matching advertiser pages and stop
--out <dir>      Output folder (default: out/<company>)
--from <date>    Earliest ad start date, YYYY-MM-DD
--to <date>      Latest ad start date
--country <cc>   Ad Library country filter (default ALL)
--no-scrape      Reuse ads.json from an earlier run (e.g. after editing the prompt)
--no-speech      Skip transcription
--no-ocr         Skip on-screen text
--no-teardown    Skip the written teardown
```

## Limits

- Meta starts refusing requests after a few hundred page loads. The scraper backs off, then stops and keeps what it has. Rerun the same command later to carry on.
- Meta's date filter matches ads that were live in a window, not ads that started in it, so a brand with 30+ ads live at once will lose some ([#1](https://github.com/pchewlo/ad-teardown/issues/1)).
- On a day when a brand launches dozens of ads, some can still fall past the 30-ad cap. The scraper logs those days.
- The Ad Library doesn't keep every ad that has stopped running, so older history can be thin.
- Whisper on CPU takes about a minute per video.
- OCR picks up noise such as half-cut captions and product labels.

Use it for research, and within Meta's terms for the Ad Library.

## License

MIT
