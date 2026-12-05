import { createHash } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';
import { config, modelLabel } from './config.ts';
import type { Provider } from './config.ts';
import { providerMark } from './branding.ts';
import { roles } from './roles.ts';
import type { Role } from './roles.ts';

const dir = join(config.dataDir, 'frames');
const bucket = config.bucket;
const objectKey = (key: string) => `meeting-frames/${key}.png`;
let s3ModulePromise: Promise<{
  client: import('@aws-sdk/client-s3').S3Client;
  PutObjectCommand: typeof import('@aws-sdk/client-s3').PutObjectCommand;
  GetObjectCommand: typeof import('@aws-sdk/client-s3').GetObjectCommand;
  DeleteObjectCommand: typeof import('@aws-sdk/client-s3').DeleteObjectCommand;
}> | undefined;

function getS3() {
  if (!bucket) return undefined;
  return (s3ModulePromise ??= import('@aws-sdk/client-s3').then(mod => ({
    client: new mod.S3Client({}),
    PutObjectCommand: mod.PutObjectCommand,
    GetObjectCommand: mod.GetObjectCommand,
    DeleteObjectCommand: mod.DeleteObjectCommand
  })));
}

export async function saveFrame(key: string, png: Buffer) {
  const s3 = await getS3();
  if (s3) {
    await s3.client.send(new s3.PutObjectCommand({ Bucket: bucket, Key: objectKey(key), Body: png, ContentType: 'image/png' }));
    return;
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, `${key}.png`), png, { mode: 0o600 });
}

export async function readFrame(key: string) {
  const s3 = await getS3();
  if (!s3) return readFile(join(dir, `${key}.png`));
  const result = await s3.client.send(new s3.GetObjectCommand({ Bucket: bucket, Key: objectKey(key) }));
  return Buffer.from(await result.Body!.transformToByteArray());
}

export async function deleteFrame(key: string) {
  const s3 = await getS3();
  if (s3) {
    await s3.client.send(new s3.DeleteObjectCommand({ Bucket: bucket, Key: objectKey(key) }));
    return;
  }
  try { await unlink(join(dir, `${key}.png`)); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
}

export function frameFingerprint(png: Buffer) {
  return createHash('sha256').update(png).digest('hex');
}

export function miniature(png: Buffer) {
  return sharp(png, { limitInputPixels: 4_000_000 }).resize(48, 27, { fit: 'fill' }).greyscale().raw().toBuffer();
}

const xml = (s: string) => s.replace(/[<>&"]/g, ch => ({'<':'&lt;', '>':'&gt;', '&':'&amp;', '"':'&quot;'})[ch]!);

export async function tileJpeg(name: string, provider: Provider, model: string, capturing: boolean, role?: Role) {
  const mark = await providerMark(provider, model)
    ?? await readFile(new URL('./briefroom-mark.svg', import.meta.url));
  const logo = await sharp(mark).resize(168, 168, { fit: 'contain', background: '#00000000' }).png().toBuffer();
  const label = modelLabel(provider, model).slice(0, 56);
  const modelLine = ['openrouter', 'groq', 'nvidia', 'opencode'].includes(provider)
    ? label + ' via ' + config.providers[provider].name : label;
  const bot = name.slice(0, 50);
  const roleLine = (role && Object.hasOwn(roles, role) ? roles[role].name + ' · ' : '') + modelLine;
  const fit = (value: string, max: number) => Math.min(max, Math.floor(820 / (Math.max(1, [...value].length) * .6)));
  const pill = capturing
    ? { fill: '#1E8E3E', text: 'AI assistant · Listening with consent', width: 600 }
    : { fill: '#3C4043', text: 'AI assistant · Capture off', width: 460 };
  // Google-colored glows behind a glass card, with the provider's logo inside a four-color ring.
  const svg = `<svg width="1280" height="720" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0B1020"/><stop offset="1" stop-color="#18213A"/></linearGradient>
    <filter id="blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="70"/></filter>
    <linearGradient id="glass" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff" stop-opacity=".16"/><stop offset="1" stop-color="#ffffff" stop-opacity=".05"/></linearGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#bg)"/>
  <g filter="url(#blur)" opacity=".55">
    <circle cx="250" cy="170" r="190" fill="#4285F4"/><circle cx="1060" cy="150" r="170" fill="#EA4335"/>
    <circle cx="1040" cy="600" r="190" fill="#34A853"/><circle cx="230" cy="610" r="160" fill="#FBBC04"/>
  </g>
  <rect x="250" y="62" width="780" height="596" rx="56" fill="url(#glass)" stroke="#ffffff" stroke-opacity=".22" stroke-width="2"/>
  <g fill="none" stroke-width="10" stroke-linecap="round" transform="rotate(-90 640 236)">
    <circle cx="640" cy="236" r="140" stroke="#4285F4" stroke-dasharray="190 690"/>
    <circle cx="640" cy="236" r="140" stroke="#EA4335" stroke-dasharray="190 690" stroke-dashoffset="-220"/>
    <circle cx="640" cy="236" r="140" stroke="#FBBC04" stroke-dasharray="190 690" stroke-dashoffset="-440"/>
    <circle cx="640" cy="236" r="140" stroke="#34A853" stroke-dasharray="190 690" stroke-dashoffset="-660"/>
  </g>
  <rect x="528" y="124" width="224" height="224" rx="64" fill="#ffffff"/>
  <g font-family="-apple-system, 'SF Pro Display', 'Segoe UI', Helvetica, Arial, sans-serif" text-anchor="middle">
    <text x="640" y="452" font-size="${fit(bot, 62)}" font-weight="700" fill="#fff">${xml(bot)}</text>
    <text x="640" y="508" font-size="${fit(roleLine, 36)}" font-weight="500" fill="#C8D7FF">${xml(roleLine)}</text>
    <rect x="${640 - pill.width / 2}" y="552" width="${pill.width}" height="62" rx="31" fill="${pill.fill}"/>
    <circle cx="${640 - pill.width / 2 + 36}" cy="583" r="9" fill="${capturing ? '#A8F0C0' : '#9AA0A6'}"/>
    <text x="${640 - pill.width / 2 + 62}" y="594" font-size="29" font-weight="600" fill="#fff" text-anchor="start">${pill.text}</text>
  </g></svg>`;
  return sharp(Buffer.from(svg)).composite([{ input: logo, left: 556, top: 152 }]).jpeg({ quality: 90 }).toBuffer();
}
