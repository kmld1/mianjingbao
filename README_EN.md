# 面经宝 MianJingBao

[简体中文](README.md) · English

A local-first AI interview practice app that turns a résumé and a job description into a practice plan, then keeps answers and review evidence together.

Windows x64 · Tauri 2 / Rust / React / TypeScript / SQLite / SQLx · [v1.0.0 downloads](https://github.com/kmld1/mianjingbao/releases/tag/v1.0.0)

## Workflow

- Move from résumé and role matching to a mock interview, evidence review, targeted practice, and retesting.
- Keep a local library with Markdown reports, backup, restore, migration, and archive-and-reset.
- Configure a local, cloud, or compatible custom model endpoint. Cloud requests require explicit consent.

On first launch, the app opens its default library. In Local Library, open an existing library or migrate to a new directory. Use the [fictional résumé](docs/samples/fictional-resume.md) and [job description](docs/samples/fictional-jd.md) for practice. Model-backed analysis and interviews require an available endpoint. The [review example](docs/samples/fictional-review.md) is readable offline.

## Install

Download the unsigned Windows x64 NSIS installer. SmartScreen or endpoint policies may warn or block execution. Run `Get-FileHash -Algorithm SHA256 .\MianJingBao_1.0.0_x64-setup.exe` and compare it with `SHA256SUMS.txt`. Installation requires WebView2 and machine-wide installation privileges. Back up before upgrading and confirm the library location after upgrading or reinstalling. Uninstall leaves the library in place by default.

## Architecture

```mermaid
flowchart LR
  UI[React / Vite] --> IPC[Tauri IPC / mjb-next contract]
  IPC --> S[Rust application services]
  S --> DB[(SQLx / SQLite)]
  S --> F[Reports / backups / migrations]
  S --> P[Provider validation and transport]
  P --> K[OS credential store]
  P --> M[Configured model endpoint]
```

## Build and test

Use Node.js 24 x64, MSVC Build Tools, WebView2, and Rust 1.99.1. The release desktop source lives in `apps/desktop/src` and `apps/desktop/src-tauri`. Root `dev`, `build`, and `test` scripts serve the [Legacy Electron / Next.js stack](docs/LEGACY.md).

```sh
npm ci
npm run dev:tauri --workspace=@mianjingbao/desktop
npm run build:tauri --workspace=@mianjingbao/desktop -- --target x86_64-pc-windows-msvc --bundles nsis --no-sign --ci -- --locked
```

Run `npm run test:ui --workspace=@mianjingbao/desktop` for the frontend. Rust tests require [synthetic migration fixtures](CONTRIBUTING.md). CI packaging and mock-service checks have separate evidence from vendor compatibility and installer lifecycle checks.

## Security, privacy, and limits

The library contains SQLite, Markdown reviews, and backups. The database and ordinary backups are unencrypted. The app stores credentials in the OS credential store. Use Local Library to back up, restore, or migrate. Archive and reset moves the library to a sibling archive directory before creating an empty library. Open the archive as an existing library to retrieve it. Before moving between devices, check the backup type, reports, and credential migration method.

Cloud connections require separate consent after saving. Matching may send the full résumé and job description. Interviews, scoring, and reviews send the relevant answers, prompts, rubrics, and evidence. A connectivity test sends fixed short text and does not switch providers on failure. Actual compatibility varies by endpoint. Scripted service checks cover protocol and error handling. Updates are manual.

The project is in maintenance. See the [roadmap](docs/ROADMAP.md) and [contribution guide](CONTRIBUTING.md). Report security issues through the [private channel](SECURITY.md).

Licensed under [MIT](LICENSE). See the [third-party notices](THIRD-PARTY-NOTICES.md) for dependencies.
