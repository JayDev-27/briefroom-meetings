import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { isAddressedToBot, runBotTurn } from './bot-agent.ts';
import type { BotTask } from './bot-agent.ts';
import { config } from './config.ts';
import { getMeeting, query } from './db.ts';
import type { Evidence, Meeting } from './db.ts';
import { getDeck, importDeck, readSlidePng, setActiveSlide } from './slides.ts';
import type { DeckState } from './slides.ts';
import { resolveStt, transcribeWav } from './stt.ts';

interface Peer {
  peerId: string;
  name: string;
  ws: WebSocket;
  audio: boolean;
  video: boolean;
  screen: boolean;
}

interface RoomState {
  peers: Map<string, Peer>;
  tasks: BotTask[];
  voiceMode: 'wake' | 'always';
  botStatus: 'idle' | 'listening' | 'thinking' | 'speaking' | 'presenting';
  tunnel?: { proc: ChildProcess; server: Server; url: string };
}

const rooms = new Map<string, RoomState>();
const assetCache = new Map<string, { mtimeMs: number; bytes: Buffer }>();
const wss = new WebSocketServer({ noServer: true, maxPayload: 2_000_000 });

function ensureRoom(meetingId: string): RoomState {
  let state = rooms.get(meetingId);
  if (!state) {
    state = { peers: new Map(), tasks: [], voiceMode: 'wake', botStatus: 'idle' };
    rooms.set(meetingId, state);
  }
  return state;
}

export function validRoomToken(meeting: Meeting | undefined, candidate: string | null | undefined): boolean {
  if (!meeting?.room_token || typeof candidate !== 'string' || !candidate) return false;
  const a = Buffer.from(meeting.room_token, 'utf8');
  const b = Buffer.from(candidate, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function broadcastRoom(meetingId: string, payload: object, excludePeerId?: string) {
  const room = rooms.get(meetingId);
  if (!room) return;
  const serialized = JSON.stringify(payload);
  for (const peer of room.peers.values()) {
    if (peer.peerId === excludePeerId) continue;
    if (peer.ws.readyState === WebSocket.OPEN) {
      peer.ws.send(serialized);
    }
  }
}

export function roomInfo(meetingId: string) {
  const room = rooms.get(meetingId);
  return {
    peers: room ? [...room.peers.values()].map(p => ({ peerId: p.peerId, name: p.name, audio: p.audio, video: p.video, screen: p.screen })) : [],
    tasks: room?.tasks ?? [],
    voiceMode: room?.voiceMode ?? 'wake',
    botStatus: room?.botStatus ?? 'idle',
    shareUrl: room?.tunnel?.url ?? null
  };
}

function setBotStatus(meetingId: string, status: RoomState['botStatus']) {
  const room = ensureRoom(meetingId);
  room.botStatus = status;
  broadcastRoom(meetingId, { type: 'bot-status', status });
}

async function recordTranscript(meeting: Meeting, speaker: string, content: string, explicitSeconds?: number) {
  const trimmed = content.trim().slice(0, 3500);
  if (!trimmed) return undefined;
  const seconds = typeof explicitSeconds === 'number' && Number.isFinite(explicitSeconds) && explicitSeconds >= 0
    ? explicitSeconds
    : meeting.consent_at ? Math.max(0, (Date.now() - +new Date(meeting.consent_at)) / 1000) : 0;
  const marker = createHash('sha256').update(JSON.stringify([Math.round(seconds * 1000), speaker, trimmed, randomUUID()])).digest('hex');
  const rows = await query<Evidence>(
    `insert into evidence (meeting_id,kind,seconds,speaker,content,marker) values ($1,'transcript',$2,$3,$4,$5) returning id,kind,seconds,speaker,content`,
    [meeting.id, seconds, speaker.slice(0, 100), trimmed, marker]
  );
  if (rows[0]) broadcastRoom(meeting.id, { type: 'transcript', item: rows[0] });
  return rows[0];
}

export async function handleBotPrompt(meeting: Meeting, speaker: string, text: string) {
  const room = ensureRoom(meeting.id);
  setBotStatus(meeting.id, 'thinking');
  try {
    const result = await runBotTurn(meeting, speaker, text, room.tasks);
    if (result.task) {
      room.tasks.push(result.task);
      if (room.tasks.length > 60) room.tasks.shift();
      if (meeting.consent_at && ['capturing', 'paused', 'ready'].includes(meeting.status)) {
        await recordTranscript(meeting, `${meeting.bot_name} (task)`, `${result.task.summary}${result.task.detail ? ` — ${result.task.detail}` : ''}`);
      }
    }
    const recordedBotTranscript = Boolean(meeting.consent_at && result.reply);
    if (recordedBotTranscript) {
      await recordTranscript(meeting, meeting.bot_name, result.reply);
    }
    setBotStatus(meeting.id, result.audioBase64 ? 'speaking' : (result.deck?.current ? 'presenting' : 'idle'));
    broadcastRoom(meeting.id, {
      type: 'bot-speak',
      reply: result.reply,
      task: result.task,
      deck: result.deck,
      audioBase64: result.audioBase64,
      mime: result.mime,
      recorded: recordedBotTranscript
    });
    if (result.deck) {
      broadcastRoom(meeting.id, { type: 'deck-updated', deck: result.deck });
    }
    return result;
  } finally {
    setTimeout(() => {
      const current = rooms.get(meeting.id);
      if (current && current.botStatus === 'thinking') {
        setBotStatus(meeting.id, 'idle');
      }
    }, 300).unref();
  }
}

export async function handleRoomAudio(meeting: Meeting, input: { speaker?: string; audioBase64?: string; text?: string; direct?: boolean; seconds?: number }) {
  const speaker = (typeof input.speaker === 'string' && input.speaker.trim()) ? input.speaker.trim().slice(0, 80) : 'Participant';
  const direct = input.direct === true;
  if (!direct && meeting.status !== 'capturing') {
    return { skipped: true, reason: 'Consent capture is not active.' };
  }

  let text = typeof input.text === 'string' ? input.text.trim() : '';
  if (!text && typeof input.audioBase64 === 'string' && input.audioBase64) {
    if (!resolveStt().ready) {
      return { text: '', skipped: true, reason: 'Speech-to-text is not configured yet.' };
    }
    const cleanB64 = input.audioBase64.replace(/^data:audio\/[^;]+;base64,/, '');
    const wavBytes = Buffer.from(cleanB64, 'base64');
    if (wavBytes.length > 10_000_000) throw new Error('Audio chunk too large.');
    const dir = join(config.dataDir, 'room-audio');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const wavPath = join(dir, `${randomUUID()}.wav`);
    await writeFile(wavPath, wavBytes, { mode: 0o600 });
    try {
      text = await transcribeWav(wavPath, wavBytes, 'room.wav');
    } catch {
      if (!direct) return { text: '' };
      throw new Error('Could not transcribe audio chunk.');
    } finally {
      await rm(wavPath, { force: true }).catch(() => {});
    }
  }

  if (!text) return { text: '' };

  if (meeting.status === 'capturing' && meeting.consent_at) {
    await recordTranscript(meeting, speaker, text, input.seconds);
  }

  const room = ensureRoom(meeting.id);
  const shouldAnswer = direct || room.voiceMode === 'always' || isAddressedToBot(text, meeting.bot_name);
  if (shouldAnswer) {
    const bot = await handleBotPrompt(meeting, speaker, text);
    return { text, bot };
  }
  return { text };
}

export async function handleSlideUpload(meetingId: string, filename: string, dataBase64: string): Promise<DeckState> {
  const cleanB64 = dataBase64.replace(/^data:[^;]+;base64,/, '');
  const bytes = Buffer.from(cleanB64, 'base64');
  const deck = await importDeck(meetingId, filename, bytes);
  broadcastRoom(meetingId, { type: 'deck-updated', deck });
  setBotStatus(meetingId, 'presenting');
  return deck;
}

export async function handleSlideControl(meetingId: string, action: string, index?: number): Promise<DeckState> {
  const current = await getDeck(meetingId);
  if (!current.slides.length) return current;
  let nextIndex = current.current;
  if (action === 'next') nextIndex = Math.min(current.slides.length, current.current + 1);
  else if (action === 'prev') nextIndex = Math.max(1, current.current - 1);
  else if (action === 'goto' && typeof index === 'number') nextIndex = index;
  const deck = await setActiveSlide(meetingId, nextIndex);
  broadcastRoom(meetingId, { type: 'deck-updated', deck });
  setBotStatus(meetingId, 'presenting');
  return deck;
}

export async function upgradeRoomWebSocket(req: IncomingMessage, socket: Duplex, head: Buffer) {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const match = url.pathname.match(/^\/room-ws\/([a-f0-9-]{36})$/i);
  if (!match) {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const meetingId = match[1];
  const token = url.searchParams.get('token');
  const meeting = await getMeeting(meetingId);
  if (!validRoomToken(meeting, token)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }

  wss.handleUpgrade(req, socket, head, async ws => {
    const room = ensureRoom(meetingId);
    const peerId = randomUUID();
    const rawName = url.searchParams.get('name')?.trim().slice(0, 60) || 'Participant';
    const peer: Peer = { peerId, name: rawName, ws, audio: false, video: false, screen: false };
    room.peers.set(peerId, peer);

    const [deck, evidence] = await Promise.all([
      getDeck(meetingId),
      meeting!.consent_at
        ? query<Evidence>(`select id,kind,seconds,speaker,content from evidence where meeting_id=$1 order by seconds,id limit 200`, [meetingId])
        : Promise.resolve([])
    ]);

    ws.send(JSON.stringify({
      type: 'welcome',
      peerId,
      meeting: {
        id: meeting!.id,
        title: meeting!.title,
        bot_name: meeting!.bot_name,
        role: meeting!.role,
        provider: meeting!.provider,
        model: meeting!.model,
        status: meeting!.status,
        capturing: meeting!.status === 'capturing'
      },
      peers: [...room.peers.values()].filter(p => p.peerId !== peerId).map(p => ({
        peerId: p.peerId, name: p.name, audio: p.audio, video: p.video, screen: p.screen
      })),
      deck,
      tasks: room.tasks,
      voiceMode: room.voiceMode,
      botStatus: room.botStatus,
      evidence
    }));

    broadcastRoom(meetingId, {
      type: 'peer-joined',
      peer: { peerId, name: peer.name, audio: peer.audio, video: peer.video, screen: peer.screen }
    }, peerId);

    ws.on('message', async raw => {
      let msg: any;
      try { msg = JSON.parse(raw.toString('utf8')); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;

      if (['offer', 'answer', 'ice-candidate'].includes(msg.type) && typeof msg.to === 'string') {
        const target = room.peers.get(msg.to);
        if (target && target.ws.readyState === WebSocket.OPEN) {
          target.ws.send(JSON.stringify({ ...msg, from: peerId, fromName: peer.name }));
        }
        return;
      }
      if (msg.type === 'media-state') {
        peer.audio = Boolean(msg.audio);
        peer.video = Boolean(msg.video);
        peer.screen = Boolean(msg.screen);
        broadcastRoom(meetingId, { type: 'media-state', peerId, audio: peer.audio, video: peer.video, screen: peer.screen }, peerId);
        return;
      }
      if (msg.type === 'voice-mode' && (msg.mode === 'wake' || msg.mode === 'always')) {
        room.voiceMode = msg.mode;
        broadcastRoom(meetingId, { type: 'voice-mode', mode: msg.mode });
        return;
      }
      if (msg.type === 'slide-control' && typeof msg.action === 'string') {
        await handleSlideControl(meetingId, msg.action, typeof msg.index === 'number' ? msg.index : undefined).catch(() => {});
        return;
      }
      if (msg.type === 'ask-bot' && typeof msg.text === 'string') {
        const latest = await getMeeting(meetingId);
        if (!latest) return;
        await handleBotPrompt(latest, peer.name, msg.text).catch(err => {
          ws.send(JSON.stringify({ type: 'bot-error', message: err instanceof Error ? err.message : 'Bot failed to reply.' }));
        });
      }
    });

    ws.on('close', () => {
      room.peers.delete(peerId);
      broadcastRoom(meetingId, { type: 'peer-left', peerId });
    });
  });
}

function findCloudflared(): string | undefined {
  for (const candidate of ['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', 'C:\\Program Files\\cloudflared\\cloudflared.exe']) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/** Opens a scoped Cloudflare quick tunnel exposing ONLY this room's guest paths. */
export async function openRoomTunnel(meetingId: string, token: string, appPort: number): Promise<string> {
  const room = ensureRoom(meetingId);
  if (room.tunnel) return `${room.tunnel.url}/room/${meetingId}?token=${encodeURIComponent(token)}`;
  const binary = findCloudflared();
  if (!binary) throw new Error('Install cloudflared (`brew install cloudflared`) to share a public invite link.');

  const allowedPrefix = new RegExp(`^/(?:room/${meetingId}|room-api/${meetingId}(?:/.*)?|room-ws/${meetingId}|public/(?:room\\.(?:css|js)|favicon\\.svg))$`);
  const proxy = createServer((req: IncomingMessage, res: ServerResponse) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (!allowedPrefix.test(pathname)) {
      res.writeHead(403, { 'Content-Type': 'application/json' }).end('{"error":"Scoped tunnel only serves this room."}');
      return;
    }
    const upstream = httpRequest({
      hostname: '127.0.0.1',
      port: appPort,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: `127.0.0.1:${appPort}` }
    }, upRes => {
      res.writeHead(upRes.statusCode ?? 502, upRes.headers);
      upRes.pipe(res);
    });
    upstream.on('error', () => { res.writeHead(502).end(); });
    req.pipe(upstream);
  });

  proxy.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (pathname !== `/room-ws/${meetingId}`) {
      socket.destroy();
      return;
    }
    void upgradeRoomWebSocket(req, socket, head);
  });

  await new Promise<void>(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const proxyPort = (proxy.address() as { port: number }).port;

  const tunnelEnv = { ...process.env };
  delete tunnelEnv.HTTPS_PROXY;
  delete tunnelEnv.https_proxy;
  delete tunnelEnv.HTTP_PROXY;
  delete tunnelEnv.http_proxy;
  delete tunnelEnv.ALL_PROXY;
  delete tunnelEnv.all_proxy;
  delete tunnelEnv.SSL_CERT_FILE;

  const proc = spawn(binary, ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${proxyPort}`], {
    env: tunnelEnv,
    stdio: ['ignore', 'ignore', 'pipe']
  });

  const url = await new Promise<string>((resolve, reject) => {
    let settled = false;
    let stderrTail = '';
    const timer = setTimeout(() => {
      if (!settled) { settled = true; reject(new Error('Timed out opening public room tunnel.')); }
    }, 25_000);
    if (proc.stderr) {
      const rl = createInterface({ input: proc.stderr, crlfDelay: Infinity });
      rl.on('line', line => {
        stderrTail = (stderrTail + '\n' + line).slice(-1200);
        const found = line.match(/https:\/\/([a-z0-9-]+)\.trycloudflare\.com/i);
        if (found && found[1].toLowerCase() !== 'api' && !settled) {
          settled = true;
          clearTimeout(timer);
          resolve(found[0]);
        }
      });
    }
    proc.once('exit', code => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        const reason = stderrTail.split('\n').reverse().find(l => /failed|error/i.test(l))?.trim();
        reject(new Error(reason || `Tunnel exited (${code}).`));
      }
    });
  }).catch(err => {
    proc.kill();
    proxy.close();
    throw err;
  });

  room.tunnel = { proc, server: proxy, url };
  return `${url}/room/${meetingId}?token=${encodeURIComponent(token)}`;
}

export async function closeRoom(meetingId: string) {
  const room = rooms.get(meetingId);
  if (!room) return;
  for (const peer of room.peers.values()) {
    try { peer.ws.close(1000, 'Meeting ended'); } catch { /* ignore */ }
  }
  if (room.tunnel) {
    try { room.tunnel.proc.kill(); } catch { /* ignore */ }
    try { room.tunnel.server.close(); } catch { /* ignore */ }
  }
  rooms.delete(meetingId);
}

export async function shutdownRooms() {
  await Promise.all([...rooms.keys()].map(id => closeRoom(id)));
}

export async function readPublicAsset(name: 'room.html' | 'room.css' | 'room.js' | 'favicon.svg') {
  const url = new URL(`../public/${name}`, import.meta.url);
  const info = await stat(url);
  const hit = assetCache.get(name);
  if (hit && hit.mtimeMs === info.mtimeMs) return hit.bytes;
  const bytes = await readFile(url);
  assetCache.set(name, { mtimeMs: info.mtimeMs, bytes });
  return bytes;
}
