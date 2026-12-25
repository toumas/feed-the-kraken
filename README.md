# Feed The Kraken

Feed The Kraken is a realtime companion web app for managing player identity,
lobbies, and game actions.

## Local development

Install dependencies first:

```bash
npm install
```

The app and its PartyServer WebSocket server run as separate processes.

### Desktop development

Start PartyServer in one terminal:

```bash
npm run worker:dev
```

Start Next.js in another:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Camera access is
available on `localhost` because browsers treat it as a secure development
origin.

The default local PartyServer host is configured in `.env`:

```dotenv
NEXT_PUBLIC_PARTYKIT_HOST=localhost:1999
```

### Testing from a phone on the local network

Mobile browsers require HTTPS for camera access. A URL such as
`http://192.168.1.110:3000` cannot use the camera, even when camera permission
is enabled.

Use the Mac's LAN IP in `.env` and restart Next.js after changing it:

```dotenv
NEXT_PUBLIC_PARTYKIT_HOST=192.168.1.110:1999
```

Replace `192.168.1.110` with the Mac's current LAN IP. Both devices must be on
the same network.

Start Next.js over HTTPS so it generates a development certificate containing
the LAN IP:

```bash
npm run dev -- --hostname 192.168.1.110 --experimental-https
```

Then start PartyServer over HTTPS using the same certificate in a second terminal:

```bash
npm run worker:dev -- --local-protocol https \
  --https-key-path certificates/localhost-key.pem \
  --https-cert-path certificates/localhost.pem
```

Open the actual IP address on the phone:

```text
https://192.168.1.110:3000
```

`0.0.0.0` is only a server bind address; it is not a URL to open on another
device.

#### Trusting the development certificate

The generated certificate is signed by the local `mkcert` CA. If Firefox
shows a certificate warning, install the CA rather than the server key:

```text
~/Library/Application Support/mkcert/rootCA.pem
```

On desktop Firefox, import it under Settings → Privacy & Security →
Certificates → View Certificates → Authorities.

On Android, transfer `rootCA.pem` to the phone and install it as a CA
certificate under Settings → Security and privacy → More security settings →
Encryption & credentials → Install a certificate. The exact labels may vary by
Android version. Do not transfer `rootCA-key.pem`.

Opening the following URL once is a useful trust check:

```text
https://192.168.1.110:1999
```

It may display `Not Found`, because the root URL has no HTTP handler. That response is harmless; the important part is that the
browser no longer reports a certificate warning.

Firefox certificate guidance:

- [Mozilla: Set up certificate authorities in Firefox](https://support.mozilla.org/en-US/kb/setting-certificate-authorities-firefox)
- [Google: Add and remove certificates on Android](https://support.google.com/pixelphone/answer/2844832?hl=en)

#### Using the deployed PartyServer server

If local certificate trust is inconvenient, use the deployed PartyServer server
instead of the local `:1999` process:

```dotenv
NEXT_PUBLIC_PARTYKIT_HOST=feed-the-kraken-companion.feed-the-kraken-companion-openspec.workers.dev
```

Restart Next.js after changing `.env`. The deployed host already has a
browser-trusted certificate, so the local PartyServer process is not needed for
this mode.

### Connection troubleshooting

- `Yhteystila: error` or `Socket error` usually means the WebSocket endpoint
  cannot be reached or its certificate is not trusted.
- On a phone, `localhost:1999` points to the phone, not the Mac.
- When the app is served over HTTPS, the local PartyServer connection must also
  use HTTPS/WSS.
- `101 Switching Protocols` in PartyServer's output means the WebSocket connected
  successfully.
- `Not Found` at the Worker root URL is expected; WebSockets use
  `/parties/main/<room-code>`.
- Restart Next.js whenever `NEXT_PUBLIC_PARTYKIT_HOST` changes; public
  environment variables are embedded into the client bundle.

## Useful commands

```bash
npm run lint
npm run typecheck
npm run test:unit
npm run test:e2e
npm run build
```

### End-to-end tests

The tests run in Chromium, Firefox and WebKit. Install the browsers once, with
the system libraries WebKit needs on Linux:

```bash
npx playwright install --with-deps
```

Then build the app and start both servers, each in its own terminal, before the
tests. The build needs any value for `RESEND_API_KEY`.

```bash
npm run build:e2e
npm run web:e2e
npm run worker:e2e
PLAYWRIGHT_BASE_URL=http://localhost:3001 npm run test:e2e
```

Add `-- --project=webkit` to run a single browser.

## Deployment

Authenticate to your Cloudflare account and deploy the PartyServer Worker:
The first deployment creates fresh SQLite-backed Durable Object storage. Existing
hosted PartyKit games are not imported.

```bash
npx wrangler login
```

Deploy with:

```bash
npm run worker:deploy
```

The Next.js app can then be deployed to a hosting provider such as Vercel with
`NEXT_PUBLIC_PARTYKIT_HOST` set to the deployed PartyServer hostname.

After setting `NEXT_PUBLIC_PARTYKIT_HOST` to the hostname printed by Wrangler,
rebuild and redeploy the frontend. The variable name is retained for compatibility.
The default `main` party route and game protocol remain unchanged.

### Worker integration smoke test

With `npm run worker:dev` running, test five clients, game start, broadcasts,
reconnection, and a game action:

```bash
SMOKE_ROOM=migration-check npm run test:worker
```

Check five-player presence with an extra tab, then disconnect, reconnect, and
complete a pending game action against the local Worker:

```bash
npm run test:multiplayer-presence
```

Stop and restart the Worker, then verify the same game was restored:

```bash
SMOKE_ROOM=migration-check npm run test:worker -- --restore
```

Use a fresh room name for each new run. `SMOKE_HOST` overrides the default
`localhost:1999`; use a dedicated test room when checking a deployed Worker.
On Node versions that provide experimental web storage, run unit tests with
`NODE_OPTIONS=--no-experimental-webstorage npm run test:unit` so jsdom supplies
the browser storage implementation.
