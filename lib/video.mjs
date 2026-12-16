// Speech (faster-whisper via uv) and on-screen text (Vision OCR, macOS) for each unique video.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const has = (cmd) => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0;

function run(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'inherit'], ...opts });
    let out = '';
    p.stdout?.on('data', (d) => (out += d));
    p.on('close', (code) => resolve({ code, out }));
  });
}

export async function transcribe(mediaDir, files, outJson, log = console.error) {
  if (!files.length) return {};
  if (!has('uv')) {
    log('  skipping speech: install uv (https://docs.astral.sh/uv/) to transcribe videos');
    return fs.existsSync(outJson) ? JSON.parse(fs.readFileSync(outJson, 'utf8')) : {};
  }
  log(`  transcribing ${files.length} videos with Whisper (slow on CPU, resumable)`);
  await run('uv', ['run', '--quiet', '--with', 'faster-whisper', '--with', 'av<14', 'python', '-I',
    path.join(ROOT, 'scripts/transcribe.py'), mediaDir, outJson, ...files], { stdio: ['ignore', 'inherit', 'inherit'] });
  return fs.existsSync(outJson) ? JSON.parse(fs.readFileSync(outJson, 'utf8')) : {};
}

function ocrBinary(log) {
  if (process.platform !== 'darwin') return null;
  const bin = path.join(ROOT, '.cache/ocr');
  if (fs.existsSync(bin)) return bin;
  if (!has('swiftc')) return null;
  log('  building the OCR helper (one time)');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  const r = spawnSync('swiftc', ['-O', path.join(ROOT, 'scripts/ocr.swift'), '-o', bin], { stdio: 'ignore' });
  return r.status === 0 ? bin : null;
}

export async function ocr(mediaDir, files, outDir, log = console.error) {
  const bin = ocrBinary(log);
  if (!bin) {
    log('  skipping on-screen text: needs macOS with Xcode command line tools');
    return {};
  }
  fs.mkdirSync(outDir, { recursive: true });
  const result = {};
  const todo = [...files];
  let done = 0;
  async function worker() {
    while (todo.length) {
      const f = todo.shift();
      const cached = path.join(outDir, `${f}.txt`);
      if (!fs.existsSync(cached)) {
        const { out } = await run(bin, [path.join(mediaDir, f)], { stdio: ['ignore', 'pipe', 'ignore'] });
        fs.writeFileSync(cached, out.trim());
      }
      result[f] = fs.readFileSync(cached, 'utf8').trim();
      log(`  on-screen ${++done}/${files.length} ${f}`);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, os.cpus().length) }, worker));
  return result;
}
