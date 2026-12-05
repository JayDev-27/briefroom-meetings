import * as THREE from './vendor/three.module.js';

(() => {
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------- Invite Link Parser (App OR Website) ----------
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

  const toWebJoinUrl = ({ host, room, token }) =>
    `./join.html#host=${encodeURIComponent(host)}&room=${encodeURIComponent(room)}&token=${encodeURIComponent(token)}`;
  const toAppJoinUrl = ({ host, room, token }) =>
    `briefroom://join?host=${encodeURIComponent(host)}&room=${encodeURIComponent(room)}&token=${encodeURIComponent(token)}`;

  const quickInput = document.getElementById('hero-invite-input');
  const quickErr = document.getElementById('hero-invite-error');

  function handleQuickJoin(mode) {
    const parsed = parseInvite(quickInput?.value || '');
    if (!parsed) {
      if (quickErr) {
        quickErr.textContent = 'Paste a Briefroom room URL (https://…/room/… or briefroom://join?…).';
        quickErr.classList.remove('hidden');
      }
      return;
    }
    quickErr?.classList.add('hidden');
    window.location.href = mode === 'app' ? toAppJoinUrl(parsed) : toWebJoinUrl(parsed);
  }

  document.getElementById('hero-join-web')?.addEventListener('click', () => handleQuickJoin('web'));
  document.getElementById('hero-join-app')?.addEventListener('click', () => handleQuickJoin('app'));
  quickInput?.addEventListener('keydown', e => {
    if (e.key === 'Enter') handleQuickJoin('web');
  });

  // Update header account badge cleanly if signed in
  const navSignIn = document.getElementById('nav-signin-link');
  try {
    const prof = JSON.parse(localStorage.getItem('briefroom_profile') || '{}');
    const orgHost = sessionStorage.getItem('briefroom_org_host');
    if (navSignIn) {
      if (orgHost) navSignIn.textContent = 'Organizer Ready';
      else if (prof.name) navSignIn.textContent = prof.name;
    }
  } catch { /* ignore */ }

  // ---------- Ink Room Interactive Showcase ----------
  const slides = [
    {
      num: 'SLIDE 01 / 03',
      title: 'WebRTC Room & Company Branded Tile',
      bullets: [
        'Self-hosted WebRTC peer audio, video, and screen sharing.',
        'AI teammate enters visibly carrying your uploaded company logo.',
        'Scoped cloudflared quick tunnel — zero always-on cloud servers.'
      ],
      caption: 'Briefroom AI: Ready. Say my name or click Next Slide.'
    },
    {
      num: 'SLIDE 02 / 03',
      title: 'Live PPT / PDF Presentation Control',
      bullets: [
        'Drop .pptx, .pdf, Markdown, or image slides into any active room.',
        'Participants or the AI bot flip slides in real time over WebSocket.',
        'Native macOS PDFKit + pure TypeScript PPTX XML parser.'
      ],
      caption: 'Briefroom AI: Switched to Slide 2 — highlighting PDF & PPTX pipeline.'
    },
    {
      num: 'SLIDE 03 / 03',
      title: 'Consent-Gated Action Plan & Citations',
      bullets: [
        'Capture begins strictly after all participants confirm consent.',
        'Local whisper.cpp (offline) or Groq free Whisper transcription.',
        'Structured Decisions, Actions, Dependencies, and cited timestamps.'
      ],
      caption: 'Briefroom AI: Decision and action owner logged to the private plan.'
    }
  ];
  let slideIdx = 0;
  let targetExplode = 0;

  function renderStageDemo() {
    const s = slides[slideIdx];
    const numEl = document.getElementById('demo-slide-num');
    const titleEl = document.getElementById('demo-slide-title');
    const listEl = document.getElementById('demo-slide-bullets');
    const capEl = document.getElementById('demo-bot-caption');
    if (numEl) numEl.textContent = s.num;
    if (titleEl) titleEl.textContent = s.title;
    if (listEl) listEl.innerHTML = s.bullets.map(b => `<li>${b}</li>`).join('');
    if (capEl) capEl.textContent = s.caption;
    document.querySelectorAll('.story-card').forEach((card, i) => {
      card.classList.toggle('is-active', i === slideIdx);
    });
    targetExplode = slideIdx === 1 ? 1.0 : slideIdx === 2 ? 0.55 : 0.0;
  }

  document.getElementById('demo-prev-btn')?.addEventListener('click', () => {
    slideIdx = (slideIdx - 1 + slides.length) % slides.length;
    renderStageDemo();
  });
  document.getElementById('demo-next-btn')?.addEventListener('click', () => {
    slideIdx = (slideIdx + 1) % slides.length;
    renderStageDemo();
  });
  document.getElementById('demo-speak-btn')?.addEventListener('click', () => {
    const cap = slides[slideIdx].caption.replace(/^Briefroom AI:\s*/, '');
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(cap);
      u.rate = 1.02;
      window.speechSynthesis.speak(u);
    }
    const status = document.getElementById('demo-voice-pill');
    if (status) {
      status.textContent = 'Speaking';
      setTimeout(() => { status.textContent = 'Standing by'; }, 2400);
    }
  });
  document.querySelectorAll('.story-card').forEach((card, idx) => {
    card.addEventListener('click', () => {
      slideIdx = idx;
      renderStageDemo();
    });
  });

  // ---------- Scroll Reveal Observer ----------
  const revealEls = document.querySelectorAll('.reveal');
  if ('IntersectionObserver' in window && !reducedMotion) {
    const io = new IntersectionObserver(entries => {
      entries.forEach(en => {
        if (en.isIntersecting) {
          en.target.classList.add('in');
          io.unobserve(en.target);
        }
      });
    }, { threshold: 0.14 });
    revealEls.forEach(el => io.observe(el));
  } else {
    revealEls.forEach(el => el.classList.add('in'));
  }

  // ---------- Three.js Full-Bleed WebGL Scroll Choreography (Warm Palette) ----------
  const canvas = document.getElementById('webgl-stage');
  let targetScroll = 0;
  let smoothScroll = 0;
  let currentExplode = 0;
  let pointerX = 0;
  let pointerY = 0;

  function initThree() {
    if (!canvas) return;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    } catch {
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 100);
    camera.position.set(0, 0.2, 8.6);

    const amb = new THREE.AmbientLight(0xfffbf4, 1.45);
    const keyLight = new THREE.DirectionalLight(0x38bdf8, 2.3);
    keyLight.position.set(7, 8, 6);
    const warmRim = new THREE.DirectionalLight(0xffedd5, 1.5);
    warmRim.position.set(-7, -3, 5);
    scene.add(amb, keyLight, warmRim);

    const chamberGroup = new THREE.Group();
    chamberGroup.position.set(2.55, 0.2, 0);
    scene.add(chamberGroup);

    // Wide Architectural Perimeter Wireframe extending cleanly toward screen edges
    const wideWireMat = new THREE.LineBasicMaterial({ color: 0x5a564f, transparent: true, opacity: 0.18 });
    const outerSpan = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(5.6, 1)), wideWireMat);
    scene.add(outerSpan);

    // Chamber Outer Icosahedron Cage
    const cageMat = new THREE.LineBasicMaterial({ color: 0x111111, transparent: true, opacity: 0.26 });
    const outerLattice = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(2.7, 1)), cageMat);
    chamberGroup.add(outerLattice);

    // Precision Obsidian Chamfered Portal Ring
    const obsidianMat = new THREE.MeshStandardMaterial({ color: 0x111111, metalness: 0.6, roughness: 0.24 });
    const outerRing = new THREE.Mesh(new THREE.TorusGeometry(2.15, 0.065, 20, 96, Math.PI * 1.48), obsidianMat);
    outerRing.rotation.set(0.32, -0.45, 0.2);
    chamberGroup.add(outerRing);

    // Cobalt Active Wing Ring
    const cobaltMat = new THREE.MeshStandardMaterial({
      color: 0x0077ff, emissive: 0x0055cc, emissiveIntensity: 0.5, metalness: 0.35, roughness: 0.2
    });
    const cobaltRing = new THREE.Mesh(new THREE.TorusGeometry(1.82, 0.08, 24, 84, Math.PI * 1.15), cobaltMat);
    cobaltRing.rotation.set(-0.42, 0.65, 2.5);
    chamberGroup.add(cobaltRing);

    // Inner Octahedron AI Core
    const innerCore = new THREE.Mesh(new THREE.OctahedronGeometry(0.72, 0), cobaltMat);
    chamberGroup.add(innerCore);

    // 28 Radial Acoustic Waveform Bars
    const waveGroup = new THREE.Group();
    const barMat = new THREE.MeshStandardMaterial({ color: 0x111111, metalness: 0.3, roughness: 0.35 });
    const barAccent = new THREE.MeshStandardMaterial({ color: 0x0077ff, emissive: 0x0077ff, emissiveIntensity: 0.45 });
    const barGeo = new THREE.BoxGeometry(0.068, 1, 0.068);
    const waveBars = [];
    for (let i = 0; i < 28; i++) {
      const a = (i / 28) * Math.PI * 2;
      const mesh = new THREE.Mesh(barGeo, i % 3 === 0 ? barAccent : barMat);
      mesh.position.set(Math.cos(a) * 1.28, 0, Math.sin(a) * 1.28);
      mesh.rotation.y = -a;
      waveGroup.add(mesh);
      waveBars.push({ mesh, phase: i * 0.42 });
    }
    chamberGroup.add(waveGroup);

    // Edge-to-edge Floating Spatial Nodes
    const pCount = 260;
    const pPos = new Float32Array(pCount * 3);
    for (let i = 0; i < pCount; i++) {
      pPos[i * 3] = (Math.random() - 0.5) * 18;
      pPos[i * 3 + 1] = (Math.random() - 0.5) * 12;
      pPos[i * 3 + 2] = (Math.random() - 0.5) * 10 - 1.5;
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
    const particleMat = new THREE.PointsMaterial({ color: 0x0077ff, size: 0.048, transparent: true, opacity: 0.55 });
    const particles = new THREE.Points(pGeo, particleMat);
    scene.add(particles);

    const startMs = performance.now();
    let animId = 0;
    const coordEl = document.getElementById('scroll-coord');

    function tick() {
      if (document.hidden) return;
      const t = (performance.now() - startMs) * 0.001;
      smoothScroll += (targetScroll - smoothScroll) * 0.075;
      currentExplode += (targetExplode - currentExplode) * 0.08;

      const mobile = window.innerWidth < 940;
      const targetX = mobile ? 0 : (smoothScroll < 0.25 ? 2.55 : smoothScroll < 0.62 ? -2.3 : 2.15);
      chamberGroup.position.x += (targetX - chamberGroup.position.x) * 0.06;
      chamberGroup.position.y = (mobile ? -1.4 : 0) + Math.sin(t * 0.7) * 0.14 - smoothScroll * 0.4;
      chamberGroup.scale.setScalar(mobile ? 0.68 : 1);

      camera.position.z = 8.6 - Math.sin(smoothScroll * Math.PI) * 1.4;
      camera.position.x += (pointerX * 0.7 - camera.position.x) * 0.04;
      camera.position.y += (-pointerY * 0.45 - camera.position.y) * 0.04;
      camera.lookAt(chamberGroup.position.x * 0.3, 0, 0);

      const spin = reducedMotion ? 0 : t;
      outerSpan.rotation.set(spin * 0.03 + smoothScroll * 0.5, -spin * 0.04, 0);
      outerLattice.rotation.set(spin * 0.11 + smoothScroll * 1.4, spin * 0.17 + smoothScroll * 2.2, 0);
      outerRing.rotation.z = spin * 0.25 + smoothScroll * 3.1;
      outerRing.scale.setScalar(1 + currentExplode * 0.14);
      cobaltRing.rotation.x = -0.42 + spin * 0.32 + smoothScroll * 2.1;
      cobaltRing.scale.setScalar(1 + currentExplode * 0.22);
      innerCore.rotation.set(spin * 0.45, spin * 0.6, 0);
      innerCore.scale.setScalar(0.95 + Math.sin(t * 2.2) * 0.08);
      waveGroup.rotation.y = -spin * 0.22 + smoothScroll * 1.8;

      for (const item of waveBars) {
        item.mesh.scale.y = reducedMotion ? 0.55 : 0.32 + Math.abs(Math.sin(t * 2.5 + item.phase + smoothScroll * 6)) * 0.8;
      }
      particles.rotation.y = spin * 0.03 + smoothScroll * 0.4;

      if (coordEl) {
        coordEl.textContent = `CAM Z ${camera.position.z.toFixed(1)} · DEPTH ${Math.round(smoothScroll * 100)}%`;
      }
      document.documentElement.style.setProperty('--sp', smoothScroll.toFixed(4));
      document.documentElement.style.setProperty('--sy', `${window.scrollY.toFixed(1)}px`);

      renderer.render(scene, camera);
      if (!reducedMotion) animId = requestAnimationFrame(tick);
    }

    window.addEventListener('resize', () => {
      camera.aspect = window.innerWidth / window.innerHeight;
      camera.updateProjectionMatrix();
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(window.innerWidth, window.innerHeight);
      if (reducedMotion) renderer.render(scene, camera);
    });

    window.addEventListener('scroll', () => {
      const max = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      targetScroll = Math.max(0, Math.min(1, window.scrollY / max));
      const storyEl = document.getElementById('ink-story');
      if (storyEl && window.innerWidth >= 940) {
        const rect = storyEl.getBoundingClientRect();
        const span = Math.max(1, storyEl.offsetHeight - window.innerHeight);
        const progress = Math.max(0, Math.min(0.999, -rect.top / span));
        const nextIdx = Math.min(2, Math.floor(progress * 3));
        if (nextIdx !== slideIdx && rect.top <= 120 && rect.bottom >= window.innerHeight * 0.5) {
          slideIdx = nextIdx;
          renderStageDemo();
        }
      }
      if (reducedMotion) tick();
    }, { passive: true });

    window.addEventListener('pointermove', e => {
      pointerX = (e.clientX / window.innerWidth) * 2 - 1;
      pointerY = (e.clientY / window.innerHeight) * 2 - 1;
    }, { passive: true });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && !reducedMotion) {
        cancelAnimationFrame(animId);
        tick();
      }
    });

    tick();
  }

  renderStageDemo();
  initThree();
})();
