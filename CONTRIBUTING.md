# 参与贡献

感谢你愿意改进 GitPaper。提交代码前，请先阅读下面的说明。

## 开发环境

| 依赖 | 版本 |
| --- | --- |
| Node.js | ≥ 22.12 |
| Rust | ≥ 1.92（MSVC） |
| Visual Studio Build Tools | 2022 或 2026，勾选「使用 C++ 的桌面开发」 |
| WebView2 Runtime | Windows 11 自带；Windows 10 需安装 |
| Perl | 编译 libgit2 时需要，Git for Windows 自带 |

## 本地运行

```bash
npm install
npm run tauri dev
```

只调试前端界面：

```bash
npm run dev
```

## 提交前检查

```bash
npm test
npm run build
cargo test --manifest-path src-tauri/Cargo.toml --lib
```

## 提交 PR

- 一个 PR 只解决一个问题，避免混入无关改动。
- 说明改动的目的、实现方式和验证方法。
- 涉及界面变化时，附上截图。
- 新增或修改 Markdown 语法处理逻辑时，补充对应测试。
- 不要在提交中包含 token、API Key、个人路径或其他敏感信息。

## 报告问题

- Bug 和功能建议请使用 GitHub Issue 模板。
- 安全漏洞请不要公开提交 Issue，按 [SECURITY.md](SECURITY.md) 的方式报告。
