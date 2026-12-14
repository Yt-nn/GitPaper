# GitPaper

[English](README.en.md) | 简体中文

面向 GitHub 的轻量级 Markdown 桌面编辑器。

**Write like Feishu. Store like GitHub.**

连接 GitHub 后，可以直接浏览、创建和克隆仓库，在本地以所见即所得的方式写 Markdown，再一键提交与推送。不需要记住 Git 命令，也不用来回切换源码和预览。

![GitPaper 编辑器界面](docs/screenshots/editor.png)

## 功能

- **仓库**：GitHub / Gitee 连接，浏览、创建、克隆仓库，打开本地文稿集
- **写作**：所见即所得 Markdown，GFM、表格、任务列表、代码高亮、数学公式
- **文稿**：多标签、自动保存、大纲、查找替换、图片拖拽粘贴
- **发布**：审阅 → 提交 → 推送；章节级 Diff、断链/密钥/误删检查
- **检查**：全仓库链接与 Front Matter 体检、仓库问答（引用到 `文件#章节`）
- **协作**：Markdown 按标题三方合并，冲突文件列表
- **AI**：选区润色、改写、续写、翻译、摘要和提交说明（可选，需自备 API Key）
- **提醒**：在任务后写 `@提醒(2026-12-05 09:00)`，到期后托盘提醒

## 技术栈

Tauri 2 · Rust · React 19 · TypeScript · TipTap 3 · Vite 7 · Tailwind CSS 4 · Zustand · Vitest

## 开发

环境要求：Node.js ≥ 22.12、Rust ≥ 1.92（MSVC）、Visual Studio Build Tools（C++ 桌面开发）、WebView2。编译 libgit2 需要 Perl，Git for Windows 自带。

```bash
npm install
npm run tauri dev
```

常用命令：

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 只启动前端 |
| `npm test` | 前端测试（182 个用例） |
| `npm run build` | 类型检查 + 生产构建 |
| `npm run tauri build` | 构建 NSIS 安装包 |
| `cargo test --manifest-path src-tauri/Cargo.toml --lib` | Rust 单元测试（60 个用例） |

## 连接与 AI

- GitHub：复用 Git Credential Manager，无需创建 OAuth 应用。
- Gitee：粘贴私人令牌，保存到 Windows 凭据管理器。
- AI：在「设置 → AI」中配置 OpenAI、Anthropic 或 Ollama；API Key 只保存在系统凭据管理器。

## 下载

从 [GitHub Releases](https://github.com/Yt-nn/GitPaper/releases) 下载 `GitPaper_*_x64-setup.exe`。

## 参与贡献

见 [CONTRIBUTING.md](CONTRIBUTING.md)。安全问题请按 [SECURITY.md](SECURITY.md) 私密报告。

## 许可证

[MIT](LICENSE)。第三方组件见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
