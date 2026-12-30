# Abdelmassih Job Hunter

> Single source of truth: see `AGENTS.md` for full project instructions.

## Claude-specific workflow
- Always verify scraper changes with a local dry-run: `npm start` (safe — no Telegram token needed, just prints output)
- Never modify `TELEGRAM_BOT_TOKEN` or `TELEGRAM_CHAT_ID` — these must come from repo secrets only
- `seen_jobs.json` is managed by the GitHub Actions workflow; do not edit it manually unless debugging dedup issues
- After changing `index.js`, run `npm start` locally first to confirm no syntax/runtime errors
- Git commit messages: end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`
- PR descriptions: end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`