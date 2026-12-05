import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.ts';

const execFileAsync = promisify(execFile);

export interface SynthesizedSpeech {
  audio: Buffer;
  mime: 'audio/wav' | 'audio/mpeg';
}

function cleanSpeechText(raw: string): string {
  return raw
    .replace(/[`*_#>\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 800);
}

/** Synthesizes spoken bot audio for the WebRTC room using free macOS `say` (or optional TTS command/OpenAI). */
export async function synthesizeSpeech(text: string): Promise<SynthesizedSpeech | undefined> {
  const spoken = cleanSpeechText(text);
  if (!spoken) return undefined;

  if (process.env.BRIEFROOM_TTS_DISABLED === '1') return undefined;

  if (process.env.BRIEFROOM_TTS_CMD) {
    const outPath = join(tmpdir(), `briefroom-tts-${randomUUID()}.wav`);
    try {
      await execFileAsync(process.env.BRIEFROOM_TTS_CMD, [spoken, outPath], { timeout: 20_000 });
      return { audio: await readFile(outPath), mime: 'audio/wav' };
    } finally {
      await rm(outPath, { force: true }).catch(() => {});
    }
  }

  if (process.platform === 'darwin') {
    const dir = join(config.dataDir, 'tts');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const outPath = join(dir, `${randomUUID()}.wav`);
    const voice = process.env.BRIEFROOM_TTS_VOICE?.trim() || 'Samantha';
    try {
      await execFileAsync('/usr/bin/say', [
        '-v', voice,
        '--data-format=LEI16@22050',
        '-o', outPath,
        spoken
      ], { timeout: 25_000 });
      return { audio: await readFile(outPath), mime: 'audio/wav' };
    } catch {
      // Fallback to default system voice if Samantha is unavailable
      try {
        await execFileAsync('/usr/bin/say', ['--data-format=LEI16@22050', '-o', outPath, spoken], { timeout: 25_000 });
        return { audio: await readFile(outPath), mime: 'audio/wav' };
      } catch {
        return undefined;
      }
    } finally {
      await rm(outPath, { force: true }).catch(() => {});
    }
  }

  if (config.openaiKey) {
    try {
      const response = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.openaiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: 'gpt-4o-mini-tts', voice: 'alloy', input: spoken, response_format: 'wav' }),
        redirect: 'error',
        signal: AbortSignal.timeout(25_000)
      });
      if (response.ok) {
        return { audio: Buffer.from(await response.arrayBuffer()), mime: 'audio/wav' };
      }
    } catch { /* non-fatal: room text caption still renders */ }
  }

  return undefined;
}
