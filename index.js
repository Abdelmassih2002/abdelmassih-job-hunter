import axios from 'axios';
import * as cheerio from 'cheerio';
import fs from 'fs';

// Auto-load .env file if it exists (for local testing)
// On GitHub Actions the secrets come from environment variables instead
try {
  if (fs.existsSync('./.env')) {
    for (const line of fs.readFileSync('./.env', 'utf-8').split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim();
      if (!(key in process.env)) process.env[key] = value;
    }
  }
} catch (err) {
  console.error('⚠️ Could not read .env file:', err.message);
}

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const SEEN_FILE = './seen_jobs.json';
const HEALTH_FILE = './source_health.json';
const MAX_SEEN_ITEMS = 500;

// 1. Target Keywords (Tailored to your stack)
// FAST TRACK KEYWORDS - Priority for quick job matching
const DEFAULT_INCLUDE_KEYWORDS = [
  // Primary - what you want
  'frontend', 'react', 'next.js', 'nextjs', 'fullstack', 'full-stack',
  'typescript', 'javascript', 'ai automation', 'ai agent',
  'junior', 'entry level', 'jr', 'juniors',

  // High response rate - companies hire fast
  'learn react', 'mentor provided',
  'training program', 'on-the-job training', 'bootcamp grad',
  'portfolio reviewed', 'take-home project',

  // Remote work - your priority
  'remote Egypt', 'remote worldwide', 'fully remote',

  // Fast hiring - startups and scale-ups
  'hiring fast', 'immediate start'
];

// Override via INCLUDE_KEYWORDS env var (comma-separated), e.g. from .env / GitHub secrets
const INCLUDE_KEYWORDS = parseEnvList('INCLUDE_KEYWORDS', DEFAULT_INCLUDE_KEYWORDS);

// 2. Strict Exclusion List (Seniority & Unwanted Roles)
// EXCLUDE_KEYWORDS - filter OUT to find Junior/Entry-level FAST
const DEFAULT_EXCLUDE_KEYWORDS = [
  // Too senior - skip these entirely
  'senior', 'sr', 'staff', 'principal', 'director',
  'head of', 'chief', 'vp', 'vice president',

  // Management & lead roles - too high salary bracket
  'lead developer', 'team lead', 'tech lead',
  'manager', 'engineering manager', 'product manager',

  // Domain-specific exclusions
  'wordpress', 'magento', 'shopify', 'drupal', 'php developer',
  'call center', 'customer service', 'customer support',
  'sales', 'telemarketing', 'it support', 'help desk',
  'technical support', 'data entry', 'graphic designer',
  'ui/ux only',

  // Avoid these unless explicitly "junior + training"
  'architect'
];

// Override via EXCLUDE_KEYWORDS env var (comma-separated)
const EXCLUDE_KEYWORDS = parseEnvList('EXCLUDE_KEYWORDS', DEFAULT_EXCLUDE_KEYWORDS);

const HTTP_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
};

// Rotating User-Agents to reduce rate-limit (429) hits
const USER_AGENTS = [
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36',
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:124.0) Gecko/20100101 Firefox/124.0',
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
];

function randomUserAgent() {
  return USER_AGENTS[Math.floor(Math.random() * USER_AGENTS.length)];
}

// Parse a comma-separated env list, falling back to a default array
function parseEnvList(key, defaultList) {
  const raw = process.env[key];
  if (!raw) return defaultList;
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

// Parse a numeric env value, falling back to a default number
function parseEnvNumber(key, defaultVal) {
  const raw = process.env[key];
  if (raw === undefined || raw === '') return defaultVal;
  const n = Number(raw);
  return Number.isFinite(n) ? n : defaultVal;
}

// Number of consecutive failed cycles before sending a source problem alert
const SOURCE_FAILURE_THRESHOLD = Math.max(1, parseEnvNumber('SOURCE_FAILURE_THRESHOLD', 3));

// Fetch with retries + exponential backoff on rate-limit / bot-block (429/403)
async function fetchWithRetry(url, { timeout = 15000, extraHeaders = {}, retries = 1 } = {}) {
  const headers = {
    ...HTTP_HEADERS,
    'User-Agent': randomUserAgent(),
    ...extraHeaders,
  };
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await axios.get(url, { headers, timeout });
      return res;
    } catch (err) {
      lastErr = err;
      const status = err.response && err.response.status;
      const isRateLimited = status === 429 || status === 403;
      if (i < retries && isRateLimited) {
        const backoff = Math.min(1000 * Math.pow(2, i) + Math.random() * 1000, 20000);
        await sleep(backoff);
        continue;
      }
      break;
    }
  }
  throw lastErr;
}

// Load previously seen jobs
let seenJobs = [];
let jobsAlerted = 0; // counter for this cycle (Telegram alerts sent / would-send)
try {
  if (fs.existsSync(SEEN_FILE)) {
    const raw = fs.readFileSync(SEEN_FILE, 'utf-8');
    seenJobs = JSON.parse(raw);
    if (!Array.isArray(seenJobs)) seenJobs = [];
  }
} catch (err) {
  console.error('⚠️ Failed to read seen_jobs.json, starting fresh:', err.message);
  seenJobs = [];
}

// Load source health state (failure counters across cycles)
let health = { sources: {}, allEmptyCycles: 0 };
try {
  if (fs.existsSync(HEALTH_FILE)) {
    const parsed = JSON.parse(fs.readFileSync(HEALTH_FILE, 'utf-8'));
    if (parsed && typeof parsed === 'object') {
      health = {
        sources: parsed.sources && typeof parsed.sources === 'object' ? parsed.sources : {},
        allEmptyCycles: Number.isFinite(parsed.allEmptyCycles) ? parsed.allEmptyCycles : 0,
      };
    }
  }
} catch (err) {
  console.error('⚠️ Failed to read source_health.json, starting fresh:', err.message);
  health = { sources: {}, allEmptyCycles: 0 };
}

// ==========================================
// SALARY FILTERING -help you get good salary
// ==========================================
// Minimum salary per month to accept a job (default: 600 USD or 15,000 EGP)
// Annual equivalents: 7,200 USD/year and 180,000 EGP/year.
// Set to 0 to disable the filter for that currency.
// Override via MIN_MONTHLY_SALARY_USD / MIN_MONTHLY_SALARY_EGP env vars
const MIN_MONTHLY_SALARY_USD = parseEnvNumber('MIN_MONTHLY_SALARY_USD', 600);
const MIN_MONTHLY_SALARY_EGP = parseEnvNumber('MIN_MONTHLY_SALARY_EGP', 15000);

// Minimum priority score needed to send a Telegram alert
const MIN_PRIORITY_SCORE = parseEnvNumber('MIN_PRIORITY_SCORE', 30);

// Approximate EGP per USD for salary text given in Egyptian pounds
const EGP_PER_USD = 50;

// Approximate value of one unit of each currency in USD.
// Used only to compare salaries with MIN_MONTHLY_SALARY_USD.
const CURRENCY_TO_USD = {
  USD: 1,
  EGP: 1 / EGP_PER_USD,
  EUR: 1.08,
  GBP: 1.27,
  AED: 1 / 3.67,
  SAR: 1 / 3.75,
};

// Detect the currency of a salary text. Unknown currencies fall back to USD.
function detectCurrency(text) {
  if (/\begp\b|\ble\b|l\.e\./.test(text)) return 'EGP';
  if (/£|\bgbp\b/.test(text)) return 'GBP';
  if (/€|\beur\b/.test(text)) return 'EUR';
  if (/\baed\b|\bdirhams?\b/.test(text)) return 'AED';
  if (/\bsar\b|\briyals?\b/.test(text)) return 'SAR';
  return 'USD';
}

// Parse a salary string into its monthly amount in the original currency.
// Understands monthly / annual / hourly periods, ranges and "k" suffixes.
// Returns { monthly, currency } where currency is USD, EGP, EUR, GBP, AED or SAR, or null.
function parseSalary(salaryText) {
  if (!salaryText) return null;

  const text = String(salaryText).toLowerCase();

  const numbers = [...text.matchAll(/(\d[\d,]*(?:\.\d+)?)\s*(k\b)?/g)]
    .map((m) => {
      const n = parseFloat(m[1].replace(/,/g, ''));
      return m[2] ? n * 1000 : n;
    })
    .filter((n) => Number.isFinite(n) && n > 0);

  if (numbers.length === 0) return null;

  // For a range (e.g. "$1000 - $2000"), use the top of the range
  let amount = Math.max(...numbers);

  // Convert to monthly based on the period stated in the text
  if (/(\/|per\s*)(hour|hr|h\b)/.test(text) || text.includes('hourly')) {
    amount *= 160; // ~40 hours per week
  } else if (/(annual|year|yr|annum)/.test(text)) {
    amount /= 12;
  } else if (/(month|monthly)/.test(text)) {
    // already monthly
  } else if (amount >= 20000) {
    // Large bare number (e.g. "60000") is most likely an annual salary
    amount /= 12;
  }

  const currency = detectCurrency(text);
  return { monthly: amount, currency };
}

// Convert salary string to monthly USD (rough estimation with fixed rates).
// Returns null if no number can be parsed.
function parseSalaryToMonthlyUSD(salaryText) {
  const parsed = parseSalary(salaryText);
  if (!parsed) return null;
  return parsed.monthly * (CURRENCY_TO_USD[parsed.currency] || 1);
}

// Find a salary mention that has an explicit label (e.g. "Salary: $2500 per month").
// Ignores random numbers in descriptions like years or team size.
function extractSalaryFromText(text) {
  if (!text) return null;
  const match = String(text).match(
    /\b(?:salary|compensation|pay\s+range)\b\s*(?:range\s*)?[:=\-–]?\s*([^\n.;]{2,60})/i
  );
  if (!match) return null;
  const value = match[1];
  if (!/\d/.test(value)) return null;
  if (!/(\$|usd|egp|eur|gbp|£|€|per\s+(month|year|hour)|monthly|annual|\/month|\/year|\/hour)/i.test(value)) {
    return null;
  }
  return value;
}

// Check if job meets minimum salary requirement.
// EGP salaries are compared with MIN_MONTHLY_SALARY_EGP (15,000).
// Other currencies are converted to USD and compared with MIN_MONTHLY_SALARY_USD (600).
function meetsSalaryRequirement(job) {
  // If no minimum set, everyone passes
  if (MIN_MONTHLY_SALARY_USD === 0 && MIN_MONTHLY_SALARY_EGP === 0) return true;

  // Check structured salary and a labeled salary line in the description.
  // Never scan raw description numbers (years, team size) as salary.
  const salaryFields = [
    job.salary,
    extractSalaryFromText(job.description),
  ];

  let foundExplicitSalary = false;
  for (const field of salaryFields) {
    const parsed = parseSalary(field || '');
    if (!parsed) continue;
    foundExplicitSalary = true;
    const isEgp = parsed.currency === 'EGP';
    const min = isEgp ? MIN_MONTHLY_SALARY_EGP : MIN_MONTHLY_SALARY_USD;
    // A disabled threshold for this currency → pass
    if (min === 0) return true;
    // Compare in the original currency for EGP, or convert to USD for others
    const comparable = isEgp
      ? parsed.monthly
      : parsed.monthly * (CURRENCY_TO_USD[parsed.currency] || 1);
    // An explicit salary that meets the minimum → pass
    if (comparable >= min) return true;
  }

  // If the job states an explicit salary but it's below the minimum → reject
  if (foundExplicitSalary) {
    return false;
  }

  // No explicit salary stated → don't reject; let the priority score decide.
  // (Most postings don't list a salary, especially for junior/remote roles.)
  // Major tech companies are assumed to pay well → pass.
  const highSalaryCompanies = ['google', 'amazon', 'microsoft', 'meta', 'apple'];
  const companyLower = (job.company || '').toLowerCase();
  if (highSalaryCompanies.some((c) => companyLower.includes(c))) {
    return true;
  }

  return true;
}

// ==========================================
// JOB PRIORITY SCORING - Rank jobs by fit
// ==========================================
// Score a job from 0-100 based on how well it matches your goals
function scoreJob(job) {
  let score = 0;
  const title = (job.title || '').toLowerCase();
  const company = (job.company || '').toLowerCase();
  const location = (job.location || '').toLowerCase();
  const tags = job.tags || '';

  // 1. Core keywords match (0-30 points)
  const coreKeywords = ['react', 'next.js', 'nextjs', 'fullstack', 'frontend', 'typescript', 'javascript'];
  const coreMatches = coreKeywords.filter(k => title.includes(k) || (tags || '').includes(k));
  score += coreMatches.length * 5;

  // 2. Junior/Entry level bonus (0-15 points)
  const juniorTerms = ['junior', 'entry level', 'jr', 'juniors', 'graduate'];
  const juniorMatch = juniorTerms.some(t => title.includes(t) || (tags || '').includes(t));
  if (juniorMatch) score += 8;
  // Mid-level with training bonus
  if (title.includes('would train') || title.includes('training')) score += 5;

  // 3. Remote work bonus (0-20 points) - Critical for your requirements
  const remoteTerms = ['remote', 'work from home', 'wfh', 'remote egypt', 'fully remote'];
  const isRemote = remoteTerms.some(t => location.includes(t) || (tags || '').includes(t));
  if (isRemote) score += 15;
  // Remote Egypt specifically
  if (location.includes('egypt') || location.includes('cairo')) score += 5;

  // 4. Salary indicator bonus (0-15 points)
  const highSalaryIndicators = ['senior', 'lead', 'principal']; // These often = higher budget roles
  const hasHighSalaryInd = highSalaryIndicators.some(t => title.includes(t));
  // If it's junior + high salary indicator = good find
  if (hasHighSalaryInd && title.includes('junior')) score += 10;
  // If remote + good company = likely good salary
  const goodCompanies = ['google', 'amazon', 'microsoft', 'meta', 'uber', 'netflix'];
  if (goodCompanies.some(c => company.includes(c))) score += 8;

  // 5. Fast hiring bonus (0-10 points) - You want quick start
  const fastHireTerms = ['hiring fast', 'immediate start', 'urgent', 'asap'];
  const isFastHire = fastHireTerms.some(t => title.includes(t) || (tags || '').includes(t));
  if (isFastHire) score += 7;

  // 6. Company name quality bonus (0-10 points)
  const prestigiousCompanies = ['google', 'amazon', 'microsoft', 'meta', 'apple', 'tesla', 'netflix'];
  if (prestigiousCompanies.some(c => company.includes(c))) score += 10;
  // Startup names that might have equity
  const startupNames = ['stripe', 'airbnb', 'spotify', 'dropbox'];
  if (startupNames.some(c => company.includes(c))) score += 5;

  // Cap at 100
  return Math.min(score, 100);
}

// Sanitize strings for Telegram HTML parse_mode
function escapeHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Escape special characters for use inside a RegExp
function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Whole-word / whole-phrase match (avoid "react" matching "reactive", "jr" matching inside a word)
function containsWord(text, phrase) {
  const cleaned = String(phrase || '').trim().toLowerCase();
  if (!cleaned) return false;
  const pattern = new RegExp(`(?<![a-z0-9])${escapeRegExp(cleaned)}(?![a-z0-9])`, 'i');
  return pattern.test(text);
}

// Remove HTML tags and decode common entities, collapse whitespace
function stripHtml(text) {
  if (!text) return '';
  return String(text)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

// Cut text to a maximum length and add an ellipsis
function truncateText(text, max = 200) {
  const clean = String(text || '').trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

// Match job title and tags against target criteria.
// Exclusions are checked on title + tags. Matching uses whole words/phrases.
function isMatchingJob(title, extraText = '') {
  const combined = `${title || ''} ${extraText || ''}`.toLowerCase();

  const hasExcluded = EXCLUDE_KEYWORDS.some((badWord) => containsWord(combined, badWord));
  if (hasExcluded) return false;

  const hasIncluded = INCLUDE_KEYWORDS.some((goodWord) => containsWord(combined, goodWord));
  return hasIncluded;
}

// Generic company labels are too weak to identify a job across sources
const GENERIC_COMPANY_NAMES = new Set([
  'not specified',
  'company',
  'remote company',
  'tech company',
  'company on wuzzuf',
]);

// Normalize a text part for cross-source deduplication
function normalizeDedupePart(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Secondary dedupe key: same company + same title from two sources gets one key.
// Returns null when the company name is missing or generic.
function jobDedupeKey(job) {
  const company = normalizeDedupePart(job.company);
  const title = normalizeDedupePart(job.title);
  if (!company || !title) return null;
  if (GENERIC_COMPANY_NAMES.has(company)) return null;
  return `key:${company}|${title}`;
}

// Location check: reject jobs locked to countries outside Egypt/global remote
const ELIGIBLE_LOCATION_PATTERN = /\b(worldwide|anywhere|global|international|emea|africa|middle east|mena|egypt|cairo)\b/i;
const RESTRICTED_LOCATION_PATTERN = /\b(usa?|u\.s\.?|united states|canada|uk|united kingdom|europe|eu|germany|france|spain|poland|netherlands|australia|india|singapore|japan|brazil|latam)\b/i;

// Simple description checks: on-site work, relocation, or work authorization limits
const INELIGIBLE_TEXT_PATTERNS = [
  /\bon-?site\b/i,
  /\bin[- ]office\b/i,
  /\bno remote\b/i,
  /\bnot (a )?remote\b/i,
  /\brelocation (is )?required\b/i,
  /\bmust relocate\b/i,
  /\b(us|u\.s\.|united states)[- ]?(only|based only)\b/i,
  /\bonly (for )?(us|u\.s\.|united states|canada|uk|united kingdom|eu|europe) (residents|candidates|citizens|based)\b/i,
  /\bmust (be )?(based|located|reside|live) in (the )?(us|u\.s\.|united states|canada|uk|united kingdom|eu|europe)\b/i,
  /\bmust have (the )?right to work in\b/i,
  /\bright to work in (the )?(us|u\.s\.|united states|uk|eu|europe|canada)\b/i,
  /\bauthorized to work in (the )?(us|u\.s\.|united states|uk|eu|europe|canada)\b/i,
  /\b(us|u\.s\.|united states|uk|eu|europe) (work authorization|work permit)\b/i,
];

// Check whether a job fits the candidate: Egypt or worldwide remote, no on-site,
// no mandatory work authorization in another country.
function isEligibleJob(job) {
  const location = String(job.location || '');
  if (!ELIGIBLE_LOCATION_PATTERN.test(location) && RESTRICTED_LOCATION_PATTERN.test(location)) {
    return false;
  }
  const text = `${job.title || ''}\n${stripHtml(job.description || '')}`.slice(0, 5000);
  if (INELIGIBLE_TEXT_PATTERNS.some((re) => re.test(text))) {
    return false;
  }
  return true;
}

// Send a raw Telegram message (HTML parse mode). Returns true on success or dry-run.
// Retries once on transient failure (network error, 429 or 5xx).
async function postTelegramMessage(message) {
  if (!BOT_TOKEN || !CHAT_ID) {
    const firstLine = String(message).split('\n').find((l) => l.trim()) || '';
    console.log('ℹ️ Dry-run mode (Telegram credentials missing), not sent:', firstLine);
    return true;
  }

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await axios.post(
        `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`,
        {
          chat_id: CHAT_ID,
          text: message,
          parse_mode: 'HTML',
          disable_web_page_preview: true,
        },
        { timeout: 10000 }
      );
      return true;
    } catch (error) {
      const status = error.response && error.response.status;
      const canRetry = attempt === 0 && (!status || status === 429 || status >= 500);
      if (canRetry) {
        await sleep(1500);
        continue;
      }
      console.error('❌ Failed to send Telegram message:', error.message);
      return false;
    }
  }
  return false;
}

// Send a system / health alert to Telegram
async function sendSystemAlert(message) {
  const sent = await postTelegramMessage(message);
  if (sent) {
    console.log('⚠️ System alert sent to Telegram');
    await sleep(1200);
  }
  return sent;
}

// Send alert to Telegram with Priority Score
async function sendTelegramAlert(job) {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.log('ℹ️ Dry-run mode (Telegram credentials missing):', job.title, '-', job.company);
    return true;
  }

  const priorityScore = scoreJob(job);
  const title = escapeHtml(job.title);
  const company = escapeHtml(job.company);
  const location = escapeHtml(job.location);
  const link = /^https?:\/\//i.test(job.link || '') ? escapeHtml(job.link) : '';

  // Determine priority badge
  let badge = '';
  if (priorityScore >= 80) badge = '🔴 EXTREME PRIORITY';
  else if (priorityScore >= 60) badge = '🟠 HIGH PRIORITY';
  else if (priorityScore >= 40) badge = '🟡 MEDIUM PRIORITY';
  else badge = '🟢 LOW PRIORITY';

  // Extra details when the source provides them
  const details = [];
  if (job.salary) {
    details.push(`💰 <b>Salary:</b> ${escapeHtml(truncateText(stripHtml(job.salary), 80))}`);
  }
  if (job.tags) {
    details.push(`🏷️ <b>Tags:</b> ${escapeHtml(truncateText(stripHtml(job.tags), 120))}`);
  }
  if (job.description) {
    const summary = truncateText(stripHtml(job.description), 200);
    if (summary) details.push(`📝 <b>Summary:</b> ${escapeHtml(summary)}`);
  }

  const message =
    `${badge}\n\n` +
    `🚀 <b>New Job Opportunity (${escapeHtml(job.source)})</b>\n\n` +
    `💼 <b>Role:</b> ${title}\n` +
    `🏢 <b>Company:</b> ${company}\n` +
    `📍 <b>Location / Type:</b> ${location}\n` +
    (details.length ? `${details.join('\n')}\n` : '') +
    `\n🎯 <b>Priority Score:</b> ${priorityScore}/100` +
    (link ? `\n\n<a href="${link}">Apply Directly</a>` : '');

  const sent = await postTelegramMessage(message);
  if (sent) {
    console.log(`✅ Sent [Score:${priorityScore}]: [${job.source}] ${job.title} @ ${job.company}`);
    await sleep(1200);
  } else {
    console.error(`❌ Failed to send Telegram alert (${job.title})`);
  }
  return sent;
}

// Deduplicate and process new job
async function processNewJob(job) {
  if (!job.id || !job.title || !job.link) return;
  const dedupeKey = jobDedupeKey(job);
  if (seenJobs.includes(job.id)) return;
  if (dedupeKey && seenJobs.includes(dedupeKey)) return;
  if (!isMatchingJob(job.title, job.tags || '')) return;

  // Mark the job as processed so it is not evaluated again next cycle
  const markSeen = () => {
    seenJobs.push(job.id);
    if (dedupeKey) seenJobs.push(dedupeKey);
  };

  // Eligibility filter: skip on-site roles and jobs limited to other countries
  if (!isEligibleJob(job)) {
    console.log(`🚫 Skipped (not eligible: on-site or location/work authorization): [${job.source}] ${job.title}`);
    markSeen();
    return;
  }

  // Salary filter: only reject when the job states a salary below your minimum.
  // Most postings don't state one, so we let those through (the priority score ranks them).
  if (!meetsSalaryRequirement(job)) {
    console.log(
      `💰 Skipped (salary below minimum: ${MIN_MONTHLY_SALARY_USD}$/month or ${MIN_MONTHLY_SALARY_EGP} EGP/month): [${job.source}] ${job.title}`
    );
    markSeen();
    return;
  }

  // Add priority score to job for tracking
  job.priorityScore = scoreJob(job);

  // Only send alert for decent priority jobs (score >= MIN_PRIORITY_SCORE)
  // This reduces noise and focuses on good opportunities
  if (job.priorityScore < MIN_PRIORITY_SCORE) {
    console.log(`ℹ️ Skipped (low priority ${job.priorityScore}): [${job.source}] ${job.title} @ ${job.company}`);
    markSeen();
    return;
  }

  // Mark as seen only after a successful alert (or dry-run).
  // If sending fails, the job is retried on the next cycle.
  const sent = await sendTelegramAlert(job);
  if (sent) {
    jobsAlerted++;
    markSeen();
  } else {
    console.error(`⚠️ Alert not sent, will retry next cycle: [${job.source}] ${job.title}`);
  }
}

// Utility: sleep for ms milliseconds
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ==========================================
// Source 5: WeWorkRemotely RSS Feed (Global Remote Tech Jobs)
// https://weworkremotely.com/categories/remote-programming-jobs.rss
// ==========================================
async function fetchWeWorkRemotelyJobs() {
  console.log('🔍 Checking WeWorkRemotely (RSS)...');
  const feedUrl = 'https://weworkremotely.com/categories/remote-programming-jobs.rss';
  const { data } = await fetchWithRetry(feedUrl, { timeout: 15000, retries: 1 });

  const $ = cheerio.load(data);
  const items = $('item').toArray();
  if (items.length === 0) throw new Error('unexpected RSS response');

  let found = 0;
  for (const el of items) {
    const rawTitle = $(el).find('title').first().text().trim();
    const guid = $(el).find('guid').first().text().trim();
    // cheerio treats <link> as an empty tag in HTML mode, so the guid URL is the safe link
    const link = guid || $(el).find('link').first().text().trim();
    if (!rawTitle || !link) continue;
    found++;

    // Titles look like "Company Name: Job Title"
    const sep = rawTitle.indexOf(': ');
    const company = sep > 0 ? rawTitle.slice(0, sep).trim() : 'Remote Company';
    const title = sep > 0 ? rawTitle.slice(sep + 2).trim() : rawTitle;
    const region = $(el).find('region').first().text().trim();
    const category = $(el).find('category').first().text().trim();
    const description = stripHtml($(el).find('description').first().text());

    await processNewJob({
      id: `wwr_${guid || link}`,
      source: 'WeWorkRemotely',
      title,
      company,
      location: region ? `Remote (${region})` : 'Remote (Worldwide)',
      link,
      tags: category,
      description,
    });
  }
  return found;
}

// ==========================================
// Source 1: LinkedIn (Posted in last 1 hour - Egypt)
// ==========================================
async function fetchLinkedInJobs() {
  console.log('🔍 Checking LinkedIn (Last 1 hour - Egypt)...');
  const searchQueries = [
    'Junior Frontend Developer',
    'Junior Full Stack Developer',
    'React Developer',
    'Next.js Developer',
    'Node.js Developer',
    'AI Automation Engineer'
  ];
  let found = 0;
  let lastError = null;

  for (const query of searchQueries) {
    try {
      const url = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${encodeURIComponent(
        query
      )}&location=Egypt&f_TPR=r3600&start=0`;

      const { data } = await fetchWithRetry(url, { timeout: 12000, retries: 2 });

      const $ = cheerio.load(data);
      const cards = $('li').toArray();

      for (const el of cards) {
        const rawLink = $(el).find('a.base-card__full-link').attr('href');
        const cleanLink = rawLink ? rawLink.split('?')[0].trim() : null;
        const title = $(el).find('h3.base-search-card__title').text().trim();
        const company = $(el).find('h4.base-search-card__subtitle').text().trim() || 'Not specified';
        const location = $(el).find('span.job-search-card__location').text().trim() || 'Egypt';

        if (cleanLink && title) {
          found++;
          await processNewJob({
            id: cleanLink,
            source: 'LinkedIn',
            title,
            company,
            location,
            link: cleanLink,
          });
        }
      }
      await sleep(1500 + Math.random() * 1000);
    } catch (err) {
      lastError = err.message;
      console.error(`⚠️ Temporary LinkedIn error (${query}):`, err.message);
    }
  }

  if (found === 0 && lastError) throw new Error(lastError);
  return found;
}

// ==========================================
// Source 2: Working Nomads Public API (Global Remote Jobs)
// https://www.workingnomads.com/api/exposed_jobs/
// ==========================================
async function fetchWorkingNomadsJobs() {
  console.log('🔍 Checking Working Nomads API...');
  const { data } = await fetchWithRetry('https://www.workingnomads.com/api/exposed_jobs/', {
    timeout: 15000,
    retries: 1,
    extraHeaders: { Accept: 'application/json' },
  });

  if (!Array.isArray(data)) throw new Error('unexpected API response');

  let found = 0;
  for (const item of data) {
    if (!item.title || !item.url) continue;
    found++;
    const tagsText = [item.category_name || '', item.tags || '']
      .filter(Boolean)
      .join(' ');

    await processNewJob({
      id: `workingnomads_${item.url}`,
      source: 'Working Nomads',
      title: item.title,
      company: item.company_name || 'Remote Company',
      location: item.location ? `Remote (${item.location})` : 'Remote (Worldwide)',
      link: item.url,
      tags: tagsText,
      description: stripHtml(item.description || ''),
    });
  }
  return found;
}

// ==========================================
// Source 3: RemoteOK Public API (Global Remote Jobs)
// ==========================================
async function fetchRemoteOKJobs() {
  console.log('🔍 Checking RemoteOK API...');
  const { data } = await fetchWithRetry('https://remoteok.com/api', {
    timeout: 15000,
    retries: 1,
    extraHeaders: { Accept: 'application/json' },
  });

  if (!Array.isArray(data)) throw new Error('unexpected API response');

  const jobs = data.slice(1, 40);
  let found = 0;

  for (const item of jobs) {
    if (!item.id || !item.position || !item.url) continue;
    found++;
    const tagsText = Array.isArray(item.tags) ? item.tags.join(' ') : '';
    let salary = '';
    if (item.salary_max) {
      salary = `$${item.salary_min || item.salary_max}-$${item.salary_max} per year`;
    } else if (item.salary_min) {
      salary = `$${item.salary_min} per year`;
    }

    await processNewJob({
      id: `remoteok_${item.id}`,
      source: 'RemoteOK',
      title: item.position,
      company: item.company || 'Remote Company',
      location: item.location ? `Remote (${item.location})` : 'Remote (Worldwide)',
      link: item.url,
      tags: tagsText,
      salary,
      description: stripHtml(item.description || ''),
    });
  }
  return found;
}

// ==========================================
// Source 4: Arbeitnow Public API (Remote / Tech Jobs)
// ==========================================
async function fetchArbeitnowJobs() {
  console.log('🔍 Checking Arbeitnow API...');
  const { data } = await fetchWithRetry('https://www.arbeitnow.com/api/job-board-api', {
    timeout: 15000,
    retries: 1,
  });

  if (!data || !Array.isArray(data.data)) throw new Error('unexpected API response');

  const recentJobs = data.data.slice(0, 40);
  let found = 0;
  for (const item of recentJobs) {
    if (!item.title || !item.url || !item.slug) continue;
    found++;
    if (!item.remote) continue;

    const tagsText = Array.isArray(item.tags) ? item.tags.join(' ') : '';
    await processNewJob({
      id: `arbeitnow_${item.slug}`,
      source: 'Arbeitnow',
      title: item.title,
      company: item.company_name || 'Tech Company',
      location: `Remote (${item.location || 'Global'})`,
      link: item.url,
      tags: tagsText,
      description: stripHtml(item.description || ''),
    });
  }
  return found;
}

// ==========================================
// Source 6: Remotive Public API (Global Remote Jobs)
// ==========================================
async function fetchRemotiveJobs() {
  console.log('🔍 Checking Remotive API...');
  const { data } = await fetchWithRetry('https://remotive.com/api/remote-jobs?limit=50', {
    timeout: 15000,
    retries: 1,
    extraHeaders: { Accept: 'application/json' },
  });

  if (!data || !Array.isArray(data.jobs)) throw new Error('unexpected API response');

  let found = 0;
  for (const item of data.jobs) {
    if (!item.id || !item.title || !item.url) continue;
    found++;
    const tagsText = [
      ...(Array.isArray(item.tags) ? item.tags : []),
      item.category || '',
    ]
      .filter(Boolean)
      .join(' ');

    await processNewJob({
      id: `remotive_${item.id}`,
      source: 'Remotive',
      title: item.title,
      company: item.company_name || 'Remote Company',
      location: item.candidate_required_location
        ? `Remote (${item.candidate_required_location})`
        : 'Remote (Worldwide)',
      link: item.url,
      tags: tagsText,
      salary: item.salary || '',
      description: stripHtml(item.description || ''),
    });
  }
  return found;
}

// ==========================================
// Source 7: Jobicy Public API (Global Remote Jobs)
// ==========================================
async function fetchJobicyJobs() {
  console.log('🔍 Checking Jobicy API...');
  const { data } = await fetchWithRetry('https://jobicy.com/api/v2/remote-jobs?count=50', {
    timeout: 15000,
    retries: 1,
    extraHeaders: { Accept: 'application/json' },
  });

  if (!data || !Array.isArray(data.jobs)) throw new Error('unexpected API response');

  let found = 0;
  for (const item of data.jobs) {
    if (!item.id || !item.jobTitle || !item.url) continue;
    found++;
    const tagsText = [
      ...(Array.isArray(item.jobIndustry) ? item.jobIndustry : []),
      ...(Array.isArray(item.jobType) ? item.jobType : []),
      item.jobLevel || '',
    ]
      .filter(Boolean)
      .join(' ');

    let salary = '';
    if (item.annualSalaryMin || item.annualSalaryMax) {
      const currency = item.salaryCurrency || 'USD';
      salary = `${currency} ${item.annualSalaryMin || ''}-${item.annualSalaryMax || ''} per year`
        .replace(/\s+/g, ' ')
        .trim();
    }

    await processNewJob({
      id: `jobicy_${item.id}`,
      source: 'Jobicy',
      title: item.jobTitle,
      company: item.companyName || 'Remote Company',
      location: item.jobGeo ? `Remote (${item.jobGeo})` : 'Remote (Worldwide)',
      link: item.url,
      tags: tagsText,
      salary,
      description: stripHtml(item.jobDescription || item.jobExcerpt || ''),
    });
  }
  return found;
}

// ==========================================
// Source 8: Himalayas Public API (Global Remote Jobs)
// ==========================================
async function fetchHimalayasJobs() {
  console.log('🔍 Checking Himalayas API...');
  const { data } = await fetchWithRetry('https://himalayas.app/jobs/api?limit=50', {
    timeout: 15000,
    retries: 1,
    extraHeaders: { Accept: 'application/json' },
  });

  if (!data || !Array.isArray(data.jobs)) throw new Error('unexpected API response');

  let found = 0;
  for (const item of data.jobs) {
    const link = item.applicationLink || item.guid;
    if (!item.title || !link) continue;
    found++;

    const restrictions = Array.isArray(item.locationRestrictions) ? item.locationRestrictions : [];
    let location = 'Remote (Worldwide)';
    if (restrictions.length > 0 && restrictions.length < 10) {
      location = `Remote (${restrictions.slice(0, 5).join(', ')}${restrictions.length > 5 ? ', ...' : ''})`;
    } else if (restrictions.length >= 10) {
      location = 'Remote (Multiple countries)';
    }

    const tagsText = [
      ...(Array.isArray(item.categories) ? item.categories : []),
      ...(Array.isArray(item.seniority) ? item.seniority : []),
    ]
      .filter(Boolean)
      .join(' ');

    let salary = '';
    if (item.minSalary || item.maxSalary) {
      const currency = item.currency || 'USD';
      salary = `${currency} ${item.minSalary || ''}-${item.maxSalary || ''} per ${item.salaryPeriod || 'year'}`
        .replace(/\s+/g, ' ')
        .trim();
    }

    await processNewJob({
      id: `himalayas_${item.guid || link}`,
      source: 'Himalayas',
      title: item.title,
      company: item.companyName || 'Remote Company',
      location,
      link,
      tags: tagsText,
      salary,
      description: stripHtml(item.description || item.excerpt || ''),
    });
  }
  return found;
}

// Persist seen_jobs.json atomically (write to .tmp then rename) so a crash
// never corrupts the dedup file or loses newly-seen job IDs.
// Keep the newest IDs when the list is too long, so recent jobs are never
// forgotten and re-alerted.
function trimSeenJobs(list, max = MAX_SEEN_ITEMS) {
  const unique = [...new Set(list)];
  return unique.length > max ? unique.slice(-max) : unique;
}

function saveSeenJobs() {
  seenJobs = trimSeenJobs(seenJobs);
  const tmp = `${SEEN_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(seenJobs, null, 2), 'utf-8');
  fs.renameSync(tmp, SEEN_FILE);
}

// ==========================================
// SOURCE HEALTH - detect silent failures
// ==========================================
// Track how many cycles in a row each source failed, so the user gets a
// Telegram warning when LinkedIn/Wuzzuf break or all sources return nothing.
function updateSourceHealth(healthState, name, { ok, found = 0, error = null } = {}) {
  healthState.sources = healthState.sources || {};
  const now = new Date().toISOString();
  const prev = healthState.sources[name] || { failures: 0 };

  if (ok) {
    healthState.sources[name] = { failures: 0, lastOk: now, lastFound: found };
    return { failures: 0, shouldAlert: false };
  }

  const failures = (prev.failures || 0) + 1;
  healthState.sources[name] = {
    failures,
    lastOk: prev.lastOk || null,
    lastFound: found,
    lastError: error || 'no jobs returned',
    lastFailure: now,
  };
  // Alert once when the failure streak reaches the threshold
  return { failures, shouldAlert: failures === SOURCE_FAILURE_THRESHOLD };
}

function updateCycleHealth(healthState, totalFound) {
  if (totalFound > 0) {
    healthState.allEmptyCycles = 0;
    return false;
  }
  healthState.allEmptyCycles = (healthState.allEmptyCycles || 0) + 1;
  return healthState.allEmptyCycles === SOURCE_FAILURE_THRESHOLD;
}

// True when every source of the cycle returned an error
function allSourcesFailed(results) {
  return Array.isArray(results) && results.length > 0 && results.every((r) => Boolean(r.error));
}

function saveHealth() {
  try {
    const tmp = `${HEALTH_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(health, null, 2), 'utf-8');
    fs.renameSync(tmp, HEALTH_FILE);
  } catch (err) {
    console.error('⚠️ Could not save source_health.json:', err.message);
  }
}

// Run a single source with full isolation: one source failing must never
// stop the others. Saves seen_jobs and health after every source.
async function runSource(name, fn) {
  const before = new Set(seenJobs);
  let found = 0;
  let error = null;
  try {
    found = (await fn()) || 0;
    if (found === 0) error = 'no jobs returned';
  } catch (err) {
    error = err.message;
    console.error(`⚠️ [${name}] source failed:`, err.message);
  }

  await saveSeenJobs();
  const added = seenJobs.filter((id) => !before.has(id)).length;
  console.log(
    `   [${name}] ${error ? 'FAILED' : 'OK'} (${found} jobs from source), +${added} new seen records (total ${seenJobs.length})`
  );

  const healthResult = updateSourceHealth(health, name, { ok: !error, found, error });
  saveHealth();
  return { found, error, failures: healthResult.failures, shouldAlert: healthResult.shouldAlert };
}

// Pure helpers exported for unit testing (index.test.js)
export {
  scoreJob,
  meetsSalaryRequirement,
  isMatchingJob,
  parseSalaryToMonthlyUSD,
  escapeHtml,
  trimSeenJobs,
  containsWord,
  stripHtml,
  truncateText,
  jobDedupeKey,
  isEligibleJob,
  extractSalaryFromText,
  parseSalary,
  updateSourceHealth,
  updateCycleHealth,
  allSourcesFailed,
};

// ==========================================
// Main Execution
// ==========================================
async function main() {
  console.log('🚀 Starting job search cycle...');

  // Order matters: fastest/most reliable first
  const sources = [
    ['RemoteOK API', fetchRemoteOKJobs],
    ['Arbeitnow API', fetchArbeitnowJobs],
    ['Remotive API', fetchRemotiveJobs],
    ['Jobicy API', fetchJobicyJobs],
    ['Himalayas API', fetchHimalayasJobs],
    ['WeWorkRemotely RSS', fetchWeWorkRemotelyJobs],
    ['LinkedIn (Egypt)', fetchLinkedInJobs],
    ['Working Nomads API', fetchWorkingNomadsJobs],
  ];

  const results = [];
  let totalFound = 0;
  for (const [name, fn] of sources) {
    const result = await runSource(name, fn);
    results.push({ ...result, name });
    totalFound += result.found;

    if (result.shouldAlert) {
      await sendSystemAlert(
        `⚠️ <b>Job source problem</b>\n\n` +
          `<b>Source:</b> ${escapeHtml(name)}\n` +
          `<b>Failed cycles in a row:</b> ${result.failures}\n` +
          `<b>Last error:</b> ${escapeHtml(result.error || 'no jobs returned')}\n\n` +
          `Check the GitHub Actions logs.`
      );
    }
  }

  const allFailed = allSourcesFailed(results);
  const allEmpty = updateCycleHealth(health, totalFound);
  saveHealth();
  if (allFailed) {
    const lines = results.map((r) => `- ${r.name}: ${r.error}`).join('\n');
    await sendSystemAlert(
      `⚠️ <b>All job sources failed</b>\n\n` +
        `All ${results.length} sources failed in this run:\n` +
        `${escapeHtml(lines)}\n\n` +
        `Check the GitHub Actions logs.`
    );
  } else if (allEmpty) {
    await sendSystemAlert(
      `⚠️ <b>All job sources failed</b>\n\n` +
        `No source returned any jobs for ${health.allEmptyCycles} cycles in a row.\n` +
        `Check the GitHub Actions logs.`
    );
  }

  console.log(
    `🏁 Search completed. Alerts sent this cycle: ${jobsAlerted}. Total seen records: ${seenJobs.length}.`
  );
}

// Send one test message with the same Telegram sender used for job alerts.
// Does not fetch jobs and does not change state files.
async function runTelegramTest() {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.error('❌ TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is missing. Check your .env file.');
    process.exitCode = 1;
    return;
  }
  console.log('📨 Sending test message to Telegram...');
  const sent = await postTelegramMessage(
    `✅ <b>Test message</b>\n\n` +
      `The job hunter bot can send messages to this chat.\n` +
      `Time: ${new Date().toISOString()}`
  );
  if (sent) {
    console.log('✅ Test message sent. Check your Telegram chat.');
  } else {
    console.error('❌ Could not send the test message. Check TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.');
    process.exitCode = 1;
  }
}

// Only run the scraper when executed directly (node index.js), not when imported by tests
const isMain = Boolean(process.argv[1] && process.argv[1].toLowerCase().endsWith('index.js'));
if (isMain && process.env.NODE_ENV !== 'test') {
  if (process.argv.includes('--test-telegram')) {
    runTelegramTest().catch((err) => {
      console.error('💥 Telegram test failed:', err.message);
      process.exitCode = 1;
    });
  } else {
    main().catch(async (err) => {
      console.error('💥 Unhandled error in job search cycle:', err.message);
      try {
        saveSeenJobs();
      } catch (saveErr) {
        console.error('⚠️ Could not save seen_jobs.json after error:', saveErr.message);
      }
      saveHealth();
      await sendSystemAlert(
        `💥 <b>Job hunter run failed</b>\n\n` +
          `<b>Error:</b> ${escapeHtml(err.message)}\n\n` +
          `Check the GitHub Actions logs.`
      );
    });
  }
}