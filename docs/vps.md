# Ubuntu VPS or bare metal

Run Studio as a system service on a **dedicated Ubuntu Server 24.04** machine. A VPS and a physical server use the same steps. You’ll need systemd, sudo, an amd64 or arm64 CPU and free loopback ports 3000 and 3001.

## Install

Use a clean host. The installer adds the OpenResty package source and masks the default OpenResty service so Studio can run its own workers. Review the checkout and dependencies before running the installer as root.

```sh
sudo apt-get update
sudo apt-get install -y git ca-certificates
git clone https://github.com/patattzel/ALOHA-Studio.git
cd ALOHA-Studio
git rev-parse HEAD
less deploy/systemd/install-linux.sh deploy/build-linux.sh
sudo bash deploy/systemd/install-linux.sh
```

::: details What does the installer change?
It builds the committed Git tree at `HEAD` and installs system packages, LuaRocks modules, a private Node runtime and Firefox.

| Location | Purpose |
| --- | --- |
| `/opt/aloha-studio` | Application and Node runtime |
| `/opt/aloha-browsers` | Playwright browsers |
| `/etc/aloha-studio/studio.env` | Host, port and browser origin |
| `/var/lib/aloha-studio` | Persistent state, app, uploads and credentials |
| `/run/aloha` | Temporary sockets and coordination files |

The root launcher starts workers as `aloha-studio`, `aloha-app`, `aloha-agent` and `aloha-test`. The installer also creates the `aloha-guidance` group. Keep these accounts and numeric IDs stable.
:::

## Check and sign in

Use a private terminal. Look for `"ok":true` in the health response. The last command prints your password. Save it in your password manager.

```sh
sudo systemctl status aloha-studio --no-pager
curl -fsS http://127.0.0.1:3000/health
sudo cat /var/lib/aloha-studio/studio/admin-bootstrap-password.txt
```

1. Set up [SSH forwarding](operations.md#private-access) from your computer.
2. Open [Studio](http://127.0.0.1:3000/_studio/) and sign in as **admin**.
3. Choose **Workspace → Chat → Browse templates** to [try a private starter](getting-started.md).

## Manage the service

**Finish guest reviews first.** A restart closes terminals and discards unimported guest changes. To read the logs and restart, run these commands.

```sh
sudo journalctl -u aloha-studio -n 60 --no-pager
sudo systemctl restart aloha-studio
```

To shut down and disable automatic startup while keeping your data, run `sudo systemctl disable --now aloha-studio`. Resume with `sudo systemctl enable --now aloha-studio`.

See [operations](operations.md) for public HTTPS, updates and recovery.
