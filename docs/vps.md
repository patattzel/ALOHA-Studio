# Ubuntu VPS or bare metal

Use a **dedicated Ubuntu Server 24.04** installation with systemd, sudo and an amd64 or arm64 CPU. A physical machine and a VPS use the same steps. Leave ports 3000 and 3001 free on loopback. No Docker daemon is required.

## Install

```sh
sudo apt-get update
sudo apt-get install -y git ca-certificates
git clone https://github.com/patattzel/ALOHA-Studio.git
cd ALOHA-Studio
git rev-parse HEAD
less deploy/systemd/install-linux.sh deploy/build-linux.sh
sudo bash deploy/systemd/install-linux.sh
```

Review the checkout and dependencies before granting root. The installer builds the committed Git tree at `HEAD`. It installs system packages, LuaRocks modules, a private Node runtime and Firefox. On a fresh host it adds the OpenResty package source and masks the default OpenResty service so Studio can run its own workers. Use a clean host to avoid conflicts with other web servers or existing accounts.

| Location | Purpose |
| --- | --- |
| `/opt/aloha-studio` | Replaceable application and Node runtime |
| `/opt/aloha-browsers` | Playwright browsers |
| `/etc/aloha-studio/studio.env` | Host, port and browser origin |
| `/var/lib/aloha-studio` | Persistent state, app, uploads and credentials |
| `/run/aloha` | Temporary sockets and coordination files |

The root launcher starts separate workers under `aloha-studio`, `aloha-app`, `aloha-agent` and `aloha-test`. The installer also creates the `aloha-guidance` group. Keep these accounts and their numeric IDs stable.

## Check and sign in

```sh
sudo systemctl status aloha-studio --no-pager
curl -fsS http://127.0.0.1:3000/health
sudo cat /var/lib/aloha-studio/studio/admin-bootstrap-password.txt
```

Read the last line privately. Keep the password in a password manager. Use [SSH forwarding](operations.md#private-access) from your own computer and open [Studio](http://127.0.0.1:3000/_studio/) as **admin**. In **Workspace → Chat**, choose **Browse templates** to [try a private starter](getting-started.md).

## Manage the service

```sh
sudo journalctl -u aloha-studio -n 60 --no-pager
sudo systemctl restart aloha-studio
```

A restart closes terminals and discards unimported guest changes. To stop automatic startup and shut down Studio while keeping all data, run `sudo systemctl disable --now aloha-studio`. To resume, run `sudo systemctl enable --now aloha-studio`. See [operations](operations.md) for public HTTPS, updates and recovery.
