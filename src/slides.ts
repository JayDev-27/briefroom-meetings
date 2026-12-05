import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import sharp from 'sharp';
import type { OverlayOptions } from 'sharp';
import { companyLogo } from './branding.ts';
import { config } from './config.ts';

const execFileAsync = promisify(execFile);

export interface SlideInfo {
  index: number;
  title: string;
  bullets: string[];
  notes: string;
  file: string;
}

export interface DeckState {
  slides: SlideInfo[];
  current: number;
}

const xmlEsc = (s: string) => s.replace(/[<>&"]/g, ch => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[ch]!);

function deckDir(meetingId: string) {
  return join(config.dataDir, 'slides', meetingId);
}

function pdfSwiftPath() {
  const fromCwd = resolve('native/macos/pdf-slides.swift');
  return existsSync(fromCwd) ? fromCwd : resolve(new URL('../native/macos/pdf-slides.swift', import.meta.url).pathname);
}

let compilePdfPromise: Promise<string> | undefined;
async function ensurePdfHelper(): Promise<string> {
  if (process.platform !== 'darwin') throw new Error('PDF slide rendering uses macOS PDFKit. Upload PNG/JPEG/PPTX or Markdown slides on this OS.');
  if (compilePdfPromise) return compilePdfPromise;
  compilePdfPromise = (async () => {
    const src = pdfSwiftPath();
    const binDir = join(config.dataDir, 'bin');
    const bin = join(binDir, 'briefroom-pdf');
    await mkdir(binDir, { recursive: true, mode: 0o700 });
    let rebuild = !existsSync(bin);
    if (!rebuild) {
      const [s, b] = await Promise.all([stat(src), stat(bin)]);
      rebuild = s.mtimeMs > b.mtimeMs;
    }
    if (rebuild) {
      await execFileAsync('/usr/bin/swiftc', ['-O', '-framework', 'AppKit', '-framework', 'PDFKit', src, '-o', bin], { timeout: 90_000 });
    }
    return bin;
  })();
  try { return await compilePdfPromise; }
  finally { compilePdfPromise = undefined; }
}

function wrapLines(text: string, maxChars: number, maxLines: number): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    if ((line ? line.length + 1 : 0) + w.length > maxChars) {
      if (line) lines.push(line);
      line = w.slice(0, maxChars);
      if (lines.length >= maxLines) break;
    } else {
      line = line ? `${line} ${w}` : w;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  return lines;
}

export async function renderSlidePng(opts: {
  index: number;
  total?: number;
  title: string;
  bullets: string[];
  embeddedImage?: Buffer;
}): Promise<Buffer> {
  const logo = await companyLogo();
  const logoSmall = await sharp(logo).resize(36, 36, { fit: 'contain', background: '#00000000' }).png().toBuffer();

  const titleLines = wrapLines(opts.title || `Slide ${opts.index}`, 34, 2);
  const bulletList = opts.bullets.slice(0, 7);
  const hasImage = Boolean(opts.embeddedImage);
  const textMaxChars = hasImage ? 38 : 66;

  let y = 138;
  const titleSvg = titleLines.map((line, i) => {
    const py = y + i * 54;
    return `<text x="72" y="${py}" font-size="44" font-weight="700" fill="#1C1917" letter-spacing="-1">${xmlEsc(line)}</text>`;
  }).join('\n');
  y += titleLines.length * 54 + 28;

  const bulletsSvg: string[] = [];
  for (const item of bulletList) {
    const wrapped = wrapLines(item, textMaxChars, 3);
    wrapped.forEach((w, idx) => {
      if (y > 625) return;
      if (idx === 0) {
        bulletsSvg.push(`<circle cx="82" cy="${y - 8}" r="4.5" fill="#1C1917"/>`);
      }
      bulletsSvg.push(`<text x="104" y="${y}" font-size="25" font-weight="450" fill="#3F3B36">${xmlEsc(w)}</text>`);
      y += 34;
    });
    y += 12;
  }

  const pageLabel = opts.total ? `${opts.index} / ${opts.total}` : `${opts.index}`;
  const svg = `<svg width="1280" height="720" xmlns="http://www.w3.org/2000/svg">
  <rect width="1280" height="720" fill="#FBF9F5"/>
  <rect x="36" y="36" width="1208" height="648" rx="22" fill="#FFFFFF" stroke="#E5E0D8" stroke-width="2"/>
  <line x1="72" y1="636" x2="1208" y2="636" stroke="#EFECE6" stroke-width="1.5"/>
  <g font-family="-apple-system, 'SF Pro Display', 'Segoe UI', Helvetica, Arial, sans-serif">
    ${titleSvg}
    ${bulletsSvg.join('\n    ')}
    <text x="122" y="666" font-size="18" font-weight="600" fill="#6B665E">Briefroom Presentation</text>
    <text x="1208" y="666" font-size="18" font-weight="600" fill="#6B665E" text-anchor="end">${xmlEsc(pageLabel)}</text>
  </g>
</svg>`;

  const composites: OverlayOptions[] = [{ input: logoSmall, left: 74, top: 642 }];
  if (opts.embeddedImage) {
    try {
      const media = await sharp(opts.embeddedImage, { limitInputPixels: 16_000_000 })
        .resize(470, 410, { fit: 'inside', withoutEnlargement: true })
        .png()
        .toBuffer();
      composites.push({ input: media, left: 742, top: 182 });
    } catch { /* ignore unreadable embedded image */ }
  }
  return sharp(Buffer.from(svg)).composite(composites).png().toBuffer();
}

const PPTX_PARSER = `
import json, re, sys, zipfile, xml.etree.ElementTree as ET
path = sys.argv[1]
ns = {
  'p': 'http://schemas.openxmlformats.org/presentationml/2006/main',
  'a': 'http://schemas.openxmlformats.org/drawingml/2006/main',
  'r': 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
}
def texts(elem):
  out = []
  for p in elem.findall('.//a:p', ns):
    t = ''.join(x.text or '' for x in p.findall('.//a:t', ns)).strip()
    if t:
      out.append(t)
  return out

slides = []
with zipfile.ZipFile(path, 'r') as z:
  names = set(z.namelist())
  ordered = []
  if 'ppt/presentation.xml' in names and 'ppt/_rels/presentation.xml.rels' in names:
    rel_root = ET.fromstring(z.read('ppt/_rels/presentation.xml.rels'))
    rel_map = {r.attrib['Id']: r.attrib['Target'] for r in rel_root if 'Id' in r.attrib and 'Target' in r.attrib}
    pres = ET.fromstring(z.read('ppt/presentation.xml'))
    for sld in pres.findall('.//p:sldId', ns):
      rid = sld.attrib.get('{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id')
      if rid and rid in rel_map:
        target = rel_map[rid].lstrip('/')
        if not target.startswith('ppt/'):
          target = 'ppt/' + target
        ordered.append(target)
  if not ordered:
    ordered = sorted([n for n in names if re.match(r'^ppt/slides/slide\\d+\\.xml$', n)],
                     key=lambda s: int(re.findall(r'\\d+', s)[-1]))
  for idx, sname in enumerate(ordered[:40], start=1):
    if sname not in names:
      continue
    root = ET.fromstring(z.read(sname))
    paras = texts(root)
    title = paras[0] if paras else f'Slide {idx}'
    bullets = paras[1:9] if len(paras) > 1 else []
    media_b64 = None
    rels_name = sname.replace('ppt/slides/', 'ppt/slides/_rels/') + '.rels'
    if rels_name in names:
      rroot = ET.fromstring(z.read(rels_name))
      for r in rroot:
        t = r.attrib.get('Target', '')
        if '../media/' in t:
          mpath = 'ppt/' + t.split('../', 1)[1]
          if mpath in names and any(mpath.lower().endswith(ext) for ext in ('.png', '.jpg', '.jpeg', '.webp')):
            import base64
            raw = z.read(mpath)
            if len(raw) <= 6_000_000:
              media_b64 = base64.b64encode(raw).decode('ascii')
              break
    slides.append({'index': idx, 'title': title[:120], 'bullets': [b[:220] for b in bullets], 'media': media_b64})
print(json.dumps(slides))
`;

async function parsePptx(pptxPath: string): Promise<{ index: number; title: string; bullets: string[]; media?: string }[]> {
  const { stdout } = await execFileAsync('/usr/bin/python3', ['-c', PPTX_PARSER, pptxPath], {
    timeout: 25_000,
    maxBuffer: 25_000_000
  });
  return JSON.parse(stdout);
}

async function saveDeckMeta(meetingId: string, state: DeckState) {
  const dir = deckDir(meetingId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(join(dir, 'deck.json'), JSON.stringify(state), { mode: 0o600 });
}

export async function getDeck(meetingId: string): Promise<DeckState> {
  try {
    const raw = await readFile(join(deckDir(meetingId), 'deck.json'), 'utf8');
    const parsed = JSON.parse(raw) as DeckState;
    if (Array.isArray(parsed?.slides)) return parsed;
  } catch { /* no deck yet */ }
  return { slides: [], current: 0 };
}

export async function readSlidePng(meetingId: string, index: number): Promise<Buffer | undefined> {
  const deck = await getDeck(meetingId);
  const slide = deck.slides.find(s => s.index === index);
  if (!slide) return undefined;
  try {
    return await readFile(join(deckDir(meetingId), slide.file));
  } catch {
    return undefined;
  }
}

export async function setActiveSlide(meetingId: string, index: number): Promise<DeckState> {
  const deck = await getDeck(meetingId);
  if (!deck.slides.length) return deck;
  const clamped = Math.max(1, Math.min(deck.slides.length, Math.trunc(index)));
  deck.current = clamped;
  await saveDeckMeta(meetingId, deck);
  return deck;
}

export async function clearDeck(meetingId: string) {
  await rm(deckDir(meetingId), { recursive: true, force: true }).catch(() => {});
}

export async function createSlide(meetingId: string, input: { title: string; bullets: string[]; notes?: string }): Promise<{ deck: DeckState; slide: SlideInfo }> {
  const deck = await getDeck(meetingId);
  if (deck.slides.length >= 40) throw new Error('Maximum 40 slides per meeting.');
  const dir = deckDir(meetingId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const index = deck.slides.length + 1;
  const file = `slide-${String(index).padStart(3, '0')}.png`;
  const title = input.title.trim().slice(0, 120) || `Slide ${index}`;
  const bullets = input.bullets.map(b => b.trim().slice(0, 220)).filter(Boolean).slice(0, 7);
  const png = await renderSlidePng({ index, total: index, title, bullets });
  await writeFile(join(dir, file), png, { mode: 0o600 });
  const slide: SlideInfo = { index, title, bullets, notes: (input.notes ?? '').trim().slice(0, 600), file };
  deck.slides.push(slide);
  deck.current = index;
  await saveDeckMeta(meetingId, deck);
  return { deck, slide };
}

export async function importDeck(meetingId: string, filename: string, bytes: Buffer): Promise<DeckState> {
  if (!bytes.length || bytes.length > 25_000_000) throw new Error('Presentation file must be under 25 MB.');
  const ext = extname(filename).toLowerCase();
  const dir = deckDir(meetingId);
  await rm(dir, { recursive: true, force: true }).catch(() => {});
  await mkdir(dir, { recursive: true, mode: 0o700 });

  const slides: SlideInfo[] = [];

  if (ext === '.pdf') {
    const tmpPdf = join(dir, `upload-${randomUUID()}.pdf`);
    await writeFile(tmpPdf, bytes, { mode: 0o600 });
    try {
      const bin = await ensurePdfHelper();
      const { stdout } = await execFileAsync(bin, [tmpPdf, dir], { timeout: 60_000, maxBuffer: 5_000_000 });
      const parsed = JSON.parse(stdout) as { index: number; file: string; title: string; text: string }[];
      for (const item of parsed) {
        slides.push({ index: item.index, title: item.title, bullets: item.text ? [item.text.slice(0, 220)] : [], notes: '', file: item.file });
      }
    } finally {
      await rm(tmpPdf, { force: true }).catch(() => {});
    }
  } else if (ext === '.pptx') {
    const tmpPptx = join(dir, `upload-${randomUUID()}.pptx`);
    await writeFile(tmpPptx, bytes, { mode: 0o600 });
    try {
      const parsed = await parsePptx(tmpPptx);
      const total = parsed.length;
      for (const item of parsed) {
        const file = `slide-${String(item.index).padStart(3, '0')}.png`;
        const png = await renderSlidePng({
          index: item.index,
          total,
          title: item.title,
          bullets: item.bullets,
          embeddedImage: item.media ? Buffer.from(item.media, 'base64') : undefined
        });
        await writeFile(join(dir, file), png, { mode: 0o600 });
        slides.push({ index: item.index, title: item.title, bullets: item.bullets, notes: '', file });
      }
    } finally {
      await rm(tmpPptx, { force: true }).catch(() => {});
    }
  } else if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
    const png = await sharp(bytes, { limitInputPixels: 16_000_000 })
      .resize(1280, 720, { fit: 'contain', background: '#FBF9F5' })
      .png()
      .toBuffer();
    const file = 'slide-001.png';
    await writeFile(join(dir, file), png, { mode: 0o600 });
    slides.push({ index: 1, title: filename.replace(/\.[^.]+$/, '') || 'Slide 1', bullets: [], notes: '', file });
  } else if (['.md', '.txt'].includes(ext)) {
    const sections = bytes.toString('utf8').split(/\n---+\n|\r\n---+\r\n/).map(s => s.trim()).filter(Boolean).slice(0, 40);
    const total = sections.length;
    for (let i = 0; i < total; i++) {
      const lines = sections[i].split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      const title = (lines[0] ?? `Slide ${i + 1}`).replace(/^#+\s*/, '').slice(0, 120);
      const bullets = lines.slice(1).map(l => l.replace(/^[-*•]\s*/, '')).slice(0, 7);
      const index = i + 1;
      const file = `slide-${String(index).padStart(3, '0')}.png`;
      const png = await renderSlidePng({ index, total, title, bullets });
      await writeFile(join(dir, file), png, { mode: 0o600 });
      slides.push({ index, title, bullets, notes: '', file });
    }
  } else {
    throw new Error('Upload a .pptx, .pdf, .md, .png, or .jpg presentation.');
  }

  if (!slides.length) throw new Error('No slides could be extracted from that file.');
  const state: DeckState = { slides, current: 1 };
  await saveDeckMeta(meetingId, state);
  return state;
}
