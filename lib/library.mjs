// Meta Ad Library, logged out. The page embeds the first ~30 results as JSON and
// only paginates for signed-in users, so we narrow the date range until each
// window fits under that cap.
import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE = 'https://www.facebook.com/ads/library/?ad_type=all&country=ALL';
const CAP = 28; // a window returning this many is probably truncated
const DAY = 86400000;
const iso = (t) => new Date(t).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Meta serves an empty page to the default HeadlessChrome user agent.
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36';

function collectAds(node, acc) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) return node.forEach((x) => collectAds(x, acc));
  if (node.ad_archive_id && node.snapshot) acc.set(node.ad_archive_id, node);
  for (const k in node) collectAds(node[k], acc);
}

export class Library {
  constructor({ country = 'ALL', log = console.error } = {}) {
    this.base = BASE.replace('country=ALL', `country=${country}`);
    this.log = log;
  }

  async browser() {
    if (!this.b) {
      this.b = await chromium.launch({ headless: true });
      this.ctx = await this.b.newContext({ locale: 'en-GB', userAgent: UA, viewport: { width: 1400, height: 1000 } });
    }
    return this.ctx;
  }

  async close() {
    try { await this.b?.close(); } catch {}
    this.b = null;
  }

  // Load one Ad Library URL and return { ads, results, html }.
  async load(url) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const page = await (await this.browser()).newPage();
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
        await page.waitForTimeout(7000);
        const ads = new Map();
        const blobs = await page.$$eval('script[type="application/json"]', (els) => els.map((e) => e.textContent));
        for (const s of blobs) { try { collectAds(JSON.parse(s), ads); } catch {} }
        const text = await page.evaluate(() => document.body?.innerText || '');
        const html = await page.content();
        await page.close();
        const m = text.match(/~?([\d,]+) results?/);
        return { ads, results: m ? +m[1].replace(/,/g, '') : 0, html };
      } catch (e) {
        this.log(`  retry: ${e.message.slice(0, 80)}`);
        await this.close();
        await sleep(5000);
      }
    }
    return { ads: new Map(), results: -1, html: '' };
  }

  // Advertiser pages whose ads mention the phrase, most ads first.
  async findPages(query) {
    const url = `${this.base}&active_status=all&media_type=all&search_type=keyword_exact_phrase&q=${encodeURIComponent(`"${query}"`)}`;
    let ads = new Map(), html = '';
    // An empty first answer is usually throttling, not a brand with no ads.
    for (let attempt = 0; attempt < 3 && !ads.size; attempt++) {
      if (attempt) await sleep(10000);
      ({ ads, html } = await this.load(url));
    }
    const pages = new Map();
    const bump = (id, name) => {
      const p = pages.get(id) || { id, name, ads: 0 };
      p.ads++; pages.set(id, p);
    };
    for (const a of ads.values()) bump(a.page_id, a.page_name);
    if (!pages.size) {
      for (const x of html.matchAll(/"page_id":"(\d+)"[^{}]{0,400}?"page_name":"([^"]+)"/g)) bump(x[1], x[2]);
    }
    return [...pages.values()].sort((a, b) => b.ads - a.ads);
  }

  // Every ad a page has run between two dates. `cache` is a JSON file that makes
  // the scrape resumable, since Meta starts refusing requests after a while.
  async pageAds(pageId, { from = '2018-01-01', to = iso(Date.now() + DAY), cache } = {}) {
    const base = `${this.base}&search_type=page&view_all_page_id=${pageId}`;
    const all = new Map(cache && fs.existsSync(cache)
      ? JSON.parse(fs.readFileSync(cache, 'utf8')).map((a) => [a.ad_archive_id, a]) : []);
    const queue = [[+new Date(from), +new Date(to), '']];
    while (queue.length) {
      const [a, z, extra] = queue.shift();
      const { ads, results } = await this.load(`${base}&start_date[min]=${iso(a)}&start_date[max]=${iso(z)}${extra || '&active_status=all&media_type=all'}`);
      const before = all.size;
      for (const [k, v] of ads) all.set(k, v);
      this.log(`  ${iso(a)} → ${iso(z)} ${extra || ''} results ${results}, got ${ads.size}, new ${all.size - before}, total ${all.size}`);
      if (cache) fs.writeFileSync(cache, JSON.stringify([...all.values()]));
      if (ads.size >= CAP) {
        if (z - a >= 2 * DAY) {
          // Split in two with a one-day overlap: start_date filters are fuzzy at the edges.
          const mid = a + Math.floor((z - a) / DAY / 2) * DAY;
          queue.unshift([a, mid, extra], [mid, z, extra]);
        } else if (!extra) {
          for (const media of ['image', 'video', 'meme', 'none'])
            for (const status of ['active', 'inactive'])
              queue.unshift([a, z, `&media_type=${media}&active_status=${status}`]);
        } else {
          this.log(`  ! still capped on ${iso(a)} ${extra}; some ads from that day are missing`);
        }
      }
      await sleep(2500);
    }
    return [...all.values()];
  }
}
