use serde::Serialize;

/// Unified application error.
///
/// Every variant carries a stable machine-readable `code` so the frontend can
/// branch on it (e.g. `DIRTY_WORKTREE`, `AUTH_REQUIRED`) while still showing a
/// human readable `message`.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{message}")]
    Coded { code: String, message: String },

    #[error("{0}")]
    Message(String),

    #[error("IO error: {0}")]
    Io(#[from] std::io::Error),

    #[error("Git 操作失败：{0}")]
    Git(#[from] git2::Error),

    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("{}", http_message(.0))]
    Http(#[from] reqwest::Error),
}

fn http_message(error: &reqwest::Error) -> String {
    if error.is_timeout() {
        "网络请求超时，请稍后重试".to_string()
    } else if error.is_connect() {
        "无法连接服务器，请检查网络或代理设置".to_string()
    } else {
        "网络请求失败，请检查网络后重试".to_string()
    }
}

impl AppError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        AppError::Coded {
            code: code.to_string(),
            message: message.into(),
        }
    }

    pub fn code(&self) -> String {
        match self {
            AppError::Coded { code, .. } => code.clone(),
            AppError::Message(_) => "ERROR".into(),
            AppError::Io(_) => "IO_ERROR".into(),
            AppError::Git(e) => match e.code() {
                git2::ErrorCode::NotFound => "GIT_NOT_FOUND".into(),
                git2::ErrorCode::Auth => "GIT_AUTH_FAILED".into(),
                git2::ErrorCode::Conflict => "GIT_CONFLICT".into(),
                git2::ErrorCode::Exists => "GIT_EXISTS".into(),
                _ => "GIT_ERROR".into(),
            },
            AppError::Json(_) => "JSON_ERROR".into(),
            AppError::Http(e) => {
                if e.is_timeout() {
                    "NETWORK_TIMEOUT".into()
                } else if e.is_connect() {
                    "NETWORK_UNREACHABLE".into()
                } else {
                    "NETWORK_ERROR".into()
                }
            }
        }
    }
}

impl Serialize for AppError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        use serde::ser::SerializeStruct;
        let mut state = serializer.serialize_struct("AppError", 2)?;
        state.serialize_field("code", &self.code())?;
        state.serialize_field("message", &self.to_string())?;
        state.end()
    }
}

pub type AppResult<T> = Result<T, AppError>;

/// Convenience macro for building a coded error.
#[macro_export]
macro_rules! app_err {
    ($code:expr, $($arg:tt)*) => {
        $crate::error::AppError::new($code, format!($($arg)*))
    };
}
