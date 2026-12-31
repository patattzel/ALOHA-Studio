# Operate a standalone installation

Use these steps with [Docker Compose](docker.md) or a [native Ubuntu installation](vps.md). Start with private access. Set up HTTPS and verify a backup before inviting visitors.

## Private access

On your own computer, replace `user@vps` with your SSH account and server. Leave this session open.

```sh
ssh -N -L 127.0.0.1:3000:127.0.0.1:3000 user@vps
```

Open `http://127.0.0.1:3000/_studio/`. Use the literal IP, even if `localhost` points to the same host. When you use a custom loopback port, match both ports to your configuration. Use this approach with the default local origin.

## Public HTTPS

Use a dedicated domain and a TLS reverse proxy on the same host. Point DNS at the host. Keep the app listener on loopback and keep the internal router on port 3001 private. The proxy must forward the original host, scheme and WebSocket upgrades for all paths. An example Caddy site block follows.

```text
studio.example.org {
    reverse_proxy 127.0.0.1:3000
}
```

Replace the example domain everywhere. Set the following before sharing the URL.

```ini
ALOHA_STUDIO_ORIGIN=https://studio.example.org
```

- **Docker** · Add the line to `.env` in the checkout, then run `docker compose up -d --wait`.
- **Ubuntu** · Replace the existing origin in `/etc/aloha-studio/studio.env`. Leave `HOST=127.0.0.1` and `PORT=3000` in place. Run `sudo systemctl restart aloha-studio`.

Use `https://studio.example.org/_studio/` from now on. Check sign-in, a connected terminal, preview and `/` in a private window. Studio uses secure cookies for HTTPS. Never serve the owner password over public HTTP.

Keep the Studio HTML and API responses out of shared caches. Preserve browser Fetch Metadata headers, `X-Aloha-Tab` and `Sec-WebSocket-Protocol` through the proxy. Exclude these values, cookies, authorization headers and sensitive query strings from request logs. After restarting Studio, reload the editor in a top-level browser tab to renew its [navigation proof](architecture.md#browser-boundaries).

## Diagnostic data

On Cloudron and standalone installations, Studio periodically clears raw output from completed agent runs older than 30 days. It removes activity cards and mail log entries older than 90 days. Mail logs can include addresses, subjects and body previews. Treat the event database as private. Cleanup can be delayed while the service is stopped or busy.

This cleanup leaves Chat, drafts, history and backups in place. Review their contents separately. [Insights](research.md#insights) has its own retention settings. Configure retention for proxy, platform and system logs outside Studio.

## Back up and restore

Plan downtime. Finish guest reviews first. Record `git rev-parse HEAD` and store the configuration and state securely off the server. The archive includes sign-in material and may include provider credentials. Keep it encrypted. History checkpoints cover code. The database, uploads and agent home need a full backup.

For Docker, run these commands from the checkout with Docker running. The shell writes the archive outside the container. Use a fresh output filename each time.

```sh
umask 077
docker compose stop
docker compose run --rm --no-deps -T --entrypoint tar studio \
  -C /var/lib/aloha-studio -czf - . > studio-data.tar.gz
docker compose up -d --wait
tar -tzf studio-data.tar.gz >/dev/null
```

Save `.env` separately if present. Restore only to a **new empty volume** with the same image and account IDs. With the service stopped, run the following from that new Compose project.

```sh
docker compose run --rm --no-deps -T --entrypoint tar studio \
  -C /var/lib/aloha-studio -xzpf - < studio-data.tar.gz
docker compose up -d --wait
```

On Ubuntu, stop Studio before copying the directories. Run in a private directory.

```sh
umask 077
sudo systemctl stop aloha-studio
sudo tar --numeric-owner -C / -czf - var/lib/aloha-studio etc/aloha-studio \
  > studio-host.tar.gz
sudo systemctl start aloha-studio
```

For recovery, install the matching revision on a clean system, stop the service and check the saved user and group IDs against the new host. Restore both trees with their ownership and modes before starting. Verify a restore on a private host, including the owner login, a write in the preview and the visitor page.

## Update

After making a backup, review the incoming changes and update the checkout with `git pull --ff-only`. Run **one** command for your installation.

- Docker · `docker compose up -d --build --wait`
- Ubuntu · `sudo bash deploy/systemd/install-linux.sh`

Recheck `/health`, sign-in, the draft and the visitor page. If an update fails, use the previous code revision and its matching backup on a clean installation. Avoid opening migrated databases with older code.

## Maintainer checks

Require **Studio verification** on main. A code change must pass the Linux suite and the read-only container smoke test. Tag the merged commit. The release workflow repeats both checks before publishing an image, then dispatches a catalog check on a temporary branch. That check verifies a single catalog file against the version tag and previous catalog before advancing main. A concurrent change to main or a required check that only accepts pull requests can prevent promotion. In that case the release summary links to a retained catalog branch. Open the pull request as a maintainer, confirm the single changed file and image digest, then merge after Studio verification. If main moved, review the intervening commits first. Verify the public catalog before updating Cloudron. A GitHub release alone does not confirm catalog availability.

## Troubleshooting

| Symptom | First check |
| --- | --- |
| Sign-in rejected | Compare the browser address with the configured origin, including scheme, hostname and port. Read the current generated password from the installation. |
| Terminal disconnects | Reload the Studio tab. Check WebSocket forwarding, the subprotocol header and proxy timeouts. |
| Visitor app fails after moving data | Verify Linux ownership and permissions on the volume, including SQLite journal files. Avoid granting world write access. |
| Browser checks stop | Check free RAM, temp space and service logs. Finish an isolated session before retrying. |
| A form returns HTTP 403 in Preview | Choose **Reload preview** to get a fresh form. For local HTTP, open the exact [configured loopback address](#private-access) and use a current Studio build. Older builds could lose the draft cookie when submitting a form. If the problem persists, check that the form sends its current CSRF token and your browser allows the draft cookie. Keep CSRF protection enabled. |
| A video is blocked in Preview | Review the provider and the exact embed address under [Settings → Site → Preview embeds](design-system.md#preview-videos-and-admin-approvals). |
| Preview unavailable | Follow the [preview recovery steps](architecture.md#when-the-preview-is-unavailable). |
