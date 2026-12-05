import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';
import { localLoopbackUrl } from '../src/config.ts';
import { cleanTranscript } from '../src/stt.ts';

function fakeBackendServices() {
  let transcribeCount = 0;
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    res.setHeader('Content-Type', 'application/json');

    if (req.url === '/v1/audio/transcriptions' && req.method === 'POST') {
      transcribeCount++;
      const text = transcribeCount === 1
        ? 'Ravi will ship the login fix by Friday.'
        : transcribeCount === 2
          ? 'Flushed before pause.'
          : 'Confirm we are testing on Google Meet cleanly.';
      return res.end(JSON.stringify({ text }));
    }

    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      const parsed = JSON.parse(body.toString('utf8'));
      const rawContent = parsed.messages[1].content;
      const textPart = typeof rawContent === 'string'
        ? rawContent
        : rawContent.find((part: { type: string; text?: string }) => part.type === 'text')?.text ?? '{}';
      const evidence = JSON.parse(textPart).evidence as { id: number; kind: string; text: string }[];
      const ids = evidence.map(item => item.id);
      return res.end(JSON.stringify({
        model: 'llama3.2',
        usage: { prompt_tokens: 12, completion_tokens: 18 },
        choices: [{
          message: {
            content: JSON.stringify({
              summary: evidence.filter(item => item.kind === 'transcript').map(item => item.text).join(' | '),
              decisions: [{ text: 'Proceed with local on-device capture.', owner: '', due: '', sources: ids.slice(0, 2) }],
              actions: [{ text: 'Ship the login fix', owner: 'Ravi', due: 'Friday', sources: ids.slice(0, 1) }],
              dependencies: [],
              questions: []
            })
          }
        }]
      }));
    }

    res.statusCode = 404;
    res.end('{}');
  });
  return { server, count: () => transcribeCount };
}

function makeSilentWav(seconds = 0.5): Buffer {
  const samples = Math.floor(16_000 * seconds);
  const dataBytes = samples * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(16_000, 24);
  buf.writeUInt32LE(32_000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(dataBytes, 40);
  return buf;
}

test('STT utilities filter Whisper silence hallucinations and enforce loopback URLs', () => {
  assert.equal(cleanTranscript('  [BLANK_AUDIO]  '), '');
  assert.equal(cleanTranscript('(music)'), '');
  assert.equal(cleanTranscript('Hello [SILENCE]   world!'), 'Hello world!');
  assert.equal(localLoopbackUrl('http://127.0.0.1:8080/', 'LOCAL_WHISPER_URL'), 'http://127.0.0.1:8080');
  assert.throws(() => localLoopbackUrl('https://remote.example.com', 'LOCAL_WHISPER_URL'), /loopback/);
});

test('live local capture enforces consent, transcribes audio, captures frames, pauses/resumes, and builds a plan', { timeout: 30_000 }, async () => {
  const fake = fakeBackendServices();
  await new Promise<void>(resolve => fake.server.listen(0, '127.0.0.1', resolve));
  const fakeUrl = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  const dir = await mkdtemp(join(tmpdir(), 'briefroom-local-capture-'));
  const password = 'a-long-local-test-password-123';

  const wavFixture = join(dir, 'sample.wav');
  const pngFixture = join(dir, 'sample.png');
  await writeFile(wavFixture, makeSilentWav(0.5));
  await writeFile(pngFixture, await sharp({ create: { width: 120, height: 80, channels: 4, background: '#1A73E8' } }).png().toBuffer());

  const fakeCapture = join(dir, 'fake-capture.mjs');
  await writeFile(fakeCapture, `#!/usr/bin/env node
import { copyFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
const out = args[args.indexOf('--out') + 1];
const screen = args[args.indexOf('--screen') + 1] === '1';
let seq = 0;
console.log(JSON.stringify({ type: 'ready', screen, mic: true, system: true }));
const w1 = join(out, 'mic-00001.wav');
copyFileSync(${JSON.stringify(wavFixture)}, w1);
console.log(JSON.stringify({ type: 'audio', speaker: 'You', path: w1, start: 1.5, duration: 2.0 }));
if (screen) {
  const f1 = join(out, 'frame-00001.png');
  copyFileSync(${JSON.stringify(pngFixture)}, f1);
  console.log(JSON.stringify({ type: 'frame', path: f1, seconds: 2.0 }));
}
process.on('SIGTERM', () => {
  seq++;
  const w2 = join(out, 'sys-flush-' + seq + '.wav');
  copyFileSync(${JSON.stringify(wavFixture)}, w2);
  console.log(JSON.stringify({ type: 'audio', speaker: 'Call audio', path: w2, start: 4.0, duration: 1.2 }));
  console.log(JSON.stringify({ type: 'stopped' }));
  process.exit(0);
});
setInterval(() => {}, 10_000);
`);
  await chmod(fakeCapture, 0o755);

  const child = spawn(process.execPath, ['src/server.ts'], {
    env: {
      ...process.env,
      APP_MODE: 'live',
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: dir,
      DATABASE_URL: '',
      BRIEFROOM_BRAND_DIR: join(dir, 'brand'),
      BRIEFROOM_CAPTURE_CMD: fakeCapture,
      APP_PASSWORD: password,
      LOCAL_UI_ORIGIN: '',
      LOCAL_WHISPER_URL: fakeUrl,
      OLLAMA_ENABLED: 'true',
      OLLAMA_URL: fakeUrl,
      OLLAMA_VISION: 'true',
      OPENROUTER_API_KEY: '',
      NVIDIA_API_KEY: '',
      ANTHROPIC_API_KEY: '',
      OPENAI_API_KEY: '',
      GROQ_API_KEY: ''
    }
  });
  let errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });

  try {
    const base = await new Promise<string>((resolve, reject) => {
      child.stdout.on('data', chunk => {
        const url = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
        if (url) resolve(url);
      });
      child.once('exit', code => reject(new Error(`Server exited (${code}): ${errors}`)));
    });
    const auth = 'Basic ' + Buffer.from(`organizer:${password}`).toString('base64');
    const request = (path: string, method = 'GET', body?: object) => fetch(base + path, {
      method,
      body: body ? JSON.stringify(body) : undefined,
      headers: { Authorization: auth, ...(body ? { 'Content-Type': 'application/json' } : {}) }
    });
    const waitFor = async (path: string, done: (data: any) => boolean) => {
      for (let n = 0; n < 40; n++) {
        const data = await (await request(path)).json();
        if (done(data)) return data;
        await delay(250);
      }
      const last = await (await request(path)).json();
      throw new Error(`Timed out waiting on ${path}: ${JSON.stringify(last)} ${errors}`);
    };

    const settings = await (await request('/api/config')).json();
    assert.equal(settings.bot.backend, 'room');
    assert.equal(settings.bot.camera, true);
    assert.equal(settings.stt.ready, true);
    assert.equal(settings.stt.backend, 'local-http');
    assert(settings.platforms.every((p: { available: boolean }) => p.available));

    const create = await request('/api/meetings', 'POST', {
      provider: 'ollama',
      role: 'qa',
      url: 'https://meet.google.com/rhr-yuhj-zvc',
      screen: true
    });
    assert.equal(create.status, 201);
    const created = await create.json();
    assert.equal(created.status, 'ready');
    assert.equal(created.platform, 'meet');
    assert.equal(created.meeting_url, 'https://meet.google.com/rhr-yuhj-zvc');

    const path = '/api/meetings/' + created.id;
    assert.equal((await request(path + '/start', 'POST', {})).status, 400);
    assert.equal((await (await request(path)).json()).evidence.length, 0);

    assert.equal((await request(path + '/start', 'POST', { consent: true })).status, 200);
    const started = await waitFor(path, data => data.evidence.length >= 2);
    assert(started.evidence.some((e: { kind: string; speaker: string }) => e.kind === 'transcript' && e.speaker === 'You'));
    assert(started.evidence.some((e: { kind: string }) => e.kind === 'frame'));

    assert.equal((await request(path + '/pause', 'POST', {})).status, 200);
    const paused = await waitFor(path, data => data.meeting.status === 'paused' && data.evidence.length >= 3);
    assert(paused.evidence.some((e: { speaker: string; content: string }) => e.speaker === 'Call audio' && e.content.includes('Flushed before pause')));
    assert.deepEqual(await readdir(join(dir, 'capture')).catch(() => []), []);

    assert.equal((await request(path + '/resume', 'POST', { consent: true })).status, 200);
    assert.equal((await request(path + '/end', 'POST', {})).status, 200);

    const done = await waitFor(path, data => ['complete', 'failed'].includes(data.meeting.status));
    assert.equal(done.meeting.status, 'complete', JSON.stringify(done.meeting.notice));
    assert.equal(done.meeting.draft.actions[0].owner, 'Ravi');
    assert(done.meeting.draft.actions[0].sources.length > 0);

    // Optional URL also works for Discord without any bot
    const noUrl = await request('/api/meetings', 'POST', { provider: 'ollama', platform: 'discord', screen: false });
    assert.equal(noUrl.status, 201);
    const noUrlData = await noUrl.json();
    assert.equal(noUrlData.platform, 'discord');
    assert.equal(noUrlData.meeting_url, null);
  } finally {
    if (child.exitCode === null) {
      const ended = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGTERM');
      await ended;
    }
    fake.server.close();
    await rm(dir, { recursive: true, force: true });
  }
});
