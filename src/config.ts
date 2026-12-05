import { resolve } from 'node:path';

const env = process.env;
const live = env.APP_MODE === 'live';
const host = env.HOST || '127.0.0.1';

type Protocol = 'messages' | 'responses' | 'chat';
export type SttPreference = 'auto' | 'local' | 'groq' | 'openai';

/** Loopback-only guard so local inference or local Whisper endpoints never leak data off-device. */
export function localLoopbackUrl(raw: string | undefined, name: string): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  const url = new URL(trimmed);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
    throw new Error(`${name} must be a loopback address.`);
  }
  return url.origin + url.pathname.replace(/\/$/, '');
}

/** Ollama must stay on this machine so meeting data never leaves it unannounced. */
function localOllama() {
  const value = env.OLLAMA_URL || 'http://127.0.0.1:11434';
  const url = new URL(value);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Error('OLLAMA_URL must be a loopback address.');
  return url.origin;
}

function modelProvider(prefix: string, name: string, defaultModel: string, label: string, vision: boolean,
  protocol: Protocol, url: string, chatOptions: Record<string, unknown> = {}, extra: { keyless?: boolean; free?: string } = {}) {
  const model = env[`${prefix}_MODEL`]?.trim() || defaultModel;
  const free = extra.free || (model.endsWith(':free') ? 'Free model' : '');
  // Keyless and free-tier providers default to zero per-token rates.
  const rate = (field: string) => Number(env[`${prefix}_${field}_USD`] || (extra.keyless || free ? 0 : undefined));
  return {
    name, model, label: model === defaultModel ? label : model,
    vision: env[`${prefix}_VISION`] === undefined ? vision && (model === defaultModel || protocol !== 'chat')
      : env[`${prefix}_VISION`] === 'true',
    protocol, url, chatOptions,
    keyName: extra.keyless ? `${prefix}_ENABLED` : `${prefix}_API_KEY`, key: env[`${prefix}_API_KEY`],
    keyless: Boolean(extra.keyless), free,
    // A keyless local provider is enabled explicitly and costs nothing per token.
    enabled: extra.keyless ? env[`${prefix}_ENABLED`] === 'true' : Boolean(env[`${prefix}_API_KEY`]),
    inputRate: rate('INPUT'),
    outputRate: rate('OUTPUT')
  };
}

const providers = {
  claude: modelProvider('ANTHROPIC', 'Claude', 'claude-sonnet-5-5', 'Claude Sonnet 5.5', true,
    'messages', 'https://api.anthropic.com/v1/messages'),
  openai: modelProvider('OPENAI', 'OpenAI', 'gpt-6.1-terra', 'GPT-6.1 Terra', true,
    'responses', 'https://api.openai.com/v1/responses'),
  gemini: modelProvider('GEMINI', 'Gemini', 'gemini-4-hydrogen', 'Gemini 4 Hydrogen', true,
    'chat', 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    { reasoning_effort: 'low', response_format: { type: 'json_object' } }),
  openrouter: modelProvider('OPENROUTER', 'OpenRouter', 'google/gemini-3.5-flash', 'Gemini 3.5 Flash', true,
    'chat', 'https://openrouter.ai/api/v1/chat/completions',
    // Free (":free") endpoints usually log prompts, so they only work with OPENROUTER_ZDR=false.
    { response_format: { type: 'json_object' }, provider: env.OPENROUTER_ZDR === 'false'
      ? { require_parameters: true } : { data_collection: 'deny', zdr: true, require_parameters: true } }),
  groq: modelProvider('GROQ', 'Groq', 'qwen/qwen3.8-27b', 'Qwen 3.8 27B', true,
    'chat', 'https://api.groq.com/openai/v1/chat/completions', { response_format: { type: 'json_object' } }, { free: 'Free tier' }),
  deepseek: modelProvider('DEEPSEEK', 'DeepSeek', 'deepseek-flash', 'DeepSeek Flash', false,
    'chat', 'https://api.deepseek.com/chat/completions',
    { thinking: { type: 'disabled' }, response_format: { type: 'json_object' } }),
  nvidia: modelProvider('NVIDIA', 'NVIDIA NIM', 'nvidia/nemotron-3-ultra-550b-a55b', 'Nemotron 3 Ultra 550B', false,
    'chat', 'https://integrate.api.nvidia.com/v1/chat/completions', { response_format: { type: 'json_object' } },
    { free: 'Free dev tier' }),
  opencode: modelProvider('OPENCODE', 'OpenCode Models', 'qwen3.8-flash', 'Qwen 3.8 Flash', true,
    'chat', 'https://opencode.ai/inference/openai/v1/chat/completions'),
  ollama: modelProvider('OLLAMA', 'Ollama', 'llama3.2', 'Llama 3.2 · on this device', false,
    'chat', new URL('/v1/chat/completions', localOllama()).href, { response_format: { type: 'json_object' } },
    { keyless: true, free: 'Free · runs locally' })
};

export type Provider = keyof typeof providers;
export const isProvider = (value: unknown): value is Provider =>
  typeof value === 'string' && Object.hasOwn(providers, value);

export function allowsFrames(provider: Provider, model: string) {
  const choice = providers[provider];
  return choice.vision && (model === choice.model || choice.protocol !== 'chat');
}

export function modelLabel(provider: Provider, model: string) {
  return model === providers[provider].model ? providers[provider].label : model;
}

const sttPreference: SttPreference = ['local', 'groq', 'openai'].includes(env.STT_BACKEND ?? '')
  ? (env.STT_BACKEND as SttPreference)
  : 'auto';

export const config = {
  live,
  host,
  port: Number(env.PORT || 3000),
  dataDir: resolve(env.DATA_DIR || '.data'),
  database: live ? env.DATABASE_URL || undefined : undefined,
  localUiOrigin: env.LOCAL_UI_ORIGIN,
  shareWebUrl: env.SHARE_WEB_URL?.trim() || 'https://jaydev-27.github.io/briefroom-meetings/join.html',
  password: env.APP_PASSWORD,
  bucket: live ? env.FRAME_BUCKET : undefined,
  captureBackend: 'local' as const,
  captureCommand: env.BRIEFROOM_CAPTURE_CMD?.trim() || undefined,
  sttPreference,
  localWhisperUrl: localLoopbackUrl(env.LOCAL_WHISPER_URL, 'LOCAL_WHISPER_URL'),
  whisperCliPath: env.WHISPER_CLI_PATH?.trim() || undefined,
  whisperModelPath: env.WHISPER_MODEL_PATH?.trim() || undefined,
  groqKey: env.GROQ_API_KEY?.trim() || undefined,
  openaiKey: env.OPENAI_API_KEY?.trim() || undefined,
  modelLimit: Number(env.MODEL_CALL_LIMIT || 45),
  monthlyUsd: Number(env.MODEL_MONTHLY_USD || 25),
  providers
};

export function validateConfiguration() {
  if (!live) {
    if (!['localhost', '127.0.0.1', '::1'].includes(host)) throw new Error('Demo mode requires a loopback HOST.');
    return;
  }
  if (!env.APP_PASSWORD) throw new Error('Live mode requires APP_PASSWORD.');
  if (config.localUiOrigin) {
    const local = new URL(config.localUiOrigin);
    if (host !== '127.0.0.1' || local.origin !== `http://127.0.0.1:${config.port}` || config.localUiOrigin !== local.origin) {
      throw new Error('LOCAL_UI_ORIGIN must match the loopback server address and port.');
    }
  }
  if (config.password!.length < 20) throw new Error('APP_PASSWORD must have at least 20 characters.');
  if (!Object.values(config.providers).some(p => p.enabled)) throw new Error('Configure at least one model API key or set OLLAMA_ENABLED=true.');
  if (!(config.monthlyUsd > 0) || !Number.isInteger(config.modelLimit) || config.modelLimit < 2) {
    throw new Error('Set a positive model budget and a model call limit of at least two.');
  }
  for (const p of Object.values(config.providers)) {
    const minimum = p.free ? 0 : Number.MIN_VALUE;
    if (p.key && !p.keyless && ![p.inputRate, p.outputRate].every(n => Number.isFinite(n) && n >= minimum)) {
      throw new Error(`Set positive USD input and output rates for ${p.name}.`);
    }
  }
}
