import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { config, isProvider, validateConfiguration } from './config.ts';
import { platforms } from './platforms.ts';
import { roles, toRole } from './roles.ts';
import {
  handleBotPrompt,
  handleRoomAudio,
  handleSlideControl,
  handleSlideUpload,
  openRoomTunnel,
  readPublicAsset,
  roomInfo,
  upgradeRoomWebSocket,
  validRoomToken
} from './room.ts';
import { getDeck, readSlidePng } from './slides.ts';
import { resolveStt } from './stt.ts';

validateConfiguration();
const { closeDb, getMeeting, query } = await import('./db.ts');
const { AppError, control, evidenceExpired, makeMeeting, prune, removeMeeting, runWorker, shutdownCapture, uploadScreenshot } = await import('./meetings.ts');
const { handoffPrompt, parsePlan } = await import('./model.ts');
const { readFrame, tileJpeg } = await import('./frames.ts');
const { clearCompanyLogo, companyLogo, hasCustomCompanyLogo, providerMark, saveCompanyLogo, saveModelMark } = await import('./branding.ts');

const expectedPassword = createHash('sha256').update(config.password ?? '').digest();
const localUiHost = config.localUiOrigin ? new URL(config.localUiOrigin).host : undefined;

function headers(res: ServerResponse, isRoomHtml = false) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    isRoomHtml
      ? "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; media-src 'self' blob:; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
      : "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
  );
}

function send(res: ServerResponse, status: number, body: unknown = undefined, type = 'application/json') {
  res.statusCode = status;
  if (body !== undefined) res.setHeader('Content-Type', type);
  res.end(body === undefined ? undefined : Buffer.isBuffer(body) ? body : type === 'application/json' ? JSON.stringify(body) : String(body));
}

/** Scoped CORS for token-protected room endpoints and static room assets so GitHub Pages can join directly. */
function roomCors(req: IncomingMessage, res: ServerResponse): boolean {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Room-Token');
  res.setHeader('Access-Control-Max-Age', '600');
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

async function readBody(req: IncomingMessage, limit = 80_000) {
  if (Number(req.headers['content-length']) > limit) throw new AppError(413, 'Request is too large.');
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) throw new AppError(413, 'Request is too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
function parseBody(raw: string): Record<string, unknown> {
  try {
    const data = JSON.parse(raw);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('expected object');
    return data;
  } catch { throw new AppError(400, 'Expected a JSON object.'); }
}

function authorized(req: IncomingMessage) {
  if (!config.live) return /^(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(req.headers.host ?? '');
  if (localUiHost && req.headers.host !== localUiHost) return false;
  const token = req.headers.authorization;
  if (!token?.startsWith('Basic ')) return false;
  const value = Buffer.from(token.slice(6), 'base64').toString('utf8');
  const split = value.indexOf(':');
  return split !== -1 && value.slice(0, split) === 'organizer'
    && timingSafeEqual(expectedPassword, createHash('sha256').update(value.slice(split + 1)).digest());
}

function requireSameOrigin(req: IncomingMessage) {
  if (!['POST', 'PATCH', 'DELETE'].includes(req.method || '')) return;
  const allowed = config.live ? config.localUiOrigin ?? `http://${req.headers.host}` : `http://${req.headers.host}`;
  if ((req.headers.origin && req.headers.origin !== allowed) || req.headers['sec-fetch-site'] === 'cross-site') {
    throw new AppError(403, 'Cross-origin request rejected.');
  }
  if (req.method !== 'DELETE' && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new AppError(415, 'Use application/json.');
  }
}

const server = createServer(async (req, res) => {
  const { pathname: path, searchParams } = new URL(req.url ?? '/', 'http://localhost');
  const method = req.method;
  headers(res, path.startsWith('/room/'));

  try {
    // Public room static assets
    if (path.startsWith('/public/')) {
      if (roomCors(req, res)) return;
      if (path === '/public/room.css' && method === 'GET') {
        return send(res, 200, await readPublicAsset('room.css'), 'text/css; charset=utf-8');
      }
      if (path === '/public/room.js' && method === 'GET') {
        return send(res, 200, await readPublicAsset('room.js'), 'application/javascript; charset=utf-8');
      }
      if (path === '/public/favicon.svg' && method === 'GET') {
        return send(res, 200, await readPublicAsset('favicon.svg'), 'image/svg+xml');
      }
    }

    // Token-authenticated WebRTC room web UI & room guest endpoints
    const roomHtmlMatch = path.match(/^\/room\/([a-f0-9-]{36})$/i);
    if (roomHtmlMatch && method === 'GET') {
      const meeting = await getMeeting(roomHtmlMatch[1]);
      if (!validRoomToken(meeting, searchParams.get('token'))) {
        return send(res, 401, { error: 'Valid room invite token required.' });
      }
      return send(res, 200, await readPublicAsset('room.html'), 'text/html; charset=utf-8');
    }

    const roomApiMatch = path.match(/^\/room-api\/([a-f0-9-]{36})\/(.+)$/i);
    if (roomApiMatch) {
      if (roomCors(req, res)) return;
      const [, roomId, roomAction] = roomApiMatch;
      const meeting = await getMeeting(roomId);
      const token = searchParams.get('token') ?? (typeof req.headers['x-room-token'] === 'string' ? req.headers['x-room-token'] : undefined);
      if (!validRoomToken(meeting, token) || !meeting) {
        return send(res, 401, { error: 'Valid room invite token required.' });
      }
      if (roomAction === 'state' && method === 'GET') {
        const [deck, info] = await Promise.all([getDeck(roomId), Promise.resolve(roomInfo(roomId))]);
        return send(res, 200, {
          meeting: { id: meeting.id, title: meeting.title, bot_name: meeting.bot_name, role: meeting.role, provider: meeting.provider, model: meeting.model, status: meeting.status },
          deck,
          ...info
        });
      }
      if (roomAction === 'logo' && method === 'GET') {
        return send(res, 200, await companyLogo(), 'image/png');
      }
      if (roomAction.startsWith('slide/') && method === 'GET') {
        const idx = Number(roomAction.slice(6));
        const png = Number.isSafeInteger(idx) && idx > 0 ? await readSlidePng(roomId, idx) : undefined;
        return png ? send(res, 200, png, 'image/png') : send(res, 404, { error: 'Slide not found.' });
      }
      if (roomAction === 'audio' && method === 'POST') {
        const body = parseBody(await readBody(req, 12_000_000));
        return send(res, 200, await handleRoomAudio(meeting, body as any));
      }
      if (roomAction === 'ask' && method === 'POST') {
        const body = parseBody(await readBody(req, 32_000));
        if (typeof body.text !== 'string' || !body.text.trim()) throw new AppError(400, 'Enter a prompt for the bot.');
        const speaker = typeof body.speaker === 'string' && body.speaker.trim() ? body.speaker.trim() : 'Participant';
        return send(res, 200, await handleBotPrompt(meeting, speaker, body.text));
      }
      if (roomAction === 'slides' && method === 'POST') {
        const body = parseBody(await readBody(req, 35_000_000));
        if (typeof body.filename !== 'string' || typeof body.dataBase64 !== 'string') {
          throw new AppError(400, 'Provide filename and dataBase64.');
        }
        return send(res, 200, await handleSlideUpload(roomId, body.filename, body.dataBase64));
      }
      if (roomAction === 'slide-control' && method === 'POST') {
        const body = parseBody(await readBody(req, 16_000));
        if (typeof body.action !== 'string') throw new AppError(400, 'Specify action.');
        return send(res, 200, await handleSlideControl(roomId, body.action, typeof body.index === 'number' ? body.index : undefined));
      }
      return send(res, 404, { error: 'Room route not found.' });
    }

    // Organizer-only API routes
    if (!authorized(req)) {
      if (config.live) res.setHeader('WWW-Authenticate', 'Basic realm="Briefroom", charset="UTF-8"');
      return send(res, config.live ? 401 : 403, { error: 'Organizer access required.' });
    }
    requireSameOrigin(req);

    if (path === '/api/config' && method === 'GET') {
      const providers = Object.entries(config.providers).map(([id, p]) => ({
        id, name: p.name, model: p.model, label: p.label, vision: p.vision, key_name: p.keyName, free: p.free,
        available: !config.live || p.enabled
      }));
      const meetingPlatforms = Object.entries(platforms).map(([id, item]) => ({
        id, name: item.name, example: item.example, available: true
      }));
      const roleList = Object.entries(roles).map(([id, item]) => ({ id, name: item.name, focus: item.focus }));
      const stt = resolveStt();
      const customLogo = await hasCustomCompanyLogo();
      const bot = {
        backend: 'room',
        name: 'Briefroom Room · Self-hosted WebRTC & AI Bot',
        camera: true
      };
      return send(res, 200, { live: config.live, providers, platforms: meetingPlatforms, roles: roleList, bot, stt, customLogo });
    }

    if (path === '/api/company-logo' && method === 'GET') {
      res.setHeader('X-Custom-Logo', String(await hasCustomCompanyLogo()));
      return send(res, 200, await companyLogo(), 'image/png');
    }
    if (path === '/api/company-logo' && method === 'PATCH') {
      const { image } = parseBody(await readBody(req, 4_200_000));
      if (typeof image !== 'string' || !await saveCompanyLogo(Buffer.from(image, 'base64'))) {
        throw new AppError(400, 'Choose a PNG, JPEG, or WebP logo under 3 MB.');
      }
      return send(res, 204);
    }
    if (path === '/api/company-logo' && method === 'DELETE') {
      await clearCompanyLogo();
      return send(res, 204);
    }

    const logoId = path.match(/^\/api\/provider-mark\/([a-z]+)$/)?.[1];
    if ((isProvider(logoId) || logoId === 'antigravity') && method === 'GET') {
      const model = searchParams.get('model') ?? (isProvider(logoId) ? config.providers[logoId].model : '');
      const mark = await providerMark(logoId, model);
      return mark ? send(res, 200, mark, 'image/png') : send(res, 404, { error: 'No provider logo is installed.' });
    }
    if (isProvider(logoId) && method === 'PATCH') {
      const { png } = parseBody(await readBody(req, 2_670_000));
      if (typeof png !== 'string' || !await saveModelMark(logoId, config.providers[logoId].model, Buffer.from(png, 'base64'))) {
        throw new AppError(400, 'Choose a PNG logo under 2 MB and 4 megapixels.');
      }
      return send(res, 204);
    }
    if (path === '/api/meet-preview' && method === 'GET') {
      const provider = searchParams.get('provider');
      if (!isProvider(provider)) throw new AppError(400, 'Choose a supported model provider.');
      const name = searchParams.get('name')?.trim().slice(0, 50) || 'Briefroom';
      const image = await tileJpeg(name, provider, config.providers[provider].model, false, toRole(searchParams.get('role')));
      return send(res, 200, image, 'image/jpeg');
    }
    if (path === '/api/meetings' && method === 'GET') {
      const rows = await query(`select id,title,bot_name,role,platform,provider,status,created_at,actual_model,model,demo,mode,room_token,meeting_url
        from meetings order by created_at desc limit 60`);
      return send(res, 200, rows);
    }
    if (path === '/api/meetings' && method === 'POST') return send(res, 201, await makeMeeting(parseBody(await readBody(req))));
    const matched = path.match(/^\/api\/meetings\/([a-f0-9-]{36})(?:\/(.+))?$/i);
    if (!matched) return send(res, 404, { error: 'Route not found.' });
    const [, id, action] = matched;
    const meeting = await getMeeting(id);
    if (!meeting) return send(res, 404, { error: 'Meeting not found.' });

    if (!action && method === 'GET') {
      const expired = evidenceExpired(meeting);
      const [evidence, deck] = await Promise.all([
        expired ? Promise.resolve([]) : query(`select id,kind,seconds,speaker,content from evidence where meeting_id=$1 order by seconds,id limit 2000`, [id]),
        getDeck(id)
      ]);
      return send(res, 200, { meeting: { ...meeting, evidence_expired: expired }, evidence, deck, room: roomInfo(id) });
    }
    if (!action && method === 'DELETE') {
      await removeMeeting(id);
      return send(res, 204);
    }
    if (action?.startsWith('frame/') && method === 'GET') {
      if (evidenceExpired(meeting)) return send(res, 404);
      const frameId = Number(action.slice(6));
      if (!Number.isSafeInteger(frameId) || frameId < 1) return send(res, 404);
      const [frame] = await query<{frame_key: string}>('select frame_key from evidence where meeting_id=$1 and id=$2 and frame_key is not null', [id, frameId]);
      if (!frame) return send(res, 404);
      return send(res, 200, await readFrame(frame.frame_key), 'image/png');
    }
    if (action?.startsWith('slide/') && method === 'GET') {
      const slideIdx = Number(action.slice(6));
      const png = Number.isSafeInteger(slideIdx) && slideIdx > 0 ? await readSlidePng(id, slideIdx) : undefined;
      return png ? send(res, 200, png, 'image/png') : send(res, 404, { error: 'Slide not found.' });
    }
    if (action === 'slides' && method === 'POST') {
      const body = parseBody(await readBody(req, 35_000_000));
      if (typeof body.filename !== 'string' || typeof body.dataBase64 !== 'string') {
        throw new AppError(400, 'Choose a .pptx, .pdf, .md, or image presentation.');
      }
      return send(res, 200, await handleSlideUpload(id, body.filename, body.dataBase64));
    }
    if (action === 'slide-control' && method === 'POST') {
      const body = parseBody(await readBody(req, 16_000));
      if (typeof body.action !== 'string') throw new AppError(400, 'Specify a slide action.');
      return send(res, 200, await handleSlideControl(id, body.action, typeof body.index === 'number' ? body.index : undefined));
    }
    if (action === 'ask' && method === 'POST') {
      const body = parseBody(await readBody(req, 32_000));
      if (typeof body.text !== 'string' || !body.text.trim()) throw new AppError(400, 'Enter a question or task for the bot.');
      return send(res, 200, await handleBotPrompt(meeting, 'Organizer', body.text));
    }
    if (action === 'share' && method === 'POST') {
      if (meeting.mode !== 'room' || !meeting.room_token) throw new AppError(409, 'Only WebRTC rooms have invite links.');
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : config.port;
      const shareUrl = await openRoomTunnel(id, meeting.room_token, port);
      const tunnelOrigin = new URL(shareUrl).origin;
      const appUrl = `briefroom://join?host=${encodeURIComponent(tunnelOrigin)}&room=${encodeURIComponent(id)}&token=${encodeURIComponent(meeting.room_token)}`;
      const webUrl = config.shareWebUrl
        ? `${config.shareWebUrl.replace(/\/$/, '')}#host=${encodeURIComponent(tunnelOrigin)}&room=${encodeURIComponent(id)}&token=${encodeURIComponent(meeting.room_token)}`
        : shareUrl;
      return send(res, 200, { shareUrl, appUrl, webUrl });
    }
    if (action === 'screenshot' && method === 'POST') {
      await uploadScreenshot(id, parseBody(await readBody(req, 3_000_000)));
      return send(res, 204);
    }
    if (action === 'plan' && method === 'PATCH') {
      const body = parseBody(await readBody(req));
      const sourceRows = await query<{id: number}>('select id from evidence where meeting_id=$1', [id]);
      const previous = meeting.draft;
      const previousIds = previous ? [...previous.decisions, ...previous.actions, ...previous.dependencies, ...previous.questions].flatMap(item => item.sources) : [];
      const ids = new Set([...sourceRows.map(row => row.id), ...previousIds]);
      let draft;
      try { draft = parsePlan(body.plan, ids); }
      catch { throw new AppError(400, 'The edited plan has invalid fields.'); }
      const [updated] = await query(`update meetings set draft=$2,revision=revision+1,updated_at=now()
        where id=$1 and status='complete' and revision=$3 returning *`, [id, JSON.stringify(draft), body.revision]);
      if (!updated) throw new AppError(409, 'The plan changed. Reload before saving.');
      return send(res, 200, updated);
    }
    if (action === 'handoff' && method === 'GET') {
      if (meeting.status !== 'complete' || !meeting.draft) throw new AppError(409, 'The action plan is not ready.');
      return send(res, 200, { prompt: handoffPrompt(meeting.draft), revision: meeting.revision });
    }
    if (action === 'handoff' && method === 'POST') {
      const body = parseBody(await readBody(req));
      if (meeting.status !== 'complete' || !meeting.draft || body.revision !== meeting.revision) {
        throw new AppError(409, 'Save and review the current plan first.');
      }
      if (body.approved !== true) throw new AppError(400, 'Review and approve the payload first.');
      return send(res, 200, { prompt: handoffPrompt(meeting.draft) });
    }
    if (action && method === 'POST') {
      return send(res, 200, await control(id, action, parseBody(await readBody(req))));
    }
    return send(res, 404, { error: 'Route not found.' });
  } catch (error) {
    if (error instanceof AppError) return send(res, error.status, { error: error.message });
    console.error('Request failed', error instanceof Error ? error.name : 'Unknown error');
    return send(res, 500, { error: 'The request failed. Check server configuration or try again.' });
  }
});

server.on('upgrade', (req, socket, head) => {
  void upgradeRoomWebSocket(req, socket, head);
});

await prune();
const work = setInterval(() => void runWorker().catch(() => console.error('Meeting worker tick failed.')), 1_000);
const cleanup = setInterval(() => void prune().catch(() => console.error('Evidence cleanup will retry.')), 60_000);
server.listen(config.port, config.host, () => {
  const address = server.address();
  console.log(`Briefroom ${config.live ? 'live' : 'demo'} listening on http://${config.host}:${typeof address === 'object' && address ? address.port : config.port}`);
});
function shutdown() {
  clearInterval(work);
  clearInterval(cleanup);
  void shutdownCapture().catch(() => {}).finally(() => {
    server.close(() => { void closeDb().finally(() => process.exit(0)); });
  });
}
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
const desktopPid = Number(process.env.BRIEFROOM_DESKTOP_PID);
if (!config.live && Number.isSafeInteger(desktopPid) && desktopPid > 0) {
  setInterval(() => {
    try { process.kill(desktopPid, 0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ESRCH') shutdown(); }
  }, 2500).unref();
}
