# Abdelmassih Job Hunter — Agent Instructions

## Project Overview
Automated job scraper fetching 5 sources (RemoteOK, Arbeitnow, StackOverflow RSS, LinkedIn, Wuzzuf), filtering Junior Fullstack/Frontend roles, deduplicating via `seen_jobs.json`, and sending Telegram alerts every 15 mins via GitHub Actions workflow.

### How it works
1. `index.js` runs and fetches jobs from 5 sources in order:
   - RemoteOK (public API)
   - Arbeitnow (public API)
   - StackOverflow RSS feed (5 query params: react, javascript, typescript, fullstack, remote)
   - LinkedIn (scraping with rate-limit handling, 429 errors ignored gracefully)
   - Wuzzuf (scraping with bot-block handling, 403 errors ignored gracefully)
2. Each job passes through:
   - **Keyword filter** (`INCLUDE_KEYWORDS` / `EXCLUDE_KEYWORDS` at top of `index.js`)
   - **Salary filter** (`MIN_MONTHLY_SALARY_USD = 1500`, via `meetsSalaryRequirement()`)
   - **Priority score** (0-100, via `scoreJob()` — core keywords, junior/remote/salary/fast-hire/Company bonuses)
3. Matching jobs are sent to Telegram via `sendTelegramAlert()` (HTML parse_mode, priority badges: EXTREME/HIGH/MEDIUM/LOW)
4. `seen_jobs.json` tracks deduplication; the GitHub Actions workflow commits updates with `[skip ci]` to avoid infinite loops.

### Commands
| Command | Description |
|---------|-------------|
| `npm install` | Install dependencies (`axios`, `cheerio`) |
| `npm start` | Run scraper in **dry-run mode** when `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` are unset — prints what it *would* send without posting |
| `npm start` | Sends real Telegram alerts when both env vars are set (on GitHub Actions) |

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
- Check `seen_jobs.json` to understand what jobs were already seen
- LinkedIn returns 429 (rate limited); Wuzzuf returns 403 (bot blocked) — both handled gracefully, run continues