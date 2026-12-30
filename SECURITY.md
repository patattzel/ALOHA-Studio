# Security policy

## Report a vulnerability privately

Please use [GitHub private vulnerability reporting](https://github.com/patattzel/ALOHA-Studio/security/advisories/new) if available. If the private form is unavailable, contact the maintainer privately or open a public issue asking for a private contact method. Leave all vulnerability details out of public issues, discussions and pull requests.

In the private report, include the release or commit, installation type, affected role, expected behavior, observed impact and a minimal example using synthetic data. Remove credentials, session values, account details, signed URLs, database records and third-party content from evidence. Test only on systems you own or are authorized to assess.

## Supported deployment model

ALOHA Studio is experimental. Use the latest stable release and check the [changelog](CHANGELOG.md) before upgrading. Older releases have no promised backports.

- Give Studio access only to trusted people. Cloudron requires separate hostnames for Studio and Live. Standalone shares one public origin. The embedded draft runs in a sandbox with an opaque origin. Studio uses an additional browser proof for protected requests. These measures do not turn a single installation into a hostile multi-tenant hosting service.
- On Cloudron, use OIDC and [restrict administrator access](docs/install.md#cloudron). On standalone installations, protect the generated owner password. Keep internal ports private and use HTTPS or an SSH tunnel. Reserve development authentication for isolated local testing.
- Connected agents can edit the working draft and use configured AI accounts. Administrators share access to connected terminals. Prefer an [isolated session](docs/isolated-agents.md) when you want separate sign-in and a review step. Check provider settings before sending code, attachments or screenshots.
- Keep secrets out of project files, prompts, diagnostic output and notes. Review imported code, dependencies and release changes before publication. Safe Mode and automated checks have limited coverage. Use synthetic fixtures for tests.
- Maintain encrypted [installation backups](docs/operations.md#back-up-and-restore) and test recovery privately. If a credential is disclosed, revoke it with its issuer, replace it and review where it was used. A code rollback cannot revoke credentials or undo external effects.

See the [architecture](docs/architecture.md) for process boundaries and the [operations guide](docs/operations.md#diagnostic-data) for log retention.
