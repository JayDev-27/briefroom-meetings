(() => {
  const appEl = document.getElementById('app');

  function parseInvite(raw) {
    if (!raw) return null;
    try {
      const cleaned = raw.trim();
      const normalized = cleaned.startsWith('briefroom://')
        ? cleaned.replace(/^briefroom:\/\//, 'https://briefroom.local/')
        : cleaned;
      const u = new URL(normalized);
      const q = u.searchParams;
      const h = new URLSearchParams(u.hash.replace(/^#/, ''));
      if (q.get('link')) return parseInvite(q.get('link'));
      const pathMatch = u.pathname.match(/\/room\/([a-f0-9-]{36})/i);
      const room = pathMatch?.[1] || q.get('room') || h.get('room') || '';
      const token = q.get('token') || h.get('token') || '';
      let host = q.get('host') || h.get('host') || '';
      if (!host && u.hostname !== 'briefroom.local' && pathMatch) host = u.origin;
      if (!room || !token || !host) return null;
      return { host: host.replace(/\/$/, ''), room, token };
    } catch {
      return null;
    }
  }

  function resolveInitialRoom() {
    const direct = parseInvite(location.href);
    if (direct) return direct;
    const saved = sessionStorage.getItem('briefroom_last_invite');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (parsed?.host && parsed?.room && parsed?.token) return parsed;
      } catch { /* ignore */ }
    }
    return { host: '', room: '', token: '' };
  }

  let target = resolveInitialRoom();
  const fallbackIcon = location.pathname.startsWith('/room/') ? '/public/favicon.svg' : './favicon.svg';

  const savedTheme = localStorage.getItem('briefroom_room_theme') || 'warm';
  const sunSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  const moonSvg = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.4 15.5A8.7 8.7 0 0 1 8.5 3.6 9 9 0 1 0 20.4 15.5Z"/></svg>';
  applyTheme(savedTheme);

  function applyTheme(t) {
    const valid = t === 'black' ? 'black' : 'warm';
    appEl.dataset.theme = valid;
    localStorage.setItem('briefroom_room_theme', valid);
    const btn = document.getElementById('theme-toggle-btn');
    if (btn) {
      btn.innerHTML = valid === 'black' ? sunSvg : moonSvg;
      btn.title = valid === 'black' ? 'Switch to Light mode' : 'Switch to Dark mode';
    }
  }
  document.getElementById('theme-toggle-btn')?.addEventListener('click', () => {
    applyTheme(appEl.dataset.theme === 'black' ? 'warm' : 'black');
  });

  const hasTarget = () => Boolean(target.host && target.room && target.token);
  const apiUrl = (path) => `${target.host}/room-api/${target.room}${path}${path.includes('?') ? '&' : '?'}token=${encodeURIComponent(target.token)}`;
  const appDeepLink = () => `briefroom://join?host=${encodeURIComponent(target.host)}&room=${encodeURIComponent(target.room)}&token=${encodeURIComponent(target.token)}`;

  function syncRoomMetadata() {
    const inviteBox = document.getElementById('invite-box');
    const appTop = document.getElementById('open-app-link');
    const appJoin = document.getElementById('join-app-btn');
    const joinBtn = document.getElementById('join-btn');
    if (!hasTarget()) {
      inviteBox?.classList.remove('hidden');
      joinBtn.disabled = true;
      appTop?.classList.add('hidden');
      appJoin?.classList.add('hidden');
      document.getElementById('join-company-logo').src = fallbackIcon;
      return;
    }
    inviteBox?.classList.add('hidden');
    joinBtn.disabled = false;
    const deep = appDeepLink();
    if (appTop) { appTop.href = deep; appTop.classList.remove('hidden'); }
    if (appJoin) { appJoin.href = deep; appJoin.classList.remove('hidden'); }
    sessionStorage.setItem('briefroom_last_invite', JSON.stringify(target));
    const logoSrc = apiUrl('/logo');
    document.getElementById('join-company-logo').src = logoSrc;
    document.getElementById('bot-company-logo').src = logoSrc;
    fetch(apiUrl('/state')).then(r => r.ok ? r.json() : null).then(state => {
      if (!state) return;
      document.getElementById('join-heading').textContent = state.meeting.title;
      document.getElementById('join-meta').textContent = `${state.meeting.bot_name} · ${state.meeting.model} · Self-hosted WebRTC`;
      document.getElementById('room-title').textContent = state.meeting.title;
      setCaptureState(state.meeting.status === 'capturing', state.meeting.status);
    }).catch(() => {});
  }

  function resolveInviteInput() {
    const raw = document.getElementById('invite-link-input').value;
    const errEl = document.getElementById('invite-error');
    const parsed = parseInvite(raw);
    if (!parsed) {
      if (errEl) errEl.textContent = 'Paste a valid Briefroom share link or briefroom:// URL.';
      return;
    }
    if (errEl) errEl.textContent = '';
    target = parsed;
    if (!location.pathname.startsWith('/room/')) {
      history.replaceState(null, '', `#host=${encodeURIComponent(target.host)}&room=${encodeURIComponent(target.room)}&token=${encodeURIComponent(target.token)}`);
    }
    syncRoomMetadata();
  }

  document.getElementById('resolve-invite-btn')?.addEventListener('click', resolveInviteInput);
  document.getElementById('invite-link-input')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); resolveInviteInput(); }
  });

  try {
    const profile = JSON.parse(localStorage.getItem('briefroom_profile') || '{}');
    const nameEl = document.getElementById('display-name');
    if (profile.name && nameEl) nameEl.value = profile.name;
  } catch { /* ignore */ }

  document.getElementById('copy-link-btn').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(location.href);
      document.getElementById('copy-link-btn').textContent = 'Copied';
      setTimeout(() => { document.getElementById('copy-link-btn').textContent = 'Copy Invite'; }, 1800);
    } catch { /* ignore */ }
  });

  document.querySelectorAll('.inspector-tabs .tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.inspector-tabs .tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
      tab.classList.add('active');
      document.getElementById('panel-' + tab.dataset.tab).classList.add('active');
    });
  });

  let ws = null;
  let localStream = null;
  let screenStream = null;
  let micEnabled = true;
  let camEnabled = false;
  let talkingToBot = false;
  let botSpeakingUntil = 0;
  let capturing = false;
  let botName = 'Briefroom AI';
  const pcs = new Map();
  const remoteEls = new Map();
  let audioCtx = null;
  let audioQueue = Promise.resolve();

  function setCaptureState(isLive, statusLabel) {
    capturing = Boolean(isLive);
    const pill = document.getElementById('capture-pill');
    const lbl = document.getElementById('capture-label');
    pill.classList.toggle('live', capturing);
    lbl.textContent = capturing ? 'Listening with consent' : (statusLabel || 'Ready');
  }

  function renderSlideDeck(deck) {
    const stage = document.getElementById('slides-stage');
    const list = document.getElementById('slides-feed');
    const countEl = document.getElementById('slides-count');
    const slides = (deck && deck.slides) || [];
    countEl.textContent = String(slides.length);
    list.innerHTML = '';

    if (!slides.length) {
      stage.classList.add('hidden');
      return;
    }
    stage.classList.remove('hidden');
    const current = Math.max(1, Math.min(slides.length, deck.current || 1));
    const active = slides.find(s => s.index === current) || slides[0];
    document.getElementById('slide-counter').textContent = `Slide ${active.index} / ${slides.length}`;
    document.getElementById('slide-title').textContent = active.title || `Slide ${active.index}`;
    document.getElementById('slide-img').src = apiUrl(`/slide/${active.index}?v=${slides.length}`);

    slides.forEach(s => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'slide-item' + (s.index === active.index ? ' active' : '');
      btn.innerHTML = `<img src="${apiUrl(`/slide/${s.index}?v=${slides.length}`)}" alt=""><strong class="small">${s.index}. ${escapeHtml(s.title)}</strong>`;
      btn.addEventListener('click', () => {
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'slide-control', action: 'goto', index: s.index }));
        }
      });
      list.appendChild(btn);
    });
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  }

  function appendTranscript(speaker, text, seconds, isBot) {
    const feed = document.getElementById('transcript-feed');
    const el = document.createElement('div');
    el.className = 'entry' + (isBot ? ' bot' : '');
    const t = typeof seconds === 'number' ? `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}` : 'now';
    el.innerHTML = `<div class="entry-head"><span>${escapeHtml(speaker)}</span><span class="mono">${t}</span></div><p>${escapeHtml(text)}</p>`;
    feed.appendChild(el);
    feed.scrollTop = feed.scrollHeight;
  }

  function appendTask(task) {
    if (!task) return;
    const feed = document.getElementById('tasks-feed');
    const countEl = document.getElementById('tasks-count');
    const el = document.createElement('div');
    el.className = 'entry';
    el.innerHTML = `<div class="entry-head"><span>${escapeHtml(task.kind.toUpperCase())}</span><span class="mono">${escapeHtml(task.summary)}</span></div><p>${escapeHtml(task.detail || '')}</p>`;
    feed.appendChild(el);
    feed.scrollTop = feed.scrollHeight;
    countEl.textContent = String(feed.children.length);
  }

  async function playBotAudio(base64) {
    if (!base64) return;
    audioQueue = audioQueue.then(async () => {
      try {
        if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (audioCtx.state === 'suspended') await audioCtx.resume();
        const bin = atob(base64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const decoded = await audioCtx.decodeAudioData(bytes.buffer.slice(0));
        const src = audioCtx.createBufferSource();
        src.buffer = decoded;
        src.connect(audioCtx.destination);
        document.getElementById('bot-wave').classList.add('active');
        document.getElementById('bot-ring').classList.add('active');
        document.getElementById('bot-state-pill').textContent = 'Speaking';
        botSpeakingUntil = Date.now() + decoded.duration * 1000 + 350;
        await new Promise(resolve => {
          src.onended = resolve;
          src.start();
        });
      } catch { /* fallback silence */ }
      finally {
        document.getElementById('bot-wave').classList.remove('active');
        document.getElementById('bot-ring').classList.remove('active');
        document.getElementById('bot-state-pill').textContent = capturing ? 'Listening' : 'Idle';
      }
    });
  }

  function encodeWav16k(floatSamples, inputRate) {
    const ratio = inputRate / 16000;
    const outLen = Math.max(1, Math.floor(floatSamples.length / ratio));
    const pcm = new Int16Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const idx = Math.min(floatSamples.length - 1, Math.floor(i * ratio));
      const s = Math.max(-1, Math.min(1, floatSamples[idx]));
      pcm[i] = s * 32767;
    }
    const buf = new ArrayBuffer(44 + pcm.byteLength);
    const view = new DataView(buf);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + pcm.byteLength, true);
    writeStr(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, 16000, true);
    view.setUint32(28, 32000, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, pcm.byteLength, true);
    new Int16Array(buf, 44).set(pcm);
    return buf;
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) {
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(binary);
  }

  function startSpeechCapture(stream, speakerName) {
    if (!stream || !stream.getAudioTracks().length) return;
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const source = ctx.createMediaStreamSource(stream);
    const processor = ctx.createScriptProcessor(4096, 1, 1);
    const rate = ctx.sampleRate;
    let chunks = [];
    let sampleCount = 0;
    let speaking = false;
    let silentFrames = 0;
    const threshold = 0.014;
    const silenceLimit = Math.ceil((rate * 0.9) / 4096);
    const maxFrames = Math.ceil((rate * 9.0) / 4096);
    let frameCount = 0;

    async function flush() {
      const captured = chunks;
      const total = sampleCount;
      const direct = talkingToBot;
      chunks = [];
      sampleCount = 0;
      speaking = false;
      silentFrames = 0;
      frameCount = 0;
      if (total < rate * 0.45) return;
      if (!capturing && !direct) return;
      const merged = new Float32Array(total);
      let offset = 0;
      for (const c of captured) { merged.set(c, offset); offset += c.length; }
      const wav = encodeWav16k(merged, rate);
      await fetch(apiUrl('/audio'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ speaker: speakerName, audioBase64: arrayBufferToBase64(wav), direct })
      }).catch(() => {});
    }

    processor.onaudioprocess = ev => {
      if (!micEnabled || Date.now() < botSpeakingUntil) return;
      if (!capturing && !talkingToBot) return;
      const input = ev.inputBuffer.getChannelData(0);
      let sum = 0;
      for (let i = 0; i < input.length; i++) sum += input[i] * input[i];
      const rms = Math.sqrt(sum / input.length);
      if (rms >= threshold) {
        speaking = true;
        silentFrames = 0;
        chunks.push(new Float32Array(input));
        sampleCount += input.length;
        frameCount++;
        if (frameCount >= maxFrames) void flush();
      } else if (speaking) {
        chunks.push(new Float32Array(input));
        sampleCount += input.length;
        silentFrames++;
        frameCount++;
        if (silentFrames >= silenceLimit || frameCount >= maxFrames) void flush();
      }
    };
    source.connect(processor);
    processor.connect(ctx.destination);
  }

  function getOrCreatePeerTile(peerId, name) {
    let tile = remoteEls.get(peerId);
    if (tile) return tile;
    tile = document.createElement('article');
    tile.className = 'tile panel';
    const initial = (name || 'P').trim().charAt(0).toUpperCase() || 'P';
    tile.innerHTML = `
      <div class="tile-top"><span class="badge">${escapeHtml(name)}</span><span class="badge mono" data-peer-state>Connected</span></div>
      <video autoplay playsinline></video>
      <div class="avatar-placeholder"><span>${escapeHtml(initial)}</span></div>
      <div class="tile-foot"><strong>${escapeHtml(name)}</strong></div>`;
    document.getElementById('video-grid').appendChild(tile);
    remoteEls.set(peerId, tile);
    return tile;
  }

  function createPeerConnection(peerId, name, initiator) {
    if (pcs.has(peerId)) return pcs.get(peerId);
    const pc = new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] });
    pcs.set(peerId, pc);
    if (localStream) {
      localStream.getTracks().forEach(track => pc.addTrack(track, localStream));
    }
    pc.onicecandidate = ev => {
      if (ev.candidate && ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ice-candidate', to: peerId, candidate: ev.candidate }));
      }
    };
    pc.ontrack = ev => {
      const tile = getOrCreatePeerTile(peerId, name);
      const video = tile.querySelector('video');
      if (ev.streams[0]) {
        video.srcObject = ev.streams[0];
        const hasVideo = ev.streams[0].getVideoTracks().some(t => t.enabled);
        tile.querySelector('.avatar-placeholder').classList.toggle('hidden', hasVideo);
      }
    };
    if (initiator) {
      pc.onnegotiationneeded = async () => {
        try {
          const offer = await pc.createOffer();
          await pc.setLocalDescription(offer);
          ws.send(JSON.stringify({ type: 'offer', to: peerId, offer }));
        } catch { /* ignore */ }
      };
    }
    return pc;
  }

  function syncLocalMediaUi() {
    const micBtn = document.getElementById('mic-btn');
    const camBtn = document.getElementById('cam-btn');
    micBtn.textContent = micEnabled ? 'Mic On' : 'Mic Off';
    micBtn.classList.toggle('on', micEnabled);
    camBtn.textContent = camEnabled ? 'Cam On' : 'Cam Off';
    camBtn.classList.toggle('on', camEnabled);
    document.getElementById('local-mic-badge').textContent = micEnabled ? 'Mic live' : 'Mic off';
    document.getElementById('local-avatar').classList.toggle('hidden', camEnabled);
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'media-state', audio: micEnabled, video: camEnabled, screen: Boolean(screenStream) }));
    }
  }

  document.getElementById('join-btn').addEventListener('click', async () => {
    if (!hasTarget()) return;
    const displayName = document.getElementById('display-name').value.trim() || 'Participant';
    micEnabled = document.getElementById('pre-mic').checked;
    camEnabled = document.getElementById('pre-cam').checked;
    document.getElementById('local-name-label').textContent = displayName;
    document.getElementById('local-initials').textContent = displayName.charAt(0).toUpperCase();

    document.getElementById('join-screen').classList.add('hidden');
    document.getElementById('room-main').classList.remove('hidden');
    syncLocalMediaUi();

    // Enter room UI and WebSocket immediately; capture mic/camera asynchronously without blocking join.
    if ((micEnabled || camEnabled) && navigator.mediaDevices?.getUserMedia) {
      const acquireMedia = async () => {
        try {
          return await navigator.mediaDevices.getUserMedia({ audio: micEnabled, video: camEnabled });
        } catch {
          if (micEnabled && camEnabled) {
            try {
              camEnabled = false;
              return await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
            } catch {
              return null;
            }
          }
          return null;
        }
      };
      void acquireMedia().then(stream => {
        if (!stream) {
          micEnabled = false;
          camEnabled = false;
          syncLocalMediaUi();
          return;
        }
        localStream = stream;
        localStream.getAudioTracks().forEach(t => { t.enabled = micEnabled; });
        localStream.getVideoTracks().forEach(t => { t.enabled = camEnabled; });
        document.getElementById('local-video').srcObject = localStream;
        pcs.forEach(pc => {
          localStream.getTracks().forEach(track => {
            if (!pc.getSenders().some(s => s.track === track)) pc.addTrack(track, localStream);
          });
        });
        syncLocalMediaUi();
        startSpeechCapture(localStream, displayName);
      });
    } else {
      micEnabled = false;
      camEnabled = false;
      syncLocalMediaUi();
    }

    const wsBase = target.host.replace(/^http/i, 'ws');
    ws = new WebSocket(`${wsBase}/room-ws/${target.room}?token=${encodeURIComponent(target.token)}&name=${encodeURIComponent(displayName)}`);

    ws.onmessage = async ev => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'welcome') {
        botName = msg.meeting.bot_name;
        document.getElementById('room-title').textContent = msg.meeting.title;
        document.getElementById('bot-name-label').textContent = msg.meeting.bot_name;
        document.getElementById('bot-role-badge').textContent = msg.meeting.role.toUpperCase();
        document.getElementById('bot-model-label').textContent = msg.meeting.model;
        setCaptureState(msg.meeting.capturing, msg.meeting.status);
        document.getElementById('voice-mode-select').value = msg.voiceMode || 'wake';
        renderSlideDeck(msg.deck);
        (msg.tasks || []).forEach(appendTask);
        (msg.evidence || []).filter(e => e.kind === 'transcript').forEach(e => {
          appendTranscript(e.speaker, e.content, e.seconds, e.speaker === botName);
        });
        (msg.peers || []).forEach(p => {
          getOrCreatePeerTile(p.peerId, p.name);
          createPeerConnection(p.peerId, p.name, true);
        });
      } else if (msg.type === 'peer-joined') {
        getOrCreatePeerTile(msg.peer.peerId, msg.peer.name);
        createPeerConnection(msg.peer.peerId, msg.peer.name, false);
      } else if (msg.type === 'peer-left') {
        pcs.get(msg.peerId)?.close();
        pcs.delete(msg.peerId);
        remoteEls.get(msg.peerId)?.remove();
        remoteEls.delete(msg.peerId);
      } else if (msg.type === 'media-state') {
        const tile = remoteEls.get(msg.peerId);
        if (tile) {
          tile.querySelector('[data-peer-state]').textContent = msg.audio ? 'Mic live' : 'Muted';
          tile.querySelector('.avatar-placeholder').classList.toggle('hidden', Boolean(msg.video || msg.screen));
        }
      } else if (msg.type === 'offer') {
        const pc = createPeerConnection(msg.from, msg.fromName || 'Participant', false);
        await pc.setRemoteDescription(msg.offer);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        ws.send(JSON.stringify({ type: 'answer', to: msg.from, answer }));
      } else if (msg.type === 'answer') {
        const pc = pcs.get(msg.from);
        if (pc) await pc.setRemoteDescription(msg.answer);
      } else if (msg.type === 'ice-candidate') {
        const pc = pcs.get(msg.from);
        if (pc && msg.candidate) await pc.addIceCandidate(msg.candidate);
      } else if (msg.type === 'capture-state') {
        setCaptureState(msg.capturing, msg.status);
      } else if (msg.type === 'transcript') {
        appendTranscript(msg.item.speaker, msg.item.content, msg.item.seconds, msg.item.speaker === botName);
      } else if (msg.type === 'deck-updated') {
        renderSlideDeck(msg.deck);
      } else if (msg.type === 'bot-status') {
        document.getElementById('bot-state-pill').textContent = msg.status.charAt(0).toUpperCase() + msg.status.slice(1);
      } else if (msg.type === 'bot-speak') {
        document.getElementById('bot-caption').textContent = msg.reply;
        if (!msg.recorded) appendTranscript(botName, msg.reply, undefined, true);
        if (msg.task) appendTask(msg.task);
        if (msg.deck) renderSlideDeck(msg.deck);
        if (msg.audioBase64) void playBotAudio(msg.audioBase64);
      } else if (msg.type === 'bot-error') {
        document.getElementById('bot-caption').textContent = msg.message;
      }
    };
  });

  document.getElementById('mic-btn').addEventListener('click', () => {
    if (!localStream) return;
    micEnabled = !micEnabled;
    localStream.getAudioTracks().forEach(t => { t.enabled = micEnabled; });
    syncLocalMediaUi();
  });

  document.getElementById('cam-btn').addEventListener('click', () => {
    if (!localStream) return;
    const tracks = localStream.getVideoTracks();
    if (!tracks.length) return;
    camEnabled = !camEnabled;
    tracks.forEach(t => { t.enabled = camEnabled; });
    syncLocalMediaUi();
  });

  document.getElementById('screen-btn').addEventListener('click', async () => {
    if (screenStream) {
      screenStream.getTracks().forEach(t => t.stop());
      screenStream = null;
      document.getElementById('screen-btn').classList.remove('on');
      document.getElementById('local-video').srcObject = localStream;
      syncLocalMediaUi();
      return;
    }
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const screenTrack = screenStream.getVideoTracks()[0];
      document.getElementById('local-video').srcObject = screenStream;
      document.getElementById('local-avatar').classList.add('hidden');
      document.getElementById('screen-btn').classList.add('on');
      pcs.forEach(pc => {
        const sender = pc.getSenders().find(s => s.track?.kind === 'video');
        if (sender) sender.replaceTrack(screenTrack);
      });
      screenTrack.onended = () => {
        screenStream = null;
        document.getElementById('screen-btn').classList.remove('on');
        document.getElementById('local-video').srcObject = localStream;
        const camTrack = localStream?.getVideoTracks()[0];
        if (camTrack) pcs.forEach(pc => { const s = pc.getSenders().find(x => x.track?.kind === 'video'); if (s) s.replaceTrack(camTrack); });
        syncLocalMediaUi();
      };
      syncLocalMediaUi();
    } catch { /* user canceled */ }
  });

  document.getElementById('talk-bot-btn').addEventListener('click', () => {
    talkingToBot = !talkingToBot;
    const btn = document.getElementById('talk-bot-btn');
    btn.textContent = talkingToBot ? 'Listening for Bot…' : 'Talk to Bot';
    document.getElementById('bot-state-pill').textContent = talkingToBot ? 'Listening' : (capturing ? 'Listening' : 'Idle');
  });

  document.getElementById('voice-mode-select').addEventListener('change', ev => {
    if (ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'voice-mode', mode: ev.target.value }));
    }
  });

  document.getElementById('prev-slide-btn').addEventListener('click', () => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'slide-control', action: 'prev' }));
  });
  document.getElementById('next-slide-btn').addEventListener('click', () => {
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'slide-control', action: 'next' }));
  });

  document.getElementById('deck-input').addEventListener('change', async ev => {
    const file = ev.target.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    const res = await fetch(apiUrl('/slides'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: file.name, dataBase64: arrayBufferToBase64(buf) })
    });
    if (res.ok) renderSlideDeck(await res.json());
    ev.target.value = '';
  });

  document.getElementById('ask-form').addEventListener('submit', ev => {
    ev.preventDefault();
    const input = document.getElementById('ask-input');
    const text = input.value.trim();
    if (!text || !ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ type: 'ask-bot', text }));
    input.value = '';
  });

  document.getElementById('leave-btn').addEventListener('click', () => {
    ws?.close();
    localStream?.getTracks().forEach(t => t.stop());
    screenStream?.getTracks().forEach(t => t.stop());
    location.reload();
  });

  syncRoomMetadata();
})();
