# Abdelmassih Job Hunter — Agent Instructions

## Project Overview
Automated job scraper fetching 8 sources (RemoteOK, Arbeitnow, Remotive, Jobicy, Himalayas APIs, WeWorkRemotely RSS, LinkedIn, Working Nomads API), filtering Junior Fullstack/Frontend roles, deduplicating via `seen_jobs.json`, and sending Telegram alerts every 15 mins via GitHub Actions workflow.

### How it works
1. `index.js` runs and fetches jobs from 8 sources in order:
   - RemoteOK (public API)
   - Arbeitnow (public API)
   - Remotive (public API, includes salary)
   - Jobicy (public API, includes salary)
   - Himalayas (public API, includes salary)
   - WeWorkRemotely RSS feed (`remote-programming-jobs.rss`)
   - LinkedIn (scraping with rate-limit handling, 429 errors ignored gracefully)
   - Working Nomads (public API)
2. Each job passes through:
   - **Keyword filter** (`INCLUDE_KEYWORDS` / `EXCLUDE_KEYWORDS` at top of `index.js`)
   - **Eligibility filter** (`isEligibleJob()` — skips on-site roles and jobs limited to other countries)
   - **Salary filter** (`meetsSalaryRequirement()` — `MIN_MONTHLY_SALARY_USD = 600`, `MIN_MONTHLY_SALARY_EGP = 15000`; EUR, GBP, AED and SAR are converted to USD with fixed approximate rates)
   - **Priority score** (0-100, via `scoreJob()` — core keywords, junior/remote/salary/fast-hire/Company bonuses)
3. Matching jobs are sent to Telegram via `sendTelegramAlert()` (HTML parse_mode, priority badges: EXTREME/HIGH/MEDIUM/LOW)
4. `seen_jobs.json` tracks deduplication; the GitHub Actions workflow commits updates with `[skip ci]` to avoid infinite loops.
5. `source_health.json` tracks failures per source. Telegram gets a warning when a source fails for `SOURCE_FAILURE_THRESHOLD` cycles in a row, when all sources fail in one run, or when the run crashes.

### Commands
| Command | Description |
|---------|-------------|
| `npm install` | Install dependencies (`axios`, `cheerio`) |
| `npm test` | Run unit tests (`node --test`) |
| `npm start` | Run scraper in **dry-run mode** when `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are unset — prints what it *would* send without posting |
| `npm start` | Sends real Telegram alerts when both env vars are set (on GitHub Actions) |
| `npm run test-telegram` | Send one test message with the same Telegram sender; does not fetch jobs or change state files |

### Code Conventions
- Keep `index.js` modular and resilient: timeouts, graceful per-source error handling so one broken feed never crashes the run
- Clean HTML/Markdown escaping for Telegram messages (`escapeHtml()`)
- Never hardcode `TELEGRAM_BOT_TOKEN` or `TELEGRAM_CHAT_ID`
- Treat `seen_jobs.json` as state/data; do not wipe existing entries during refactors unless explicitly requested
- Keep `.github/workflows/check-jobs.yml` compatible with automated `seen_jobs.json` commits (`[skip ci]` to avoid infinite workflow loops)

### Safety & Git Rules
- Never hardcode `TELEGRAM_BOT_TOKEN` or `TELEGRAM_CHAT_ID`
- Treat `seen_jobs.json` as state/data; do not wipe existing entries during refactors unless explicitly requested
- Keep `.github/workflows/check-jobs.yml` compatible with automated `seen_jobs.json` commits (`[skip ci]` to avoid infinite workflow loops)

### Debugging Tips
- Run `npm start` locally to verify scraper changes — it will dry-run (no Telegram token = safe to run repeatedly)
- Run `npm run test-telegram` locally to check the Telegram connection only
- Check `seen_jobs.json` to understand what jobs were already seen
- LinkedIn returns 429 (rate limited) sometimes — handled gracefully, run continues
- StackOverflow, Wuzzuf and Bayt return 403 (Cloudflare bot block) and were replaced; do not add scraping sources that use Cloudflare challenges
