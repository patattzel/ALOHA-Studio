# ALOHA Studio roadmap

## Current scope in 0.18.2

Each installation serves one site. [Cloudron, Docker Compose and Ubuntu](docs/install.md) use one public origin. Visitors open `/` and trusted editors use `/_studio/`. The draft runs in a sandboxed preview with separate test data. See [architecture](docs/architecture.md) and the [security policy](SECURITY.md) for the trust boundaries.

- [Chat and preview](docs/getting-started.md) support attachments, text editing and managed changes to the working draft. Administrators can start an [isolated agent](docs/isolated-agents.md), work offline or explicitly choose a connected shell.
- [Website migration](docs/migrate.md) turns a public URL or selected ZIP content into a draft. A source review and comparison still matter. Private data and business workflows need separate verification.
- [Research and Insights](docs/research.md) support sourced articles, scheduled research and optional aggregate reports. Site counting starts disabled.
- [Release checks](docs/quality.md) exercise a frozen draft and compare it with the published version. A tested draft can wait for manual publication. History supports SQLite snapshots and optional PostgreSQL dumps.

For the release record, see the [changelog](CHANGELOG.md). Earlier design proposals and catalog entries describe their own versions.

## Areas for further work

These are priorities for evaluation, without a committed delivery date.

1. **Isolation.** Evaluate hosting untrusted visitor code on a separate origin. Test isolated CLI sessions across provider sign-in methods and small servers.
2. **Migration confidence.** Expand comparisons for responsive pages, data relationships and workflows. Exercise PostgreSQL migrations against disposable copies as well as checking backup recovery.
3. **Operations.** Measure peak memory during concurrent browser and guest work. Extend update and recovery drills for existing installations.
4. **Maintainability.** Continue separating account, terminal, publishing and preview responsibilities in the server and editor. Keep browser and deployment tests in the release process.
