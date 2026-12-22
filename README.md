# Pulse — Website Performance Monitor
## 🚀 Interactive Demo

[![Try Live Demo](https://img.shields.io/badge/Try-Interactive_Demo-7C3AED?style=for-the-badge)](https://victoriamenezes316-hub.github.io/Pulse-Website-Performance-Monitor/)

Explore Pulse directly in your browser. No installation or login required. The interactive demo uses simulated monitoring data.

Pulse is a responsive monitoring dashboard that records HTTP checks, tracks response latency and distinguishes individual failed checks from ongoing incidents. The same frontend supports a private Node.js/SQLite development server and a Cloudflare Workers/D1 deployment.

### Dashboard Preview

**Dark Mode**

![Dark Mode](screenshots/dark-mode.png)

**Light Mode**

![Light Mode](screenshots/light-mode.png)
## Features

- Multi-website monitoring, custom intervals, rename, pause, resume and remove
- Live HTTP status, success rate, median and P95 response latency; SVG latency chart and availability timeline
- Light/dark palettes, responsive layout, keyboard chart controls
- Manual checks and CSV export for the selected sample
- Persistent incident history with automatic opening, recovery, failed-check count and explicit pause/removal outcomes
- Dashboard-wide active incident banner; opt-in desktop notifications for new incidents while the dashboard is open
- Local SQLite migration preserves registered websites and recorded checks
- Cloud backend uses minute-based scheduled checks, D1, authenticated dashboard/API and an operator-approved URL allowlist

## Run locally

Requires Node.js 24+ with built-in TypeScript stripping and SQLite. No dependency installation is needed for local use.

```sh
npm start
```

Open http://127.0.0.1:8787 and select **Add Website**. Choose a URL you are authorized to monitor and a 30-second, 1-minute or 5-minute interval. The local server's own health endpoint is included as a fixed 30-second target.

For existing Pulse installations, stop the server, back up `pulse.db` and replace the project source files. Keep the existing database in the project directory; the startup migration adds missing columns and incident tables without erasing readings. Incident tracking begins with new checks, not retroactively. A new SQLite database is created on first launch if none exists.

The local server listens on loopback only. Do not expose it directly to the internet. Optional environment variables: `PULSE_PORT` (default 8787) and `TARGET` (default the local health endpoint).

## Architecture

```text
Browser dashboard  ── HTTP / JSON ── Local Node server or Cloudflare Worker
                                           │
                               timer / Cron Trigger
                                           │
                                   HTTP probe (8s timeout)
                                           │
                               SQLite / Cloudflare D1
                               check + incident trigger
```

| Path | Purpose |
| --- | --- |
| `public/index.html` | Responsive dashboard, accessible controls, charts and incident list |
| `local.ts` | HTTP API, local scheduler and SQLite migration |
| `src/core.ts` | Shared probing and reading queries |
| `src/worker.ts` | Cloud API, authentication and cron handler |
| `schema.sql` | Local tables and incident triggers |
| `migrations/0001_initial.sql` | Fresh D1 schema |
| `tests/` | Node test runner, SQLite and mock D1 adapter |
| `.github/workflows/test.yml` | Automated tests on push and pull request |

## API

| Method | Path | Purpose |
| --- | --- | --- |
| GET | /api/config | Runtime mode and supported intervals |
| GET | /api/websites | Registered websites |
| POST | /api/websites | Create a monitor (name, url, interval_seconds) |
| PATCH | /api/websites/:id | Update name, active flag or interval |
| DELETE | /api/websites/:id | Remove monitor |
| GET | /api?target=URL | Recent readings |
| POST | /api/refresh?target=URL | Immediate probe of selected active target |
| GET | /api/incidents?target=URL | Selected target's latest 100 incidents and global open alerts |

Cloud API requests require HTTP Basic authentication and same-origin mutation requests. The local server is for a trusted operator on loopback only.

## Testing

```sh
npm test
```

Tests cover HTTP result handling, incident deduplication and recovery, pause/remove outcomes, migration, real local HTTP routes, cloud access controls and D1-style statements. The cloud tests use a SQLite-backed D1 interface test double rather than the live Cloudflare runtime.

## Cloud deployment

See [DEPLOY.md](DEPLOY.md) for Wrangler configuration, D1 migrations, secrets and deployment steps. Cloud monitoring runs on minute boundaries (1 or 5 minutes, best effort); 30-second monitoring is local only. The cloud database is separate and starts empty. Existing local history is not automatically transferred.

## Metric definitions and limitations

- Success: HTTP status 200–299. Redirects are intentionally not followed; 3xx, 4xx, 5xx and network errors are recorded as failed checks. Use final URLs.
- Check time: elapsed time to receive response headers, not browser page-load timing or Core Web Vitals.
- Success rate: successful recorded checks / selected recorded checks. Missed intervals are unknown, not automatically successes or failures.
- P95: nearest-rank 95th percentile of successful response times in the selected sample.
- Incidents: first observed failure opens an incident, the next successful check closes it. Duration is observed elapsed time, not exact downtime. Paused/deleted monitors close with distinct reasons.
- Readings: 24-hour retention, 288 recent rows exposed per target. Incidents persist separately; no automatic deletion.
- Desktop alerts require permission and an open dashboard; no email, SMS or push service is included.
- Single-operator deployment. Cloud allows a maximum of 10 registered websites, only exact allowlisted HTTPS endpoints, with redirects disabled. The operator is responsible for controlling the DNS and authorization of these targets. Do not allow arbitrary user-supplied monitoring URLs or private endpoints.
- The scheduler is best effort. Cron timing, network outages and platform quotas can result in missed checks.
- Not a production SLA or security auditing tool.

## Development

```sh
git init
git add .
git commit -m "Build Pulse website monitoring dashboard"
```

Create an empty GitHub repository, follow its instructions to add the remote and push. Never commit `.dev.vars`, passwords, or your monitoring database. Add a screenshot of your own dashboard with demo or non-sensitive data to this README when publishing your portfolio.

