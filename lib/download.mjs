// Turn raw Ad Library records into rows, download their media, and write index.csv.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const day = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 10) : '');
// Catalogue ads (DCO/DPA) carry template placeholders like {{product.name}}; treat those as empty.
const text = (v) => {
  const t = (v && typeof v === 'object' ? v.text : v) || '';
  return /\{\{[^}]+\}\}/.test(t) ? '' : t;
};
const slug = (s) => String(s).replace(/[^A-Za-z0-9]+/g, '');

function mediaOf(s) {
  const items = [];
  const img = (u) => u && items.push(['jpg', u]);
  const vid = (v) => {
    const u = v.video_hd_url || v.video_sd_url;
    if (u) items.push(['mp4', u]);
    else img(v.video_preview_image_url);
  };
  for (const i of [...(s.images || []), ...(s.extra_images || [])]) img(i.original_image_url || i.resized_image_url);
  for (const v of [...(s.videos || []), ...(s.extra_videos || [])]) vid(v);
  for (const c of s.cards || []) {
    if (c.video_hd_url || c.video_sd_url) vid(c);
    else img(c.original_image_url || c.resized_image_url);
  }
  const seen = new Set();
  return items.filter(([, u]) => !seen.has(u) && seen.add(u));
}

export function toRows(ads) {
  return ads.map((a) => {
    const s = a.snapshot;
    const start = day(a.start_date);
    const end = day(a.end_date);
    const media = mediaOf(s).map(([ext, url], i) => ({
      url, file: `${start}_${slug(a.page_name)}_${a.ad_archive_id}_${i + 1}.${ext}`,
    }));
    const cards = s.cards || [];
    const body = text(s.body) || [...new Set(cards.map((c) => text(c.body)).filter(Boolean))].join(' | ');
    const title = text(s.title) || [...new Set(cards.map((c) => text(c.title)).filter(Boolean))].slice(0, 3).join(' / ');
    const until = a.end_date ? a.end_date * 1000 : Date.now();
    return {
      start, end,
      days_running: Math.max(1, Math.round((until - a.start_date * 1000) / 86400000)),
      active: !!a.is_active,
      page: a.page_name,
      library_id: a.ad_archive_id,
      versions: (s.cards || []).length || 1,
      format: s.display_format || '',
      platforms: (a.publisher_platform || []).join(','),
      title,
      body,
      cta: s.cta_text || '',
      link: s.link_url || '',
      ad_url: `https://www.facebook.com/ads/library/?id=${a.ad_archive_id}`,
      files: media.map((m) => m.file).join(' '),
      _media: media,
    };
  }).sort((x, y) => y.start.localeCompare(x.start));
}

export async function downloadMedia(rows, dir, { concurrency = 4, log = console.error } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const jobs = rows.flatMap((r) => r._media);
  let ok = 0, skip = 0, fail = 0, i = 0;
  async function worker() {
    while (i < jobs.length) {
      const { url, file } = jobs[i++];
      const p = path.join(dir, file);
      if (fs.existsSync(p) && fs.statSync(p).size > 0) { skip++; continue; }
      // Meta's CDN is slow and drops some connections partway through.
      let err;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          if (attempt) await new Promise((r) => setTimeout(r, 3000 * attempt));
          const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(120000) });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          fs.writeFileSync(p, Buffer.from(await res.arrayBuffer()));
          err = null;
          break;
        } catch (e) {
          err = e;
          if (/HTTP 4\d\d/.test(e.message)) break; // expired link, retrying won't help
        }
      }
      if (err) { fail++; log(`  failed ${file}: ${err.message.slice(0, 60)}`); }
      else { ok++; log(`  ${ok + skip + fail}/${jobs.length} ${file}`); }
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  log(`  media: ${ok} downloaded, ${skip} already there, ${fail} failed`);
}

// The same video often runs under many ad IDs. Map each file to the first copy
// with identical bytes so it is only transcribed once.
export function dedupe(dir, files) {
  const byHash = new Map();
  const canon = {};
  for (const f of files) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) continue;
    const h = crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex');
    if (!byHash.has(h)) byHash.set(h, f);
    canon[f] = byHash.get(h);
  }
  return canon;
}

const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function writeCsv(rows, file) {
  const cols = Object.keys(rows[0] || {}).filter((k) => !k.startsWith('_'));
  const lines = [cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(','))];
  fs.writeFileSync(file, lines.join('\n') + '\n');
}
