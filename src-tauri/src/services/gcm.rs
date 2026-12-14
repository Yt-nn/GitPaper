use std::io::Write;
use std::process::{Command, Stdio};

use crate::error::{AppError, AppResult};

/// Windows: `git.exe` is a console program. Spawning it from this GUI process
/// (which has no console of its own) would open a console window that flashes
/// on screen. Every credential check runs `git`, so without this flag the app
/// appears to spam cmd windows on startup and during GitHub login.
fn hide_console_window(command: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        command.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = command;
    }
}

/// A credential returned by Git Credential Manager.
#[derive(Debug, Clone)]
pub struct GcmCredential {
    pub username: String,
    pub password: String,
}

/// Minimal Git credential-helper client for GitHub HTTPS remotes.
///
/// GCM owns its own OAuth app and system credential storage. GitPaper only
/// speaks the standard `git credential` protocol; no GitHub client ID, secret,
/// device code, or browser callback is needed in GitPaper.
pub struct GcmService;

impl GcmService {
    /// Newer Git for Windows registers `manager`, older GCM Core uses
    /// `manager-core`. Query Git instead of relying on PATH, because the helper
    /// usually lives in Git's exec directory.
    fn helper_name() -> Option<&'static str> {
        ["manager", "manager-core"]
            .into_iter()
            .find(|name| Self::helper_works(name))
    }

    fn helper_works(name: &str) -> bool {
        let mut command = Command::new("git");
        command
            .arg(format!("credential-{name}"))
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console_window(&mut command);
        command
            .status()
            .map(|status| status.success())
            .unwrap_or(false)
    }

    pub fn is_available() -> bool {
        Self::helper_name().is_some()
    }

    /// Asks Git/GCM for a github.com credential. `allow_ui` opens GCM's own
    /// browser/device-code dialog when no cached credential exists.
    pub fn github_credential(allow_ui: bool) -> AppResult<GcmCredential> {
        let helper = Self::helper_name().ok_or_else(|| {
            AppError::new(
                "GCM_NOT_INSTALLED",
                "未检测到 Git Credential Manager。请安装最新版 Git for Windows（默认包含 GCM），然后重试",
            )
        })?;

        // The empty helper clears inherited values for this invocation only, so
        // the source is deterministic without touching the user's Git config.
        let mut command = Command::new("git");
        command
            .arg("-c")
            .arg("credential.helper=")
            .arg("-c")
            .arg(format!("credential.helper={helper}"))
            .arg("-c")
            .arg("credential.https://github.com.username=")
            .arg("credential")
            .arg("fill")
            .env("GIT_TERMINAL_PROMPT", "0")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        hide_console_window(&mut command);

        if allow_ui {
            // Allow GCM to open its own authorization dialog.
            command.env("GCM_INTERACTIVE", "always");
        } else {
            command.env("GCM_INTERACTIVE", "never");
        }

        let mut child = command.spawn().map_err(|e| {
            AppError::new("GCM_START_FAILED", format!("无法启动 Git 凭据管理器: {e}"))
        })?;

        if let Some(stdin) = child.stdin.as_mut() {
            stdin
                .write_all(b"protocol=https\nhost=github.com\n\n")
                .map_err(|e| {
                    AppError::new("GCM_IO_FAILED", format!("写入 Git 凭据请求失败: {e}"))
                })?;
        }
        drop(child.stdin.take());

        let output = child
            .wait_with_output()
            .map_err(|e| AppError::new("GCM_IO_FAILED", format!("读取 Git 凭据响应失败: {e}")))?;

        if !output.status.success() {
            return Err(AppError::new(
                "GCM_AUTH_FAILED",
                sanitize_gcm_stderr(&output.stderr),
            ));
        }

        parse_credential(&output.stdout)
    }

    /// Removes a stale credential from GCM so the next `fill` re-authorizes.
    /// Best effort: the caller still surfaces the original validation error.
    pub fn reject(credential: &GcmCredential) {
        let Some(helper) = Self::helper_name() else {
            return;
        };

        let mut command = Command::new("git");
        command
            .arg("-c")
            .arg("credential.helper=")
            .arg("-c")
            .arg(format!("credential.helper={helper}"))
            .arg("credential")
            .arg("reject")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GCM_INTERACTIVE", "never")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        hide_console_window(&mut command);

        if let Ok(mut child) = command.spawn() {
            if let Some(stdin) = child.stdin.as_mut() {
                let payload = format!(
                    "protocol=https\nhost=github.com\nusername={}\npassword={}\n\n",
                    credential.username, credential.password
                );
                let _ = stdin.write_all(payload.as_bytes());
            }
            drop(child.stdin.take());
            let _ = child.wait();
        }
    }
}

fn parse_credential(output: &[u8]) -> AppResult<GcmCredential> {
    let text = String::from_utf8_lossy(output);
    let mut username = None;
    let mut password = None;

    for line in text.lines() {
        if let Some((key, value)) = line.split_once('=') {
            match key.trim() {
                "username" => username = Some(value.trim().to_string()),
                "password" => password = Some(value.trim().to_string()),
                _ => {}
            }
        }
    }

    let password = password
        .filter(|token| !token.is_empty())
        .ok_or_else(|| AppError::new("GCM_AUTH_FAILED", "GCM 未返回 GitHub 凭据，请重试"))?;

    Ok(GcmCredential {
        username: username.unwrap_or_else(|| "x-access-token".into()),
        password,
    })
}

/// Git helper stderr is not an API payload. Return a bounded, human-readable
/// message and never include stdout, which can contain a token.
fn sanitize_gcm_stderr(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let lower = text.to_ascii_lowercase();
    if lower.contains("cancel") || lower.contains("cancelled") || lower.contains("canceled") {
        "已取消 GitHub 授权".to_string()
    } else if lower.contains("terminal prompts disabled") {
        "GitHub 授权已取消或当前环境不允许打开授权界面".to_string()
    } else {
        let detail = text.trim();
        if detail.is_empty() {
            "GitHub 授权未完成，请重试".to_string()
        } else {
            format!(
                "GitHub 授权未完成：{}",
                detail.chars().take(240).collect::<String>()
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_git_credential_protocol() {
        let credential = parse_credential(
            b"protocol=https\nhost=github.com\nusername=octocat\npassword=secret\n\n",
        )
        .expect("valid credential");
        assert_eq!(credential.username, "octocat");
        assert_eq!(credential.password, "secret");
    }

    #[test]
    fn rejects_missing_password() {
        assert!(parse_credential(b"username=octocat\n\n").is_err());
    }
}
