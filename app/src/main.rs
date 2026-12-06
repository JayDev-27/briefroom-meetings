#![cfg_attr(all(windows, feature = "bundle"), windows_subsystem = "windows")]

mod api;
mod art;
mod live;
mod theme;
mod ui;

use dioxus::desktop::{
    Config, WindowBuilder,
    tao::{
        dpi::{LogicalPosition, LogicalSize},
        event::Event,
    },
};
#[cfg(target_os = "macos")]
use dioxus::desktop::tao::platform::macos::WindowBuilderExtMacOS;
use std::{
    env,
    path::{Path, PathBuf},
    sync::Mutex,
};

static PENDING_DEEP_LINK: Mutex<Option<String>> = Mutex::new(None);

pub fn set_deep_link(url: String) {
    if let Ok(mut slot) = PENDING_DEEP_LINK.lock() {
        *slot = Some(url);
    }
}

pub fn take_deep_link() -> Option<String> {
    PENDING_DEEP_LINK.lock().ok().and_then(|mut slot| slot.take())
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = ((bytes[i + 1] as char).to_digit(16), (bytes[i + 2] as char).to_digit(16)) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn query_param(raw: &str, key: &str) -> Option<String> {
    let query = raw.split('#').nth(1).or_else(|| raw.split('?').nth(1))?;
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=')?;
        if k == key {
            let decoded = percent_decode(v);
            if !decoded.is_empty() {
                return Some(decoded);
            }
        }
    }
    None
}

/// Parses briefroom://, GitHub Pages join links, or direct /room/<id>?token=... URLs into a navigable room URL.
pub fn resolve_invite_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if (trimmed.starts_with("https://") || trimmed.starts_with("http://")) && trimmed.contains("/room/") && trimmed.contains("token=") {
        return Some(trimmed.to_owned());
    }
    let host = query_param(trimmed, "host")?;
    let room = query_param(trimmed, "room")?;
    let token = query_param(trimmed, "token")?;
    if !(host.starts_with("https://") || host.starts_with("http://")) || room.len() < 16 {
        return None;
    }
    Some(format!("{}/room/{}?token={}", host.trim_end_matches('/'), room, token))
}

fn project_root() -> Result<PathBuf, String> {
    let mut choices = Vec::new();
    if let Some(path) = env::var_os("BRIEFROOM_PROJECT_DIR") {
        choices.push(PathBuf::from(path));
    }
    if let Ok(path) = env::current_dir() {
        choices.extend(path.ancestors().map(Path::to_path_buf));
    }
    if let Ok(executable) = env::current_exe() {
        for path in executable.ancestors() {
            choices.push(path.join("briefroom-service"));
            choices.push(path.join("Resources").join("briefroom-service"));
        }
    }
    choices.push(Path::new(env!("CARGO_MANIFEST_DIR")).join(".."));
    choices
        .into_iter()
        .find(|path| path.join("src/server.ts").exists())
        .ok_or_else(|| "Set BRIEFROOM_PROJECT_DIR to the Briefroom project directory.".to_string())
}

fn initialize() -> Result<(), String> {
    live::set_root(project_root()?);
    let (port, password) = live::prepare()?;
    let connector = api::Api::new(port, Some(password)).map_err(|error| error.to_string())?;
    let _ = api::API.set(connector);
    Ok(())
}

fn main() {
    if let Err(error) = initialize() {
        eprintln!("{error}");
        rfd::MessageDialog::new().set_title("Briefroom").set_description(error).show();
        return;
    }

    if let Some(arg) = env::args().skip(1).find(|a| a.starts_with("briefroom://")) {
        set_deep_link(arg);
    }

    let icon = dioxus::desktop::tao::window::Icon::from_rgba(
        include_bytes!("../assets/mark.rgba").to_vec(),
        64,
        64,
    )
    .ok();
    let window = WindowBuilder::new()
        .with_window_icon(icon)
        .with_theme(Some(theme::Theme::read().native()))
        .with_title("Briefroom")
        .with_inner_size(LogicalSize::new(1280.0, 830.0))
        .with_min_inner_size(LogicalSize::new(1060.0, 720.0));
    #[cfg(target_os = "macos")]
    let window = window
        .with_titlebar_transparent(true)
        .with_fullsize_content_view(true)
        .with_title_hidden(true)
        .with_traffic_light_inset(LogicalPosition::new(18.0, 21.0));
    let config = Config::new()
        .with_window(window)
        .with_custom_event_handler(|event, _| {
            if let Event::Opened { urls } = event {
                if let Some(url) = urls.iter().find(|u| u.scheme() == "briefroom") {
                    set_deep_link(url.to_string());
                }
            }
        });
    dioxus::LaunchBuilder::desktop()
        .with_cfg(config)
        .launch(ui::app);
    live::stop();
}
