use reqwest::{Client, Method};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::Value;
use std::{sync::OnceLock, time::Duration};

pub static API: OnceLock<Api> = OnceLock::new();

pub struct Api {
    client: Client,
    base: String,
    password: Option<String>,
}

impl Api {
    pub fn new(port: u16, password: Option<String>) -> Result<Self, reqwest::Error> {
        Ok(Self {
            client: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .timeout(Duration::from_secs(20))
                .build()?,
            base: format!("http://127.0.0.1:{port}/api"),
            password,
        })
    }

    fn request(&self, method: Method, path: &str) -> reqwest::RequestBuilder {
        let request = self.client.request(method, format!("{}{path}", self.base));
        if let Some(password) = &self.password {
            return request.basic_auth("organizer", Some(password));
        }
        request
    }

    async fn response(
        &self,
        method: Method,
        path: &str,
        value: Option<Value>,
    ) -> Result<reqwest::Response, String> {
        let request = self.request(method, path);
        let request = match value {
            Some(payload) => request.json(&payload),
            None => request,
        };
        let response = request.send().await.map_err(|_| {
            "Could not reach the local Briefroom service. Check that it is running.".to_string()
        })?;
        if response.status().is_success() {
            return Ok(response);
        }
        let status = response.status();
        let message = response
            .json::<Value>()
            .await
            .ok()
            .and_then(|body| body["error"].as_str().map(str::to_owned));
        Err(message.unwrap_or_else(|| format!("The service returned {status}.")))
    }

    pub async fn json<T: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        value: Option<Value>,
    ) -> Result<T, String> {
        self.response(method, path, value)
            .await?
            .json()
            .await
            .map_err(|_| "The local service returned an unexpected response.".to_string())
    }

    pub async fn change(
        &self,
        method: Method,
        path: &str,
        value: Option<Value>,
    ) -> Result<(), String> {
        self.response(method, path, value).await.map(|_| ())
    }

    pub async fn image(&self, path: &str, mime: &str) -> Result<String, String> {
        use base64::{Engine, engine::general_purpose::STANDARD};
        let response = self.response(Method::GET, path, None).await?;
        let bytes = response.bytes().await.map_err(|_| "Image unavailable.")?;
        Ok(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
    }

    pub async fn frame(&self, meeting: &str, id: i32) -> Result<String, String> {
        self.image(&format!("/meetings/{meeting}/frame/{id}"), "image/png")
            .await
    }

    pub async fn slide(&self, meeting: &str, index: i32) -> Result<String, String> {
        self.image(&format!("/meetings/{meeting}/slide/{index}"), "image/png")
            .await
    }

    pub async fn company_logo(&self) -> Result<String, String> {
        self.image("/company-logo", "image/png").await
    }
}

pub fn api() -> &'static Api {
    API.get()
        .expect("desktop service initialized before launch")
}

#[derive(Clone, PartialEq, Deserialize)]
pub struct SttInfo {
    pub ready: bool,
    pub label: String,
    #[serde(default)]
    pub detail: String,
}

impl Default for SttInfo {
    fn default() -> Self {
        Self {
            ready: false,
            label: "Speech-to-text".into(),
            detail: String::new(),
        }
    }
}

#[derive(Clone, PartialEq, Deserialize)]
pub struct Settings {
    pub live: bool,
    pub providers: Vec<Provider>,
    #[serde(default)]
    pub platforms: Vec<PlatformOption>,
    #[serde(default)]
    pub stt: SttInfo,
}

#[derive(Clone, PartialEq, Deserialize)]
pub struct PlatformOption {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub example: String,
    pub available: bool,
}

#[derive(Clone, PartialEq, Deserialize)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub model: String,
    pub available: bool,
    pub vision: bool,
    pub label: String,
    pub key_name: String,
    #[serde(default)]
    pub free: String,
}

fn meet() -> String {
    "meet".to_owned()
}

fn default_mode() -> String {
    "room".to_owned()
}

#[derive(Clone, PartialEq, Deserialize)]
pub struct Meeting {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub bot_name: String,
    #[serde(default = "default_mode")]
    pub mode: String,
    #[serde(default)]
    pub room_token: Option<String>,
    pub role: String,
    #[serde(default = "meet")]
    pub platform: String,
    #[serde(default)]
    pub meeting_url: Option<String>,
    #[serde(default)]
    pub created_at: Option<String>,
    pub status: String,
    pub provider: String,
    #[serde(default)]
    pub model: String,
    pub actual_model: Option<String>,
    pub demo: bool,
    #[serde(default)]
    pub screen: bool,
    #[serde(default)]
    pub notice: Vec<String>,
    pub draft: Option<Plan>,
    #[serde(default)]
    pub revision: i32,
    pub ended_at: Option<String>,
    #[serde(default)]
    pub evidence_expired: bool,
}

#[derive(Clone, Default, PartialEq, Deserialize)]
pub struct SlideInfo {
    #[serde(default)]
    pub title: String,
}

#[derive(Clone, Default, PartialEq, Deserialize)]
pub struct DeckState {
    #[serde(default)]
    pub slides: Vec<SlideInfo>,
    #[serde(default)]
    pub current: i32,
}

#[derive(Clone, Default, PartialEq, Deserialize)]
pub struct BotTask {
    pub id: String,
    pub kind: String,
    pub summary: String,
    #[serde(default)]
    pub detail: String,
}

#[derive(Clone, Default, PartialEq, Deserialize)]
pub struct RoomPeer {
    pub name: String,
}

#[derive(Clone, Default, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomInfo {
    #[serde(default)]
    pub peers: Vec<RoomPeer>,
    #[serde(default)]
    pub tasks: Vec<BotTask>,
    #[serde(default)]
    pub share_url: Option<String>,
}

#[derive(Clone, PartialEq, Deserialize)]
pub struct Detail {
    pub meeting: Meeting,
    pub evidence: Vec<Evidence>,
    #[serde(default)]
    pub deck: DeckState,
    #[serde(default)]
    pub room: RoomInfo,
}

#[derive(Clone, PartialEq, Deserialize)]
pub struct Evidence {
    pub id: i32,
    pub kind: String,
    pub seconds: f64,
    pub speaker: String,
    pub content: String,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Plan {
    pub summary: String,
    pub decisions: Vec<Item>,
    pub actions: Vec<Item>,
    pub dependencies: Vec<Item>,
    pub questions: Vec<Item>,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Item {
    pub text: String,
    pub owner: String,
    pub due: String,
    pub sources: Vec<i32>,
}

impl Plan {
    pub fn section_mut(&mut self, section: Section) -> &mut Vec<Item> {
        match section {
            Section::Decisions => &mut self.decisions,
            Section::Actions => &mut self.actions,
            Section::Dependencies => &mut self.dependencies,
            Section::Questions => &mut self.questions,
        }
    }

    pub fn section(&self, section: Section) -> &[Item] {
        match section {
            Section::Decisions => &self.decisions,
            Section::Actions => &self.actions,
            Section::Dependencies => &self.dependencies,
            Section::Questions => &self.questions,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Section {
    Decisions,
    Actions,
    Dependencies,
    Questions,
}

impl Section {
    pub const ALL: [Self; 4] = [
        Self::Decisions,
        Self::Actions,
        Self::Dependencies,
        Self::Questions,
    ];

    pub fn title(self) -> &'static str {
        match self {
            Self::Decisions => "Decisions",
            Self::Actions => "Actions",
            Self::Dependencies => "Dependencies",
            Self::Questions => "Questions",
        }
    }
}

#[derive(Clone, PartialEq, Deserialize)]
pub struct Handoff {
    pub prompt: String,
    pub revision: i32,
}
