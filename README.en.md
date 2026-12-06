# GitPaper

English | [简体中文](README.md)

A lightweight WYSIWYG Markdown desktop editor for GitHub.

**Write like Feishu. Store like GitHub.**

Sign in with GitHub to browse, create, and clone repositories, write Markdown locally in a WYSIWYG canvas, and publish with one button. No Git commands, no switching between source and preview.

![GitPaper sign-in screen](docs/screenshots/editor.png)

## Features

- **Repositories**: GitHub / Gitee sign-in, browse, create and clone repositories, open local workspaces
- **Writing**: WYSIWYG Markdown, GFM, tables, task lists, code highlighting, math
- **Documents**: multiple tabs, autosave, outline, find and replace, drag-and-drop or paste images
- **Publishing**: review → commit → push, section-level diff, broken-link, secret and deletion checks
- **Checks**: repository-wide link and front-matter health checks, repository Q&A with `file#section` citations
- **Collaboration**: three-way Markdown merge by heading, conflict file list
- **AI**: polish, rewrite, continue, translate, summarize and generate commit messages (optional, bring your own API key)
- **Reminders**: add `@remind(2026-12-05 09:00)` to a task and get a tray reminder when it is due

## Tech stack

Tauri 2 · Rust · React 19 · TypeScript · TipTap 3 · Vite 7 · Tailwind CSS 4 · Zustand · Vitest

## Development

Requirements: Node.js ≥ 22.12, Rust ≥ 1.92 (MSVC), Visual Studio Build Tools with the C++ desktop workload, and WebView2. Building libgit2 requires Perl, which ships with Git for Windows.

```bash
npm install
npm run tauri dev
```

Common commands:

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start the frontend only |
| `npm test` | Frontend tests (176 cases) |
| `npm run build` | Type-check and build for production |
| `npm run tauri build` | Build the NSIS installer |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib` | Rust unit tests (58 cases) |

## Sign-in and AI

- GitHub: reuses Git Credential Manager. No OAuth app is required.
- Gitee: paste a personal access token; it is stored in Windows Credential Manager.
- AI: configure OpenAI, Anthropic or Ollama in Settings → AI. API keys are only stored in the system credential manager.

## Download

Download `GitPaper_*_x64-setup.exe` from [GitHub Releases](https://github.com/Yt-nn/GitPaper/releases).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). For security issues, report privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). Third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
