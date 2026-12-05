import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import { config } from './config.ts';
import { resolveStt, transcribeWav } from './stt.ts';

const execFileAsync = promisify(execFile);

export interface CaptureCallbacks {
  onTranscript: (item: { speaker: string; seconds: number; text: string }) => Promise<void>;
  onFrame: (item: { seconds: number; bufferBase64: string }) => Promise<void>;
  onNotice: (message: string) => Promise<void>;
  onFatal: (message: string) => Promise<void>;
}

interface Session {
  child: ChildProcess;
  outDir: string;
  queue: Promise<void>;
  stopped: boolean;
  ready: Promise<void>;
  resolveReady: () => void;
  rejectReady: (err: Error) => void;
  closed: Promise<void>;
}

const sessions = new Map<string, Session>();
const offsets = new Map<string, number>();
let compilePromise: Promise<string> | undefined;

function swiftSourcePath(): string {
  const fromCwd = resolve('native/macos/briefroom-capture.swift');
  if (existsSync(fromCwd)) return fromCwd;
  return resolve(new URL('../native/macos/briefroom-capture.swift', import.meta.url).pathname);
}

/** Compiles the open-source Swift ScreenCaptureKit helper on macOS when missing or updated. */
export async function ensureCaptureBinary(): Promise<string> {
  if (config.captureCommand) return config.captureCommand;
  if (process.platform !== 'darwin') {
    throw new Error('Local capture helper currently ships for macOS. Set BRIEFROOM_CAPTURE_CMD on this OS.');
  }
  if (compilePromise) return compilePromise;
  compilePromise = (async () => {
    const source = swiftSourcePath();
    if (!existsSync(source)) throw new Error(`Missing capture helper source at ${source}.`);
    const binDir = join(config.dataDir, 'bin');
    const binary = join(binDir, 'briefroom-capture');
    await mkdir(binDir, { recursive: true, mode: 0o700 });
    let needsBuild = !existsSync(binary);
    if (!needsBuild) {
      const [srcStat, binStat] = await Promise.all([stat(source), stat(binary)]);
      needsBuild = srcStat.mtimeMs > binStat.mtimeMs;
    }
    if (needsBuild) {
      await execFileAsync('/usr/bin/swiftc', [
        '-O', '-parse-as-library',
        '-framework', 'ScreenCaptureKit',
        '-framework', 'AVFoundation',
        '-framework', 'CoreGraphics',
        '-framework', 'CoreMedia',
        '-framework', 'CoreImage',
        '-framework', 'ImageIO',
        '-framework', 'UniformTypeIdentifiers',
        source, '-o', binary
      ], { timeout: 90_000 });
    }
    return binary;
  })();
  try {
    return await compilePromise;
  } finally {
    compilePromise = undefined;
  }
}

export function clearOffset(meetingId: string) {
  offsets.delete(meetingId);
}

export function isCapturing(meetingId: string): boolean {
  return sessions.has(meetingId);
}

export async function startCapture(meetingId: string, screen: boolean, callbacks: CaptureCallbacks): Promise<void> {
  if (sessions.has(meetingId)) return;
  const stt = resolveStt();
  if (!stt.ready) {
    throw new Error(stt.detail);
  }
  const binary = await ensureCaptureBinary();
  const outDir = join(config.dataDir, 'capture', meetingId);
  await mkdir(outDir, { recursive: true, mode: 0o700 });

  const baseOffset = offsets.get(meetingId) ?? 0;
  let maxRelative = 0;

  let resolveReady!: () => void;
  let rejectReady!: (err: Error) => void;
  const ready = new Promise<void>((res, rej) => {
    resolveReady = res;
    rejectReady = rej;
  });

  const child = spawn(binary, [
    '--out', outDir,
    '--screen', screen ? '1' : '0',
    '--mic', '1',
    '--system', '1'
  ], {
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let settleClosed!: () => void;
  const closed = new Promise<void>(res => { settleClosed = res; });

  const session: Session = {
    child,
    outDir,
    queue: Promise.resolve(),
    stopped: false,
    ready,
    resolveReady,
    rejectReady,
    closed
  };
  sessions.set(meetingId, session);

  let readySettled = false;
  let stderrTail = '';
  child.stderr?.on('data', chunk => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-600);
  });

  const enqueue = (work: () => Promise<void>) => {
    session.queue = session.queue.then(work).catch(err => {
      const msg = err instanceof Error ? err.message : 'Local capture processing failed.';
      return callbacks.onNotice(msg).catch(() => {});
    });
  };

  if (child.stdout) {
    const rl = createInterface({ input: child.stdout, crlfDelay: Infinity });
    rl.on('line', line => {
      if (!line.trim()) return;
      let event: any;
      try { event = JSON.parse(line); } catch { return; }

      if (event.type === 'ready') {
        if (!readySettled) { readySettled = true; resolveReady(); }
        return;
      }
      if (event.type === 'warning' && typeof event.message === 'string') {
        enqueue(() => callbacks.onNotice(event.message));
        return;
      }
      if (event.type === 'error' && typeof event.message === 'string') {
        if (!readySettled) {
          readySettled = true;
          rejectReady(new Error(event.message));
        } else if (!session.stopped) {
          enqueue(() => callbacks.onFatal(event.message));
        }
        return;
      }
      if (event.type === 'audio' && typeof event.path === 'string') {
        const start = Number(event.start);
        const duration = Number(event.duration);
        const rel = Number.isFinite(start) && start >= 0 ? start : 0;
        if (Number.isFinite(duration) && rel + duration > maxRelative) {
          maxRelative = rel + duration;
        }
        const speaker = typeof event.speaker === 'string' && event.speaker.trim() ? event.speaker.trim() : 'Participant';
        const wavPath = event.path;
        enqueue(async () => {
          try {
            const bytes = await readFile(wavPath);
            const text = await transcribeWav(wavPath, bytes, `chunk-${Math.round(rel * 1000)}.wav`);
            if (text) {
              await callbacks.onTranscript({ speaker, seconds: baseOffset + rel, text });
            }
          } finally {
            await unlink(wavPath).catch(() => {});
          }
        });
        return;
      }
      if (event.type === 'frame' && typeof event.path === 'string') {
        const seconds = Number(event.seconds);
        const rel = Number.isFinite(seconds) && seconds >= 0 ? seconds : 0;
        if (rel > maxRelative) maxRelative = rel;
        const framePath = event.path;
        enqueue(async () => {
          try {
            const png = await readFile(framePath);
            await callbacks.onFrame({ seconds: baseOffset + rel, bufferBase64: png.toString('base64') });
          } finally {
            await unlink(framePath).catch(() => {});
          }
        });
      }
    });
  }

  child.once('error', err => {
    sessions.delete(meetingId);
    if (!readySettled) { readySettled = true; rejectReady(err); }
    settleClosed();
  });

  child.once('exit', (code, signal) => {
    sessions.delete(meetingId);
    offsets.set(meetingId, baseOffset + maxRelative);
    if (!readySettled) {
      readySettled = true;
      rejectReady(new Error(stderrTail.trim() || `Local capture exited before starting (${signal || code}).`));
    } else if (!session.stopped && code && code !== 0) {
      enqueue(() => callbacks.onFatal(stderrTail.trim() || `Local capture stopped unexpectedly (exit ${code}).`));
    }
    settleClosed();
  });

  const timeout = setTimeout(() => {
    if (!readySettled) {
      readySettled = true;
      rejectReady(new Error('Local capture took too long to initialize.'));
    }
  }, 15_000);
  try {
    await ready;
  } catch (error) {
    session.stopped = true;
    if (child.exitCode === null) child.kill('SIGTERM');
    await Promise.race([closed, new Promise(res => setTimeout(res, 1500))]);
    await rm(outDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function stopCapture(meetingId: string): Promise<void> {
  const session = sessions.get(meetingId);
  if (!session) return;
  session.stopped = true;
  if (session.child.exitCode === null) {
    session.child.kill('SIGTERM');
  }
  await Promise.race([
    session.closed,
    new Promise<void>(resolve => setTimeout(() => {
      if (session.child.exitCode === null) session.child.kill('SIGKILL');
      resolve();
    }, 5_000))
  ]);
  await session.queue.catch(() => {});
  await rm(session.outDir, { recursive: true, force: true }).catch(() => {});
  sessions.delete(meetingId);
}

export async function stopAllCaptures(): Promise<void> {
  const ids = [...sessions.keys()];
  await Promise.all(ids.map(id => stopCapture(id)));
}
