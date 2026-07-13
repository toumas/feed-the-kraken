# Feed The Kraken

Feed The Kraken is a realtime companion web app for managing player identity,
lobbies, and game actions.

## Local development

Install dependencies first:

```bash
npm install
```

The app and its PartyKit WebSocket server run as separate processes.

### Desktop development

Start PartyKit in one terminal:

```bash
npm run partykit:dev
```

Start Next.js in another:

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Camera access is
available on `localhost` because browsers treat it as a secure development
origin.

The default local PartyKit host is configured in `.env`:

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

Then start PartyKit over HTTPS using the same certificate in a second terminal:

```bash
npm run partykit:dev -- --https \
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

It may display `No onRequest handler`, because that endpoint expects a
WebSocket upgrade. That response is harmless; the important part is that the
browser no longer reports a certificate warning.

Firefox certificate guidance:

- [Mozilla: Set up certificate authorities in Firefox](https://support.mozilla.org/en-US/kb/setting-certificate-authorities-firefox)
- [Google: Add and remove certificates on Android](https://support.google.com/pixelphone/answer/2844832?hl=en)

#### Using the deployed PartyKit server

If local certificate trust is inconvenient, use the deployed PartyKit server
instead of the local `:1999` process:

```dotenv
NEXT_PUBLIC_PARTYKIT_HOST=feed-the-kraken-companion.toumas.partykit.dev
```

Restart Next.js after changing `.env`. The deployed host already has a
browser-trusted certificate, so the local PartyKit process is not needed for
this mode.

### Connection troubleshooting

- `Yhteystila: error` or `Socket error` usually means the WebSocket endpoint
  cannot be reached or its certificate is not trusted.
- On a phone, `localhost:1999` points to the phone, not the Mac.
- When the app is served over HTTPS, the local PartyKit connection must also
  use HTTPS/WSS.
- `101 Switching Protocols` in PartyKit's output means the WebSocket connected
  successfully.
- `No onRequest handler` with an ordinary HTTP `500` response is expected when
  an HTTP client requests the WebSocket-only route without upgrading.
- Restart Next.js whenever `NEXT_PUBLIC_PARTYKIT_HOST` changes; public
  environment variables are embedded into the client bundle.

## Useful commands

```bash
npm run lint
npm run test:unit
npm run test:e2e
npm run build
```

## Deployment

Deploy the PartyKit server with:

```bash
npm run partykit:deploy
```

The Next.js app can then be deployed to a hosting provider such as Vercel with
`NEXT_PUBLIC_PARTYKIT_HOST` set to the deployed PartyKit hostname.
