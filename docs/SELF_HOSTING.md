# Self-hosting JADA

JADA is one Go server binary serving a static built web app and storing its library as plain files on disk. It needs no database and no external dependencies.

## 1. On your own computer (`-identity local`)

For solo work on one machine:

```bash
npm install && npm run build
cd server
go run . -identity local -addr 127.0.0.1:8109 -data ../data -web ../build/web
```

Then open `http://127.0.0.1:8109`. `-identity local` treats every loopback visitor as the owner and refuses non-loopback addresses.

## 2. Dedicated server with built-in accounts (`-identity accounts`)

Use `-identity accounts` when hosting JADA on your own server for multiple people without an external login system in front.

Build the frontend and server first (`build/web` and `jada` binary; if building a standalone binary with `build/web` embedded, copy `build/web/` into `server/web/` before `go build`).

### Caddy and systemd example

`/etc/caddy/Caddyfile`:

```
art.example.org {
	handle /agent/* {
		respond 404
	}
	reverse_proxy 127.0.0.1:8109
}
```

`/etc/systemd/system/jada.service`:

```ini
[Unit]
Description=JADA
After=network.target

[Service]
ExecStart=/usr/local/bin/jada -identity accounts -addr 127.0.0.1:8109 -proxy -data /var/lib/jada -web /var/lib/jada/web
DynamicUser=yes
StateDirectory=jada
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

Then run `systemctl daemon-reload` and `systemctl enable --now jada`.

- `-proxy` tells JADA to read client addresses and `https` status from `X-Forwarded-For` and `X-Forwarded-Proto`. Use it only behind your reverse proxy with `127.0.0.1:8109` closed to the outside network.
- Without a reverse proxy, pass `-cert FILE -key FILE` directly.
- Passwords are hashed with PBKDF2-SHA256 (600,000 rounds); login cookies hold only random tokens whose SHA-256 checksums are stored in `accounts.json` (`0600`).
- `/agent/*` accepts only direct loopback requests and refuses proxied (`X-Forwarded-For`, `Forwarded`) or remote requests, so local scripts and companion apps on the same host can reach `127.0.0.1:8109` safely even when JADA sits behind a reverse proxy.

### First-run setup and sharing projects

1. Start JADA and check its log (`journalctl -u jada`) for the one-time setup code:
   `Open the page to make the first account. The setup code is XXXX-XXXX`
2. Open the page, enter the setup code, and create the first administrator account.
3. Add other people from the account menu at the top right (**People on this server…**).
4. Administrators see every project. Non-administrators see only projects shared with them from the project menu (**People in …**) as **Viewer** (look only, including live drawing feedback), **Editor** (draw, export, manage tasks), or **Owner** (manage project access and rename the project).

### Resetting a password and backups

- **Forgotten password:** `jada password -data /var/lib/jada NAME` writes a new generated password for `NAME` into `accounts.json` and prints it to stdout (even while the server runs; existing sessions for that user are signed out).
- **Backups:** copy the `-data` directory. Keep backups private because `accounts.json` holds password hashes and active session checksums.

## 3. Behind an external login or studio orchestrator (`-identity labs`)

`-identity labs` delegates authentication to a trusted reverse proxy or orchestrator in front of JADA:

- The proxy must strip any client-supplied copies and set these three headers on every request to `/api/`:
  - `X-Labs-User-Id`: stable user ID (`[A-Za-z0-9_-]{1,80}`)
  - `X-Labs-User-Name`: display name
  - `X-Labs-User-Role`: `owner`, `member`, or `guest`
- Requests without valid headers receive `401`.
- Pass `-people /path/to/people` (or set `people_url:` in `experiment.yaml`) if the proxy exposes a roster endpoint returning JSON `{ "people": [{ "id": "...", "name": "...", "role": "..." }] }`.
- Never expose `/agent/` to the public internet: `/agent/` routes are meant for local tools authenticating with `agent.sha256`.

## 4. Reverse proxy notes for live viewing

When one user holds a drawing lock and draws, read-only observers stream live updates via Server-Sent Events (`GET /api/items/{id}/live`, `Content-Type: text/event-stream`). Caddy and proxies configured for unbuffered streaming (`FlushInterval: -1` / `proxy_buffering off;` in Nginx) forward these events immediately.
