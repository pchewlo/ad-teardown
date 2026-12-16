#!/usr/bin/env node
// ad-teardown "<company>" ["<company>" ...]  →  out/<company>/{teardown.md, gallery.html, transcripts.md, ...}
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Library } from '../lib/library.mjs';
import { toRows, downloadMedia, dedupe, writeCsv } from '../lib/download.mjs';
import { transcribe, ocr } from '../lib/video.mjs';
import { stats, transcriptsMd, galleryHtml, teardown } from '../lib/report.mjs';

const { values: o, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    page: { type: 'string', multiple: true },
    file: { type: 'string', short: 'f' },
    out: { type: 'string' },
    from: { type: 'string', default: '2018-01-01' },
    to: { type: 'string' },
    country: { type: 'string', default: 'ALL' },
    'no-scrape': { type: 'boolean' },
    'no-speech': { type: 'boolean' },
    'no-ocr': { type: 'boolean' },
    'no-teardown': { type: 'boolean' },
    'list-pages': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

const companies = [...positionals, ...(o.file ? fs.readFileSync(o.file, 'utf8').split('\n') : [])]
  .map((s) => s.replace(/#.*/, '').trim()).filter(Boolean);
if (o.help || (!companies.length && !o.page)) {
  console.log(`Usage: ad-teardown "<company>" ["<company>" ...] [options]
       ad-teardown --file companies.txt

Finds each company's Facebook/Instagram pages in Meta's public Ad Library,
pulls every ad they've run, transcribes the videos and writes a teardown.

Options
  -f, --file <path> Read companies from a file, one per line
  --page <id>      Use this advertiser page ID instead of searching (repeatable, one company)
  --list-pages     Show matching advertiser pages and stop
  --out <dir>      Output folder (default: out/<company>, one folder per company)
  --from <date>    Earliest ad start date, YYYY-MM-DD (default 2018-01-01)
  --to <date>      Latest ad start date (default: today)
  --country <cc>   Ad Library country filter (default ALL)
  --no-scrape      Reuse ads.json from an earlier run instead of scraping again
  --no-speech      Skip Whisper transcription
  --no-ocr         Skip on-screen text
  --no-teardown    Skip the written teardown (claude -p)`);
  process.exit(o.help ? 0 : 1);
}

if (o.page && companies.length > 1) { console.error('--page works with one company at a time'); process.exit(1); }
const log = (...a) => console.error(...a);
const slugOf = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const lib = new Library({ country: o.country, log });
const done = [];

for (const name of companies.length ? companies : ['']) {
  try {
    const out = await run(name);
    if (out) done.push(out);
  } catch (e) {
    log(`Failed on "${name}": ${e.message}`);
  }
}
await lib.close();
if (done.length > 1) log(`\nAll done:\n${done.map((d) => `  ${d}`).join('\n')}`);
process.exit(done.length || o['list-pages'] ? 0 : 1);

async function run(name) {
  const label = name || `page-${o.page[0]}`;
  const base = o.out ? path.resolve(o.out) : path.resolve('out');
  const out = o.out && companies.length <= 1 ? base : path.join(base, slugOf(label));
  const media = path.join(out, 'media');

  const saved = path.join(out, 'ads.json');
  if (o['no-scrape'] && !fs.existsSync(saved)) { log(`No ${saved} to reuse`); return null; }
  let pages = o.page?.map((id) => ({ id, name: id }));
  if (o['no-scrape']) pages = [];
  else if (!pages) {
    log(`\n== ${name} ==\nLooking up advertiser pages`);
    const found = await lib.findPages(name);
    if (!found.length) { log('No advertisers found. Try a different spelling or pass --page <id>.'); return null; }
    for (const p of found) log(`  ${p.id}  ${p.name}  (${p.ads} matching ads)`);
    if (o['list-pages']) return null;
    // Pages whose name has every word of the query, else its first word, else the top result.
    const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
    const words = norm(name).split(/\s+/).filter((w) => w.length > 2);
    const match = (ws) => found.filter((p) => ws.length && ws.every((w) => norm(p.name).includes(w)));
    pages = match(words);
    if (!pages.length) pages = match(words.slice(0, 1));
    if (!pages.length) pages = [found[0]];
    log(`Using: ${pages.map((p) => p.name).join(', ')} (override with --page)`);
  }

  fs.mkdirSync(out, { recursive: true });
  const raw = [];
  for (const p of pages) {
    log(`Scraping page ${p.name}`);
    raw.push(...await lib.pageAds(p.id, { from: o.from, to: o.to, cache: path.join(out, `.page-${p.id}.json`) }));
  }
  if (o['no-scrape']) raw.push(...JSON.parse(fs.readFileSync(saved, 'utf8')));
  const ads = [...new Map(raw.map((a) => [a.ad_archive_id, a])).values()];
  fs.writeFileSync(saved, JSON.stringify(ads, null, 1));
  log(`${ads.length} ads`);
  if (!ads.length) return null;

  const rows = toRows(ads);
  log('Downloading media');
  await downloadMedia(rows, media, { log });

  const videos = rows.flatMap((r) => r._media.map((m) => m.file)).filter((f) => f.endsWith('.mp4'));
  const canon = dedupe(media, videos);
  const unique = [...new Set(Object.values(canon))];
  log(`${videos.length} videos, ${unique.length} unique`);

  const speech = o['no-speech'] ? {} : await transcribe(media, unique, path.join(out, 'speech.json'), log);
  const screen = o['no-ocr'] ? {} : await ocr(media, unique, path.join(out, '.ocr'), log);
  const join = (r, src) => [...new Set(r.files.split(' ').filter((f) => f.endsWith('.mp4')).map((f) => canon[f] || f))]
    .map((f) => (typeof src[f] === 'string' ? src[f] : src[f]?.text) || '').filter(Boolean).join('\n---\n');
  for (const r of rows) { r.spoken = join(r, speech); r.on_screen_text = join(r, screen); }

  writeCsv(rows, path.join(out, 'index.csv'));
  fs.writeFileSync(path.join(out, 'transcripts.md'), transcriptsMd(rows, label));
  fs.writeFileSync(path.join(out, 'gallery.html'), galleryHtml(rows, label));
  fs.writeFileSync(path.join(out, 'stats.md'), `# ${label}: ad stats\n\n${stats(rows)}\n`);

  if (!o['no-teardown']) {
    log('Writing the teardown with claude -p');
    const t = teardown(rows, label, out, log);
    if (t) fs.writeFileSync(path.join(out, 'teardown.md'), t + '\n');
  }

  log(`\nDone: ${out}`);
  for (const f of ['teardown.md', 'gallery.html', 'transcripts.md', 'stats.md', 'index.csv'])
    if (fs.existsSync(path.join(out, f))) log(`  ${f}`);
  return out;
}
