# Legacy Electron / Next.js

Electron entry points in `apps/desktop`, the Next.js application in `apps/web`, Prisma migrations and the shared `packages/ai` and `packages/types` belong to the historical architecture. The Tauri v1 desktop application uses React, `packages/contracts`, and Rust/SQLx. Legacy schema migrations remain an input to synthetic migration tests, and old libraries remain an import target.

Use `npm run db:generate`, `npm run typecheck`, `npm run lint` and `npm test` to verify the Legacy path. To build it, use `npm run build`; `npm run desktop:stage` assembles the historical standalone runtime. The `desktop:pack:win` and `verify:win` scripts target the historical installer. Keep its artifact separate from the Tauri installer.

Legacy database and credential files are sensitive. The current desktop checks library identity and migration integrity. Keep a backup of the original library and use the v1 UI or CLI for recovery.
