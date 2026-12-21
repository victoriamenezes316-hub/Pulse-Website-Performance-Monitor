# Deploy Pulse on Cloudflare

This requires your own Cloudflare account. The code and configuration are supplied, but a real account deployment has not been executed or verified.

## 1. Set up Wrangler and D1

Open the extracted project directory in VS Code. In the terminal run:

```sh
npm install
npx wrangler login
npx wrangler d1 create pulse
```

Use the database ID from the last command to replace `REPLACE_WITH_D1_ID` in `wrangler.toml`. If you already have a database called pulse, use a fresh database name for this new schema or verify that the existing schema is compatible before applying migrations.

Edit `ALLOWED_URLS` to list the exact public HTTPS addresses (including trailing slash where appropriate) that you own or are authorized to monitor. Separate multiple URLs with commas. Only these URLs may be registered. Do not put credentials in URLs or allow arbitrary untrusted domains. For an initial demonstration, the template uses https://example.com/; replace this with your authorized target.

## 2. Test in local Cloudflare runtime

Copy `.dev.vars.example` to `.dev.vars` and replace its example value with a unique, random password of at least 24 ASCII characters. Do not reuse the example or commit the actual file.

```sh
npx wrangler d1 migrations apply pulse --local
npm run cloud:dev
```

Open the URL printed by Wrangler and use username `pulse` and your chosen password. Add an approved website, then click Refresh. Trigger scheduled checks using the Wrangler local test endpoint:

```text
http://localhost:8787/cdn-cgi/local/scheduled?cron=*+*+*+*+*
```

The exact local port is shown in Wrangler output. The cloud app supports 60- and 300-second intervals. Cron checks due websites every minute, subject to runtime timing and quotas. You can also use local Node mode separately.

## 3. Deploy

Stop Wrangler local development first. Apply the migrations to the remote database:

```sh
npx wrangler d1 migrations apply pulse --remote
npx wrangler deploy
npx wrangler secret put PULSE_PASSWORD
```

At the secret prompt, enter a unique random password of at least 24 ASCII characters. The deployed Worker refuses all dashboard/API requests until the secret is configured. Never put it in the source files, TOML or README.

Open the HTTPS workers.dev URL from Wrangler. Use username `pulse` and your password. Register your approved target and click Refresh. After a few minutes, verify scheduled checks appear without manual refreshing. To validate recovery, use an endpoint you control and change it from a 2xx response to 503 and back.

If a cron trigger does not appear immediately after deployment, check the Cloudflare dashboard and give deployment propagation time. Check Worker logs using `npx wrangler tail`. The app uses a private, authenticated single-operator design, not multi-user access. For a recruiter demo, share screenshots or a screen recording instead of your operator password.

## 4. Verify before publishing your portfolio

- [ ] Remote database migrations complete without error.
- [ ] Dashboard and API return 401 without credentials.
- [ ] Correct login allows the dashboard to load.
- [ ] Only allowlisted URLs can be registered.
- [ ] Manual refresh creates a new reading.
- [ ] Cron creates readings at configured intervals.
- [ ] Incident opens and recovers with a controlled failing endpoint.
- [ ] Review Cloudflare usage and quotas; this project does not guarantee free usage.

The local and cloud databases are independent. If you have an existing local database, retain your backup. The cloud schema starts empty and you register targets again.

## Official documentation

- https://developers.cloudflare.com/workers/wrangler/
- https://developers.cloudflare.com/d1/cli-commands/
- https://developers.cloudflare.com/workers/configuration/cron-triggers/
- https://developers.cloudflare.com/workers/static-assets/binding/
- https://developers.cloudflare.com/workers/configuration/secrets/
