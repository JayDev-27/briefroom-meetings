use crate::api::{Detail, Evidence, Handoff, Item, Meeting, Plan, Section, Settings, api};
use crate::art::Art;
use crate::live;
use crate::theme::Theme;
use base64::{Engine, engine::general_purpose::STANDARD};
use dioxus::desktop::{Config, LogicalSize, WindowBuilder};
use dioxus::prelude::*;
use reqwest::Method;
use serde_json::json;
use std::{
    collections::HashSet,
    sync::atomic::{AtomicU64, Ordering},
    time::Duration,
};

const CSS: &str = include_str!("desktop.css");

// ---------------------------------------------------------------------------
// Roles, platforms and little bits of personality
// ---------------------------------------------------------------------------

pub struct RoleInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub short: &'static str,
    pub color: &'static str,
    pub blurb: &'static str,
}

/// Mirrors `src/roles.ts`. The server decides how each role reads the meeting.
pub const ROLES: [RoleInfo; 8] = [
    RoleInfo { id: "product", name: "Product Manager", short: "Product", color: "#1A73E8", blurb: "Scope, owners, decisions" },
    RoleInfo { id: "engineering", name: "Software Developer", short: "Developer", color: "#1E8E3E", blurb: "Build order, deps, risks" },
    RoleInfo { id: "design", name: "UX Designer", short: "Designer", color: "#E8710A", blurb: "Flows, feedback, research" },
    RoleInfo { id: "qa", name: "QA Engineer", short: "QA", color: "#D93025", blurb: "Tests, bugs, blockers" },
    RoleInfo { id: "scrum", name: "Scrum Master", short: "Scrum", color: "#F9AB00", blurb: "Sprint, blockers, dates" },
    RoleInfo { id: "sales", name: "Sales Lead", short: "Sales", color: "#12B5CB", blurb: "Needs, objections, next steps" },
    RoleInfo { id: "notes", name: "Note Taker", short: "Notes", color: "#9334E6", blurb: "A neutral, full record" },
    RoleInfo { id: "exec", name: "Executive Briefer", short: "Exec", color: "#5F6368", blurb: "Outcomes, risks, costs" },
];

fn role_info(id: &str) -> &'static RoleInfo {
    ROLES.iter().find(|role| role.id == id).unwrap_or(&ROLES[0])
}

pub struct PlatformInfo {
    pub id: &'static str,
    pub name: &'static str,
    pub short: &'static str,
    pub color: &'static str,
    pub svg: &'static [u8],
}

pub const PLATFORMS: [PlatformInfo; 4] = [
    PlatformInfo { id: "meet", name: "Google Meet", short: "Meet", color: "#00897B", svg: include_bytes!("../../src/marks/meet.svg") },
    PlatformInfo { id: "zoom", name: "Zoom", short: "Zoom", color: "#0B5CFF", svg: include_bytes!("../../src/marks/zoom.svg") },
    PlatformInfo { id: "teams", name: "Microsoft Teams", short: "Teams", color: "#5059C9", svg: include_bytes!("../../src/marks/teams.svg") },
    PlatformInfo { id: "discord", name: "Discord", short: "Discord", color: "#5865F2", svg: include_bytes!("../../src/marks/discord.svg") },
];

fn platform_info(id: &str) -> &'static PlatformInfo {
    PLATFORMS.iter().find(|platform| platform.id == id).unwrap_or(&PLATFORMS[0])
}

/// A quick client-side guess for the logo. The service validates links strictly.
fn detect_platform(url: &str) -> Option<&'static str> {
    let url = url.trim().to_ascii_lowercase();
    let host = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or(&url)
        .split(['/', '?', '#'])
        .next()
        .unwrap_or_default()
        .to_owned();
    if host == "meet.google.com" {
        Some("meet")
    } else if host == "zoom.us" || host.ends_with(".zoom.us") {
        Some("zoom")
    } else if host.starts_with("teams.") && (host.ends_with("microsoft.com") || host.ends_with("live.com") || host.ends_with("cloud.microsoft")) {
        Some("teams")
    } else if host.ends_with("discord.com") || host == "discord.gg" {
        Some("discord")
    } else {
        None
    }
}

const FUN_NAMES: [&str; 14] = [
    "Captain Agenda", "Sir Notes-a-Lot", "Action Jackson", "Minute Maestro", "Professor Plan",
    "Agenda Ninja", "Sprint Sprite", "Robo Recap", "Ticket Wizard", "Follow-up Fox",
    "Echo the Listener", "Doc Brief", "Deadline Dolphin", "Byte-Sized Bot",
];

const QUIPS: [&str; 5] = [
    "Listening and ready when addressed.",
    "Speak naturally or ask for the next slide anytime.",
    "Decisions and actions stay grounded in transcript timestamps.",
    "Company logo and slides update live for every participant.",
    "All audio and models remain under your configured controls.",
];

const TIPS: [&str; 5] = [
    "Host a self-hosted Briefroom Room for full two-way AI voice, company logo, PPT slides, and tasks.",
    "Switch between Warm White, Pure Black, and Wireframe themes in the top bar.",
    "Upload your company logo in Connect or Lobby to brand the bot's camera tile and slides.",
    "Upload a .pptx, .pdf, or .md deck so the bot can present and navigate slides on command.",
    "Use Local Capture anytime you prefer passive capture of an external call.",
];

static COUNTER: AtomicU64 = AtomicU64::new(1);
fn next_id() -> u64 {
    COUNTER.fetch_add(1, Ordering::Relaxed)
}

fn seed() -> usize {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|time| time.subsec_nanos() as usize)
        .unwrap_or_default()
        .wrapping_add(next_id() as usize * 7919)
}

fn status_label(status: &str) -> &'static str {
    match status {
        "joining" => "Joining the call",
        "waiting" => "In the waiting room",
        "ready" => "Ready for consent",
        "warming" => "Starting capture",
        "capturing" => "Listening",
        "pausing" => "Pausing",
        "paused" => "Capture paused",
        "ending" => "Wrapping up",
        "processing" => "Writing your plan",
        "complete" => "Plan ready",
        "failed" => "Needs attention",
        _ => "Ended",
    }
}

fn status_tone(status: &str) -> &'static str {
    match status {
        "capturing" | "warming" => "live",
        "complete" => "done",
        "failed" | "canceled" => "bad",
        "ending" | "processing" => "busy",
        _ => "idle",
    }
}

fn step_index(status: &str) -> usize {
    match status {
        "joining" | "waiting" => 0,
        "ready" => 1,
        "warming" | "capturing" | "pausing" | "paused" => 2,
        _ => 3,
    }
}

fn stamp(seconds: f64) -> String {
    let total = seconds.max(0.0) as u64;
    format!("{}:{:02}", total / 60, total % 60)
}

fn clock(seconds: u64) -> String {
    if seconds >= 3600 {
        format!("{}:{:02}:{:02}", seconds / 3600, seconds / 60 % 60, seconds % 60)
    } else {
        format!("{:02}:{:02}", seconds / 60, seconds % 60)
    }
}

fn short_date(value: &Option<String>) -> String {
    const MONTHS: [&str; 12] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    let Some(value) = value else { return String::new() };
    let month: usize = value.get(5..7).and_then(|m| m.parse().ok()).unwrap_or(0);
    let day: u32 = value.get(8..10).and_then(|d| d.parse().ok()).unwrap_or(0);
    match MONTHS.get(month.wrapping_sub(1)) {
        Some(name) if day > 0 => format!("{name} {day}"),
        _ => String::new(),
    }
}

fn display_model(id: &str) -> &str {
    match id {
        "claude-sonnet-5-5" => "Claude Sonnet 5.5",
        "claude-sonnet-4-6" => "Claude Sonnet 4.6",
        "gpt-6.1-terra" => "GPT-6.1 Terra",
        "gpt-5-mini" => "GPT-5 mini",
        _ => id,
    }
}

fn initials(name: &str) -> String {
    let letters: String = name.split_whitespace().filter_map(|word| word.chars().next()).take(2).collect();
    if letters.is_empty() { "?".into() } else { letters.to_uppercase() }
}

fn speaker_color(name: &str) -> &'static str {
    const COLORS: [&str; 6] = ["#1A73E8", "#D93025", "#F9AB00", "#1E8E3E", "#9334E6", "#12B5CB"];
    COLORS[name.bytes().fold(0usize, |sum, byte| sum.wrapping_mul(31).wrapping_add(byte as usize)) % COLORS.len()]
}

fn svg_uri(bytes: &[u8]) -> String {
    format!("data:image/svg+xml;base64,{}", STANDARD.encode(bytes))
}

fn params(values: &[(&str, &str)]) -> String {
    let mut query = reqwest::Url::parse("http://localhost/").expect("valid loopback URL");
    query.query_pairs_mut().extend_pairs(values.iter().copied());
    query.query().unwrap_or_default().to_owned()
}

fn plan_markdown(title: &str, plan: &Plan) -> String {
    let mut out = format!("# {title}\n\n{}\n", plan.summary);
    for section in Section::ALL {
        out.push_str(&format!("\n## {}\n", section.title()));
        let items = plan.section(section);
        if items.is_empty() {
            out.push_str("_None_\n");
        }
        for item in items {
            let bullet = if section == Section::Actions { "- [ ]" } else { "-" };
            out.push_str(&format!("{bullet} {}", item.text));
            if section == Section::Actions {
                let owner = if item.owner.is_empty() { "Unassigned" } else { &item.owner };
                let due = if item.due.is_empty() { "no date" } else { &item.due };
                out.push_str(&format!(" — {owner}, {due}"));
            }
            out.push('\n');
        }
    }
    out
}

async fn copy_text(text: &str) -> bool {
    let literal = serde_json::to_string(text).unwrap_or_default();
    let script = format!(
        "const t = {literal}; try {{ await navigator.clipboard.writeText(t); return true; }} catch (e) {{ \
         const a = document.createElement('textarea'); a.value = t; a.style.position = 'fixed'; a.style.opacity = '0'; \
         document.body.appendChild(a); a.select(); const ok = document.execCommand('copy'); a.remove(); return ok; }}"
    );
    document::eval(&script).join::<bool>().await.unwrap_or(false)
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
pub struct Toaster {
    note: Signal<Option<(u64, String)>>,
}

impl Toaster {
    pub fn show(self, text: impl Into<String>) {
        let id = next_id();
        let mut note = self.note;
        note.set(Some((id, text.into())));
        spawn(async move {
            tokio::time::sleep(Duration::from_millis(2900)).await;
            if note.peek().as_ref().map(|entry| entry.0) == Some(id) {
                note.set(None);
            }
        });
    }
}

// ---------------------------------------------------------------------------
// Small building blocks
// ---------------------------------------------------------------------------

#[component]
fn Logo() -> Element {
    let encoded = STANDARD.encode(include_bytes!("../../src/briefroom-mark.svg"));
    rsx! { img { src: "data:image/svg+xml;base64,{encoded}", alt: "" } }
}

#[component]
fn PlatformLogo(id: String, #[props(default)] class: String) -> Element {
    let info = platform_info(&id);
    rsx! { img { class: "platform-logo {class}", src: svg_uri(info.svg), alt: "{info.name}" } }
}

#[component]
fn ProviderMark(provider: String, #[props(default)] model: String) -> Element {
    let mark = use_resource(use_reactive((&provider, &model), |(provider, model)| async move {
        let query = params(&[("model", &model)]);
        api().image(&format!("/provider-mark/{provider}?{query}"), "image/png").await.ok()
    }));
    if let Some(Some(image)) = mark.read().as_ref() {
        rsx! { span { class: "provider-mark", "data-provider": "{provider}", aria_hidden: "true", img { src: "{image}", alt: "" } } }
    } else {
        rsx! {
            span { class: "provider-mark placeholder", aria_hidden: "true",
                svg { view_box: "0 0 24 24", width: "14", height: "14", fill: "none", stroke: "currentColor", stroke_width: "1.8", stroke_linecap: "round", stroke_linejoin: "round",
                    rect { x: "6", y: "6", width: "12", height: "12", rx: "2.5" }
                    circle { cx: "12", cy: "12", r: "2" }
                }
            }
        }
    }
}

#[component]
fn Glyph(name: &'static str) -> Element {
    let drawing = match name {
        "screen" => rsx! { rect { x: "3", y: "4", width: "18", height: "13", rx: "2" } path { d: "M8 21h8m-4-4v4" } },
        "arrow" => rsx! { path { d: "M4 12h15m-6-6 6 6-6 6" } },
        "back" => rsx! { path { d: "M20 12H5m6-6-6 6 6 6" } },
        "lock" => rsx! { rect { x: "5", y: "10", width: "14", height: "11", rx: "2" } path { d: "M8 10V7a4 4 0 1 1 8 0v3" } },
        "sun" => rsx! { circle { cx: "12", cy: "12", r: "4" } path { d: "M12 2v2m0 16v2M4.9 4.9l1.4 1.4m11.4 11.4 1.4 1.4M2 12h2m16 0h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" } },
        "moon" => rsx! { path { d: "M20.4 15.5A8.7 8.7 0 0 1 8.5 3.6 9 9 0 1 0 20.4 15.5Z" } },
        "pause" => rsx! { path { d: "M9 5v14m6-14v14" } },
        "phone" => rsx! { path { d: "M3.6 14.1c4.9-4.4 11.9-4.4 16.8 0l-1.9 2.7-3.4-1.3v-2.4a11 11 0 0 0-6.2 0v2.4l-3.4 1.3Z" } },
        "camera" => rsx! { rect { x: "2.5", y: "6", width: "13", height: "12", rx: "2.5" } path { d: "m15.5 10.5 6-3.5v10l-6-3.5" } },
        "list" => rsx! { path { d: "M9 6h11M9 12h11M9 18h11M5 6h.01M5 12h.01M5 18h.01" } },
        "copy" => rsx! { rect { x: "8", y: "8", width: "13", height: "13", rx: "2.5" } path { d: "M16 8V5.5A2.5 2.5 0 0 0 13.5 3h-8A2.5 2.5 0 0 0 3 5.5v8A2.5 2.5 0 0 0 5.5 16H8" } },
        "edit" => rsx! { path { d: "M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16v4Z" } },
        "search" => rsx! { circle { cx: "11", cy: "11", r: "7" } path { d: "m20 20-3.5-3.5" } },
        "dice" => rsx! { rect { x: "3.5", y: "3.5", width: "17", height: "17", rx: "4" } circle { cx: "8.5", cy: "8.5", r: "1.2", fill: "currentColor" } circle { cx: "15.5", cy: "15.5", r: "1.2", fill: "currentColor" } circle { cx: "12", cy: "12", r: "1.2", fill: "currentColor" } circle { cx: "15.5", cy: "8.5", r: "1.2", fill: "currentColor" } circle { cx: "8.5", cy: "15.5", r: "1.2", fill: "currentColor" } },
        "link" => rsx! { path { d: "M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1" } },
        "check" => rsx! { path { d: "m5 12.5 4.5 4.5L19 7.5" } },
        "trash" => rsx! { path { d: "M4 7h16M10 11v6m4-6v6M6 7l1 13h10l1-13M9 7V4h6v3" } },
        "eye" => rsx! { path { d: "M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" } circle { cx: "12", cy: "12", r: "3" } },
        "send" => rsx! { path { d: "m4 12 16-8-6 16-3-7Z" } },
        "chevron" => rsx! { path { d: "m9 6 6 6-6 6" } },
        "x" => rsx! { path { d: "M6 6l12 12M18 6 6 18" } },
        "plus" => rsx! { path { d: "M12 5v14M5 12h14" } },
        "calendar" => rsx! { rect { x: "3.5", y: "5", width: "17", height: "15.5", rx: "3" } path { d: "M3.5 10h17M8 3v4m8-4v4" } },
        "chat" => rsx! { path { d: "M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v8a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V17A2.5 2.5 0 0 1 4 14.5z" } },
        "gear" => rsx! { path { d: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" } circle { cx: "12", cy: "12", r: "3" } },
        _ => rsx! { path { d: "M8 5v14l11-7Z" } },
    };
    rsx! { svg { view_box: "0 0 24 24", width: "19", height: "19", fill: "none",
        stroke: "currentColor", stroke_width: "1.8", stroke_linecap: "round", stroke_linejoin: "round",
        "aria-hidden": "true", class: "glyph", {drawing}
    } }
}

#[component]
fn Action(
    #[props(default)] class: String,
    #[props(default)] disabled: bool,
    onclick: EventHandler<MouseEvent>,
    children: Element,
) -> Element {
    rsx! { button { r#type: "button", class: "button {class}", disabled, onclick, {children} } }
}

/// A liquid-glass sheet. Clicking the shade or pressing Escape closes it.
#[component]
fn Sheet(
    title: String,
    on_close: EventHandler<()>,
    #[props(default)] class: String,
    icon: Option<Element>,
    children: Element,
) -> Element {
    rsx! {
        div { class: "dialog-shade", role: "presentation", onclick: move |_| on_close.call(()),
            section { class: "desktop-dialog glass {class}", role: "dialog", aria_modal: "true", aria_label: "{title}",
                onclick: move |event| event.stop_propagation(),
                onkeydown: move |event| { if event.key() == Key::Escape { on_close.call(()); } },
                div { class: "dialog-head",
                    h2 { class: "dialog-title", if let Some(icon) = icon { {icon} } "{title}" }
                    button { r#type: "button", class: "icon-button", autofocus: true, aria_label: "Close",
                        onclick: move |_| on_close.call(()), Glyph { name: "x" } }
                }
                {children}
            }
        }
    }
}

#[component]
fn CompanyLogoMark(#[props(default)] revision: u64) -> Element {
    let mark = use_resource(use_reactive((&revision,), |_| async move {
        api().company_logo().await.ok()
    }));
    if let Some(Some(image)) = mark.read().as_ref() {
        rsx! { img { src: "{image}", alt: "Company logo" } }
    } else {
        rsx! { Logo {} }
    }
}

/// The bot's emblem displaying the company logo.
#[component]
fn Orb(live: bool, #[props(default)] big: bool, #[props(default)] logo_rev: u64) -> Element {
    let toaster = use_context::<Toaster>();
    let class = format!(
        "orb-wrap{}{}",
        if live { " live" } else { "" },
        if big { " big" } else { "" },
    );
    rsx! {
        button { r#type: "button", class: "{class}", title: "AI teammate status", aria_label: "AI teammate status",
            onclick: move |_| { toaster.show(QUIPS[seed() % QUIPS.len()]); },
            span { class: "orb-face", CompanyLogoMark { revision: logo_rev } }
        }
    }
}

#[component]
fn Waveform(live: bool) -> Element {
    rsx! {
        div { class: if live { "waveform live" } else { "waveform" }, aria_hidden: "true",
            for i in 0..14usize { span { key: "{i}", style: "--i: {i}" } }
        }
    }
}

// ---------------------------------------------------------------------------
// App shell
// ---------------------------------------------------------------------------

#[derive(Clone, PartialEq)]
enum Boot {
    Setup(Option<String>),
    Starting,
    Ready,
}

/// Starts the local meeting service off the UI thread.
fn begin(mut boot: Signal<Boot>, mut config: Signal<Option<Settings>>) {
    boot.set(Boot::Starting);
    spawn(async move {
        let result = tokio::task::spawn_blocking(live::start)
            .await
            .unwrap_or_else(|_| Err("Startup stopped unexpectedly.".into()));
        match result {
            Ok(()) => {
                config.set(None);
                boot.set(Boot::Ready);
            }
            Err(error) => boot.set(Boot::Setup(Some(error))),
        }
    });
}

#[component]
fn RemoteRoomShell() -> Element {
    rsx! { div { style: "padding:32px;font-family:system-ui,-apple-system,sans-serif;", "Joining Briefroom Room…" } }
}

pub fn open_room_window(room_url: String) {
    spawn(async move {
        let window = WindowBuilder::new()
            .with_theme(Some(Theme::read().native()))
            .with_title("Briefroom · Live Room")
            .with_inner_size(LogicalSize::new(1180.0, 760.0));
        let cfg = Config::new().with_window(window);
        let dom = VirtualDom::new(RemoteRoomShell);
        let handle = dioxus::desktop::window().new_window(dom, cfg).await;
        let _ = handle.webview.load_url(&room_url);
    });
}

pub fn app() -> Element {
    let mut config = use_signal(|| None::<Settings>);
    let mut selected = use_signal(|| None::<String>);
    let mut rows = use_signal(Vec::<Meeting>::new);
    let mut detail = use_signal(|| None::<Detail>);
    let mut connection = use_signal(String::new);
    let mut history = use_signal(|| false);
    let mut theme = use_signal(Theme::read);
    let mut launching = use_signal(|| None::<(String, String)>);
    let mut time = use_signal(String::new);
    let mut hour = use_signal(|| None::<i64>);
    let note = use_signal(|| None::<(u64, String)>);
    let boot = use_signal(|| {
        if live::listening(live::port()) || live::missing().is_empty() { Boot::Starting } else { Boot::Setup(None) }
    });
    let mut stage = use_signal(String::new);
    let mut show_connect = use_signal(|| false);
    use_hook(move || {
        if *boot.peek() == Boot::Starting {
            begin(boot, config);
        }
    });
    let toaster = use_context_provider(|| Toaster { note });
    use_future(move || async move {
        loop {
            if *boot.peek() == Boot::Starting {
                let current = live::stage();
                if *stage.peek() != current {
                    stage.set(current);
                }
            }
            if let Some(raw_link) = crate::take_deep_link() {
                if let Some(resolved) = crate::resolve_invite_url(&raw_link) {
                    open_room_window(resolved);
                    toaster.show("Opening meeting room in app");
                }
            }
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
    });

    let window = dioxus::desktop::use_window();
    let theme_window = window.clone();
    use_effect(move || theme_window.set_theme(Some(theme().native())));
    let typeface = use_hook(|| {
        format!(
            "@font-face {{font-family: Geist; src: url(data:font/woff2;base64,{}) format('woff2'); font-weight: 100 900; font-display: swap;}}",
            STANDARD.encode(include_bytes!("../assets/geist.woff2"))
        )
    });

    use_future(move || async move {
        loop {
            let script = "const d = new Date(); return [d.getHours(), d.toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'})];";
            if let Ok((h, label)) = document::eval(script).join::<(i64, String)>().await {
                hour.set(Some(h));
                time.set(label);
            }
            tokio::time::sleep(Duration::from_secs(15)).await;
        }
    });

    use_future(move || async move {
        loop {
            if *boot.peek() != Boot::Ready {
                tokio::time::sleep(Duration::from_millis(400)).await;
                continue;
            }
            if config.peek().is_none() {
                match api().json::<Settings>(Method::GET, "/config", None).await {
                    Ok(settings) => {
                        config.set(Some(settings));
                        connection.set(String::new());
                    }
                    Err(error) => connection.set(error),
                }
            }
            let id = selected.peek().clone();
            if let Some(id) = id {
                let result = api().json::<Detail>(Method::GET, &format!("/meetings/{id}"), None).await;
                if selected.peek().as_deref() == Some(id.as_str()) {
                    match result {
                        Ok(current) if detail.peek().as_ref() != Some(&current) => detail.set(Some(current)),
                        Err(error) => connection.set(error),
                        _ => {}
                    }
                }
            } else if let Ok(current) = api().json::<Vec<Meeting>>(Method::GET, "/meetings", None).await {
                if *rows.peek() != current {
                    rows.set(current);
                }
            }
            tokio::time::sleep(Duration::from_millis(1200)).await;
        }
    });

    let settings = config.read().clone();
    let current = detail.read().clone();
    let show_history = history();
    let active = selected.read().is_some();
    let live_mode = settings.as_ref().is_some_and(|s| s.live);
    let state = boot();
    let mode = match (&state, settings.as_ref()) {
        (Boot::Setup(_), _) => "Setup",
        (Boot::Starting, _) => "Connecting",
        (Boot::Ready, Some(_)) => "Live",
        _ => "Connecting",
    };
    let greeting = match hour() {
        Some(5..=11) => "Good morning",
        Some(12..=16) => "Good afternoon",
        Some(17..=21) => "Good evening",
        Some(_) => "Burning the midnight oil",
        None => "Hello",
    };
    let current_theme = theme();
    let route = if show_history { "history" } else { "lobby" };

    let root_class = if cfg!(target_os = "macos") { "desktop macos" } else { "desktop" };

    rsx! {
        document::Style { "{CSS}" }
        document::Style { "{typeface}" }
        div { class: root_class, "data-theme": theme().id(),
            header { class: "topbar",
                onmousedown: move |_| { window.drag(); },
                button { r#type: "button", class: "brand", title: "Briefroom",
                    onmousedown: move |e| e.stop_propagation(),
                    onclick: move |_| {
                        selected.set(None);
                        history.set(false);
                    },
                    span { class: "brand-icon", Logo {} }
                    span { class: "brand-text", strong { "Briefroom" } small { "AI meeting teammate" } }
                }
                nav { class: if show_history && !active { "route-tabs glass at-1" } else { "route-tabs glass at-0" }, aria_label: "Workspace",
                    onmousedown: move |e| e.stop_propagation(),
                    span { class: "tab-thumb", aria_hidden: "true" }
                    button { r#type: "button", aria_current: if !show_history { "page" } else { "false" },
                        onclick: move |_| { selected.set(None); history.set(false); }, "Lobby"
                    }
                    button { r#type: "button", aria_current: if show_history { "page" } else { "false" },
                        onclick: move |_| { selected.set(None); history.set(true); }, "History"
                    }
                }
                div { class: "topbar-tools",
                    onmousedown: move |e| e.stop_propagation(),
                    if !time().is_empty() { span { class: "clock", "{time}" } }
                    span { class: if live_mode && state == Boot::Ready { "mode-tag live" } else { "mode-tag" }, span { class: "mode-dot" } "{mode}" }
                    button { r#type: "button", class: "icon-button glass", title: "Settings", aria_label: "Settings",
                        onclick: move |_| show_connect.set(true), Glyph { name: "gear" } }
                    button {
                        r#type: "button",
                        class: "icon-button glass",
                        title: if current_theme == Theme::Black { "Light mode" } else { "Dark mode" },
                        aria_label: if current_theme == Theme::Black { "Light mode" } else { "Dark mode" },
                        onclick: move |_| {
                            let next_theme = if current_theme == Theme::Black { Theme::Warm } else { Theme::Black };
                            next_theme.save();
                            theme.set(next_theme);
                        },
                        if current_theme == Theme::Black { Glyph { name: "sun" } } else { Glyph { name: "moon" } }
                    }
                }
            }
            main { class: "workspace",
                if let Boot::Setup(error) = state.clone() {
                    div { class: "route-enter center-stage",
                        Connect { error, full: true, on_saved: move |_| begin(boot, config) }
                    }
                } else if state == Boot::Starting {
                    div { class: "loading",
                        div { class: "loading-spinner", aria_hidden: "true" }
                        h1 { "Starting Briefroom" }
                        p { class: "muted stage-line", key: "{stage}", if stage().is_empty() { "Connecting to the private meeting service…" } else { "{stage}" } }
                    }
                } else {
                if !connection().is_empty() { p { role: "alert", class: "notice", "{connection}" } }
                if let Some(settings) = settings {
                    if active {
                        if let Some(current) = current {
                            div { class: "route-enter", key: "{current.meeting.id}",
                                MeetingView { data: current, settings,
                                    on_leave: move |_| { selected.set(None); detail.set(None); },
                                    on_update: move |value| detail.set(Some(value)),
                                }
                            }
                        } else {
                            div { class: "loading", div { class: "loading-spinner", aria_hidden: "true" } p { "Loading meeting…" } }
                        }
                    } else if show_history {
                        div { class: "route-enter", key: "{route}",
                            History { meetings: rows(),
                                on_select: move |id| { detail.set(None); selected.set(Some(id)); },
                                on_new: move |_| history.set(false),
                            }
                        }
                    } else {
                        div { class: "route-enter", key: "{route}",
                            Lobby { settings, greeting,
                                on_created: move |meeting: Meeting| {
                                    let id = meeting.id.clone();
                                    launching.set(Some((meeting.platform.clone(), meeting.bot_name.clone())));
                                    spawn(async move {
                                        tokio::time::sleep(Duration::from_millis(1900)).await;
                                        launching.set(None);
                                    });
                                    selected.set(Some(id));
                                    detail.set(Some(Detail {
                                        meeting,
                                        evidence: Vec::new(),
                                        deck: Default::default(),
                                        room: Default::default(),
                                    }));
                                }
                            }
                        }
                    }
                } else {
                    div { class: "loading",
                        div { class: "loading-spinner", aria_hidden: "true" }
                        h1 { "Opening Briefroom" }
                        p { class: "muted", "Connecting to the private meeting service…" }
                    }
                }
                }
            }
            if show_connect() {
                Sheet { title: "Settings", class: "connect-sheet", on_close: move |_| show_connect.set(false),
                    Connect { error: None, full: false, on_saved: move |_| { show_connect.set(false); begin(boot, config); } }
                }
            }
            if let Some((platform, bot)) = launching() { LaunchOverlay { platform, bot } }
            if let Some((id, text)) = note() {
                div { key: "{id}", class: "toast glass", role: "status", Glyph { name: "check" } span { "{text}" } }
            }
        }
    }
}

#[component]
fn LaunchOverlay(platform: String, bot: String) -> Element {
    let info = platform_info(&platform);
    rsx! {
        div { class: "launch", role: "status", style: "--brand: {info.color}",
            div { class: "launch-card glass",
                div { class: "loading-spinner small", aria_hidden: "true" }
                strong { "Preparing {bot}" }
                small { "Initializing room, slide deck, and voice pipeline…" }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Connect (keys live only in the private .env.live file)
// ---------------------------------------------------------------------------

#[component]
fn KeyField(label: &'static str, key_name: &'static str, hint: &'static str, value: Signal<String>) -> Element {
    let saved = live::is_set(key_name);
    let mut value = value;
    rsx! {
        div { class: "field",
            label { r#for: "{key_name}", "{label} " if saved { span { class: "saved", Glyph { name: "check" } "Saved" } } }
            input { id: "{key_name}", r#type: "password", autocomplete: "off", spellcheck: "false",
                placeholder: if saved { "Saved · leave blank to keep" } else { hint },
                oninput: move |e| value.set(e.value()) }
        }
    }
}

#[component]
fn Connect(error: Option<String>, full: bool, on_saved: EventHandler<()>) -> Element {
    let mut whisper_url = use_signal(|| live::value("LOCAL_WHISPER_URL"));
    let groq = use_signal(String::new);
    let nvidia = use_signal(String::new);
    let openrouter = use_signal(String::new);
    let anthropic = use_signal(String::new);
    let openai = use_signal(String::new);
    let mut ollama = use_signal(|| live::value("OLLAMA_ENABLED") == "true");
    let mut problem = use_signal(String::new);
    let missing = live::missing();
    let local_whisper_ok = live::local_whisper_ready();
    let mut logo_rev = use_signal(|| 0u64);
    let mut logo_err = use_signal(String::new);
    let company_logo = use_resource(move || {
        let _rev = logo_rev();
        async move { api().company_logo().await.ok() }
    });
    let save = move |_| {
        problem.set(String::new());
        let whisper = whisper_url().trim().to_string();
        if !whisper.is_empty() && !(whisper.starts_with("http://127.0.0.1") || whisper.starts_with("http://localhost")) {
            problem.set("Local Whisper URL must be a loopback address (http://127.0.0.1:…).".into());
            return;
        }
        let mut updates: Vec<(&str, String)> = vec![("OLLAMA_ENABLED", ollama().to_string()), ("LOCAL_WHISPER_URL", whisper)];
        for (key, signal) in [("GROQ_API_KEY", groq), ("NVIDIA_API_KEY", nvidia), ("OPENROUTER_API_KEY", openrouter),
            ("ANTHROPIC_API_KEY", anthropic), ("OPENAI_API_KEY", openai)] {
            let text = signal().trim().to_string();
            if !text.is_empty() {
                updates.push((key, text));
            }
        }
        if let Err(error) = live::write_env(&updates) {
            problem.set(format!("Couldn't save the settings: {error}"));
            return;
        }
        let still = live::missing();
        if still.is_empty() {
            on_saved.call(());
        } else {
            problem.set(format!("Still needed: {}.", still.join(", ")));
        }
    };
    rsx! {
        div { class: if full { "connect glass" } else { "connect" },
            if full {
                div { class: "connect-head",
                    span { class: "brand-icon", Logo {} }
                    div {
                        h1 { "Settings & Connections" }
                        p { class: "muted", "Keys stay privately in .env.live on this Mac." }
                    }
                }
            }
            if let Some(error) = error { p { class: "notice", role: "alert", "{error}" } }
            if !missing.is_empty() {
                div { class: "missing",
                    for item in missing.iter() { span { key: "{item}", class: "pill bad", "{item}" } }
                }
            }
            div { class: "connect-grid",
                section { class: "connect-col",
                    h2 { class: "section-title", span { "1" } "Company logo & speech-to-text" }
                    p { class: "section-sub", "Self-hosted WebRTC rooms with a branded AI bot that listens, speaks, presents slides, and runs tasks." }
                    div { class: "logo-preview-row",
                        if let Some(Some(src)) = company_logo.read().as_ref() {
                            img { class: "logo-preview-thumb", src: "{src}", alt: "Company logo" }
                        }
                        div { class: "provider-text",
                            strong { "Company logo" }
                            small { "Shown on the bot's camera tile & slides" }
                        }
                        Action { onclick: move |_| async move {
                            logo_err.set(String::new());
                            match import_company_logo().await {
                                Ok(true) => logo_rev += 1,
                                Ok(false) => {}
                                Err(err) => logo_err.set(err),
                            }
                        }, "Upload…" }
                    }
                    if !logo_err().is_empty() { p { class: "field-error", "{logo_err}" } }
                    KeyField { label: "Groq key · free transcription", key_name: "GROQ_API_KEY", hint: "gsk_… from console.groq.com/keys", value: groq }
                    div { class: "field",
                        label { r#for: "LOCAL_WHISPER_URL", "Local Whisper server (optional, 100% offline) " if local_whisper_ok { span { class: "saved", Glyph { name: "check" } "Ready" } } }
                        input { id: "LOCAL_WHISPER_URL", r#type: "url", autocomplete: "off", spellcheck: "false",
                            placeholder: "http://127.0.0.1:8080 (or run scripts/setup-whisper.sh)",
                            initial_value: "{whisper_url}", oninput: move |e| whisper_url.set(e.value()) }
                    }
                    p { class: "section-sub", "Use Groq's free Whisper tier, or run scripts/setup-whisper.sh for offline whisper.cpp transcription with zero API calls." }
                }
                section { class: "connect-col",
                    h2 { class: "section-title", span { "2" } "The assistant's brain" }
                    p { class: "section-sub", "One is enough. NVIDIA and OpenRouter are set to free models." }
                    div { class: "field-row",
                        KeyField { label: "NVIDIA NIM", key_name: "NVIDIA_API_KEY", hint: "nvapi-…", value: nvidia }
                        KeyField { label: "OpenRouter", key_name: "OPENROUTER_API_KEY", hint: "sk-or-…", value: openrouter }
                    }
                    div { class: "field-row",
                        KeyField { label: "Claude API", key_name: "ANTHROPIC_API_KEY", hint: "sk-ant-…", value: anthropic }
                        KeyField { label: "OpenAI API", key_name: "OPENAI_API_KEY", hint: "sk-…", value: openai }
                    }
                    label { class: "check-wrap", input { r#type: "checkbox", checked: ollama(), onchange: move |e| ollama.set(e.checked()) }
                        span { "Use Ollama on this Mac (free, private)" }
                    }
                }
            }
            if !problem().is_empty() { p { class: "field-error", role: "alert", "{problem}" } }
            div { class: "connect-actions",
                button { r#type: "button", class: "join-big", onclick: save, span { "Save and go live" } Glyph { name: "arrow" } }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Lobby
// ---------------------------------------------------------------------------

#[component]
fn Lobby(settings: Settings, greeting: String, on_created: EventHandler<Meeting>) -> Element {
    let toaster = use_context::<Toaster>();
    let mut title = use_signal(String::new);
    let mut url = use_signal(String::new);
    let mut name = use_signal(|| "AI Product Manager".to_string());
    let mut role = use_signal(|| "product".to_string());
    let mut platform_choice = use_signal(|| "meet".to_string());
    let mut provider = use_signal(|| {
        settings.providers.iter().find(|p| p.available).map(|p| p.id.clone()).unwrap_or_default()
    });
    let mut screen = use_signal(|| true);
    let mut mode = use_signal(|| "room".to_string());
    let mut busy = use_signal(|| false);
    let mut error = use_signal(String::new);
    let mut show_providers = use_signal(|| false);
    let mut logo_revision = use_signal(|| 0u64);
    let mut invite_link = use_signal(String::new);
    let mut dice = use_signal(|| 0u32);
    // Inputs are uncontrolled so fast typing never races a re-render; bumping an epoch resets one.
    let mut url_epoch = use_signal(|| 0u64);
    let mut name_epoch = use_signal(|| 0u64);
    let tip = use_hook(|| TIPS[seed() % TIPS.len()]);

    let chosen = settings.providers.iter().find(|p| p.id == provider());
    let can_show_screen = chosen.is_some_and(|p| p.vision);
    let selected_model = chosen.map(|p| p.label.clone()).unwrap_or_else(|| "Choose a provider".into());
    let selected_id = chosen.map(|p| p.model.clone()).unwrap_or_default();
    let detected = detect_platform(&url());
    let platform = detected.map(str::to_owned).unwrap_or_else(|| platform_choice());
    let pinfo = platform_info(&platform);
    let platform_ok = settings.platforms.iter().find(|p| p.id == platform).is_none_or(|p| p.available);
    let example = settings
        .platforms
        .iter()
        .find(|p| p.id == platform)
        .map(|p| p.example.clone())
        .unwrap_or_else(|| "https://meet.google.com/abc-defg-hij".into());
    let rinfo = role_info(&role());
    let bot_label = if name.read().trim().is_empty() { format!("AI {}", rinfo.name) } else { name() };
    let current_mode = mode();
    let is_room = current_mode == "room";
    let is_join = current_mode == "join";
    let blocked = busy() || (!is_join && provider.read().is_empty()) || (current_mode == "local" && !platform_ok);

    let mut join_invite = move || {
        error.set(String::new());
        if let Some(resolved) = crate::resolve_invite_url(&invite_link()) {
            open_room_window(resolved);
            toaster.show("Opening meeting room in app");
        } else {
            error.set("Paste a valid Briefroom invite link (https://…/room/… or briefroom://join?…).".to_owned());
        }
    };

    let submit = move || async move {
        if busy() {
            return;
        }
        busy.set(true);
        error.set(String::new());
        let selected_mode = mode();
        let platform = if selected_mode == "room" {
            "meet".to_owned()
        } else {
            detect_platform(&url()).map(str::to_owned).unwrap_or_else(|| platform_choice())
        };
        let payload = if selected_mode == "room" {
            json!({
                "mode": "room", "title": title(), "name": name(), "role": role(),
                "provider": provider(), "screen": screen() && can_show_screen, "platform": "meet"
            })
        } else {
            json!({
                "mode": "local", "title": title(), "url": url().trim(), "name": name(), "role": role(),
                "provider": provider(), "screen": screen() && can_show_screen, "platform": platform
            })
        };
        match api().json::<Meeting>(Method::POST, "/meetings", Some(payload)).await {
            Ok(meeting) => on_created.call(meeting),
            Err(message) => error.set(message),
        }
        busy.set(false);
    };

    let cta = if busy() {
        "Preparing…".to_string()
    } else if is_room {
        "Create Room & Join".to_string()
    } else {
        format!("Prepare {} capture", pinfo.short)
    };

    rsx! {
        div { class: "lobby",
        div { class: "lobby-main",
        section { class: "hero",
            h1 { span { class: "greet", "{greeting}." } " " span { class: "gradient-text", "Start a live room." } }
            p { class: "hero-sub", "Host your own WebRTC meeting room where your branded bot joins with your company logo, speaks back, presents PPT/PDF slides, executes tasks, and writes a cited plan." }
            div { class: "mode-switch", role: "group", aria_label: "Session mode",
                button { r#type: "button", aria_pressed: is_room, onclick: move |_| { mode.set("room".into()); error.set(String::new()); }, "Briefroom Room" }
                button { r#type: "button", aria_pressed: is_join, onclick: move |_| { mode.set("join".into()); error.set(String::new()); }, "Join Invite Link" }
                button { r#type: "button", aria_pressed: current_mode == "local", onclick: move |_| { mode.set("local".into()); error.set(String::new()); }, "External Call" }
            }
            if is_join {
                div { class: "linkbar glass",
                    span { class: "linkbar-logo", CompanyLogoMark { revision: logo_revision() } }
                    input { r#type: "url", aria_label: "Briefroom invite link", spellcheck: "false", autocomplete: "off",
                        placeholder: "Paste invite URL (GitHub Pages, trycloudflare, or briefroom://join…)",
                        initial_value: "{invite_link}",
                        oninput: move |e| { invite_link.set(e.value()); error.set(String::new()); },
                        onkeydown: move |e| { if e.key() == Key::Enter { join_invite(); } },
                    }
                    button { r#type: "button", class: "join-cta", onclick: move |_| join_invite(),
                        span { "Join in App" } Glyph { name: "arrow" }
                    }
                }
            } else if is_room {
                div { class: "linkbar glass",
                    span { class: "linkbar-logo", CompanyLogoMark { revision: logo_revision() } }
                    input { r#type: "text", aria_label: "Room title", spellcheck: "true", maxlength: "100",
                        placeholder: "Room title (e.g. Product Weekly or Design Review)",
                        initial_value: "{title}",
                        oninput: move |e| { title.set(e.value()); error.set(String::new()); },
                        onkeydown: move |e| { if e.key() == Key::Enter && !blocked { spawn(submit()); } },
                    }
                    button { r#type: "button", class: "join-cta", disabled: blocked, onclick: move |_| submit(),
                        span { "{cta}" } Glyph { name: "arrow" }
                    }
                }
            } else {
                div { class: "linkbar glass", style: "--brand: {pinfo.color}",
                    span { class: "linkbar-logo", key: "{platform}", PlatformLogo { id: platform.clone() } }
                    input { key: "{url_epoch}", r#type: "url", aria_label: "Meeting link", spellcheck: "false", autocomplete: "off",
                        placeholder: "Paste a link like {example}",
                        initial_value: "{url}",
                        oninput: move |e| { url.set(e.value()); error.set(String::new()); },
                        onkeydown: move |e| { if e.key() == Key::Enter && !blocked { spawn(submit()); } },
                    }
                    if detected.is_some() { span { class: "detected", Glyph { name: "check" } "{pinfo.short}" } }
                    button { r#type: "button", class: "join-cta", disabled: blocked, onclick: move |_| submit(),
                        span { "{cta}" } Glyph { name: "arrow" }
                    }
                }
                div { class: "platform-row", role: "group", aria_label: "Meeting platform",
                    for p in PLATFORMS.iter() {
                        {
                            let available = settings.platforms.iter().find(|item| item.id == p.id).is_none_or(|item| item.available);
                            rsx! {
                                button { key: "{p.id}", r#type: "button", class: "chip glass", style: "--brand: {p.color}",
                                    aria_pressed: platform == p.id,
                                    title: if available { p.name.to_string() } else { format!("{} is unavailable", p.name) },
                                    onclick: move |_| {
                                        if detect_platform(&url()).is_some_and(|found| found != p.id) { url.set(String::new()); url_epoch += 1; }
                                        platform_choice.set(p.id.to_string());
                                    },
                                    PlatformLogo { id: p.id.to_string() }
                                    span { "{p.short}" }
                                    if !available { em { class: "badge", "Soon" } }
                                }
                            }
                        }
                    }
                }
            }
            if !is_room && !platform_ok {
                p { class: "hint", "{pinfo.name} is not enabled." }
            } else if !settings.stt.ready {
                p { class: "field-error", role: "alert", "{settings.stt.detail}" }
            } else if error().is_empty() {
                p { class: "hint subtle with-art", Art { name: "bulb" } "{tip}" }
            }
            if !error().is_empty() { p { class: "field-error", role: "alert", "{error}" } }
        }
            div { class: "stage-column",
                Stage { key: "{logo_revision}", name: bot_label.clone(), role: role(), provider: provider(), model: selected_model.clone(),
                    model_id: selected_id.clone(), platform: platform.clone(),
                    label: if is_room { "WebRTC Room · AI Bot" } else { "Local capture" },
                    activity: if is_room { "Voice + PPT" } else { "Muted" }, live: false, logo_rev: logo_revision() }
                div { class: "control-dock glass",
                    div { class: "dock-state", span { class: "dock-dot" } span { if is_room { "Room ready" } else { "Device ready" } }
                        span { class: "free-badge", title: "{settings.stt.label}", "Free · Open source" }
                    }
                    div { class: "dock-actions",
                        button { r#type: "button", class: "round-button", aria_pressed: screen() && can_show_screen,
                            disabled: !can_show_screen, title: if can_show_screen { "Toggle screen & slide vision" } else { "This model reads the transcript only" },
                            onclick: move |_| screen.set(!screen()), Glyph { name: "screen" }
                        }
                        button { r#type: "button", class: "round-button", title: "Upload company logo",
                            onclick: move |_| async move {
                                match import_company_logo().await {
                                    Ok(true) => { logo_revision += 1; toaster.show("Company logo updated"); }
                                    Ok(false) => {}
                                    Err(err) => error.set(err),
                                }
                            }, Glyph { name: "camera" }
                        }
                    }
                    span { class: "dock-note", if screen() && can_show_screen { "Vision on" } else { "Transcript only" } }
                }
            }
        }
            aside { class: "inspector glass",
                div { class: "inspector-section",
                    h2 { class: "section-title", span { "1" } "Pick a role" }
                    div { class: "role-grid", role: "group", aria_label: "Bot role",
                        for r in ROLES.iter() {
                            button { key: "{r.id}", r#type: "button", class: "role-card", style: "--role: {r.color}",
                                aria_pressed: role() == r.id, title: "{r.name}: {r.blurb}",
                                onclick: move |_| {
                                    let previous = name();
                                    if previous.trim().is_empty() || ROLES.iter().any(|item| previous == format!("AI {}", item.name)) {
                                        name.set(format!("AI {}", r.name));
                                        name_epoch += 1;
                                    }
                                    role.set(r.id.to_string());
                                },
                                span { class: "role-emoji", Art { name: r.id } }
                                strong { "{r.short}" }
                            }
                        }
                    }
                    p { class: "role-blurb", style: "--role: {rinfo.color}", strong { "{rinfo.name}" } " · {rinfo.blurb}" }
                }
                div { class: "inspector-section",
                    h2 { class: "section-title", span { "2" } "Name and brain" }
                    div { class: "field", label { r#for: "bot-name", "Bot display name" }
                        div { class: "input-with-button",
                            input { key: "{name_epoch}", id: "bot-name", maxlength: "50", initial_value: "{name}", oninput: move |e| name.set(e.value()) }
                            button { r#type: "button", class: if dice() % 2 == 1 { "dice rolled" } else { "dice" }, title: "Roll a fun name", aria_label: "Roll a fun name",
                                onclick: move |_| {
                                    dice += 1;
                                    let fun = FUN_NAMES[seed() % FUN_NAMES.len()];
                                    name.set(fun.to_string());
                                    name_epoch += 1;
                                    toaster.show(format!("Meet {fun}"));
                                },
                                Glyph { name: "dice" }
                            }
                        }
                    }
                    div { class: "field", label { r#for: "meeting-title", "Meeting title ", span { "Optional" } }
                        input { id: "meeting-title", maxlength: "100", placeholder: "Pilot launch review", oninput: move |e| title.set(e.value()) }
                    }
                    div { class: "field", label { "Model provider" }
                        button { class: "provider-option provider-picker", r#type: "button", aria_haspopup: "dialog",
                            onclick: move |_| show_providers.set(true),
                            if let Some(p) = chosen {
                                ProviderMark { key: "{p.id}:{p.model}:{logo_revision}", provider: p.id.clone(), model: p.model.clone() }
                                span { class: "provider-text", strong { "{p.name}" } small { "{p.label}" } }
                                if !p.free.is_empty() { em { class: "free-badge", "Free" } }
                            } else {
                                span { class: "provider-text", strong { "Choose a provider" } }
                            }
                            Glyph { name: "chevron" }
                        }
                    }
                }
                div { class: "join-actions",
                    button { r#type: "button", class: "join-big", disabled: blocked, onclick: move |_| submit(),
                        PlatformLogo { id: platform.clone() }
                        span { "{cta}" }
                        Glyph { name: "arrow" }
                    }
                }
                div { class: "inspector-note", Glyph { name: "lock" } p { "Capture starts only after everyone consents." } }
            }
        }

        if show_providers() {
            Sheet { title: "Choose the bot's brain", on_close: move |_| show_providers.set(false),
                p { class: "muted sheet-lede", "Free options are marked. Ollama runs on your own machine, so nothing leaves it." }
                div { class: "provider-grid",
                    for p in settings.providers.iter() {
                        {
                            let id = p.id.clone();
                            rsx! { button { key: "{p.id}", class: "provider-option", r#type: "button",
                                disabled: !p.available, aria_pressed: p.id == provider(),
                                onclick: move |_| { provider.set(id.clone()); show_providers.set(false); },
                                ProviderMark { provider: p.id.clone(), model: p.model.clone() }
                                span { class: "provider-text",
                                    strong { "{p.name}" if !p.free.is_empty() { em { class: "free-badge", "{p.free}" } } }
                                    small { "{p.label}" }
                                    small { class: "provider-capability",
                                        if !p.available { "Set {p.key_name}" }
                                        else if p.vision { "Transcript + screens" }
                                        else { "Transcript only" }
                                    }
                                }
                                span { class: "provider-choice", aria_hidden: "true", Glyph { name: "check" } }
                            } }
                        }
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Stage (the Meet-style video tile)
// ---------------------------------------------------------------------------

async fn import_company_logo() -> Result<bool, String> {
    let Some(file) = rfd::AsyncFileDialog::new()
        .add_filter("Logo image", &["png", "jpg", "jpeg", "webp"])
        .pick_file()
        .await
    else {
        return Ok(false);
    };
    let metadata = std::fs::metadata(file.path()).map_err(|_| "The logo could not be read.")?;
    if !metadata.is_file() || metadata.len() > 3_000_000 {
        return Err("Choose a logo image under 3 MB.".to_owned());
    }
    let image = std::fs::read(file.path()).map_err(|_| "The logo could not be read.")?;
    api().change(Method::PATCH, "/company-logo", Some(json!({ "image": STANDARD.encode(image) }))).await?;
    Ok(true)
}

async fn upload_deck(base: &str) -> Result<bool, String> {
    let Some(file) = rfd::AsyncFileDialog::new()
        .add_filter("Presentation", &["pptx", "pdf", "md", "txt", "png", "jpg", "jpeg", "webp"])
        .pick_file()
        .await
    else {
        return Ok(false);
    };
    let metadata = std::fs::metadata(file.path()).map_err(|_| "The presentation could not be read.")?;
    if !metadata.is_file() || metadata.len() > 25_000_000 {
        return Err("Choose a presentation under 25 MB.".to_owned());
    }
    let bytes = std::fs::read(file.path()).map_err(|_| "The presentation could not be read.")?;
    let filename = file.file_name();
    api().change(Method::POST, &format!("{base}/slides"), Some(json!({
        "filename": filename,
        "dataBase64": STANDARD.encode(bytes)
    }))).await?;
    Ok(true)
}

#[component]
fn Stage(
    name: String,
    role: String,
    provider: String,
    model: String,
    #[props(default)] model_id: String,
    platform: String,
    #[props(into)] label: String,
    #[props(into)] activity: String,
    live: bool,
    #[props(default)] frame: Option<(String, i32)>,
    #[props(default)] slide: Option<(String, i32)>,
    #[props(default)] caption: Option<(String, String)>,
    #[props(default)] elapsed: Option<u64>,
    #[props(default)] logo_rev: u64,
) -> Element {
    let rinfo = role_info(&role);
    let pinfo = platform_info(&platform);
    let has_visual = slide.is_some() || frame.is_some();
    let stage_class = format!("meeting-stage{}{}", if has_visual { " has-frame" } else { "" }, if live { " is-live" } else { "" });
    rsx! {
        section { class: "{stage_class}", aria_label: "{label}", style: "--role: {rinfo.color}; --brand: {pinfo.color}",
            div { class: "stage-header",
                span { class: "stage-tag", PlatformLogo { id: platform.clone() } "{label}" }
                span { class: if live { "stage-tag on-air" } else { "stage-tag" },
                    if live { span { class: "air-light" } }
                    "{activity}"
                    if let Some(seconds) = elapsed { span { class: "timer", "{clock(seconds)}" } }
                }
            }
            if let Some((meeting_id, index)) = slide {
                div { class: "stage-image", Slide { key: "{meeting_id}:{index}", meeting_id, index } }
            } else if let Some((meeting_id, id)) = frame {
                div { class: "stage-image", Frame { key: "{id}", meeting_id, id } }
            } else {
                div { class: "stage-avatar",
                    Orb { live, big: true, logo_rev }
                    strong { class: "stage-name", "{name}" }
                    span { class: "role-chip", style: "--role: {rinfo.color}", Art { name: rinfo.id } "{rinfo.name}" }
                    Waveform { live }
                }
            }
            if let Some((speaker, text)) = caption {
                div { class: "caption", key: "{text}", strong { "{speaker}" } span { "{text}" } }
            }
            div { class: "stage-caption",
                div { class: "stage-provider", ProviderMark { provider, model: model_id } span { "{model}" } }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

#[component]
fn History(meetings: Vec<Meeting>, on_select: EventHandler<String>, on_new: EventHandler<()>) -> Element {
    let mut search = use_signal(String::new);
    let mut filter = use_signal(|| "all");
    let needle = search().to_lowercase();
    let shown: Vec<Meeting> = meetings
        .iter()
        .filter(|m| needle.is_empty() || m.title.to_lowercase().contains(&needle) || role_info(&m.role).name.to_lowercase().contains(&needle))
        .filter(|m| match filter() {
            "ready" => m.status == "complete",
            "live" => !matches!(m.status.as_str(), "complete" | "failed" | "canceled"),
            "attention" => matches!(m.status.as_str(), "failed" | "canceled"),
            _ => true,
        })
        .cloned()
        .collect();
    let ready = meetings.iter().filter(|m| m.status == "complete").count();
    rsx! {
        section { class: "history",
            div { class: "history-head",
                div {
                    h1 { "Meeting history" }
                    p { class: "muted", "{meetings.len()} meetings · {ready} plans ready" }
                }
                button { r#type: "button", class: "button primary", onclick: move |_| on_new.call(()), Glyph { name: "plus" } "New meeting" }
            }
            div { class: "history-tools",
                label { class: "search glass", Glyph { name: "search" }
                    input { r#type: "search", placeholder: "Search meetings and roles", aria_label: "Search meetings", value: "{search}", oninput: move |e| search.set(e.value()) }
                }
                div { class: "filter-chips", role: "group", aria_label: "Filter",
                    for (id, label) in [("all", "All"), ("ready", "Plan ready"), ("live", "In progress"), ("attention", "Needs attention")] {
                        button { key: "{id}", r#type: "button", class: "chip glass", aria_pressed: filter() == id, onclick: move |_| filter.set(id), "{label}" }
                    }
                }
            }
            if meetings.is_empty() {
                div { class: "empty glass",
                    span { class: "empty-art", Art { name: "calendar" } }
                    h2 { "No meetings yet" }
                    p { class: "muted", "Your meetings and action plans will appear here." }
                    button { r#type: "button", class: "button primary", onclick: move |_| on_new.call(()), "Start your first one" }
                }
            } else if shown.is_empty() {
                div { class: "empty glass", span { class: "empty-art", Art { name: "search" } } h2 { "Nothing matches" } p { class: "muted", "Try another search or filter." } }
            }
            div { class: "history-grid",
                for (index, meeting) in shown.into_iter().enumerate() {
                    {
                        let id = meeting.id.clone();
                        let rinfo = role_info(&meeting.role);
                        let date = short_date(&meeting.created_at);
                        rsx! {
                            button { key: "{meeting.id}", r#type: "button", class: "history-card glass", style: "--role: {rinfo.color}; --i: {index}",
                                onclick: move |_| on_select.call(id.clone()),
                                div { class: "history-card-top",
                                    PlatformLogo { id: meeting.platform.clone() }
                                    span { class: "pill {status_tone(&meeting.status)}", "{status_label(&meeting.status)}" }
                                }
                                strong { class: "history-title", "{meeting.title}" }
                                span { class: "history-meta", Art { name: rinfo.id } "{rinfo.name}" }
                                div { class: "history-card-foot",
                                    ProviderMark { provider: meeting.provider.clone(), model: meeting.model.clone() }
                                    span { "{date}" }
                                    Glyph { name: "chevron" }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------
// Meeting
// ---------------------------------------------------------------------------

#[derive(Clone, PartialEq)]
enum Modal {
    Handoff(Handoff),
    Delete,
    Screenshot,
}

#[component]
fn MeetingView(data: Detail, settings: Settings, on_leave: EventHandler<()>, on_update: EventHandler<Detail>) -> Element {
    let toaster = use_context::<Toaster>();
    let mut consent = use_signal(|| false);
    let mut busy = use_signal(|| false);
    let mut message = use_signal(String::new);
    let mut draft = use_signal(|| None::<(Plan, i32)>);
    let mut modal = use_signal(|| None::<Modal>);
    let mut approved = use_signal(|| false);
    let mut retry_provider = use_signal(|| data.meeting.provider.clone());
    let mut picked = use_signal(|| None::<i32>);
    let mut elapsed = use_signal(|| "0".to_string());
    let mut ask_text = use_signal(String::new);
    let mut share_url = use_signal(|| data.room.share_url.clone());
    let mut seconds = use_signal(|| 0u64);
    let mut ticking = use_signal(|| false);
    let mut seen = use_signal(|| data.meeting.status.clone());

    let status_owned = data.meeting.status.clone();
    use_effect(use_reactive((&status_owned,), move |(status,)| {
        ticking.set(status == "capturing");
        let previous = seen.peek().clone();
        if status == "complete" && previous != "complete" {
            toaster.show("Action plan ready");
        }
        seen.set(status);
    }));
    use_future(move || async move {
        loop {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if *ticking.peek() {
                seconds += 1;
            }
        }
    });

    let meeting = &data.meeting;
    let status = meeting.status.as_str();
    let is_complete = status == "complete";
    let is_terminal = matches!(status, "complete" | "canceled" | "failed");
    let on_stage = !is_terminal && !matches!(status, "ending" | "processing");
    let rinfo = role_info(&meeting.role);
    let pinfo = platform_info(&meeting.platform);
    let current_frame = data.evidence.iter().rev().find(|row| row.kind == "frame").map(|row| (meeting.id.clone(), row.id));
    let caption = data
        .evidence
        .iter()
        .rev()
        .find(|row| row.kind == "transcript")
        .map(|row| (row.speaker.clone(), row.content.clone()));
    let plan = meeting.draft.clone();
    let model = meeting.actual_model.as_deref().unwrap_or(if meeting.demo { "Local demo" } else { meeting.model.as_str() });
    let base = format!("/meetings/{}", meeting.id);
    let provider_display = settings.providers.iter().find(|p| p.id == meeting.provider).map(|p| p.name.as_str()).unwrap_or("the selected provider");
    let step = step_index(status);
    let title = meeting.title.clone();
    let run = {
        let base = base.clone();
        move |task: &'static str| {
            let base = base.clone();
            async move {
                if busy() {
                    return;
                }
                busy.set(true);
                message.set(String::new());
                let payload = if task == "retry" {
                    json!({"provider": retry_provider(), "consent": consent()})
                } else {
                    json!({"consent": consent()})
                };
                match api().change(Method::POST, &format!("{base}/{task}"), Some(payload)).await {
                    Ok(()) => {
                        consent.set(false);
                        if let Ok(next) = api().json::<Detail>(Method::GET, &base, None).await {
                            on_update.call(next);
                        }
                        match task {
                            "start" | "resume" => toaster.show("Listening. Your bot is taking notes"),
                            "pause" => toaster.show("Capture paused"),
                            "end" => toaster.show("Bot left the call. Writing your plan…"),
                            _ => {}
                        }
                    }
                    Err(error) => message.set(error),
                }
                busy.set(false);
            }
        }
    };

    rsx! {
        div { class: "detail-top",
            button { r#type: "button", class: "back glass", onclick: move |_| on_leave.call(()), Glyph { name: "back" } "All meetings" }
            ol { class: "stepper", aria_label: "Progress",
                for (index, label) in ["Prepare", "Consent", "Capture", "Plan"].into_iter().enumerate() {
                    li { key: "{label}", class: if index < step || (index == step && is_complete) { "done" } else if index == step { "current" } else { "" },
                        span { class: "step-dot", if index < step || (index == step && is_complete) { Glyph { name: "check" } } else { "{index + 1}" } }
                        span { "{label}" }
                    }
                }
            }
        }
        div { class: "detail-head",
            div { class: "detail-title",
                PlatformLogo { id: meeting.platform.clone(), class: "big" }
                div {
                    h1 { "{meeting.title}" }
                    p { span { class: "role-chip small", style: "--role: {rinfo.color}", Art { name: rinfo.id } "{rinfo.name}" } " {meeting.bot_name} · {model}" }
                }
            }
            span { class: "pill big {status_tone(status)}", "{status_label(status)}" }
        }
        if !message().is_empty() { p { class: "notice", role: "status", "{message}" } }
        div { class: if on_stage { "detail-grid stage-layout" } else { "detail-grid review-layout" },
            section { class: if on_stage { "detail-pane bare" } else { "detail-pane card glass" },
                if is_complete {
                    div { class: "plan-top",
                        h2 { class: "plan-heading", Glyph { name: "list" } "Action plan" }
                        div { class: "actions",
                            if draft.read().is_some() {
                                Action { disabled: busy(), onclick: move |_| draft.set(None), "Cancel" }
                                Action { class: "primary", disabled: busy(), onclick: {
                                    let base = base.clone();
                                    move |_| {
                                        let base = base.clone();
                                        async move {
                                            let pending = draft.peek().clone();
                                            let Some((plan, revision)) = pending else { return; };
                                            busy.set(true);
                                            match api().change(Method::PATCH, &format!("{base}/plan"), Some(json!({ "plan": plan, "revision": revision }))).await {
                                                Ok(()) => {
                                                    if let Ok(next) = api().json::<Detail>(Method::GET, &base, None).await { on_update.call(next); }
                                                    draft.set(None);
                                                    toaster.show("Plan saved");
                                                }
                                                Err(error) => message.set(error),
                                            }
                                            busy.set(false);
                                        }
                                    }
                                }, "Save changes" }
                            } else {
                                Action { onclick: {
                                    let plan = plan.clone();
                                    let title = title.clone();
                                    move |_| {
                                        let markdown = plan.as_ref().map(|plan| plan_markdown(&title, plan)).unwrap_or_default();
                                        async move {
                                            if copy_text(&markdown).await { toaster.show("Copied as Markdown"); }
                                            else { toaster.show("Couldn't reach the clipboard"); }
                                        }
                                    }
                                }, Glyph { name: "copy" } "Copy" }
                                Action { onclick: { let plan = plan.clone(); move |_| draft.set(plan.clone().map(|p| (p, data.meeting.revision))) }, Glyph { name: "edit" } "Edit" }
                                Action { class: "primary", disabled: busy(), onclick: {
                                    let base = base.clone();
                                    move |_| {
                                        let base = base.clone();
                                        async move {
                                            match api().json::<Handoff>(Method::GET, &format!("{base}/handoff"), None).await {
                                                Ok(preview) => { approved.set(false); modal.set(Some(Modal::Handoff(preview))); }
                                                Err(error) => message.set(error),
                                            }
                                        }
                                    }
                                }, Glyph { name: "send" } "Handoff" }
                            }
                        }
                    }
                    if let Some((editing, _)) = draft.read().clone() {
                        Editor { plan: editing, on_change: move |value: Plan| {
                            let revision = draft.peek().as_ref().map(|(_, revision)| *revision);
                            if let Some(revision) = revision { draft.set(Some((value, revision))); }
                        } }
                    } else if let Some(plan) = &meeting.draft {
                        PlanView { plan: plan.clone(), evidence: data.evidence.clone(), on_source: move |id| picked.set(Some(id)) }
                    }
                } else if status == "failed" {
                    div { class: "state-card",
                        span { class: "state-art", Art { name: "tools" } }
                        h2 { "This meeting needs attention" }
                        p { class: "muted", "Check the notes below. You can retry the plan with another provider." }
                    }
                    if meeting.ended_at.is_some() && !meeting.evidence_expired {
                        div { class: "field", label { r#for: "retry", "Retry provider" }
                            select { id: "retry", value: "{retry_provider}", onchange: move |e| { retry_provider.set(e.value()); consent.set(false); },
                                for p in &settings.providers {
                                    option { key: "{p.id}", value: "{p.id}", disabled: !p.available, "{p.name}" }
                                }
                            }
                        }
                        label { class: "check-wrap", input { r#type: "checkbox", checked: consent(), onchange: move |e| consent.set(e.checked()) }
                            span { "Participants consented to this provider." }
                        }
                        Action { class: "primary", disabled: busy() || (retry_provider() != meeting.provider && !consent()),
                            onclick: { let run = run.clone(); move |_| run("retry") }, "Retry action plan" }
                    }
                } else if status == "canceled" {
                    div { class: "state-card", span { class: "state-art", Art { name: "moon" } } h2 { "Meeting ended" } p { class: "muted", "Capture never started, so nothing was recorded." } }
                } else if matches!(status, "ending" | "processing") {
                    div { class: "state-card thinking",
                        Orb { live: true, big: true }
                        h2 { "Writing your action plan" }
                        p { class: "muted", "Sorting decisions, owners and open questions as a {rinfo.name}…" }
                        div { class: "skeleton-lines", span {} span {} span {} }
                    }
                } else {
                    {
                    let active_slide = if data.deck.current > 0 { Some((meeting.id.clone(), data.deck.current)) } else { None };
                    let is_room_mode = meeting.mode == "room";
                    let local_room_url = meeting.room_token.as_ref().map(|tok| format!("http://127.0.0.1:{}/room/{}?token={tok}", live::port(), meeting.id));
                    rsx! {
                    if is_room_mode {
                        div { class: "room-bar glass",
                            div { class: "room-bar-meta",
                                span { class: "pill mono", "{data.room.peers.len()} in room" }
                                if !data.deck.slides.is_empty() {
                                    span { class: "pill mono", "Slide {data.deck.current} / {data.deck.slides.len()}" }
                                    Action { class: "subtle", disabled: busy(), onclick: {
                                        let base = base.clone();
                                        move |_| {
                                            let base = base.clone();
                                            async move {
                                                if let Err(err) = api().change(Method::POST, &format!("{base}/slide-control"), Some(json!({ "action": "prev" }))).await {
                                                    message.set(err);
                                                } else if let Ok(next) = api().json::<Detail>(Method::GET, &base, None).await {
                                                    on_update.call(next);
                                                }
                                            }
                                        }
                                    }, "Prev" }
                                    Action { class: "subtle", disabled: busy(), onclick: {
                                        let base = base.clone();
                                        move |_| {
                                            let base = base.clone();
                                            async move {
                                                if let Err(err) = api().change(Method::POST, &format!("{base}/slide-control"), Some(json!({ "action": "next" }))).await {
                                                    message.set(err);
                                                } else if let Ok(next) = api().json::<Detail>(Method::GET, &base, None).await {
                                                    on_update.call(next);
                                                }
                                            }
                                        }
                                    }, "Next" }
                                }
                            }
                            div { class: "actions",
                                if let Some(room_url) = local_room_url.clone() {
                                    Action { class: "primary", onclick: {
                                        let open_url = room_url.clone();
                                        move |_| {
                                            open_room_window(open_url.clone());
                                        }
                                    }, Glyph { name: "link" } "Open Room" }
                                    Action { onclick: {
                                        let copy_fallback = room_url.clone();
                                        move |_| {
                                            let to_copy = share_url().unwrap_or_else(|| copy_fallback.clone());
                                            async move {
                                                if copy_text(&to_copy).await { toaster.show("Invite link copied"); }
                                            }
                                        }
                                    }, Glyph { name: "copy" } "Copy Invite" }
                                    Action { disabled: busy(), onclick: {
                                        let base = base.clone();
                                        move |_| {
                                            let base = base.clone();
                                            async move {
                                                busy.set(true);
                                                toaster.show("Opening public Cloudflare tunnel…");
                                                match api().json::<serde_json::Value>(Method::POST, &format!("{base}/share"), Some(json!({}))).await {
                                                    Ok(v) => {
                                                        if let Some(url) = v["webUrl"].as_str().or_else(|| v["shareUrl"].as_str()) {
                                                            share_url.set(Some(url.to_owned()));
                                                            let _ = copy_text(url).await;
                                                            toaster.show("Shareable invite copied (no sign-in needed for friends)");
                                                        }
                                                    }
                                                    Err(err) => message.set(err),
                                                }
                                                busy.set(false);
                                            }
                                        }
                                    }, "Public Link" }
                                }
                                Action { disabled: busy(), onclick: {
                                    let base = base.clone();
                                    move |_| {
                                        let base = base.clone();
                                        async move {
                                            busy.set(true);
                                            match upload_deck(&base).await {
                                                Ok(true) => {
                                                    if let Ok(next) = api().json::<Detail>(Method::GET, &base, None).await { on_update.call(next); }
                                                    toaster.show("Presentation loaded");
                                                }
                                                Ok(false) => {}
                                                Err(err) => message.set(err),
                                            }
                                            busy.set(false);
                                        }
                                    }
                                }, "Upload PPT / PDF" }
                            }
                        }
                        if let Some(public_link) = share_url() {
                            div { class: "share-strip",
                                span { class: "pill done", "Public" }
                                code { "{public_link}" }
                                Action { class: "subtle", onclick: {
                                    let u = public_link.clone();
                                    move |_| { let u = u.clone(); async move { if copy_text(&u).await { toaster.show("Copied link"); } } }
                                }, Glyph { name: "copy" } "Copy" }
                            }
                        }
                    }
                    Stage { name: meeting.bot_name.clone(), role: meeting.role.clone(), provider: meeting.provider.clone(),
                        model: display_model(&meeting.model).to_string(), model_id: meeting.model.clone(), platform: meeting.platform.clone(),
                        label: if active_slide.is_some() { format!("Slide {} / {}", data.deck.current, data.deck.slides.len()) } else if current_frame.is_some() { "Latest screen".to_owned() } else if is_room_mode { "WebRTC Room".to_owned() } else { "Local capture".to_owned() },
                        activity: status_label(status), live: status == "capturing", frame: current_frame, slide: active_slide,
                        caption: if status == "capturing" { caption } else { None },
                        elapsed: if matches!(status, "capturing" | "paused" | "pausing") { Some(seconds()) } else { None },
                    }
                    if is_room_mode {
                        div { class: "ask-row",
                            input { r#type: "text", placeholder: "Ask bot, switch slides, or assign a task…",
                                value: "{ask_text}", oninput: move |e| ask_text.set(e.value()),
                                onkeydown: {
                                    let base = base.clone();
                                    move |e| {
                                        if e.key() == Key::Enter && !ask_text().trim().is_empty() {
                                            let base = base.clone();
                                            let text = ask_text().trim().to_owned();
                                            ask_text.set(String::new());
                                            spawn(async move {
                                                if let Err(err) = api().change(Method::POST, &format!("{base}/ask"), Some(json!({ "text": text }))).await {
                                                    message.set(err);
                                                } else if let Ok(next) = api().json::<Detail>(Method::GET, &base, None).await {
                                                    on_update.call(next);
                                                }
                                            });
                                        }
                                    }
                                }
                            }
                            Action { class: "primary", disabled: busy() || ask_text().trim().is_empty(), onclick: {
                                let base = base.clone();
                                move |_| {
                                    let base = base.clone();
                                    let text = ask_text().trim().to_owned();
                                    ask_text.set(String::new());
                                    async move {
                                        if let Err(err) = api().change(Method::POST, &format!("{base}/ask"), Some(json!({ "text": text }))).await {
                                            message.set(err);
                                        } else if let Ok(next) = api().json::<Detail>(Method::GET, &base, None).await {
                                            on_update.call(next);
                                        }
                                    }
                                }
                            }, "Ask Bot" }
                        }
                    }
                    if matches!(status, "ready" | "paused") {
                        label { class: "check-wrap consent-strip glass",
                            input { r#type: "checkbox", checked: consent(), onchange: move |e| consent.set(e.checked()) }
                            span { if meeting.demo { "I confirm simulated participant consent." } else { "All participants consent to transcription ({settings.stt.label}) and {provider_display} analysis." } }
                        }
                    }
                    if status == "ready" && !is_room_mode {
                        if let Some(call_url) = meeting.meeting_url.clone() {
                            div { class: "hint subtle with-art",
                                Art { name: "door" }
                                span { "Join the {pinfo.name} call in your browser, confirm consent, then press Play. " }
                                Action { class: "subtle", onclick: move |_| {
                                    if let Err(err) = live::open_external(&call_url) { message.set(err); }
                                }, Glyph { name: "link" } "Open call" }
                            }
                        } else {
                            p { class: "hint subtle with-art", Art { name: "door" } "Join your {pinfo.name} call on this Mac, confirm consent, then press Play." }
                        }
                    }
                    div { class: "control-dock in-call glass",
                        span { class: "dock-state", span { class: "dock-dot {status_tone(status)}" } "{status_label(status)}" }
                        div { class: "dock-actions",
                            if status == "ready" {
                                button { r#type: "button", class: "round-button go", disabled: busy() || !consent(), title: "Start capture",
                                    onclick: { let run = run.clone(); move |_| run("start") }, Glyph { name: "play" } }
                            }
                            if status == "paused" {
                                button { r#type: "button", class: "round-button go", disabled: busy() || !consent(), title: "Resume capture",
                                    onclick: { let run = run.clone(); move |_| run("resume") }, Glyph { name: "play" } }
                            }
                            if matches!(status, "warming" | "capturing" | "pausing") {
                                button { r#type: "button", class: "round-button", disabled: busy(), title: "Pause capture",
                                    onclick: { let run = run.clone(); move |_| run("pause") }, Glyph { name: "pause" } }
                            }
                            if meeting.screen && status == "capturing" {
                                button { r#type: "button", class: "round-button", title: "Add an approved screenshot",
                                    onclick: move |_| { elapsed.set(seconds().to_string()); modal.set(Some(Modal::Screenshot)); }, Glyph { name: "screen" } }
                            }
                            button { r#type: "button", class: "end-call", disabled: busy(), title: "End session", onclick: move |_| run("end"), Glyph { name: "phone" } }
                        }
                        span { class: "dock-note", if status == "ready" { "Tick consent, then press play" } else if is_room_mode { "{data.room.tasks.len()} bot tasks" } else { "{pinfo.short} · {rinfo.short}" } }
                    }
                    }
                    }
                }
                for notice in &meeting.notice { p { class: "notice", "{notice}" } }
                if is_terminal && draft.read().is_none() {
                    div { class: "plan-section danger-zone", Action { class: "danger", onclick: move |_| modal.set(Some(Modal::Delete)), Glyph { name: "trash" } "Delete meeting" } }
                }
            }
            section { class: "evidence-pane card glass",
                div { class: "plan-top",
                    h2 { if on_stage { "Live transcript" } else { "Evidence" } }
                    span { class: "count", "{data.evidence.len()}" }
                }
                EvidenceList { meeting_id: meeting.id.clone(), evidence: data.evidence.clone(), expired: meeting.evidence_expired,
                    selected: picked(), on_pick: move |id| picked.set(Some(id)) }
            }
        }
        if let Some(dialog) = modal.read().clone() {
            Sheet {
                title: match &dialog { Modal::Handoff(_) => "Review the Antigravity handoff", Modal::Delete => "Delete this meeting?", Modal::Screenshot => "Add an approved screenshot" },
                on_close: move |_| modal.set(None),
                icon: rsx! { if matches!(dialog, Modal::Handoff(_)) { ProviderMark { provider: "antigravity" } } },
                if let Modal::Handoff(preview) = &dialog {
                    p { class: "muted", "Review the exact text, then save it for Antigravity." }
                    pre { class: "prompt", "{preview.prompt}" }
                    label { class: "check-wrap", input { r#type: "checkbox", checked: approved(), onchange: move |e| approved.set(e.checked()) }
                        span { "I approve this plan for Antigravity." }
                    }
                    Action { class: "primary", disabled: busy() || !approved(), onclick: {
                        let base = base.clone();
                        let revision = preview.revision;
                        move |_| {
                            let base = base.clone();
                            async move {
                                busy.set(true);
                                match export_handoff(&base, revision).await {
                                    Ok(Some(path)) => { modal.set(None); toaster.show("Handoff saved"); message.set(format!("Handoff saved to {}", path.display())); }
                                    Ok(None) => {}
                                    Err(error) => { modal.set(None); message.set(error); }
                                }
                                busy.set(false);
                            }
                        }
                    }, "Save approved handoff" }
                }
                if dialog == Modal::Delete {
                    p { "This removes the action plan and its evidence from this device. It can't be undone." }
                    div { class: "actions",
                        Action { onclick: move |_| modal.set(None), "Keep it" }
                        Action { class: "danger solid", disabled: busy(), onclick: {
                            let base = base.clone();
                            move |_| {
                                let base = base.clone();
                                async move {
                                    busy.set(true);
                                    match api().change(Method::DELETE, &base, None).await {
                                        Ok(()) => { toaster.show("Meeting deleted"); on_leave.call(()); }
                                        Err(error) => { modal.set(None); message.set(error); }
                                    }
                                    busy.set(false);
                                }
                            }
                        }, "Delete meeting" }
                    }
                }
                if dialog == Modal::Screenshot {
                    div { class: "field", label { r#for: "elapsed", "Elapsed seconds" }
                        input { id: "elapsed", r#type: "number", min: "0", value: "{elapsed}", oninput: move |e| elapsed.set(e.value()) }
                    }
                    Action { class: "primary", disabled: busy(), onclick: {
                        let base = base.clone();
                        move |_| {
                            let base = base.clone();
                            async move {
                                busy.set(true);
                                match upload(&base, elapsed()).await {
                                    Ok(true) => { modal.set(None); toaster.show("Screenshot added"); }
                                    Ok(false) => {}
                                    Err(error) => { modal.set(None); message.set(error); }
                                }
                                busy.set(false);
                            }
                        }
                    }, "Choose PNG or JPEG" }
                }
            }
        }
    }
}

async fn export_handoff(base: &str, revision: i32) -> Result<Option<std::path::PathBuf>, String> {
    let payload = api()
        .json::<Handoff>(Method::POST, &format!("{base}/handoff"), Some(json!({ "approved": true, "revision": revision })))
        .await?;
    let result = rfd::AsyncFileDialog::new().set_file_name("briefroom-handoff.txt").add_filter("Text", &["txt"]).save_file().await;
    let Some(file) = result else { return Ok(None) };
    std::fs::write(file.path(), payload.prompt).map_err(|error| error.to_string())?;
    Ok(Some(file.path().to_path_buf()))
}

async fn upload(base: &str, elapsed: String) -> Result<bool, String> {
    let elapsed: u32 = elapsed.parse().map_err(|_| "Enter a whole number of elapsed seconds.")?;
    let file = rfd::AsyncFileDialog::new().add_filter("Screenshot", &["png", "jpg", "jpeg"]).pick_file().await;
    let Some(file) = file else { return Ok(false) };
    let meta = std::fs::metadata(file.path()).map_err(|error| error.to_string())?;
    if meta.len() > 2_000_000 {
        return Err("Choose a screenshot up to 2 MB.".into());
    }
    let bytes = std::fs::read(file.path()).map_err(|error| error.to_string())?;
    let kind = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        "png"
    } else if bytes.starts_with(&[0xff, 0xd8]) {
        "jpeg"
    } else {
        return Err("Choose a PNG or JPEG image.".into());
    };
    api().change(Method::POST, &format!("{base}/screenshot"), Some(json!({
        "image": format!("data:image/{kind};base64,{}", STANDARD.encode(bytes)), "seconds": elapsed
    }))).await?;
    Ok(true)
}

fn section_style(section: Section) -> (&'static str, &'static str) {
    match section {
        Section::Decisions => ("decisions", "#1A73E8"),
        Section::Actions => ("actions", "#1E8E3E"),
        Section::Dependencies => ("dependencies", "#F9AB00"),
        Section::Questions => ("questions", "#D93025"),
    }
}

#[component]
fn PlanView(plan: Plan, evidence: Vec<Evidence>, on_source: EventHandler<i32>) -> Element {
    let toaster = use_context::<Toaster>();
    let mut done = use_signal(HashSet::<usize>::new);
    let total = plan.actions.len();
    let finished = done.read().len();
    let percent = if total == 0 { 0 } else { finished * 100 / total };
    rsx! {
        p { class: "plan-summary", "{plan.summary}" }
        if total > 0 {
            div { class: "progress", style: "--p: {percent}%",
                span { class: "progress-bar" }
                small { "{finished} of {total} action items checked off" }
            }
        }
        div { class: "plan-sections",
            for section in Section::ALL {
                {
                    let (emoji, color) = section_style(section);
                    rsx! {
                        section { key: "{section.title()}", class: "plan-section", style: "--tone: {color}",
                            h3 { span { class: "section-emoji", Art { name: emoji } } "{section.title()}" span { class: "count", "{plan.section(section).len()}" } }
                            if plan.section(section).is_empty() { p { class: "muted small", "None in this plan." } }
                            for (index, item) in plan.section(section).iter().enumerate() {
                                {
                                    let checked = section == Section::Actions && done.read().contains(&index);
                                    rsx! {
                                        article { key: "{index}", class: if checked { "plan-item checked" } else { "plan-item" }, style: "--i: {index}",
                                            if section == Section::Actions {
                                                button { r#type: "button", class: "tick", role: "checkbox", aria_checked: checked, aria_label: "Mark done",
                                                    onclick: move |_| {
                                                        let mut set = done.write();
                                                        if !set.remove(&index) { set.insert(index); }
                                                        let count = set.len();
                                                        drop(set);
                                                        if count == total && total > 0 { toaster.show("All action items completed."); }
                                                    },
                                                    Glyph { name: "check" }
                                                }
                                            }
                                            div { class: "plan-item-body",
                                                p { "{item.text}" }
                                                div { class: "item-meta",
                                                    if section == Section::Actions {
                                                        span { class: "owner",
                                                            span { class: "avatar", style: "background: {speaker_color(&item.owner)}", {initials(if item.owner.is_empty() { "?" } else { &item.owner })} }
                                                            {if item.owner.is_empty() { "Unassigned" } else { &item.owner }}
                                                        }
                                                        span { class: "due", Glyph { name: "calendar" } {if item.due.is_empty() { "No date" } else { &item.due }} }
                                                    }
                                                    for source in &item.sources {
                                                        if let Some(found) = evidence.iter().find(|entry| entry.id == *source) {
                                                            {
                                                                let id = found.id;
                                                                let kind = if found.kind == "frame" { "screen" } else { "chat" };
                                                                rsx! { button { r#type: "button", class: "source", onclick: move |_| on_source.call(id), Glyph { name: kind } "{stamp(found.seconds)}" } }
                                                            }
                                                        } else { span { class: "source expired", "Source unavailable" } }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

#[component]
fn Editor(plan: Plan, on_change: EventHandler<Plan>) -> Element {
    rsx! {
        div { class: "field",
            label { r#for: "summary", "Summary" }
            textarea { id: "summary", class: "edit-field", maxlength: "1500", value: "{plan.summary}", oninput: {
                let plan = plan.clone();
                move |e| { let mut next = plan.clone(); next.summary = e.value(); on_change.call(next); }
            } }
        }
        for section in Section::ALL {
            section { class: "plan-section", style: "--tone: {section_style(section).1}",
                h3 { span { class: "section-emoji", Art { name: section_style(section).0 } } "{section.title()}" }
                for (index, item) in plan.section(section).iter().enumerate() {
                    div { class: "plan-item editing",
                        textarea { class: "edit-field", aria_label: "{section.title()} item {index + 1}", maxlength: "650",
                            value: "{item.text}", oninput: {
                                let plan = plan.clone();
                                move |e| { let mut next = plan.clone(); next.section_mut(section)[index].text = e.value(); on_change.call(next); }
                            }
                        }
                        if section == Section::Actions {
                            div { class: "edit-meta",
                                input { class: "edit-field", aria_label: "Owner", placeholder: "Owner", maxlength: "100", value: "{item.owner}", oninput: {
                                    let plan = plan.clone();
                                    move |e| { let mut next = plan.clone(); next.actions[index].owner = e.value(); on_change.call(next); }
                                } }
                                input { class: "edit-field", aria_label: "Due date", placeholder: "Due date", maxlength: "70", value: "{item.due}", oninput: {
                                    let plan = plan.clone();
                                    move |e| { let mut next = plan.clone(); next.actions[index].due = e.value(); on_change.call(next); }
                                } }
                            }
                        }
                        div { Action { class: "subtle", onclick: {
                            let plan = plan.clone();
                            move |_| { let mut next = plan.clone(); next.section_mut(section).remove(index); on_change.call(next); }
                        }, Glyph { name: "trash" } "Remove" } }
                    }
                }
                if plan.section(section).len() < 16 {
                    Action { class: "subtle", onclick: {
                        let plan = plan.clone();
                        move |_| { let mut next = plan.clone(); next.section_mut(section).push(Item::default()); on_change.call(next); }
                    }, Glyph { name: "plus" } "Add item" }
                }
            }
        }
    }
}

#[component]
fn EvidenceList(meeting_id: String, evidence: Vec<Evidence>, expired: bool, selected: Option<i32>, on_pick: EventHandler<i32>) -> Element {
    let focus = selected.and_then(|id| evidence.iter().find(|row| row.id == id));
    rsx! {
        if let Some(row) = focus {
            article { class: "evidence-card highlight",
                header { span { class: "avatar", style: "background: {speaker_color(&row.speaker)}", {initials(&row.speaker)} } strong { "{row.speaker}" } span { class: "time", "{stamp(row.seconds)}" } }
                if row.kind == "frame" { Frame { key: "{row.id}", meeting_id: meeting_id.clone(), id: row.id } }
                else { p { "{row.content}" } }
            }
        }
        if evidence.is_empty() {
            div { class: "evidence-empty",
                Waveform { live: false }
                p { class: "muted", if expired { "The supporting evidence has expired." } else { "Transcripts and screen frames appear here, timestamped, as the bot listens." } }
            }
        } else {
            div { class: "evidence-list",
                for (index, row) in evidence.into_iter().enumerate() {
                    {
                        let id = row.id;
                        rsx! { article { class: if Some(id) == selected { "evidence-card picked" } else { "evidence-card" }, key: "{id}", style: "--i: {index}",
                            header {
                                span { class: "avatar", style: "background: {speaker_color(&row.speaker)}", {initials(&row.speaker)} }
                                strong { "{row.speaker}" }
                                span { class: "time", "{stamp(row.seconds)}" }
                            }
                            if row.kind == "frame" { Action { class: "subtle", onclick: move |_| on_pick.call(id), Glyph { name: "eye" } "View screen frame" } }
                            else { p { "{row.content}" } }
                        } }
                    }
                }
            }
        }
    }
}

#[component]
fn Frame(meeting_id: String, id: i32) -> Element {
    let image = use_resource(move || {
        let meeting_id = meeting_id.clone();
        async move { api().frame(&meeting_id, id).await }
    });
    let response = image.read();
    rsx! {
        match response.as_ref() {
            Some(Ok(url)) => rsx! { img { src: "{url}", alt: "Meeting screen share" } },
            Some(Err(message)) => rsx! { p { "{message}" } },
            None => rsx! { div { class: "skeleton", "Loading screen frame…" } },
        }
    }
}

#[component]
fn Slide(meeting_id: String, index: i32) -> Element {
    let image = use_resource(move || {
        let meeting_id = meeting_id.clone();
        async move { api().slide(&meeting_id, index).await }
    });
    let response = image.read();
    rsx! {
        match response.as_ref() {
            Some(Ok(url)) => rsx! { img { src: "{url}", alt: "Presented slide" } },
            Some(Err(message)) => rsx! { p { "{message}" } },
            None => rsx! { div { class: "skeleton", "Loading slide…" } },
        }
    }
}
