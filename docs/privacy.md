# Privacy

ZimaTools is self-hosted software. It runs on your own ZimaOS NAS and is operated by you.

- **No telemetry.** ZimaTools does not send usage data, analytics or crash reports to the authors or to any third party.
- **Data stays on your NAS.** File, Docker and GPU tools act locally on the NAS. Results go only to the MCP client you authorized.
- **What is stored.** OAuth client registrations and grants are kept in `oauth.json` (file mode `0600`) in the ZimaTools data directory (`/DATA/AppData/zimatools`). The admin password and static MCP token live in `secrets.env` (root only).
- **Outbound traffic.** The optional image-update watchdog contacts container registries to compare image versions. Nothing else leaves the NAS unless you expose it yourself.
- **Revocation.** Revoke any connected client at `/oauth/apps`, or rotate the token in `secrets.env`.
- **Your AI provider.** What a client (Grok, Claude, Cursor, …) does with tool results is governed by that provider's own policy.

Questions and security reports: open an issue at <https://github.com/bobdivx/zimatools/issues>.
