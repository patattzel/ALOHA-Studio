# Docker Compose

Use a Linux Docker engine with the Compose v2 plugin, support for `--wait` and Git. The repository builds the standalone image locally. Use the same directory name on each update so Compose finds the same volume.

## Build and start

```sh
git clone https://github.com/patattzel/ALOHA-Studio.git
cd ALOHA-Studio
git rev-parse HEAD
docker compose up -d --build --wait
docker compose ps
curl -fsS http://127.0.0.1:3000/health
```

Look for `"ok":true`. The first build downloads and compiles dependencies. The container has a read-only root filesystem, temporary runtime directories and a persistent `studio-data` volume mounted at `/var/lib/aloha-studio`. The launcher starts as root to switch Linux identities. Leave the process separation in place. Studio needs no Docker socket, privileged mode or host networking.

## Sign in

Read the generated password in a private terminal. Store it in your password manager.

```sh
docker compose exec -T studio cat /var/lib/aloha-studio/studio/admin-bootstrap-password.txt
```

Open [Studio on loopback](http://127.0.0.1:3000/_studio/) and sign in as **admin**. For a remote Docker host, [open an SSH tunnel](operations.md#private-access) first. Match the configured origin exactly, including the hostname and port. Once signed in, choose **Workspace → Chat → Browse templates** to [try the volunteer planner](getting-started.md).

## Configure a different host port

For an existing service on port 3000, add this line to `.env` beside `docker-compose.yml` and rerun `docker compose up -d --wait`.

```ini
ALOHA_PORT=4300
```

Use `http://127.0.0.1:4300/_studio/`. Compose publishes on IPv4 loopback. Inside the container the port stays 3000. Only attach trusted containers to its Docker network. See [HTTPS and backups](operations.md) before exposing the site.

## Stop and resume

```sh
docker compose logs --tail 60 studio
docker compose stop
docker compose up -d --wait
```

Avoid `docker compose down -v`. It deletes the persistent volume, including the owner password and published data.
