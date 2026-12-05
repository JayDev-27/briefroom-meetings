use std::path::PathBuf;

#[derive(Clone, Copy, Default, PartialEq, Eq)]
pub enum Theme {
    #[default]
    Warm,
    Black,
    Wire,
}

impl Theme {
    pub const ALL: [Self; 3] = [Self::Warm, Self::Black, Self::Wire];

    pub fn id(self) -> &'static str {
        match self {
            Self::Warm => "warm",
            Self::Black => "black",
            Self::Wire => "wire",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Warm => "Warm",
            Self::Black => "Black",
            Self::Wire => "Wire",
        }
    }

    pub fn native(self) -> dioxus::desktop::tao::window::Theme {
        match self {
            Self::Black => dioxus::desktop::tao::window::Theme::Dark,
            Self::Warm | Self::Wire => dioxus::desktop::tao::window::Theme::Light,
        }
    }

    pub fn read() -> Self {
        preference_path()
            .and_then(|path| std::fs::read_to_string(path).ok())
            .map(|value| Self::from(value.trim()))
            .unwrap_or_default()
    }

    pub fn save(self) {
        if let Some(path) = preference_path()
            && let Some(parent) = path.parent()
            && std::fs::create_dir_all(parent).is_ok()
        {
            let _ = std::fs::write(path, self.id());
        }
    }
}

impl From<&str> for Theme {
    fn from(value: &str) -> Self {
        match value {
            "black" | "dark" => Self::Black,
            "wire" => Self::Wire,
            _ => Self::Warm,
        }
    }
}

fn preference_path() -> Option<PathBuf> {
    dirs::config_dir().map(|path| path.join("Briefroom").join("theme"))
}
