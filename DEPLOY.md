# Deploying Datumline

Datumline runs as one Node.js process: the API server, which also serves the built client. It keeps its data in JSON files in one folder, so a deployment needs one persistent volume and one HTTPS reverse proxy in front.

This build is a pilot with synthetic data. Do not load real patient information.

## What you need

- A host that runs containers (Docker or any OCI runtime), or Node.js 24.16 or later.
- A domain name and a reverse proxy that ends TLS (Caddy, nginx, a cloud load balancer).
- A persistent volume for `/data`.

## Settings

| Variable | Required | Meaning |
|---|---|---|
| `DL_SESSION_SECRET` | yes | Signs session cookies. A random value of at least 32 bytes; `npm run iam:init-env` writes one into `.env`. Keep it secret and stable: changing it signs everyone out. |
| `DL_PUBLIC_ORIGIN` | yes | The address users open, for example `https://qa.example.org`. Setup and reset links use it. |
| `DL_ALLOWED_ORIGINS` | yes | The same origin (comma-separated if more than one). Writes from any other origin are refused. |
| `DL_AUTH_ALLOW_LOCAL` | yes, `1` | Turns on email and password sign-in on a server that is not bound to loopback. |
| `DL_TRUST_PROXY` | behind a proxy | The number of proxies in front of the server (usually `1`), so client addresses come from `X-Forwarded-For`. |
| `DL_IDLE_TIMEOUT_MINUTES` | no | Signs a user out after that many minutes without activity, with a warning two minutes before. |
| `DL_AI_API_KEY` and `DL_AI_MODEL` | no, both or neither | Turn on the hosted scorer for the AI agreement page, with the model the key may use. Unset, the built-in offline scorer runs. Setting only one stops the server at start-up. |
| `DL_DATA_PATH` | set by the image | `/data/data.json`. Credentials, sessions and backups sit beside it. |

The image sets `NODE_ENV=production`, which makes session cookies `Secure`: sign-in works only over HTTPS. Demo mode needs a server bound to loopback, so it stays off in the container; leave `DL_DEMO_MODE`, `DL_ALLOW_CLOCK_OFFSET` and the `DL_CLOCK_*` variables unset.

## Build and run

```
docker build -t datumline .
docker volume create datumline-data
```

Create the store once, with the programs, rubrics, flags and settings but no synthetic history:

```
docker run --rm -v datumline-data:/data -e DL_SESSION_SECRET=<secret> datumline \
  node scripts/seed/generate.mjs --master-only
```

Create the first Administrator. The command prints a one-time setup link on `DL_PUBLIC_ORIGIN`; open it to set the password. Run it while the server is stopped (the store is locked while the server runs).

```
docker run --rm -v datumline-data:/data -e DL_SESSION_SECRET=<secret> \
  -e DL_PUBLIC_ORIGIN=https://qa.example.org datumline \
  node scripts/iam-admin.mjs --email admin@example.org
```

Start the server:

```
docker run -d --name datumline --restart unless-stopped -p 127.0.0.1:3101:3101 \
  -v datumline-data:/data \
  -e DL_SESSION_SECRET=<secret> \
  -e DL_PUBLIC_ORIGIN=https://qa.example.org \
  -e DL_ALLOWED_ORIGINS=https://qa.example.org \
  -e DL_AUTH_ALLOW_LOCAL=1 \
  -e DL_TRUST_PROXY=1 \
  datumline
```

Point the proxy at `127.0.0.1:3101`. With Caddy, for example:

```
qa.example.org {
  reverse_proxy 127.0.0.1:3101
}
```

The live updates use a long-lived `text/event-stream` response; most proxies pass it through as is. With nginx, turn off response buffering for `/api/events` (`proxy_buffering off;`).

## Health and logs

- `GET /api/health` answers `{ "status": "ok" }` while the store is open; the container health check calls it every 30 seconds.
- The server writes one JSON line per request and event to standard output.
- An Administrator sees jobs, backups and write errors on System health in the app.

## Backups and upgrades

- The server writes a backup of the store to `/data/backups/` on a schedule and before every migration; back up the whole volume as well.
- To upgrade, build the new image, stop the container, run `node scripts/store-migrate.mjs` (a dry run) and then with `--apply` if the server reports a store shape change, and start the new container.
- To restore, stop the container and run `node scripts/store-restore.mjs <backup file>` against the volume.

## Running without containers

```
npm ci
npm run build:app
NODE_ENV=production DL_HOST=0.0.0.0 DL_DATA_PATH=/srv/datumline/data.json node server/main.js
```

with the same variables as above.
