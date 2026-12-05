import { createHash, randomBytes, randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { clearOffset, isCapturing, startCapture, stopAllCaptures, stopCapture } from './capture.ts';
import { config, isProvider } from './config.ts';
import { getMeeting, notice, query } from './db.ts';
import type { Evidence, Meeting, Provider, Role, Status } from './db.ts';
import { deleteFrame, frameFingerprint, miniature, saveFrame } from './frames.ts';
import { analyze, emptyPlan, takeBatch } from './model.ts';
import { detectMeeting, isPlatform, platforms } from './platforms.ts';
import type { Platform } from './platforms.ts';
import { roles, toRole } from './roles.ts';
import { broadcastRoom, closeRoom, shutdownRooms } from './room.ts';
import { clearDeck } from './slides.ts';
import { resolveStt } from './stt.ts';

export class AppError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function text(value: unknown, maximum: number) {
  return typeof value === 'string' ? value.trim().slice(0, maximum) : '';
}

export function evidenceExpired(meeting: Meeting) {
  return meeting.evidence_expired || Boolean(meeting.ended_at && Date.now() - +new Date(meeting.ended_at) >= 7 * 86_400_000);
}

export function provider(value: unknown): Provider {
  if (!isProvider(value)) throw new AppError(400, 'Choose a supported model provider.');
  if (config.live && !config.providers[value].enabled) throw new AppError(409, 'That provider is not configured.');
  return value;
}

export function meetUrl(input: unknown) {
  const raw = text(input, 1_000);
  if (!raw) return undefined;
  const found = detectMeeting(raw);
  if (!found) throw new AppError(400, 'Paste a Google Meet, Zoom, Microsoft Teams, or Discord meeting link.');
  return found;
}

const locks = new Map<string, Promise<unknown>>();
async function serial<T>(key: string, work: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve();
  const job = previous.catch(() => {}).then(work);
  locks.set(key, job);
  try { return await job; }
  finally { if (locks.get(key) === job) locks.delete(key); }
}

async function setStatus(id: string, status: Status) {
  await query('update meetings set status = $2, updated_at = now() where id = $1', [id, status]);
}

export async function makeMeeting(input: Record<string, unknown>) {
  const choice = provider(input.provider);
  const role: Role = toRole(input.role);
  const botName = text(input.name, 50) || `AI ${roles[role].name}`;
  const found = meetUrl(input.url);
  const mode: 'room' | 'local' = input.mode === 'local' || (input.mode !== 'room' && Boolean(found)) ? 'local' : 'room';
  const platform: Platform = found?.platform ?? (isPlatform(input.platform) ? input.platform : 'meet');
  const id = randomUUID();
  const roomToken = mode === 'room' ? randomBytes(16).toString('hex') : null;
  const botId = config.live ? `${mode}:${id}` : null;
  const defaultTitle = mode === 'room'
    ? 'Briefroom WebRTC Room'
    : (config.live ? `${platforms[platform].name} call` : 'Pilot launch review');
  try {
    await query(`insert into meetings (id,bot_id,mode,room_token,meeting_url,title,bot_name,role,provider,model,screen,demo,status,platform)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`, [
      id, botId, mode, roomToken, found?.url ?? null, text(input.title, 100) || defaultTitle,
      botName, role, choice, config.providers[choice].model,
      input.screen !== false && config.providers[choice].vision, !config.live, 'ready', platform
    ]);
  } catch (error) {
    if ((error as { code?: string }).code === '23505') throw new AppError(409, 'End the current session first.');
    throw error;
  }
  return (await getMeeting(id))!;
}

async function addTranscript(meetingId: string, speaker: string, seconds: number, rawContent: string) {
  const content = text(rawContent, 3500);
  if (!content || !Number.isFinite(seconds) || seconds < 0) return;
  const cleanSpeaker = text(speaker, 100) || 'Participant';
  const marker = createHash('sha256').update(JSON.stringify([Math.round(seconds * 1000), cleanSpeaker, content])).digest('hex');
  await query(`insert into evidence (meeting_id,kind,seconds,speaker,content,marker)
    values ($1,'transcript',$2,$3,$4,$5) on conflict do nothing`, [meetingId, seconds, cleanSpeaker, content, marker]);
}

const frameSamples = new Map<string, { time: number; thumbnail: Buffer }>();
const frameChecks = new Map<string, number>();
function clearSamples(id: string) {
  for (const map of [frameSamples, frameChecks]) for (const key of map.keys()) if (key.startsWith(id + '/')) map.delete(key);
}
async function addFrame(meeting: Meeting, data: { timestamp: { relative: number }; participant?: { id?: string; name?: string }; buffer: string }) {
  const seconds = Number(data.timestamp?.relative);
  if (!Number.isFinite(seconds) || seconds < 0 || typeof data.buffer !== 'string' || data.buffer.length > 2_800_000) return;
  const source = `${meeting.id}/${data.participant?.id ?? 'share'}`;
  if (seconds - (frameChecks.get(source) ?? -10) < 2) return;
  frameChecks.set(source, seconds);
  const previous = frameSamples.get(source);
  if (previous && seconds - previous.time < 4) return;
  let png: Buffer;
  let thumbnail: Buffer;
  try {
    png = await sharp(Buffer.from(data.buffer, 'base64'), { limitInputPixels: 4_000_000 })
      .resize({ width: 960, height: 540, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    thumbnail = await miniature(png);
  } catch {
    await notice(meeting.id, 'A presentation frame could not be decoded.');
    return;
  }
  if (previous) {
    const delta = thumbnail.reduce((sum, value, index) => sum + Math.abs(value - previous.thumbnail[index]), 0) / thumbnail.length;
    if (delta < 4) return;
  }
  const count = await query<{ count: number }>(`select count(*)::int as count from evidence where meeting_id=$1 and kind='frame'`, [meeting.id]);
  if (count[0].count >= 90) {
    await notice(meeting.id, 'The presentation frame limit was reached.');
    return;
  }
  const marker = frameFingerprint(png);
  if ((await query('select 1 from evidence where meeting_id=$1 and marker=$2', [meeting.id, marker])).length) return;
  const key = randomUUID();
  await saveFrame(key, png);
  try {
    await query(`insert into evidence (meeting_id,kind,seconds,speaker,content,marker,frame_key)
      values ($1,'frame',$2,$3,'Shared screen frame',$4,$5)`, [
      meeting.id, seconds, text(data.participant?.name, 100) || 'Shared screen', marker, key
    ]);
    frameSamples.set(source, { time: seconds, thumbnail });
  } catch (error) {
    await deleteFrame(key);
    throw error;
  }
}

export async function uploadScreenshot(id: string, input: Record<string, unknown>) {
  return serial(id, async () => {
    const meeting = await getMeeting(id);
    if (!meeting?.consent_at || !meeting.screen || meeting.status !== 'capturing') {
      throw new AppError(409, 'Screenshots can be added while screen analysis is active.');
    }
    const seconds = Number(input.seconds);
    const image = typeof input.image === 'string' ? input.image.match(/^data:image\/(?:png|jpeg);base64,([A-Za-z0-9+/=]+)$/)?.[1] : undefined;
    if (!image || image.length > 2_800_000 || !Number.isFinite(seconds) || seconds < 0 || seconds > 86_400) {
      throw new AppError(400, 'Enter an elapsed time in seconds and choose a PNG or JPEG up to 2 MB.');
    }
    try { await sharp(Buffer.from(image, 'base64'), { limitInputPixels: 4_000_000 }).metadata(); }
    catch { throw new AppError(400, 'The screenshot could not be opened.'); }
    await addFrame(meeting, { timestamp: { relative: seconds }, participant: { id: randomUUID(), name: 'Organizer screenshot' }, buffer: image });
  });
}

async function addDemoEvidence(meeting: Meeting) {
  const samples = [
    [9, 'Leah', 'Let’s launch to twenty design partners. That was the original proposal.'],
    [32, 'Sam', 'The login test is a launch dependency. I can run the login test before the pilot opens.'],
    [57, 'Leah', 'I will draft the consent copy by Friday.'],
    [88, 'Leah', 'Correction: we agreed to start with five internal design partners. Replace the earlier twenty-person proposal.'],
    [140, 'Sam', 'Who will own the pilot feedback review?']
  ] as const;
  for (const [seconds, name, transcript] of samples) {
    await addTranscript(meeting.id, name, seconds, transcript);
  }
  if (meeting.screen) {
    const slide = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="960" height="540" viewBox="0 0 960 540">
      <rect width="960" height="540" fill="#f0f0fb"/>
      <rect x="68" y="62" width="96" height="8" rx="4" fill="#6262aa"/>
      <text x="68" y="167" fill="#20223a" font-size="69" font-family="sans-serif" font-weight="bold">Pilot readiness</text>
      <rect x="68" y="234" width="824" height="225" rx="21" fill="#fff"/>
      <text x="103" y="301" fill="#4b4d75" font-size="29" font-family="sans-serif">Launch dependency</text>
      <text x="103" y="376" fill="#20223a" font-size="50" font-family="sans-serif" font-weight="bold">Run the login test</text>
    </svg>`);
    const png = await sharp(slide).png().toBuffer();
    await addFrame(meeting, { timestamp: { relative: 30 }, participant: { id: 'demo-slide', name: 'Pilot readiness slide' }, buffer: png.toString('base64') });
  }
}

async function queueFinal(id: string, delay = 0) {
  const meeting = await getMeeting(id);
  if (!meeting || ['processing', 'complete', 'failed', 'canceled'].includes(meeting.status)) return;
  if (!meeting.consent_at) {
    await setStatus(id, 'canceled');
    return;
  }
  clearSamples(id);
  await query(`update meetings set status='ending', ended_at=coalesce(ended_at,now()), updated_at=now(),
    finalize_at=coalesce(finalize_at,now() + $2 * interval '1 second') where id=$1`, [id, delay]);
}

function captureCallbacks(meetingId: string) {
  return {
    onTranscript: async ({ speaker, seconds, text: transcript }: { speaker: string; seconds: number; text: string }) => {
      const current = await getMeeting(meetingId);
      if (!current?.consent_at || !['capturing', 'pausing', 'ending'].includes(current.status)) return;
      await addTranscript(meetingId, speaker, seconds, transcript);
    },
    onFrame: async ({ seconds, bufferBase64 }: { seconds: number; bufferBase64: string }) => {
      const current = await getMeeting(meetingId);
      if (!current?.consent_at || !current.screen || !['capturing', 'pausing', 'ending'].includes(current.status)) return;
      await addFrame(current, { timestamp: { relative: seconds }, participant: { id: 'local-screen', name: 'Shared screen' }, buffer: bufferBase64 });
    },
    onNotice: async (message: string) => {
      await notice(meetingId, message);
    },
    onFatal: async (message: string) => {
      await notice(meetingId, message);
      const current = await getMeeting(meetingId);
      if (current && ['capturing', 'warming'].includes(current.status)) {
        await setStatus(meetingId, 'paused');
      }
    }
  };
}

export async function control(id: string, action: string, input: Record<string, unknown>) {
  return serial(id, async () => {
    const meeting = await getMeeting(id);
    if (!meeting) throw new AppError(404, 'Meeting not found.');
    if (action === 'retry') {
      if (meeting.status !== 'failed' || !meeting.ended_at || evidenceExpired(meeting)) throw new AppError(409, 'This meeting cannot be retried.');
      const next = provider(input.provider);
      if (next !== meeting.provider && input.consent !== true) throw new AppError(400, 'Confirm consent for the new provider.');
      const changed = next !== meeting.provider;
      await query(`update meetings set provider=$2, model=$3, status='processing', updated_at=now(),
        summary=case when $4 then null else summary end, checkpoint=case when $4 then 0 else checkpoint end,
        provider_changed=provider_changed or $4 where id=$1`,
        [id, next, changed ? config.providers[next].model : meeting.model, changed]);
      return (await getMeeting(id))!;
    }
    if (action === 'end') {
      if (!['joining', 'waiting', 'ready', 'warming', 'capturing', 'pausing', 'paused'].includes(meeting.status)) {
        throw new AppError(409, 'This meeting has already ended.');
      }
      if (!meeting.demo) {
        if (meeting.mode === 'local' && meeting.consent_at && isCapturing(id)) {
          await setStatus(id, 'ending');
          await stopCapture(id);
        }
        clearOffset(id);
      }
      if (meeting.mode === 'room') {
        await closeRoom(id);
      }
      await queueFinal(id, 0);
      return (await getMeeting(id))!;
    }
    if (action === 'start' || action === 'resume') {
      if (meeting.status !== (action === 'start' ? 'ready' : 'paused')) throw new AppError(409, 'Capture cannot start in this state.');
      if (input.consent !== true) throw new AppError(400, 'Confirm participant consent first.');
      if (meeting.demo) {
        await query(`update meetings set consent_at=coalesce(consent_at,now()), status='capturing', updated_at=now() where id=$1`, [id]);
        if (action === 'start') await addDemoEvidence(meeting);
        if (meeting.mode === 'room') broadcastRoom(id, { type: 'capture-state', capturing: true, status: 'capturing' });
        return (await getMeeting(id))!;
      }
      const stt = resolveStt();
      if (!stt.ready) throw new AppError(409, stt.detail);

      if (meeting.mode === 'room') {
        await query(`update meetings set consent_at=coalesce(consent_at,now()), status='capturing', updated_at=now() where id=$1`, [id]);
        broadcastRoom(id, { type: 'capture-state', capturing: true, status: 'capturing' });
        return (await getMeeting(id))!;
      }

      await query(`update meetings set consent_at=coalesce(consent_at,now()), status='warming', updated_at=now() where id=$1`, [id]);
      try {
        await startCapture(id, meeting.screen, captureCallbacks(id));
        await setStatus(id, 'capturing');
      } catch (error) {
        await setStatus(id, meeting.status);
        if (action === 'start') await query('update meetings set consent_at=null where id=$1', [id]);
        const message = error instanceof Error ? error.message : 'Local capture could not start.';
        await notice(id, message);
        throw new AppError(409, message);
      }
    } else if (action === 'pause') {
      if (!['warming', 'capturing', 'pausing'].includes(meeting.status)) throw new AppError(409, 'Capture is not active.');
      if (meeting.demo || meeting.mode === 'room') {
        await setStatus(id, 'paused');
        if (meeting.mode === 'room') broadcastRoom(id, { type: 'capture-state', capturing: false, status: 'paused' });
        return (await getMeeting(id))!;
      }
      await setStatus(id, 'pausing');
      await stopCapture(id);
      await setStatus(id, 'paused');
    } else {
      throw new AppError(404, 'Unknown meeting control.');
    }
    return (await getMeeting(id))!;
  });
}

let working = false;
const lastBatch = new Map<string, number>();
export async function runWorker() {
  if (working) return;
  working = true;
  try {
    await query(`update meetings set status='processing', updated_at=now()
      where status='ending' and finalize_at <= now()`);
    const meetings = await query<Meeting>(`select * from meetings
      where status in ('capturing','processing') order by created_at limit 25`);
    for (const row of meetings) {
      if (row.status !== 'processing' && (row.status !== 'capturing' || row.demo || Date.now() - (lastBatch.get(row.id) ?? 0) < 55_000)) continue;
      lastBatch.set(row.id, Date.now());
      const start = await getMeeting(row.id);
      if (!start || start.status !== row.status) continue;
      const rows = await query<Evidence>('select * from evidence where meeting_id=$1 and id>$2 order by id limit 90', [row.id, row.checkpoint]);
      try {
        if (rows.length && !row.demo) {
          const batch = takeBatch(rows);
          const result = await analyze(row, batch, false);
          await query(`update meetings set summary=$2, checkpoint=$3, actual_model=$4
            where id=$1 and checkpoint=$5 and status in ('capturing','pausing','paused','ending','processing')`, [
            row.id, JSON.stringify(result.plan), batch.at(-1)!.id, result.model, row.checkpoint
          ]);
          continue;
        }
        if (row.status !== 'processing') continue;
        if (row.saw_share && !(await query("select 1 from evidence where meeting_id=$1 and kind='frame' limit 1", [row.id])).length) {
          const message = 'A screen share was reported, but no presentation frames were received.';
          await notice(row.id, message);
          if (!row.notice.includes(message)) row.notice.push(message);
        }
        if (!rows.length && !row.summary) {
          await notice(row.id, 'No meeting evidence was received.');
          await finish(row.id, emptyPlan, null);
          continue;
        }
        const result = await analyze(row, rows, true);
        await finish(row.id, result.plan, result.model);
      } catch (error) {
        await notice(row.id, error instanceof Error ? error.message : 'Plan generation failed.');
        if (row.status === 'processing') await setStatus(row.id, 'failed');
      }
    }
  } finally { working = false; }
}

async function finish(id: string, plan: Meeting['draft'], model: string | null) {
  await query(`update meetings set status='complete',draft=$2,summary=null,actual_model=$3,
    revision=revision+1,updated_at=now() where id=$1 and status='processing'`, [id, JSON.stringify(plan), model]);
  lastBatch.delete(id);
}

export async function purgeEvidence(id: string) {
  const rows = await query<Evidence>('select frame_key from evidence where meeting_id=$1 and frame_key is not null', [id]);
  for (const row of rows) await deleteFrame(row.frame_key!);
  await query('delete from evidence where meeting_id=$1', [id]);
  await query('update meetings set evidence_expired=true,summary=null where id=$1', [id]);
}

export async function removeMeeting(id: string) {
  await serial(id, async () => {
    const m = await getMeeting(id);
    if (!m) return;
    if (!['complete', 'failed', 'canceled'].includes(m.status)) throw new AppError(409, 'End the session before deleting it.');
    await stopCapture(id);
    await closeRoom(id);
    await clearDeck(id);
    clearOffset(id);
    await purgeEvidence(id);
    await query('delete from meetings where id=$1', [id]);
  });
}

export async function prune() {
  const rows = await query<Meeting>(`select * from meetings where
    coalesce(ended_at,created_at) < now() - interval '30 days'
    or (not evidence_expired and ended_at < now() - interval '7 days')`);
  for (const row of rows) {
    if (['ending', 'processing'].includes(row.status) && evidenceExpired(row)) {
      await setStatus(row.id, 'failed');
      await notice(row.id, 'Evidence expired before plan generation could finish.');
      row.status = 'failed';
    }
    if (+new Date(row.ended_at || row.created_at) < Date.now() - 30 * 86_400_000) {
      if (['complete', 'failed', 'canceled'].includes(row.status)) await removeMeeting(row.id);
    } else await serial(row.id, () => purgeEvidence(row.id));
  }
  await query("delete from usage_reservations where created_at < now() - interval '90 days'");
}

export async function shutdownCapture() {
  await Promise.all([stopAllCaptures(), shutdownRooms()]);
}
