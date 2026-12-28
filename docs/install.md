# Choose an installation

Each Studio hosts one web app. Visitors open `/`. You work at `/_studio/`. Start with sample data while Studio is experimental. The standalone instructions track the **main** branch. The Cloudron catalog follows tagged releases and can lag behind this guide.

<Film id="install" title="Two ways to run Studio without Cloudron · 30 s" />

| Your setup | Install | Owner sign-in |
| --- | --- | --- |
| Linux server with Docker | [Docker Compose](docker.md) | Generated local password |
| Dedicated Ubuntu 24.04 VPS or physical machine | [Native systemd service](vps.md) | Generated local password |
| Cloudron 10+ | [Community App](#cloudron) | Cloudron account |

Both standalone paths build from source. They include the terminal, preview, Firefox checks and the Unkernel guest runtime. They use SQLite and local storage. Allow outbound downloads during setup and space for browser binaries, guest images and your data. As a starting point for a small trial, allow 2 CPU cores, 4 GiB RAM and 20 GiB free disk. Larger projects or concurrent browser and model runs may need more. These are planning estimates.

Use a single trusted owner on standalone. Studio and the visitor app share a browser origin. Review code before running it, especially JavaScript. Cloudron identity, managed mail and platform backups require Cloudron. You supply the proxy, backups and updates on standalone.

## Cloudron

Add this URL to the Community App catalogs in Cloudron.

```text
https://raw.githubusercontent.com/patattzel/ALOHA-Studio/main/CloudronVersions.json
```

Choose **ALOHA Studio**, select the domain and limit access to trusted editors. Open `/_studio/` on that domain and sign in through Cloudron. Check visitor access separately in **Site & Access**. Use the Cloudron dashboard to update or back up the installation.

Continue with [your first app](getting-started.md).
