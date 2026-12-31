# Choose an installation

Each installation hosts one app. Choose where to run it, sign in as an administrator at `/_studio/`, then [start a private project](getting-started.md). Visitors use the Live address. The standalone instructions track the **main** branch. The Cloudron catalog follows tagged releases and can lag behind this guide.

<Film id="install" title="Two ways to run Studio without Cloudron" />

| Your setup | Install | Owner sign-in |
| --- | --- | --- |
| Linux server with Docker | [Docker Compose](docker.md) | Generated local password |
| Dedicated Ubuntu 24.04 VPS or physical machine | [Native systemd service](vps.md) | Generated local password |
| Cloudron 10+ | [Community App](#cloudron) | Cloudron account |

Follow the Docker or Ubuntu guide for the commands in the film. Once signed in, open **Workspace → Chat → Browse templates**. If you open **Setup** first, choose **Continue without AI** to try a starter.

Both standalone paths build from source. They include the terminal, preview, Firefox checks and the Unkernel guest runtime. They use SQLite and local storage. Allow outbound downloads during setup and space for browser binaries, guest images and your data. As a starting point for a small trial, allow 2 CPU cores, 4 GiB RAM and 20 GiB free disk. Larger projects or concurrent browser and model runs may need more. These are planning estimates.

Use a single trusted owner on standalone. Studio and the visitor app share a browser origin. Review code before running it, especially JavaScript. Cloudron identity, managed mail and platform backups require Cloudron. You supply the proxy, backups and updates on standalone.

## Cloudron

Add this URL to the Community App catalogs in Cloudron.

```text
https://raw.githubusercontent.com/patattzel/ALOHA-Studio/main/CloudronVersions.json
```

Choose **ALOHA Studio** and limit Studio access to trusted editors. Configure two distinct HTTPS hostnames.

- **Main app location** opens Studio, for example `studio.example.org`. Cloudron sends the OpenID Connect (OIDC) callback here. Reserve this hostname for Studio.
- **Live site domain** serves visitors, for example `www.example.org`. It also serves the private draft inside the sandboxed preview. A new public installation shows an ALOHA coming soon page until you publish.

If the Live hostname is missing or matches Studio, Cloudron shows setup instructions and keeps both services unavailable. Sign-in also requires a complete OIDC configuration. When upgrading from a single-domain installation, plan both locations before updating. When moving an existing site, keep the visitor address for Live and choose a fresh hostname for Studio. Check the two addresses under **Settings → Site**.

### Administrator access

On a new installation, have the designated administrator open `/_studio/` and sign in through Cloudron first. A normal Cloudron login alone cannot claim ownership.

- For explicit access, configure `ALOHA_STUDIO_ALLOWED_USERS` with comma-separated OIDC subject IDs, usernames or email addresses, or `ALOHA_STUDIO_ALLOWED_GROUPS` with comma-separated group names. Use the exact values sent by your identity provider. Every match has administrator privileges.
- Without either list, members of the `admin`, `admins` or `owners` group qualify as administrators. The first qualifying login can claim an unset owner. An existing owner keeps access under this default policy.
- Setting either list replaces the fallback group and owner rules. Include the intended owner before switching policies. Review explicit Studio roles under **Settings → Team & access**. These assignments still apply.

If a new installation shows **Forbidden** because Cloudron sends no administrator group, restrict Cloudron access to the intended owner first. A Cloudron administrator can assign that single Studio user from the app’s web terminal. Replace `YOUR_USERNAME` with the exact Cloudron username before running this command. It refuses to modify an existing owner or role list.

```sh
cd /app/code
gosu cloudron node --input-type=module - YOUR_USERNAME <<'JS'
import { EventsDb } from "./dist/server/db/events-db.js"
const username = process.argv[2]
if (!username || username === "YOUR_USERNAME") throw Error("Set the owner username first")
const db = new EventsDb("/app/data/studio/events.db")
try {
  if (db.getSetting("studio_owner_sub") || db.listStudioRoles().length) throw Error("Already configured")
  db.upsertStudioRole(username, "user", "admin")
} finally {
  db.close()
}
JS
```

Sign in again or choose **Retry Connection**. Confirm you can reach **Settings → Site** before inviting others. Check the Live hostname separately in a private window. Use the Cloudron dashboard to update or back up the installation.

### Memory planning

The Cloudron manifest allocates 1.5 GiB by default. An [isolated CLI](isolated-agents.md) checks for available memory equal to guest RAM plus 160 MiB. Allow extra space for Firefox and model runs. If the guest cannot start, close idle sessions, let active checks finish or increase the app memory limit.

Continue with [your first app](getting-started.md).
