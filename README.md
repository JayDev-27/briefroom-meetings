# Briefroom

**Self-hosted WebRTC & local-capture AI meeting room where your branded bot joins with your company logo, presents PPT/PDF decks, speaks back, executes tasks, and writes cited action plans.**

Briefroom is built for organizers and teams who want an active AI participant inside their meetings without brittle Playwright scrapers, third-party cloud bots, or recurring video hosting fees. Host encrypted peer-to-peer rooms directly from your Mac or capture external calls locally — then share one invite link that opens either inside the native desktop app (`briefroom://`) or on the zero-host static GitHub Pages website (friends just enter their display name and join with **zero sign-in required**).

---

## Repository Layout

| Folder | Role |
| :--- | :--- |
| **`app/`** | Native Rust + Dioxus desktop client (Apple Silicon macOS & WebView UI with Warm White, Pure Black OLED, and Wire themes) |
| **`website/`** | Zero-host static GitHub Pages site (`index.html` Three.js WebGL scroll showcase, `signin.html`, and `join.html` CORS room client) |
| **`src/`** | Node.js 24 TypeScript backend (WebRTC signaling, STT/TTS pipeline, slide renderer, PostgreSQL / PGlite store, and AI provider router) |
| **`public/`** | Local room web UI assets served over the organizer's scoped tunnel |
| **`native/`** | Open-source macOS Swift helpers (`ScreenCaptureKit` + `AVFoundation` capture & `PDFKit` slide renderer) |
| **`scripts/`** | Optional offline `whisper.cpp` installer (`scripts/setup-whisper.sh`) |
| **`docs/`** | Architecture Decision Records (`docs/adr/`) |
| **`test/`** | Automated integration and unit tests |

---

## Key Features

- **Custom Company Logo Presence:** Upload any PNG, JPEG, or WebP company mark once; your AI teammate renders on stage and pre-join tiles wearing your organization's logo.
- **Two-Way Spoken AI Teammate:** Say the bot's name or hold **Talk to Bot** inside the room. Audio transcribes via local offline `whisper.cpp` (MIT) or Groq Whisper's free tier, executes structured tools (create/switch slides, log action items, record decisions), and speaks replies aloud.
- **Live PPT / PDF / Markdown Stage:** Drop `.pptx`, `.pdf`, Markdown, or image slides into any room and navigate via click or voice command.
- **One Invite Link — App or Website Join (Zero Friend Sign-In):**
  - **Direct & GitHub Pages Join:** Guests open the link, type their display name, and click **Join in Browser** — no account or login needed.
  - **Native Deep Link (`briefroom://`):** Desktop app users can open invites directly in a dedicated Briefroom app window.
- **Google-Compliant External Call Capture:** For Google Meet, Zoom, Teams, or Discord calls, macOS `ScreenCaptureKit` & `AVFoundation` capture audio locally only after explicit participant consent.
- **Bring Your Own Keys or 100% Offline Ollama:** Supports local Ollama (`llama3.2`) as well as NVIDIA NIM, OpenRouter, Groq, Claude, OpenAI, Gemini, DeepSeek, and OpenCode Models.

---

## Quick Start (From Source)

Prerequisites: **Node.js 24+**, **Rust / Cargo**, and **Xcode Command Line Tools** on macOS (for `swiftc`). Optional: `cloudflared` (`brew install cloudflared`) for public share links, and `whisper-cpp` (`./scripts/setup-whisper.sh`) for offline transcription.

```bash
npm ci
npm run check
npm test
cargo run --locked --manifest-path app/Cargo.toml
```

For production bundling on macOS:

```bash
cargo build --locked --release --features bundle --manifest-path app/Cargo.toml
```

---

## Deploying the Static Website (GitHub Pages)

The `website/` directory is completely static HTML/CSS/ES modules (`website/vendor/three.module.js`, `website/fonts/geist.woff2`, `website/join.html`). Push to `main` and enable **Settings → Pages → GitHub Actions** using `.github/workflows/pages.yml` — zero backend server hosting required. Sensitive room host/token parameters stay inside the `#hash` fragment so they never hit static server logs.

---

## License

Licensed under the [MIT License](LICENSE). Bundled `Geist` font files follow the SIL Open Font License (`app/assets/GEIST-OFL.txt`).
