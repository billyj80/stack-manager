# Stack Manager

A web dashboard for a Gluetun Docker Compose stack. Open your apps, control their containers and choose which ones use the VPN.

## Features

- **Apps:** open, start, stop, restart, view logs (last 150 lines), add and delete.
- **VPN:** switch an app between the Gluetun VPN and your home connection.
- **Links:** an Open button for the local address and an optional Tailscale button.
- **Appearance:** rename apps, change icons, drag to reorder or sort by name.
- **Two layouts:** List and Dashboard.
- **View mode:** optional links-only page without sign-in.
- **Backup and import:** names, Tailscale links, icons and order.

## Requirements

- Docker with Docker Compose.
- A Compose file that has a Gluetun service (named `gluetun` unless you set `VPN_SERVICE`).

## Install

1. In `docker-compose.yml`, change `MANAGER_PASSWORD` (8 or more characters).
2. In the same file, change the stack folder, `/var/lib/casaos/apps/gluetun`, to the folder holding your Gluetun Compose file. Check that `STACK_FILE` has the right file name.
3. Run `docker compose up -d`. This downloads the ready-built image.
4. Open `http://SERVER:8095` and sign in.

To update, run `docker compose pull && docker compose up -d`. You will need to sign in again after a restart.

### Docker image

GitHub Actions builds `ghcr.io/billyj80/stack-manager` for `amd64` and `arm64`. A push to `main` updates `latest`. A version tag such as `v1.0.0` also publishes `1.0.0` and `1.0`.

To build from source instead, replace the `image:` line in `docker-compose.yml` with `build: .` and run `docker compose up -d --build`.

### Check your stack file first

Stack Manager runs Compose from inside its own container, so:

- Your stack file should have a top-level `name:` matching the running project. Otherwise Compose takes the name from the folder inside the container.
- Relative paths such as `./config` are resolved against the path inside the container, not your host folder. Use absolute paths, or mount the folder at the same path on both sides (for example `/opt/media:/opt/media`) and set `STACK_FILE` to match.

## Settings in docker-compose.yml

| Variable | Default | Purpose |
|---|---|---|
| `MANAGER_PASSWORD` | none (required) | Sign-in password, 8 or more characters |
| `MANAGER_USERNAME` | `admin` | Sign-in username |
| `STACK_FILE` | `/stack/compose.yaml` (the supplied file sets `/stack/docker-compose.yml`) | Compose file to manage, as seen inside the container |
| `VPN_SERVICE` | `gluetun` | Name of the VPN service |
| `VIEW_HOSTS` | empty | Extra domain names allowed for View mode |
| `DATA_DIR` | `/data` | Where settings and backups are stored |
| `PORT` | `8095` | Port inside the container (change the `ports:` mapping too) |

## Using it

### List and Dashboard

**List** has all the controls: ↗ Open, ↗ Tailscale, VPN on/off and a ⋯ menu (Tailscale link, rename, stop, restart or start, logs, delete). Click an icon to change it.

**Dashboard** shows a tile per app with its state and VPN shield. Click a tile to open the app, or ↗ Tailscale for its Tailscale address.

A green shield means the app's traffic goes through the running VPN. A red one says `VPN OFF` or `VPN DOWN`.

### Adding an app

Press **+**, paste the service YAML and, if needed, give the web port as `host:container`. Apps with `network_mode: service:gluetun` have their ports moved to Gluetun. Ports already in use are refused. Add one app at a time when typing ports.

### VPN on/off

This rewrites the stack file and applies it. If Stack Manager cannot tell which ports belong to an app, it asks you.

### Deleting an app

The app is removed from the stack file. Its data stays.

### Tailscale links

Choose **Tailscale** in the ⋯ menu and enter the address, such as `https://server.tailnet.ts.net:8443`. Leave it empty to remove the button. Stack Manager only stores the link; it does not configure Tailscale.

## Settings (gear icon)

| Setting | What it does |
|---|---|
| Remember username | Fills in your username on this browser |
| No login on local network | Direct connections from private IP addresses skip sign-in |
| View mode without sign-in | Shows app names, icons and links without a password |
| Block HTTP | Refuses anything that is not HTTPS |

- **View mode** and **No login on local network** cannot both be on.
- **View mode** works on IP addresses, plain host names, `.local` and `.ts.net`. For another domain, set `VIEW_HOSTS=apps.example.com`. It never works through Tailscale Funnel or Cloudflare.
- **Block HTTP:** Stack Manager serves plain HTTP itself, so put an HTTPS proxy in front (such as Tailscale Serve) and open it through that address before turning this on.

## Backup and import

**Backup** (in Settings) downloads names, Tailscale links, icons and order. It does not include the stack file or passwords.

**Import** accepts that file, or a route backup from Tailscale HTTPS Manager to add Tailscale links. Anything already set is kept.

## Safety

- Access to the Docker socket is the same as root on the server. Keep Stack Manager on your LAN or tailnet.
- Do not edit the stack file elsewhere while Stack Manager is changing it.
- Before adding, deleting or switching VPN, the old stack file is saved to `./data/compose-<time>.yaml`. These copies can contain passwords and are not removed automatically.
- If a change fails to apply, the old stack file is put back.
- Applying a change runs `docker compose up -d --remove-orphans`, which removes containers in the project that are no longer in the file.

## Restoring a stack file

Copy the wanted `./data/compose-<time>.yaml` over your stack file, then run `docker compose up -d` in the stack folder.

## Files

| File | Contents |
|---|---|
| `server.js` | Server and API |
| `public/` | Web page, styles and logo |
| `Dockerfile`, `docker-compose.yml` | Container build and setup |
| `.github/workflows/docker.yml` | Builds and publishes the Docker image |
| `data/` | Created at run time: settings, names, links, icons, order and stack copies |
