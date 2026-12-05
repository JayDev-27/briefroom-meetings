import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { config } from './config.ts';

const execFileAsync = promisify(execFile);

export type SttBackend = 'local-http' | 'local-cli' | 'groq' | 'openai' | 'none';

export interface SttInfo {
  ready: boolean;
  backend: SttBackend;
  label: string;
  detail: string;
  cliPath?: string;
  modelPath?: string;
}

const NOISE_ONLY = /^(?:\[?\s*(?:blank_audio|silence|music|applause|laughter|inaudible)\s*\]?|\(\s*(?:music|silence|applause|laughter|inaudible)\s*\)|[.!?,;:\-\s]+)$/i;

export function cleanTranscript(raw: string): string {
  const cleaned = raw
    .replace(/\[(?:BLANK_AUDIO|SILENCE|MUSIC|APPLAUSE|LAUGHTER)\]/gi, ' ')
    .replace(/\((?:music|silence|applause|laughter)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || NOISE_ONLY.test(cleaned)) return '';
  return cleaned.slice(0, 3500);
}

function findExecutable(candidates: string[]): string | undefined {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  const pathDirs = (process.env.PATH ?? '').split(':').filter(Boolean);
  for (const dir of pathDirs) {
    for (const name of ['whisper-cli', 'whisper-cpp']) {
      const full = join(dir, name);
      if (existsSync(full)) return full;
    }
  }
  return undefined;
}

function findWhisperModel(): string | undefined {
  if (config.whisperModelPath && existsSync(config.whisperModelPath)) {
    return config.whisperModelPath;
  }
  const modelDirs = [
    join(homedir(), '.briefroom', 'models'),
    join(config.dataDir, 'models'),
    '/opt/homebrew/share/whisper-cpp',
    '/usr/local/share/whisper-cpp'
  ];
  const preferred = ['ggml-small.en.bin', 'ggml-base.en.bin', 'ggml-tiny.en.bin', 'ggml-small.bin', 'ggml-base.bin', 'ggml-tiny.bin'];
  for (const dir of modelDirs) {
    for (const file of preferred) {
      const full = join(dir, file);
      if (existsSync(full)) return full;
    }
    if (existsSync(dir)) {
      try {
        const anyBin = readdirSync(dir).find(name => name.endsWith('.bin'));
        if (anyBin) return join(dir, anyBin);
      } catch { /* ignore unreadable dir */ }
    }
  }
  return undefined;
}

export function resolveStt(): SttInfo {
  const localHttp = config.localWhisperUrl;
  const cliPath = findExecutable([
    config.whisperCliPath ?? '',
    '/opt/homebrew/bin/whisper-cli',
    '/usr/local/bin/whisper-cli',
    '/opt/homebrew/bin/whisper-cpp'
  ]);
  const modelPath = findWhisperModel();
  const hasLocalCli = Boolean(cliPath && modelPath);
  const hasGroq = Boolean(config.groqKey);
  const hasOpenAi = Boolean(config.openaiKey);

  const pickLocal = (): SttInfo | undefined => {
    if (localHttp) {
      return { ready: true, backend: 'local-http', label: 'Local Whisper server', detail: `On-device loopback STT (${localHttp}).` };
    }
    if (hasLocalCli) {
      return { ready: true, backend: 'local-cli', label: 'Local Whisper (whisper.cpp)', detail: 'Offline on-device transcription.', cliPath, modelPath };
    }
    return undefined;
  };
  const pickGroq = (): SttInfo | undefined => hasGroq
    ? { ready: true, backend: 'groq', label: 'Groq Whisper · free tier', detail: 'Uses whisper-large-v3-turbo with your GROQ_API_KEY.' }
    : undefined;
  const pickOpenAi = (): SttInfo | undefined => hasOpenAi
    ? { ready: true, backend: 'openai', label: 'OpenAI Whisper', detail: 'Uses whisper-1 with your OPENAI_API_KEY.' }
    : undefined;

  if (config.sttPreference === 'local') {
    return pickLocal() ?? {
      ready: false, backend: 'none', label: 'Local Whisper not found',
      detail: 'Run scripts/setup-whisper.sh or set LOCAL_WHISPER_URL / WHISPER_MODEL_PATH.'
    };
  }
  if (config.sttPreference === 'groq') {
    return pickGroq() ?? { ready: false, backend: 'none', label: 'Groq key missing', detail: 'Add GROQ_API_KEY in Connect.' };
  }
  if (config.sttPreference === 'openai') {
    return pickOpenAi() ?? { ready: false, backend: 'none', label: 'OpenAI key missing', detail: 'Add OPENAI_API_KEY in Connect.' };
  }

  return pickLocal() ?? pickGroq() ?? pickOpenAi() ?? {
    ready: false, backend: 'none', label: 'No speech-to-text configured',
    detail: 'Run scripts/setup-whisper.sh for offline Whisper, or add a free GROQ_API_KEY.'
  };
}

async function transcribeHttp(url: string, wav: Buffer, filename: string, model: string, apiKey?: string): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), filename);
  if (model) form.append('model', model);
  form.append('response_format', 'json');
  form.append('language', 'en');

  const headers: Record<string, string> = { 'User-Agent': 'Briefroom/1.0' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const endpoint = url.endsWith('/audio/transcriptions') || url.endsWith('/inference')
    ? url
    : `${url}/v1/audio/transcriptions`;

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: form,
    redirect: 'error',
    signal: AbortSignal.timeout(30_000)
  });
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(`Speech-to-text returned HTTP ${response.status}${body ? `: ${body.slice(0, 120)}` : ''}`);
  }
  const data = await response.json() as { text?: string };
  return cleanTranscript(typeof data?.text === 'string' ? data.text : '');
}

async function transcribeCli(cliPath: string, modelPath: string, wavPath: string): Promise<string> {
  const { stdout } = await execFileAsync(cliPath, [
    '-m', modelPath,
    '-f', wavPath,
    '-nt',
    '-np',
    '-l', 'en'
  ], { timeout: 30_000, maxBuffer: 1_000_000 });
  return cleanTranscript(stdout);
}

/** Transcribes a 16kHz mono PCM WAV file using the configured open-source or API STT backend. */
export async function transcribeWav(wavPath: string, wavBytes: Buffer, filename = 'chunk.wav'): Promise<string> {
  const stt = resolveStt();
  if (!stt.ready) throw new Error(stt.detail);
  switch (stt.backend) {
    case 'local-http':
      return transcribeHttp(config.localWhisperUrl!, wavBytes, filename, 'whisper-1');
    case 'local-cli':
      return transcribeCli(stt.cliPath!, stt.modelPath!, wavPath);
    case 'groq':
      return transcribeHttp('https://api.groq.com/openai/v1/audio/transcriptions', wavBytes, filename, 'whisper-large-v3-turbo', config.groqKey);
    case 'openai':
      return transcribeHttp('https://api.openai.com/v1/audio/transcriptions', wavBytes, filename, 'whisper-1', config.openaiKey);
    default:
      throw new Error(stt.detail);
  }
}
