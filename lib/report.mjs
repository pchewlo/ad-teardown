// Outputs: transcripts.md, gallery.html, stats for the teardown, and the teardown itself.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const count = (xs) => Object.entries(xs.reduce((m, x) => ((m[x] = (m[x] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1]);
const first = (s, n = 90) => (s || '').split('\n')[0].slice(0, n);

export function stats(rows) {
  const starts = rows.map((r) => r.start).sort();
  const byMonth = count(rows.map((r) => r.start.slice(0, 7))).sort((a, b) => a[0].localeCompare(b[0]));
  const host = (u) => { try { return new URL(u).hostname + new URL(u).pathname; } catch { return u || '(none)'; } };
  const lines = [
    `- ${rows.length} ads, ${rows.filter((r) => r.active).length} still running, launched ${starts[0]} to ${starts.at(-1)}`,
    `- Formats: ${count(rows.map((r) => r.format || 'unknown')).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    `- Calls to action: ${count(rows.map((r) => r.cta || 'none')).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    `- Pages: ${count(rows.map((r) => r.page)).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    '',
    '**Launched per month**',
    '',
    ...byMonth.map(([m, n]) => `- ${m}: ${n}`),
    '',
    '**Top landing pages**',
    '',
    ...count(rows.map((r) => host(r.link))).slice(0, 8).map(([k, v]) => `- ${k} (${v})`),
    '',
    '**Longest-running ads** (an advertiser keeps paying for what works)',
    '',
    ...[...rows].sort((a, b) => b.days_running - a.days_running).slice(0, 10).map((r) =>
      `- ${r.days_running} days${r.active ? ', still live' : ''} · ${r.format} · ${first(r.title || r.body)} · ${r.ad_url}`),
  ];
  return lines.join('\n');
}

export function transcriptsMd(rows, name) {
  const out = [`# ${name}: ad copy and transcripts`, ''];
  for (const r of rows) {
    out.push(`## ${r.start} · ${r.page} · ${r.days_running} days${r.active ? ' · live' : ''}`, r.ad_url, '');
    if (r.title) out.push(`**Headline:** ${r.title}`, '');
    if (r.body) out.push('**Copy:**', r.body, '');
    if (r.cta || r.link) out.push(`**CTA:** ${r.cta || '-'} → ${r.link || '-'}`, '');
    if (r.files.includes('.mp4')) out.push('**Spoken:**', r.spoken || '(no speech)', '');
    if (r.on_screen_text) out.push('**On screen:**', r.on_screen_text, '');
    out.push('---', '');
  }
  return out.join('\n');
}

export function galleryHtml(rows, name) {
  const data = rows.map(({ _media, ...r }) => ({ ...r, files: r.files.split(' ').filter(Boolean) }));
  const tpl = fs.readFileSync(path.join(ROOT, 'lib/gallery.html'), 'utf8');
  return tpl
    .replaceAll('{{NAME}}', () => name.replace(/[<>&"]/g, ''))
    .replace('{{DATA}}', () => JSON.stringify(data).replace(/</g, '\\u003c'));
}

// Ask Claude Code (`claude -p`) for the written teardown. Falls back to leaving
// the prompt on disk so it can be pasted into any model.
export function teardown(rows, name, outDir, log = console.error) {
  const prompt = fs.readFileSync(path.join(ROOT, 'prompts/teardown.md'), 'utf8').replaceAll('{{NAME}}', () => name);
  const corpus = [...rows].sort((a, b) => b.days_running - a.days_running).map((r) => [
    `### ${r.days_running} days${r.active ? ' (live)' : ''} · ${r.format} · ${r.start}`,
    r.title && `Headline: ${r.title}`,
    r.body && `Copy: ${r.body}`,
    (r.cta || r.link) && `CTA: ${r.cta} → ${r.link}`,
    r.spoken && `Spoken: ${r.spoken}`,
    r.on_screen_text && `On screen: ${r.on_screen_text.slice(0, 800)}`,
  ].filter(Boolean).join('\n')).join('\n\n');
  const input = `${prompt}\n\n## Stats\n\n${stats(rows)}\n\n## Ads, longest-running first\n\n${corpus}`;
  const inputFile = path.join(outDir, 'teardown-prompt.md');
  fs.writeFileSync(inputFile, input);
  // Plain completion: no tools and none of the user's MCP servers, or Claude Code
  // treats it as an agent task and can wander for many minutes.
  const args = ['-p', '--tools', '', '--strict-mcp-config', '--no-session-persistence'];
  if (process.env.AD_TEARDOWN_MODEL) args.push('--model', process.env.AD_TEARDOWN_MODEL);
  const r = spawnSync('claude', args, { input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, cwd: outDir });
  if (r.status !== 0 || !r.stdout?.trim()) {
    log(`  no teardown written: \`claude\` not available. Paste ${inputFile} into any model instead.`);
    return null;
  }
  return r.stdout.trim();
}
