import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import sharp from 'sharp';
import WebSocket from 'ws';

const execFileAsync = promisify(execFile);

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

function fakeAiBackend() {
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString('utf8');
    res.setHeader('Content-Type', 'application/json');

    if (req.url === '/v1/audio/transcriptions' && req.method === 'POST') {
      return res.end(JSON.stringify({
        text: 'Hey Briefroom, please create a slide for Launch Milestones and assign testing to Sam.'
      }));
    }

    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      const parsed = JSON.parse(body);
      const sys = String(parsed.messages?.[0]?.content ?? '');
      if (sys.includes('"tool"')) {
        return res.end(JSON.stringify({
          model: 'llama3.2',
          usage: { prompt_tokens: 20, completion_tokens: 25 },
          choices: [{
            message: {
              content: JSON.stringify({
                reply: 'I created the Launch Milestones slide and put it on screen.',
                tool: {
                  name: 'create_slide',
                  args: { title: 'Launch Milestones', bullets: ['Finalize Q1 checklist', 'Assign testing to Sam'] }
                }
              })
            }
          }]
        }));
      }
      const rawContent = parsed.messages[1].content;
      const textPart = typeof rawContent === 'string'
        ? rawContent
        : rawContent.find((part: { type: string; text?: string }) => part.type === 'text')?.text ?? '{}';
      const evidence = JSON.parse(textPart).evidence as { id: number }[];
      const ids = evidence.map(e => e.id).slice(0, 2);
      return res.end(JSON.stringify({
        model: 'llama3.2',
        usage: { prompt_tokens: 15, completion_tokens: 20 },
        choices: [{
          message: {
            content: JSON.stringify({
              summary: 'Launch milestones presented and assigned.',
              decisions: [{ text: 'Proceed with Launch Milestones deck.', owner: '', due: '', sources: ids }],
              actions: [{ text: 'Run launch testing', owner: 'Sam', due: 'Friday', sources: ids }],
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
  return server;
}

test('self-hosted WebRTC room supports company logo, PPTX slides, two-way voice, tasks, and plan generation', { timeout: 30_000 }, async () => {
  const fake = fakeAiBackend();
  await new Promise<void>(resolve => fake.listen(0, '127.0.0.1', resolve));
  const fakeUrl = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
  const dir = await mkdtemp(join(tmpdir(), 'briefroom-room-'));
  const brandDir = join(dir, 'brand');
  const password = 'a-long-local-test-password-123';

  // Generate a valid minimal .pptx fixture using Python stdlib
  const pptxPath = join(dir, 'deck.pptx');
  await execFileAsync('/usr/bin/python3', ['-c', `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as z:
  z.writestr('ppt/presentation.xml', '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>')
  z.writestr('ppt/_rels/presentation.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>')
  z.writestr('ppt/slides/slide1.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Roadmap Overview</a:t></a:r></a:p><a:p><a:r><a:t>Self-hosted WebRTC</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>')
  z.writestr('ppt/slides/slide2.xml', '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Architecture</a:t></a:r></a:p><a:p><a:r><a:t>Company logo and voice</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>')
`, pptxPath]);
  const pptxBytes = await readFile(pptxPath);

  const child = spawn(process.execPath, ['src/server.ts'], {
    env: {
      ...process.env,
      APP_MODE: 'live',
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: dir,
      DATABASE_URL: '',
      BRIEFROOM_BRAND_DIR: brandDir,
      APP_PASSWORD: password,
      LOCAL_UI_ORIGIN: '',
      LOCAL_WHISPER_URL: fakeUrl,
      OLLAMA_ENABLED: 'true',
      OLLAMA_URL: fakeUrl,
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
    const apiReq = (path: string, method = 'GET', body?: object) => fetch(base + path, {
      method,
      body: body ? JSON.stringify(body) : undefined,
      headers: { Authorization: auth, ...(body ? { 'Content-Type': 'application/json' } : {}) }
    });

    // 1. Upload company logo
    const logoBytes = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#1C1917' } }).png().toBuffer();
    assert.equal((await apiReq('/api/company-logo', 'PATCH', { image: logoBytes.toString('base64') })).status, 204);
    const logoGet = await apiReq('/api/company-logo');
    assert.equal(logoGet.headers.get('x-custom-logo'), 'true');

    // 2. Create room
    const createdRes = await apiReq('/api/meetings', 'POST', { mode: 'room', title: 'Design Review', role: 'product', provider: 'ollama' });
    assert.equal(createdRes.status, 201);
    const created = await createdRes.json();
    assert.equal(created.mode, 'room');
    assert.equal(created.status, 'ready');
    assert(typeof created.room_token === 'string' && created.room_token.length >= 16);

    const token = created.room_token;
    assert.equal((await fetch(`${base}/room/${created.id}`)).status, 401);
    assert.equal((await fetch(`${base}/room/${created.id}?token=${token}`)).status, 200);
    assert.equal((await fetch(`${base}/room-api/${created.id}/logo?token=${token}`)).headers.get('content-type'), 'image/png');
    assert.equal((await fetch(`${base}/public/favicon.svg`)).headers.get('content-type'), 'image/svg+xml');
    const preflight = await fetch(`${base}/room-api/${created.id}/state`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
    const roomStateRes = await fetch(`${base}/room-api/${created.id}/state?token=${token}`);
    assert.equal(roomStateRes.headers.get('access-control-allow-origin'), '*');
    assert.equal((await apiReq('/api/config')).headers.get('access-control-allow-origin'), null);

    // 3. Upload PPTX deck & navigate slides
    const slidesRes = await apiReq(`/api/meetings/${created.id}/slides`, 'POST', {
      filename: 'deck.pptx',
      dataBase64: pptxBytes.toString('base64')
    });
    assert.equal(slidesRes.status, 200);
    const deck = await slidesRes.json();
    assert.equal(deck.slides.length, 2);
    assert.equal(deck.slides[0].title, 'Roadmap Overview');
    assert.equal(deck.current, 1);

    const slidePng = Buffer.from(await (await fetch(`${base}/room-api/${created.id}/slide/1?token=${token}`)).arrayBuffer());
    const meta = await sharp(slidePng).metadata();
    assert.deepEqual([meta.format, meta.width, meta.height], ['png', 1280, 720]);

    // 4. Connect 2 WebSocket peers & verify WebRTC offer signaling + bot events
    const wsBase = base.replace(/^http/, 'ws');
    const alice = new WebSocket(`${wsBase}/room-ws/${created.id}?token=${token}&name=Alice`);
    const bob = new WebSocket(`${wsBase}/room-ws/${created.id}?token=${token}&name=Bob`);

    const aliceMsgs: any[] = [];
    const bobMsgs: any[] = [];
    alice.on('message', raw => aliceMsgs.push(JSON.parse(raw.toString())));
    bob.on('message', raw => bobMsgs.push(JSON.parse(raw.toString())));

    await new Promise<void>(resolve => {
      const check = () => {
        if (aliceMsgs.some(m => m.type === 'welcome') && bobMsgs.some(m => m.type === 'welcome')) resolve();
      };
      alice.on('message', check);
      bob.on('message', check);
    });

    const bobWelcome = bobMsgs.find(m => m.type === 'welcome');
    alice.send(JSON.stringify({ type: 'offer', to: bobWelcome.peerId, offer: { type: 'offer', sdp: 'v=0' } }));
    for (let i = 0; i < 20 && !bobMsgs.some(m => m.type === 'offer'); i++) await delay(50);
    assert(bobMsgs.some(m => m.type === 'offer' && m.fromName === 'Alice'));

    // 5. Consent gate blocks passive audio before start
    const preConsent = await (await fetch(`${base}/room-api/${created.id}/audio?token=${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speaker: 'Alice', audioBase64: makeSilentWav().toString('base64'), direct: false })
    })).json();
    assert.equal(preConsent.skipped, true);

    // 6. Start consent capture, speak to bot -> creates slide + speaks back WAV TTS
    assert.equal((await apiReq(`/api/meetings/${created.id}/start`, 'POST', { consent: true })).status, 200);
    const voiceRes = await fetch(`${base}/room-api/${created.id}/audio?token=${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ speaker: 'Alice', audioBase64: makeSilentWav().toString('base64') })
    });
    assert.equal(voiceRes.status, 200);
    const voicePayload = await voiceRes.json();
    assert.match(voicePayload.bot.reply, /Launch Milestones/);
    assert.equal(voicePayload.bot.deck.slides.length, 3);
    assert.equal(voicePayload.bot.deck.current, 3);
    assert.equal(voicePayload.bot.task.kind, 'slide');
    if (process.platform === 'darwin') {
      assert(typeof voicePayload.bot.audioBase64 === 'string' && voicePayload.bot.audioBase64.length > 100);
    }

    for (let i = 0; i < 20 && !bobMsgs.some(m => m.type === 'bot-speak'); i++) await delay(50);
    assert(bobMsgs.some(m => m.type === 'bot-speak' && m.reply.includes('Launch Milestones')));

    // 7. End meeting and verify plan generation
    assert.equal((await apiReq(`/api/meetings/${created.id}/end`, 'POST', {})).status, 200);
    let done: any;
    for (let i = 0; i < 40; i++) {
      done = await (await apiReq(`/api/meetings/${created.id}`)).json();
      if (['complete', 'failed'].includes(done.meeting.status)) break;
      await delay(250);
    }
    assert.equal(done.meeting.status, 'complete', JSON.stringify(done.meeting.notice));
    assert.equal(done.meeting.draft.actions[0].owner, 'Sam');

    alice.close();
    bob.close();
  } finally {
    if (child.exitCode === null) {
      const ended = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGTERM');
      await ended;
    }
    fake.close();
    await rm(dir, { recursive: true, force: true });
  }
});
