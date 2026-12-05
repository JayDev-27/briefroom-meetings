import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import sharp from 'sharp';

test('demo meeting flows through consent, evidence, edited plan, approved handoff and deletion', { timeout: 25_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'briefroom-test-'));
  const child = spawn(process.execPath, ['src/server.ts'], { env: { ...process.env, APP_MODE: 'demo', HOST: '127.0.0.1', PORT: '0', DATA_DIR: dir, BRIEFROOM_BRAND_DIR: join(dir, 'brand'), DATABASE_URL: '' } });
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
    const request = (path: string, method = 'GET', body?: object) => fetch(base + path, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: body ? { 'Content-Type': 'application/json' } : {}
    });
    const settings = await (await request('/api/config')).json();
    assert.equal(settings.providers.length, 9);
    assert.equal(settings.providers.find((item: { id: string }) => item.id === 'ollama').free, 'Free · runs locally');
    assert.deepEqual(settings.platforms.map((item: { id: string }) => item.id), ['meet', 'zoom', 'teams', 'discord']);
    assert(settings.platforms.every((item: { available: boolean }) => item.available));
    assert.equal(settings.bot.backend, 'room');
    assert.equal(settings.roles.length, 8);
    assert.equal(settings.providers.find((item: { id: string }) => item.id === 'deepseek').vision, false);
    const previewPath = '/api/meet-preview?provider=deepseek&name=Brand%20test';
    const originalTile = Buffer.from(await (await request(previewPath)).arrayBuffer());
    const brandPath = '/api/provider-mark/deepseek';
    assert.equal((await request(brandPath, 'PATCH', { png: 'invalid' })).status, 400);
    const sample = await sharp({ create: { width: 30, height: 30, channels: 4, background: '#d93b40' } }).png().toBuffer();
    assert.equal((await request(brandPath, 'PATCH', { png: sample.toString('base64') })).status, 204);
    assert.equal((await request(brandPath)).headers.get('content-type'), 'image/png');
    assert.notDeepEqual(Buffer.from(await (await request(previewPath)).arrayBuffer()), originalTile);
    const restricted = await (await request('/api/meetings', 'POST', { provider: 'deepseek', screen: true })).json();
    assert.equal(restricted.screen, false);
    const create = await request('/api/meetings', 'POST', { title: 'Pilot', role: 'engineering', provider: 'claude', screen: true });
    assert.equal(create.status, 201);
    const created = await create.json();
    const path = '/api/meetings/' + created.id;
    assert.equal(created.bot_name, 'AI Software Developer');
    assert.equal(created.platform, 'meet');
    assert.equal((await request(path + '/start', 'POST', {})).status, 400);
    assert.equal((await (await request(path)).json()).evidence.length, 0);
    assert.equal((await request(path + '/start', 'POST', { consent: true })).status, 200);
    const live = await (await request(path)).json();
    const frame = live.evidence.find((row: { kind: string }) => row.kind === 'frame');
    assert(frame);
    assert.equal((await request(path + '/frame/' + frame.id)).headers.get('content-type'), 'image/png');
    assert.equal((await request(path + '/pause', 'POST', {})).status, 200);
    assert.equal((await request(path + '/resume', 'POST', {})).status, 400);
    assert.equal((await request(path + '/resume', 'POST', { consent: true })).status, 200);
    assert.equal((await request(path + '/end', 'POST', {})).status, 200);
    assert.equal((await request(path + '/end', 'POST', {})).status, 409);
    let done;
    for (let n = 0; n < 30; n++) {
      done = await (await request(path)).json();
      if (done.meeting.status === 'complete') break;
      await delay(200);
    }
    assert.equal(done.meeting.status, 'complete');
    assert.match(done.meeting.draft.decisions[0].text, /five internal/);
    assert(done.meeting.draft.dependencies[0].sources.includes(frame.id));

    const preview = await (await request(path + '/handoff')).json();
    assert.equal((await request(path + '/handoff', 'POST', { revision: preview.revision })).status, 400);
    const edited = { ...done.meeting.draft, summary: 'Confirmed pilot scope.' };
    const saved = await request(path + '/plan', 'PATCH', { plan: edited, revision: preview.revision });
    assert.equal(saved.status, 200);
    const { revision } = await saved.json();
    assert.equal((await request(path + '/handoff', 'POST', { revision: preview.revision, approved: true })).status, 409);
    const approved = await request(path + '/handoff', 'POST', { revision, approved: true });
    assert.equal(approved.status, 200);
    assert.match((await approved.json()).prompt, /Confirmed pilot scope/);
    assert.equal((await request(path, 'DELETE')).status, 204);
    assert.equal((await request(path + '/frame/' + frame.id)).status, 404);

    const second = await (await request('/api/meetings', 'POST', { provider: 'openai', screen: false, role: 'qa',
      url: 'https://us02web.zoom.us/j/1234567890?pwd=abc' })).json();
    assert.equal(second.platform, 'zoom');
    assert.equal(second.bot_name, 'AI QA Engineer');
    assert.equal((await request('/api/meetings', 'POST', { provider: 'openai', url: 'https://example.com/x' })).status, 400);
    const secondPath = '/api/meetings/' + second.id;
    assert.equal((await request(secondPath + '/start', 'POST', { consent: true })).status, 200);
    const transcriptOnly = await (await request(secondPath)).json();
    assert(transcriptOnly.evidence.length > 0);
    assert(transcriptOnly.evidence.every((row: { kind: string }) => row.kind === 'transcript'));
  } finally {
    if (child.exitCode === null) {
      const ended = new Promise(resolve => child.once('exit', resolve));
      child.kill('SIGTERM');
      await ended;
    }
    await rm(dir, { recursive: true, force: true });
  }
});
