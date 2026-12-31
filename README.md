# Abdelmassih Job Hunter

Automated job scraper that checks 8 sources every 15 minutes (via GitHub Actions) and sends matching **Junior Fullstack / Frontend** roles to Telegram.

## Sources

| Source | Type | Notes |
|--------|------|-------|
| RemoteOK | Public API | Global remote jobs |
| Arbeitnow | Public API | Remote tech jobs |
| Remotive | Public API | Global remote jobs (with salary) |
| Jobicy | Public API | Global remote jobs |
| Himalayas | Public API | Global remote jobs (with salary) |
| WeWorkRemotely | RSS feed | Global remote programming jobs |
| LinkedIn (Egypt) | Scraping | Last hour, Egypt; may return 429 |
| Working Nomads | Public API | Global remote jobs |

LinkedIn is rate-limited sometimes. The scraper skips it and continues with the other sources.

## How a job passes the filters

1. **Keywords:** `INCLUDE_KEYWORDS` / `EXCLUDE_KEYWORDS` checked on title + tags, whole words only.
2. **Eligibility:** skip on-site roles, relocation, and jobs that require work authorization in the US/EU/UK/Canada, or that are limited to those countries. Egypt and worldwide remote jobs pass.
3. **Salary:** reject only when the job states a salary below the minimum (`MIN_MONTHLY_SALARY_USD` = 600 USD/month or `MIN_MONTHLY_SALARY_EGP` = 15,000 EGP/month). EUR, GBP, AED and SAR salaries are converted to USD with fixed approximate rates before the check.
4. **Dedup:** by job ID and by normalized company + title (same job from two sources sends one alert).
5. **Priority score:** send the alert only when the score is at least `MIN_PRIORITY_SCORE`.

## Source health alerts

The scraper saves a failure counter for each source in `source_health.json`. If a source fails (error or 0 jobs) for `SOURCE_FAILURE_THRESHOLD` cycles in a row (default 3 = 45 minutes), it sends one warning message to Telegram. If all sources fail in one run, it sends an "All job sources failed" warning at once. If the run itself crashes, it sends a short "Job hunter run failed" message. The counter resets when the source works again.

## Files

- `index.js` — the scraper (sources, filters, scoring, Telegram alerts, health check)
- `index.test.js` — unit tests (`node --test`)
- `.github/workflows/check-jobs.yml` — GitHub Actions workflow, runs every 15 minutes
- `seen_jobs.json` — dedup memory (auto-updated and committed by the workflow)
- `source_health.json` — source failure counters (auto-updated and committed by the workflow)
- `package-lock.json` — exact dependency versions (used by `npm ci`)

## Local test (dry run)

```bash
npm install
npm start
```

Without `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` env vars it runs in **dry-run mode**: it fetches all sources and prints what it *would* send, without posting to Telegram.

Run the unit tests with:

```bash
npm test
```

Send one test message to Telegram (uses the same sender as job alerts, does not fetch jobs or change state files):

```bash
npm run test-telegram
```

To send that test message from GitHub Actions (uses the repo secrets, does not run the job scraper and does not change state files):

1. Open the repo → **Actions** → **Abdelmassih Auto Job Hunter**.
2. Click **Run workflow**.
3. Tick **Send a test Telegram message only (do not run the job scraper)** and run it.

The run fails if the message cannot be sent, so a green run means the secrets work.

## Optional environment overrides

- `MIN_MONTHLY_SALARY_USD` — minimum monthly salary in USD (default `600`; yearly equals `7200`; `0` disables the filter for USD)
- `MIN_MONTHLY_SALARY_EGP` — minimum monthly salary in EGP (default `15000`; yearly equals `180000`; `0` disables the filter for EGP)
- `MIN_PRIORITY_SCORE` — minimum priority score needed to send an alert (default `30`, range 0–100)
- `SOURCE_FAILURE_THRESHOLD` — failed cycles before a source health warning (default `3`)
- `INCLUDE_KEYWORDS` / `EXCLUDE_KEYWORDS` — comma-separated keyword lists that replace the defaults in `index.js`

## Setup on GitHub

1. **Telegram bot**: message `@BotFather` → `/newbot` → copy the HTTP API token.
2. **Chat ID**: send `hi` to your new bot, then open in a browser:
   `https://api.telegram.org/bot<YOUR_BOT_TOKEN>/getUpdates`
   and copy `"chat":{"id":123456789}` from the JSON.
3. **Repo**: create a **private** GitHub repo and push these files to `main` (include `package-lock.json` and `source_health.json`).
4. **Secrets**: repo → Settings → Secrets and variables → Actions → add:
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_CHAT_ID`
5. **Permissions**: repo → Settings → Actions → General → Workflow permissions → **Read and write permissions** (the workflow commits `seen_jobs.json` and `source_health.json`).
6. **Run**: Actions tab → *Abdelmassih Auto Job Hunter* → Run workflow. Alerts arrive in seconds; it then re-runs every 15 minutes automatically.

## Keyword filters

Edit `INCLUDE_KEYWORDS` / `EXCLUDE_KEYWORDS` at the top of `index.js`. Defaults:

- **Include**: frontend, react, next.js, nextjs, fullstack, full-stack, typescript, javascript, ai automation, ai agent, junior, entry level, jr, juniors, training/mentor terms, remote Egypt/worldwide, hiring fast, immediate start
- **Exclude**: senior, sr, staff, principal, director, head of, chief, vp, vice president, manager, team lead, tech lead, lead developer, architect, WordPress/PHP, support/sales, data entry, graphic designer, etc.

```text
abdelmassih-job-hunter
├─ APPLICATIONS.md
├─ GETTING_FIRST_JOB.md
├─ index.js
├─ index.test.js
├─ package.json
├─ package-lock.json
├─ README.md
├─ seen_jobs.json
└─ source_health.json
```
