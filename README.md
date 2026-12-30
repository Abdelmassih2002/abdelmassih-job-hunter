# Abdelmassih Job Hunter

Automated job scraper that checks 5 sources every 15 minutes (via GitHub Actions) and sends matching **Junior Fullstack / Frontend** roles to Telegram.

## Files

- `index.js` — the scraper (5 sources: RemoteOK, Arbeitnow, StackOverflow RSS, LinkedIn, Wuzzuf; keyword filter; Telegram alerts; dedup via `seen_jobs.json`)
- `.github/workflows/check-jobs.yml` — GitHub Actions workflow, runs every 15 minutes
- `seen_jobs.json` — dedup memory (auto-updated and committed by the workflow)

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

## Optional environment overrides

- `MIN_MONTHLY_SALARY_USD` — minimum monthly salary in USD (default `1500`; `0` disables the filter)
- `MIN_PRIORITY_SCORE` — minimum priority score needed to send an alert (default `30`, range 0–100)
- `INCLUDE_KEYWORDS` / `EXCLUDE_KEYWORDS` — comma-separated keyword lists that replace the defaults in `index.js`

## Setup on GitHub

1. **Telegram bot**: message `@BotFather` → `/newbot` → copy the HTTP API token.
2. **Chat ID**: send `hi` to your new bot, then open in a browser:
   `https://api.telegram.org/bot<YOUR_BOT_TOKEN>/getUpdates`
   and copy `"chat":{"id":123456789}` from the JSON.
3. **Repo**: create a **private** GitHub repo and push these files to `main`.
4. **Secrets**: repo → Settings → Secrets and variables → Actions → add:
   - `TELEGRAM_BOT_TOKEN`
   - `TELEGRAM_CHAT_ID`
5. **Run**: Actions tab → *Abdelmassih Auto Job Hunter* → Run workflow. Alerts arrive in seconds; it then re-runs every 15 minutes automatically.

## Keyword filters

Edit `INCLUDE_KEYWORDS` / `EXCLUDE_KEYWORDS` at the top of `index.js`. Currently includes:
- **Include**: frontend, react, next.js, fullstack, node.js, typescript, javascript, AI/automation, junior, entry-level, jr, juniors
- **Exclude**: senior, sr., staff, lead, manager, architect, WordPress/PHP, support/sales, etc.

```
abdelmassih-job-hunter
├─ APPLICATIONS.md
├─ GETTING_FIRST_JOB.md
├─ index.js
├─ package.json
├─ README.md
└─ seen_jobs.json

```