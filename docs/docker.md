# Docker Compose

Start Studio on a Linux host and open a private workspace. You’ll need Git, Docker and the Compose v2 plugin with `--wait` support.

## Build and start

The first build downloads and compiles dependencies. Keep the checkout directory name stable so updates find the same data volume.

```sh
git clone https://github.com/patattzel/ALOHA-Studio.git
cd ALOHA-Studio
git rev-parse HEAD
docker compose up -d --build --wait
docker compose ps
curl -fsS http://127.0.0.1:3000/health
```

Look for `"ok":true` in the last response. If port 3000 is busy, [choose a different port](#configure-a-different-host-port).

::: details Where does Studio keep my data?
The `studio-data` volume mounts at `/var/lib/aloha-studio`. The container has a read-only root filesystem and temporary runtime directories.

The launcher starts as root to switch Linux identities. Keep the workers separate. Leave the Docker socket, privileged mode and host networking disabled. Only attach trusted containers to the network.
:::

## Sign in

Read the generated password in a private terminal. Save it in your password manager.

```sh
docker compose exec -T studio cat /var/lib/aloha-studio/studio/admin-bootstrap-password.txt
```

1. For a remote host, [open an SSH tunnel](operations.md#private-access).
2. Open [Studio on loopback](http://127.0.0.1:3000/_studio/) as **admin**. The hostname and port must match the configured origin.
3. Choose **Workspace → Chat → Browse templates** to [try the volunteer planner](getting-started.md).

Set up [HTTPS and backups](operations.md) before sharing the site.

## Configure a different host port

Add this line to `.env` beside `docker-compose.yml`.

```ini
ALOHA_PORT=4300
```

Run `docker compose up -d --wait` and open `http://127.0.0.1:4300/_studio/`. Compose listens on IPv4 loopback. Inside the container the port stays 3000.

## Stop and resume

Check the logs, stop Studio and start it again.

```sh
docker compose logs --tail 60 studio
docker compose stop
docker compose up -d --wait
```

**Avoid `docker compose down -v`.** It deletes the volume, including the owner password and published data.
