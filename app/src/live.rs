//! Runs Briefroom locally, configured from the private `.env.live` file.
//! Capture happens on-device with native OS audio/screen APIs and open-source or free-tier STT,
//! without deploying automated guest bots into third-party video calls.

use std::{
    collections::HashMap,
    env,
    ffi::OsString,
    hash::{BuildHasher, Hasher},
    io::{BufRead, BufReader, Write},
    net::{SocketAddr, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant},
};

static ROOT: OnceLock<PathBuf> = OnceLock::new();
static CHILDREN: Mutex<Vec<Child>> = Mutex::new(Vec::new());
static STAGE: Mutex<String> = Mutex::new(String::new());

pub fn set_root(root: PathBuf) {
    let _ = ROOT.set(root);
}

pub fn root() -> &'static Path {
    ROOT.get().expect("project root resolved before launch")
}

fn env_path() -> PathBuf {
    root().join(".env.live")
}

pub fn stage() -> String {
    STAGE.lock().map(|stage| stage.clone()).unwrap_or_default()
}

fn set_stage(text: &str) {
    if let Ok(mut stage) = STAGE.lock() {
        *stage = text.to_owned();
    }
}

pub fn read_env() -> HashMap<String, String> {
    dotenvy::from_path_iter(env_path())
        .map(|entries| entries.filter_map(Result::ok).collect())
        .unwrap_or_default()
}

fn filled(settings: &HashMap<String, String>, key: &str) -> bool {
    settings.get(key).is_some_and(|value| !value.trim().is_empty())
}

pub fn has_local_whisper(settings: &HashMap<String, String>) -> bool {
    if filled(settings, "LOCAL_WHISPER_URL") {
        return true;
    }
    let cli_ok = settings
        .get("WHISPER_CLI_PATH")
        .filter(|path| !path.trim().is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_file())
        .or_else(|| find_binary("whisper-cli", &["/opt/homebrew/bin", "/usr/local/bin"]))
        .or_else(|| find_binary("whisper-cpp", &["/opt/homebrew/bin", "/usr/local/bin"]))
        .is_some();
    if !cli_ok {
        return false;
    }
    if settings
        .get("WHISPER_MODEL_PATH")
        .filter(|path| !path.trim().is_empty())
        .is_some_and(|path| Path::new(path).is_file())
    {
        return true;
    }
    let model_dir = dirs::home_dir()
        .map(|home| home.join(".briefroom").join("models"))
        .unwrap_or_default();
    std::fs::read_dir(model_dir)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .any(|entry| entry.path().extension().is_some_and(|ext| ext == "bin"))
}

pub fn local_whisper_ready() -> bool {
    has_local_whisper(&read_env())
}

/// Human-readable names of the settings that still block a live start.
pub fn missing() -> Vec<&'static str> {
    let settings = read_env();
    let mut out = Vec::new();
    let stt = has_local_whisper(&settings)
        || filled(&settings, "GROQ_API_KEY")
        || filled(&settings, "OPENAI_API_KEY");
    if !stt {
        out.push("Transcription (Groq free key, OpenAI key, or Local Whisper)");
    }
    let model = ["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "OPENROUTER_API_KEY", "NVIDIA_API_KEY", "GROQ_API_KEY"]
        .iter()
        .any(|key| filled(&settings, key))
        || settings.get("OLLAMA_ENABLED").is_some_and(|value| value == "true");
    if !model {
        out.push("A model key (NVIDIA, OpenRouter, Groq, Claude, OpenAI) or free Ollama");
    }
    out
}

pub fn port() -> u16 {
    read_env().get("PORT").and_then(|port| port.parse().ok()).unwrap_or(3001)
}

pub fn value(key: &str) -> String {
    read_env().get(key).cloned().unwrap_or_default()
}

pub fn is_set(key: &str) -> bool {
    filled(&read_env(), key)
}

fn quote(value: &str) -> String {
    if value.chars().all(|c| c.is_ascii_alphanumeric() || "-_./:@+".contains(c)) {
        value.to_owned()
    } else {
        format!("\"{}\"", value.replace('\\', "\\\\").replace('"', "\\\""))
    }
}

/// Updates keys in `.env.live` in place, appending new ones, and keeps the file private.
pub fn write_env(updates: &[(&str, String)]) -> Result<(), String> {
    let path = env_path();
    let existing = std::fs::read_to_string(&path).unwrap_or_default();
    let mut done = vec![false; updates.len()];
    let mut lines: Vec<String> = existing
        .lines()
        .map(|line| {
            let key = line.split('=').next().unwrap_or_default().trim();
            match updates.iter().position(|(name, _)| *name == key) {
                Some(index) => {
                    done[index] = true;
                    format!("{}={}", updates[index].0, quote(&updates[index].1))
                }
                None => line.to_owned(),
            }
        })
        .collect();
    for (index, (key, value)) in updates.iter().enumerate() {
        if !done[index] {
            lines.push(format!("{key}={}", quote(value)));
        }
    }
    let temporary = path.with_extension("live.tmp");
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&temporary).map_err(|error| error.to_string())?;
    file.write_all((lines.join("\n") + "\n").as_bytes()).map_err(|error| error.to_string())?;
    drop(file);
    std::fs::rename(&temporary, &path).map_err(|error| error.to_string())
}

fn random_secret() -> String {
    (0..4)
        .map(|round| {
            let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
            hasher.write_u128(Instant::now().elapsed().as_nanos() + round);
            format!("{:016x}", hasher.finish())
        })
        .collect()
}

/// Makes sure `.env.live` has the local settings the desktop owns, and returns (port, password).
pub fn prepare() -> Result<(u16, String), String> {
    let settings = read_env();
    let port: u16 = settings.get("PORT").and_then(|port| port.parse().ok()).unwrap_or(3001);
    let mut updates = Vec::new();
    let password = match settings.get("APP_PASSWORD").filter(|value| value.len() >= 20) {
        Some(value) => value.clone(),
        None => {
            let value = random_secret();
            updates.push(("APP_PASSWORD", value.clone()));
            value
        }
    };
    let origin = format!("http://127.0.0.1:{port}");
    for (key, value) in [("APP_MODE", "live".to_owned()), ("HOST", "127.0.0.1".to_owned()), ("PORT", port.to_string()), ("LOCAL_UI_ORIGIN", origin)] {
        if settings.get(key) != Some(&value) {
            updates.push((key, value));
        }
    }
    if !filled(&settings, "DATA_DIR") {
        let data = dirs::data_local_dir()
            .map(|path| path.join("Briefroom").join("live-data"))
            .unwrap_or_else(|| root().join(".data/live"));
        updates.push(("DATA_DIR", data.display().to_string()));
    }
    for (key, value) in [("ANTHROPIC_INPUT_USD", "3"), ("ANTHROPIC_OUTPUT_USD", "15"), ("OPENAI_INPUT_USD", "2.5"), ("OPENAI_OUTPUT_USD", "10"), ("MODEL_MONTHLY_USD", "25")] {
        if !filled(&settings, key) {
            updates.push((key, value.to_owned()));
        }
    }
    if !updates.is_empty() {
        write_env(&updates)?;
    }
    Ok((port, password))
}

fn find_binary(name: &str, extra: &[&str]) -> Option<PathBuf> {
    let binary = if cfg!(windows) { format!("{name}.exe") } else { name.to_owned() };
    let mut paths: Vec<PathBuf> = Vec::new();
    if let Some(path) = env::var_os("PATH") {
        paths.extend(env::split_paths(&path).map(|dir| dir.join(&binary)));
    }
    paths.extend(extra.iter().map(|dir| Path::new(dir).join(&binary)));
    paths.into_iter().find(|path| path.is_file())
}

pub fn node_executable() -> OsString {
    if let Some(configured) = env::var_os("BRIEFROOM_NODE") {
        return configured;
    }
    let bin = if cfg!(windows) { "node.exe" } else { "node" };
    let bundled = root().join("runtime").join(bin);
    if bundled.is_file() {
        return bundled.into_os_string();
    }
    if let Ok(exe) = env::current_exe() {
        for ancestor in exe.ancestors() {
            let candidate = ancestor.join("Resources").join("briefroom-service").join("runtime").join(bin);
            if candidate.is_file() {
                return candidate.into_os_string();
            }
        }
    }
    if let Some(found) = find_binary("node", &["/opt/homebrew/bin", "/usr/local/bin", "C:\\Program Files\\nodejs"]) {
        return found.into_os_string();
    }
    if let Some(home) = dirs::home_dir() {
        if let Ok(entries) = std::fs::read_dir(home.join(".local")) {
            for entry in entries.flatten() {
                let candidate = entry.path().join("bin").join(bin);
                if entry.file_name().to_string_lossy().starts_with("node-") && candidate.is_file() {
                    return candidate.into_os_string();
                }
            }
        }
    }
    "node".into()
}

pub fn listening(port: u16) -> bool {
    TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port)), Duration::from_millis(250)).is_ok()
}

pub fn open_external(url: &str) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("Only HTTPS meeting links can be opened.".into());
    }
    #[cfg(target_os = "macos")]
    let status = Command::new("/usr/bin/open").arg(url).status();
    #[cfg(target_os = "windows")]
    let status = Command::new("cmd").args(["/C", "start", "", url]).status();
    #[cfg(all(unix, not(target_os = "macos")))]
    let status = Command::new("xdg-open").arg(url).status();
    match status {
        Ok(code) if code.success() => Ok(()),
        _ => Err("Could not open the link in your browser.".into()),
    }
}

fn hide_window(command: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000);
    }
    #[cfg(not(windows))]
    let _ = command;
}

/// Starts the local Briefroom service. Safe to call again after settings change.
pub fn start() -> Result<(), String> {
    stop();
    let port = port();
    if listening(port) {
        set_stage("Connected to the running meeting service");
        return Ok(());
    }
    start_server(port)
}

fn start_server(port: u16) -> Result<(), String> {
    set_stage("Starting the local capture service…");
    let mut server = Command::new(node_executable());
    server
        .args(["--env-file=.env.live", "src/server.ts"])
        .current_dir(root())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    hide_window(&mut server);
    let mut child = server.spawn().map_err(|_| "Install Node.js 24, or set BRIEFROOM_NODE.")?;
    let log = Arc::new(Mutex::new(String::new()));
    if let Some(stderr) = child.stderr.take() {
        let log = log.clone();
        std::thread::spawn(move || {
            for line in BufReader::new(stderr).lines().map_while(Result::ok) {
                if let Ok(mut text) = log.lock() {
                    text.push_str(&line);
                    text.push('\n');
                }
            }
        });
    }
    let deadline = Instant::now() + Duration::from_secs(40);
    loop {
        if listening(port) {
            CHILDREN.lock().map_err(|_| "lock")?.push(child);
            set_stage("Connected");
            return Ok(());
        }
        if let Ok(Some(_)) = child.try_wait() {
            std::thread::sleep(Duration::from_millis(200));
            let text = log.lock().map(|text| text.clone()).unwrap_or_default();
            let reason = text
                .lines()
                .find_map(|line| line.trim().strip_prefix("Error: ").map(str::to_owned))
                .unwrap_or_else(|| "The meeting service stopped while starting.".to_owned());
            stop();
            return Err(reason);
        }
        if Instant::now() > deadline {
            let _ = child.kill();
            stop();
            return Err("The meeting service took too long to start.".to_owned());
        }
        std::thread::sleep(Duration::from_millis(250));
    }
}

pub fn stop() {
    if let Ok(mut children) = CHILDREN.lock() {
        for child in children.iter_mut() {
            let _ = child.kill();
            let _ = child.wait();
        }
        children.clear();
    }
}
