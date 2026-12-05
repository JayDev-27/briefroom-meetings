import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const path = process.argv[2];
if (!path) {
  console.error('Usage: npm run handoff -- /path/to/briefroom-handoff.txt');
  process.exit(1);
}

const prompt = await readFile(path, 'utf8');
if (!prompt.startsWith('Turn the reviewed meeting action plan below') || prompt.length > 60_000) {
  throw new Error('Choose the reviewed handoff file exported by Briefroom.');
}

const dir = await mkdtemp(join(tmpdir(), 'briefroom-agy-'));
try {
  const child = spawn('agy', ['--mode=plan', '--sandbox', '--print-timeout', '3m', '--input-format', 'stream-json', '--output-format', 'stream-json'], {
    cwd: dir, stdio: ['pipe', 'pipe', 'inherit']
  });
  let response = '';
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    try {
      const event = JSON.parse(line);
      if (event.event === 'result' && event.result?.status === 'SUCCESS' && typeof event.result.response === 'string') {
        response = event.result.response;
      }
    } catch { /* Ignore diagnostics mixed into structured output. */ }
  });
  child.stdin.on('error', () => {});
  child.stdin.end(JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n');
  const code = await new Promise<number>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', value => resolve(value ?? 1));
  });
  if (code !== 0 || !response) throw new Error('Antigravity did not return a completed result.');
  console.log(response);
} catch (error) {
  console.error((error as NodeJS.ErrnoException).code === 'ENOENT'
    ? 'Install and sign into the official Antigravity CLI (agy), or paste the exported text in Antigravity.'
    : 'Antigravity could not run. Paste the exported text in the official app.');
  process.exitCode = 1;
} finally {
  await rm(dir, { recursive: true, force: true });
}
