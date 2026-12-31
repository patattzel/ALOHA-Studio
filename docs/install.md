# Choose an installation

Where will you run your app? Pick one route below. Each installation hosts one app.

<GuideMap name="hosting" />

<Film id="install" title="Two ways to run Studio without Cloudron" />

Open `/_studio/` and sign in as an administrator. Visitors use the Live address. Try [a private volunteer planner](getting-started.md) from **Workspace → Chat → Browse templates**.

**Running your own server?** Use a single trusted owner. Studio and the app share a browser origin, so review code carefully, especially JavaScript. You manage HTTPS, backups and updates.

::: details What do I need for a standalone trial?
[Docker Compose](docker.md) and [native Ubuntu](vps.md) build from the main branch. Both include a terminal, preview, Firefox checks and an Unkernel guest. Data lives in SQLite and local files.

Start with about 2 CPU cores, 4 GiB RAM and 20 GiB free disk. Allow outbound downloads for setup. Browser binaries, guest images, project files and concurrent runs can require more space or memory.

Use [Cloudron](#cloudron) for Cloudron sign-in, managed mail and platform backups. Its catalog follows tagged releases and may lag behind the guide.
:::

## Cloudron

Add this address to the Community App catalogs in Cloudron 10+.

```text
https://raw.githubusercontent.com/patattzel/ALOHA-Studio/main/CloudronVersions.json
```

Choose **ALOHA Studio** and limit access to trusted editors. Set two different HTTPS hostnames.

- **Main app location** opens Studio and receives the sign-in callback. Try `studio.example.org`.
- **Live site domain** serves visitors and the private preview. Try `www.example.org`. New public sites show a coming soon page until you publish.

When moving a site, keep its visitor address for Live. Choose a new hostname for Studio. Plan both before upgrading a single-domain installation. A missing or identical Live hostname stops both services.

### Administrator access

Have the intended administrator sign in first at `/_studio/`. Studio needs a complete OpenID Connect configuration. By default, members of `admin`, `admins` or `owners` can claim an unset owner account.

::: details Set administrator access explicitly
Set either of these variables using the exact values from your identity provider.

- `ALOHA_STUDIO_ALLOWED_USERS` accepts comma-separated OIDC subject IDs, usernames or email addresses.
- `ALOHA_STUDIO_ALLOWED_GROUPS` accepts comma-separated group names.

Every match gets administrator privileges. Setting either list replaces the default group and existing owner rules. Include the intended owner first. Explicit roles in **Settings → Team & access** still apply.

With neither list set, an existing owner keeps access. A regular Cloudron login alone cannot claim ownership.
:::

::: details First sign-in says Forbidden
If Cloudron sends no administrator group, **restrict access to the intended owner first**. A Cloudron administrator can assign that user from the app’s web terminal.

Replace `YOUR_USERNAME` with the exact Cloudron username. This command refuses to change an existing owner or role list.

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

Sign in again or choose **Retry Connection**.
:::

Before inviting others, check both addresses in **Settings → Site**. Open Live in a private window. Use the Cloudron dashboard for updates and backups.

### Memory planning

Cloudron starts with 1.5 GiB. An [isolated CLI](isolated-agents.md) needs the guest’s RAM plus 160 MiB free. Leave extra room for Firefox and model runs. If a guest won’t start, close idle sessions, wait for checks or increase the app limit.

Continue with [your first app](getting-started.md).
