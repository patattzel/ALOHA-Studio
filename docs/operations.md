# Operate a standalone installation

Can you sign in without opening a public port? Try an SSH tunnel first. These steps work with [Docker Compose](docker.md) and [Ubuntu](vps.md). Set up HTTPS and test a backup before inviting visitors.

## Private access

On your own computer, replace `user@vps` with your SSH account and server. Keep the session open.

```sh
ssh -N -L 127.0.0.1:3000:127.0.0.1:3000 user@vps
```

Open `http://127.0.0.1:3000/_studio/`. Use the literal IP address in the command. For a custom loopback port, change both port numbers and the browser address to match.

## Public HTTPS

1. Point a dedicated domain at the server. Keep Studio on loopback and port 3001 private.
2. Run a TLS reverse proxy on the same host. Forward all paths, preserving the host, scheme and WebSocket upgrades. For example, in Caddy, replace the domain below with yours.

```text
studio.example.org {
    reverse_proxy 127.0.0.1:3000
}
```

Set the same public address in Studio.

```ini
ALOHA_STUDIO_ORIGIN=https://studio.example.org
```

- **Docker** — Add the line to `.env` in the checkout. Run `docker compose up -d --wait`.
- **Ubuntu** — Replace the origin in `/etc/aloha-studio/studio.env`. Keep `HOST=127.0.0.1` and `PORT=3000`. Run `sudo systemctl restart aloha-studio`.

Use `https://studio.example.org/_studio/` from now on. Check sign-in, a connected terminal and Preview. Open `/` in a private window. **Never send the owner password over public HTTP.**

Keep Studio HTML and API responses out of shared caches. Forward Fetch Metadata, `X-Aloha-Tab` and `Sec-WebSocket-Protocol`. Exclude these headers, cookies, credentials and sensitive query strings from logs. After a restart, reload Studio in its own tab to renew the [navigation proof](architecture.md#browser-boundaries).

## Diagnostic data

Keep the event database private. Mail logs can contain addresses, subjects and message excerpts.

::: details Which records does Studio remove?
On standalone and Cloudron, Studio clears raw output from completed agent runs after 30 days. Activity cards and mail logs expire after 90 days. Cleanup can take longer when the service is stopped or busy.

Review Chat, drafts, history and backups separately. [Insights](research.md#insights) has its own retention settings. Set policies for proxy, platform and system logs outside Studio.
:::

## Back up and restore

History saves code. A full backup also needs the database, uploads, configuration and agent home.

- Finish guest reviews and plan downtime. Record `git rev-parse HEAD`.
- Work in a private directory. Use a fresh filename each time.
- **Encrypt backups and store them off the server.** They contain sign-in data and may include provider keys.

::: details Docker backup and restore
Run this from the checkout with Docker running. The archive lands on the host. Save `.env` separately if present.

```sh
umask 077
docker compose stop
docker compose run --rm --no-deps -T --entrypoint tar studio \
  -C /var/lib/aloha-studio -czf - . > studio-data.tar.gz
docker compose up -d --wait
tar -tzf studio-data.tar.gz >/dev/null
```

Restore only to a **new empty volume** with the same image and account IDs. Stop Studio and run this in the new Compose project.

```sh
docker compose run --rm --no-deps -T --entrypoint tar studio \
  -C /var/lib/aloha-studio -xzpf - < studio-data.tar.gz
docker compose up -d --wait
```
:::

::: details Ubuntu backup and restore
Stop Studio while copying its state and configuration.

```sh
umask 077
sudo systemctl stop aloha-studio
sudo tar --numeric-owner -C / -czf - var/lib/aloha-studio etc/aloha-studio \
  > studio-host.tar.gz
sudo systemctl start aloha-studio
tar -tzf studio-host.tar.gz >/dev/null
```

To recover, install the same revision on a clean host and stop Studio. Match the numeric user and group IDs. Restore both directories with their original ownership and permissions before starting the service.
:::

**Test the restore on a private host.** Sign in as the owner, save a change in Preview and open the visitor page.

## Update

Make a backup. Review incoming changes and run `git pull --ff-only` in the checkout. Choose one command.

- **Docker** — `docker compose up -d --build --wait`
- **Ubuntu** — `sudo bash deploy/systemd/install-linux.sh`

Check `/health`, sign-in, Preview and the visitor page. If the update fails, recover the previous revision and its matching backup on a clean installation. Never open migrated databases with older code.

## Maintainer checks

Verify the public catalog before updating Cloudron. A GitHub release can appear before the catalog changes.

::: details Release and catalog checks
1. Require **Studio verification** on main. The Linux suite and read-only container smoke test must pass. Tag the merged commit.
2. The release workflow repeats both checks before publishing the image. A separate check on a temporary branch compares the single catalog file with the release tag and previous catalog before advancing main.
3. If main moves or a required check accepts only pull requests, find the retained catalog branch in the release summary. Open a pull request as a maintainer. Verify the file, image digest and any intervening commits. Merge once Studio verification passes.
:::

## Troubleshooting

| Symptom | First check |
| --- | --- |
| Sign-in rejected | Match the scheme, hostname and port to the configured origin. Read the generated password on the server. |
| Terminal disconnects | Reload Studio. Check WebSocket forwarding, the subprotocol header and proxy timeouts. |
| Visitor app fails after moving data | Check Linux ownership and permissions, including SQLite journals. Keep files protected from writes by other users. |
| Browser checks stop | Check free RAM, temporary space and logs. Finish idle isolated sessions. |
| A form returns HTTP 403 in Preview | Choose **Reload preview**. Use the [exact loopback address](#private-access) on local HTTP. Update older builds. Check the form’s current CSRF token and allow the draft cookie. Keep CSRF protection enabled. |
| Video blocked | Check the exact URL in [Settings → Site → Preview embeds](design-system.md#preview-videos-and-admin-approvals). |
| Preview unavailable | Follow the [preview recovery steps](architecture.md#when-the-preview-is-unavailable). |
