import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Evidence, Meeting, Provider } from '../src/db.ts';

test('provider requests are bounded, use official endpoints, and accept only known citation IDs', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'briefroom-model-test-'));
  process.env.DATA_DIR = folder;
  process.env.DATABASE_URL = '';
  const paths = {
    claude: 'https://api.anthropic.com/v1/messages',
    openai: 'https://api.openai.com/v1/responses',
    gemini: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    openrouter: 'https://openrouter.ai/api/v1/chat/completions',
    groq: 'https://api.groq.com/openai/v1/chat/completions',
    deepseek: 'https://api.deepseek.com/chat/completions',
    nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
    opencode: 'https://opencode.ai/inference/openai/v1/chat/completions'
  };
  for (const prefix of ['ANTHROPIC', 'OPENAI', 'GEMINI', 'OPENROUTER', 'GROQ', 'DEEPSEEK', 'NVIDIA', 'OPENCODE']) {
    process.env[prefix + '_API_KEY'] = 'test-' + prefix;
    process.env[prefix + '_INPUT_USD'] = '1';
    process.env[prefix + '_OUTPUT_USD'] = '2';
  }
  const { config } = await import('../src/config.ts');
  const { saveFrame } = await import('../src/frames.ts');
  const { closeDb, query, getMeeting } = await import('../src/db.ts');
  const { analyze, takeBatch } = await import('../src/model.ts');
  const requested: { url: string; body: any }[] = [];
  const firstPlan = JSON.stringify({
    summary: 'Pilot scope confirmed.', decisions: [{ text: 'Start small.', owner: '', due: '', sources: [1, 999999] }],
    actions: [], questions: [], dependencies: []
  });
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    requested.push({ url, body: JSON.parse(String(options.body)) });
    const provider = Object.entries(paths).find(([, endpoint]) => endpoint === url)?.[0];
    assert(provider);
    const model = provider + '-verified';
    if (provider === 'claude') return Response.json({ model, content: [{ type: 'text', text: firstPlan }],
      usage: { input_tokens: 400, output_tokens: 60 } });
    if (provider === 'openai') return Response.json({ model, output: [{ content: [{ type: 'output_text', text: firstPlan }] }],
      usage: { input_tokens: 400, output_tokens: 60 } });
    return Response.json({ model, choices: [{ message: { content: firstPlan } }],
      usage: { prompt_tokens: 400, completion_tokens: 60 } });
  });
  try {
    const id = randomUUID();
    const row = { id: 1, meeting_id: id, seconds: 20, kind: 'transcript', content: 'Confirmed the pilot scope.', speaker: 'Leah', frame_key: null } as Evidence;
    await query(`insert into meetings (id,title,bot_name,role,provider,model,screen,demo,status)
      values ($1,'Pilot','Bot','product','claude','claude-test',false,false,'processing')`, [id]);
    const meeting = (await getMeeting(id))!;
    await saveFrame('frame', Buffer.from('fixture'));
    const frame = { ...row, id: 2, kind: 'frame', frame_key: 'frame' } as Evidence;
    for (const [provider, url] of Object.entries(paths) as [Provider, string][]) {
      const configured = config.providers[provider];
      const result = await analyze({ ...meeting, provider, model: configured.model, screen: true }, [row, frame], false);
      const request = requested.at(-1)!;
      assert.equal(request.url, url);
      assert.equal(JSON.stringify(request.body).includes('Zml4dHVyZQ=='), configured.vision);
      if (configured.protocol === 'chat') assert.equal(request.body.max_tokens, 3000);
      if (provider === 'openrouter') assert.deepEqual(request.body.provider, { data_collection: 'deny', zdr: true, require_parameters: true });
      assert.deepEqual(result.plan.decisions[0].sources, [1]);
      assert.equal(result.model, provider + '-verified');
    }
    assert.equal(requested[0].url, 'https://api.anthropic.com/v1/messages');
    assert.equal(requested[1].url, 'https://api.openai.com/v1/responses');
    assert.equal(requested[1].body.store, false);
    assert.equal(requested[1].body.max_output_tokens, 3000);
    const [total] = await query<{ count: number }>('select count(*)::int as count from usage_reservations where amount = 0.00052');
    assert.equal(total.count, 8);
    const batch = takeBatch(Array.from({ length: 10 }, (_, index) => ({ ...row,
      id: index, kind: 'frame', frame_key: String(index)
    })));
    assert.equal(batch.length, 3);
    const long = takeBatch(Array.from({ length: 10 }, (_, index) => ({ ...row, id: index, content: 'a'.repeat(3_500) })));
    assert.equal(long.length, 4);
  } finally {
    await closeDb();
    await rm(folder, { recursive: true, force: true });
  }
});
