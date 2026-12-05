import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Provider } from './config.ts';

const publisherMarks: Record<string, string> = {
  anthropic: 'claude', 'meta-llama': 'meta', llama: 'meta', nvidia: 'nvidia', google: 'gemini', openai: 'openai', deepseek: 'deepseek',
  'deepseek-ai': 'deepseek', qwen: 'qwen', alibaba: 'qwen', meta: 'meta', mistralai: 'mistral'
};

const bundledMarks = new Map([
  ['openai', 'openai-blossom.svg'],
  ['openrouter', 'openrouter-mark.svg'],
  ['opencode', 'opencode-mark.svg'],
  // Brand marks from Simple Icons (CC0 artwork; the trademarks belong to their owners).
  ...['claude', 'gemini', 'deepseek', 'nvidia', 'ollama', 'meta', 'qwen', 'mistral', 'groq'].map(name => [name, `marks/${name}.svg`] as const)
]);

function markKeys(provider: Provider | 'antigravity', model: string) {
  if (provider === 'ollama') return ['ollama'];
  const id = model.toLowerCase();
  const specific = /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)?$/.test(id) && id.length <= 100
    ? 'model-' + id.replace('/', '--') : '';
  const prefix = id.split('/')[0];
  const publisher = id.includes('/') && Object.hasOwn(publisherMarks, prefix) ? publisherMarks[prefix] : undefined;
  const family = id.match(/^(claude|gemini|deepseek|qwen|mistral)-?/)?.[1] ?? (/^llama/.test(id) ? 'meta' : undefined);
  return [...new Set([specific, publisher || family, provider].filter((name): name is string => Boolean(name)))];
}

function brandDirectory() {
  const root = process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
    : process.platform === 'win32' ? process.env.APPDATA || join(homedir(), 'AppData', 'Roaming')
      : process.env.XDG_CONFIG_HOME || join(homedir(), '.config');
  return process.env.BRIEFROOM_BRAND_DIR || join(root, 'Briefroom', 'brand');
}

async function cleanPng(bytes: Buffer) {
  if (bytes.length > 2_000_000 || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return;
  try {
    return await sharp(bytes, { limitInputPixels: 4_000_000 }).resize(256, 256, {
      fit: 'contain', background: '#00000000'
    }).png().toBuffer();
  } catch {
    return undefined;
  }
}

async function cleanLogo(bytes: Buffer) {
  if (bytes.length > 3_000_000) return;
  try {
    return await sharp(bytes, { limitInputPixels: 12_000_000 }).resize(512, 512, {
      fit: 'contain', background: '#00000000'
    }).png().toBuffer();
  } catch {
    return undefined;
  }
}

let cachedDefaultLogo: Promise<Buffer> | undefined;
let cachedCustom: { dir: string; png: Buffer | null } | undefined;

export async function saveCompanyLogo(bytes: Buffer) {
  const image = await cleanLogo(bytes);
  if (!image) return false;
  const dir = brandDirectory();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temporary = join(dir, randomUUID() + '.tmp');
  try {
    await writeFile(temporary, image, { flag: 'wx', mode: 0o600 });
    await rename(temporary, join(dir, 'company-logo.png'));
  } finally {
    await rm(temporary, { force: true });
  }
  cachedCustom = { dir, png: image };
  return true;
}

export async function clearCompanyLogo() {
  const dir = brandDirectory();
  await rm(join(dir, 'company-logo.png'), { force: true });
  cachedCustom = { dir, png: null };
}

async function resolveCustomLogo(): Promise<Buffer | undefined> {
  const dir = brandDirectory();
  if (cachedCustom?.dir === dir) return cachedCustom.png ?? undefined;
  const loaded = await localMark('company-logo');
  cachedCustom = { dir, png: loaded ?? null };
  return loaded;
}

export async function hasCustomCompanyLogo() {
  return Boolean(await resolveCustomLogo());
}

export async function companyLogo() {
  const custom = await resolveCustomLogo();
  if (custom) return custom;
  return (cachedDefaultLogo ??= readFile(new URL('./briefroom-mark.svg', import.meta.url))
    .then(svg => sharp(svg, { density: 300 }).resize(512, 512, { fit: 'contain', background: '#00000000' }).png().toBuffer()));
}

export async function saveModelMark(provider: Provider, model: string, bytes: Buffer) {
  const image = await cleanPng(bytes);
  if (!image) return false;
  const specific = markKeys(provider, model)[0];
  if (!specific?.startsWith('model-')) return false;
  const dir = brandDirectory();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const temporary = join(dir, randomUUID() + '.tmp');
  try {
    await writeFile(temporary, image, { flag: 'wx', mode: 0o600 });
    await rename(temporary, join(dir, specific + '.png'));
  } finally {
    await rm(temporary, { force: true });
  }
  return true;
}

async function localMark(key: string) {
  try {
    const path = join(brandDirectory(), key + '.png');
    const file = await open(path, 'r');
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 2_000_000) return;
      const bytes = Buffer.alloc(stat.size);
      const { bytesRead } = await file.read(bytes, 0, stat.size, 0);
      if (bytesRead === stat.size) return await cleanPng(bytes);
    } finally {
      await file.close();
    }
  } catch {
    return undefined;
  }
}

export async function providerMark(provider: Provider | 'antigravity', model: string) {
  for (const key of markKeys(provider, model)) {
    const mark = await localMark(key);
    if (mark) return mark;
    const filename = bundledMarks.get(key);
    if (filename) {
      const svg = await readFile(new URL(filename, import.meta.url));
      // Small 24-unit icons are rasterized at a high density so they stay crisp at 256 px.
      return sharp(svg, { density: filename.startsWith('marks/') ? 900 : 72 }).resize(256, 256, { fit: 'contain', background: '#00000000' }).png().toBuffer();
    }
  }
}
