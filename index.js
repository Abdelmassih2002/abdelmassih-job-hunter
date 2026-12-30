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
const MAX_SEEN_ITEMS = 500;

// 1. Target Keywords (Tailored to your stack)
// FAST TRACK KEYWORDS - Priority for quick job matching
const DEFAULT_INCLUDE_KEYWORDS = [
  // Primary - what you want
  'frontend', 'react', 'next.js', 'nextjs', 'fullstack', 'full-stack',
  'typescript', 'javascript', 'ai automation', 'ai agent',
  'junior', 'entry level', 'jr', 'juniors',

  // High response rate - companies hire fast
  'senior frontend would train', 'learn react', 'mentor provided',
  'training program', 'on-the-job training', 'bootcamp grad',
  'portfolio reviewed', 'take-home project',

  // Remote work - your priority
  'remote Egypt', 'remote worldwide', 'fully remote',

  // Fast hiring - startups and scale-ups
  'hiring fast', 'immediate start', 'join our team'
];

// Override via INCLUDE_KEYWORDS env var (comma-separated), e.g. from .env / GitHub secrets
const INCLUDE_KEYWORDS = parseEnvList('INCLUDE_KEYWORDS', DEFAULT_INCLUDE_KEYWORDS);

// 2. Strict Exclusion List (Seniority & Unwanted Roles)
// EXCLUDE_KEYWORDS - filter OUT to find Junior/Entry-level FAST
const DEFAULT_EXCLUDE_KEYWORDS = [
  // Too senior - skip these entirely
  'senior', 'sr.', 'sr ', 'staff', 'principal', 'director',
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

// Rotating User-Agents to reduce bot-block (LinkedIn/Wuzzuf) and rate-limit (429) hits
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

// ==========================================
// SALARY FILTERING -help you get good salary
// ==========================================
// Minimum salary in USD per month to accept a job
// Set to 0 if you're flexible (recommended for juniors starting)
// Override via MIN_MONTHLY_SALARY_USD env var
const MIN_MONTHLY_SALARY_USD = parseEnvNumber('MIN_MONTHLY_SALARY_USD', 1500);

// Minimum priority score needed to send a Telegram alert
const MIN_PRIORITY_SCORE = parseEnvNumber('MIN_PRIORITY_SCORE', 30);

// Approximate EGP per USD for salary text given in Egyptian pounds
const EGP_PER_USD = 50;

// Convert salary string to monthly USD (rough estimation)
// Understands monthly / annual / hourly periods, ranges, "k" suffixes and EGP.
// Returns null if no number can be parsed.
function parseSalaryToMonthlyUSD(salaryText) {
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

  // Currency conversion
  if (/\begp\b|£/.test(text)) {
    amount /= EGP_PER_USD;
  }

  return amount;
}

// Check if job meets minimum salary requirement
function meetsSalaryRequirement(job) {
  // If no minimum set, everyone passes
  if (MIN_MONTHLY_SALARY_USD === 0) return true;

  // Check various salary fields for an explicit salary
  const salaryFields = [
    job.salary,
    job.description
  ];

  let foundExplicitSalary = false;
  for (const field of salaryFields) {
    const parsed = parseSalaryToMonthlyUSD(field || '');
    if (parsed !== null) {
      foundExplicitSalary = true;
      // An explicit salary that meets the minimum → pass
      if (parsed >= MIN_MONTHLY_SALARY_USD) {
        return true;
      }
    }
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

// Match job title and tags against target criteria
function isMatchingJob(title, extraText = '') {
  const combined = `${title} ${extraText}`.toLowerCase();
  const titleLower = title.toLowerCase();

  const hasExcluded = EXCLUDE_KEYWORDS.some((badWord) => titleLower.includes(badWord));
  if (hasExcluded) return false;

  const hasIncluded = INCLUDE_KEYWORDS.some((goodWord) => combined.includes(goodWord));
  return hasIncluded;
}

// Send alert to Telegram with Priority Score
async function sendTelegramAlert(job) {
  if (!BOT_TOKEN || !CHAT_ID) {
    console.log('ℹ️ Dry-run mode (Telegram credentials missing):', job.title, '-', job.company);
    return;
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

  const message =
    `${badge}\n\n` +
    `🚀 <b>New Job Opportunity (${escapeHtml(job.source)})</b>\n\n` +
    `💼 <b>Role:</b> ${title}\n` +
    `🏢 <b>Company:</b> ${company}\n` +
    `📍 <b>Location / Type:</b> ${location}\n\n` +
    `🎯 <b>Priority Score:</b> ${priorityScore}/100` +
    (link ? `\n\n<a href="${link}">Apply Directly</a>` : '');

  // Retry once on transient failure (network error or Telegram 429)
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
      console.log(`✅ Sent [Score:${priorityScore}]: [${job.source}] ${job.title} @ ${job.company}`);
      await sleep(1200);
      return true;
    } catch (error) {
      const status = error.response && error.response.status;
      const canRetry = attempt === 0 && (!status || status === 429 || status >= 500);
      if (canRetry) {
        await sleep(1500);
        continue;
      }
      console.error(`❌ Failed to send Telegram alert (${job.title}):`, error.message);
      return false;
    }
  }
  return false;
}

// Deduplicate and process new job
async function processNewJob(job) {
  if (!job.id || !job.title || !job.link) return;
  if (seenJobs.includes(job.id)) return;
  if (!isMatchingJob(job.title, job.tags || '')) return;

  // Salary filter: only reject when the job states a salary below your minimum.
  // Most postings don't state one, so we let those through (the priority score ranks them).
  if (!meetsSalaryRequirement(job)) {
    console.log(`💰 Skipped (salary below ${MIN_MONTHLY_SALARY_USD}$): [${job.source}] ${job.title}`);
    seenJobs.push(job.id);
    return;
  }

  // Add priority score to job for tracking
  job.priorityScore = scoreJob(job);

  // Only send alert for decent priority jobs (score >= MIN_PRIORITY_SCORE)
  // This reduces noise and focuses on good opportunities
  if (job.priorityScore < MIN_PRIORITY_SCORE) {
    console.log(`ℹ️ Skipped (low priority ${job.priorityScore}): [${job.source}] ${job.title} @ ${job.company}`);
    seenJobs.push(job.id);
    return;
  }

  // Mark as seen only after a successful alert (or dry-run).
  // If sending fails, the job is retried on the next cycle.
  const sent = await sendTelegramAlert(job);
  if (sent) {
    jobsAlerted++;
    seenJobs.push(job.id);
  } else {
    console.error(`⚠️ Alert not sent, will retry next cycle: [${job.source}] ${job.title}`);
  }
}

// Utility: sleep for ms milliseconds
function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ==========================================
// Source 5: StackOverflow Jobs RSS Feed (Tech Jobs)
// https://stackoverflow.com/jobs/feed
// ==========================================
async function fetchStackOverflowJobs() {
  console.log('🔍 Checking StackOverflow Jobs (RSS)...');
  try {
    const feeds = [
      'https://stackoverflow.com/jobs/feed?q=react',
      'https://stackoverflow.com/jobs/feed?q=javascript',
      'https://stackoverflow.com/jobs/feed?q=typescript',
      'https://stackoverflow.com/jobs/feed?q=fullstack',
      'https://stackoverflow.com/jobs/feed?q=remote',
    ];

    for (const feedUrl of feeds) {
      try {
        const { data } = await fetchWithRetry(feedUrl, { timeout: 15000, retries: 2 });

        const $ = cheerio.load(data);
        const items = $('item').toArray();

        for (const el of items) {
          const title = $(el).find('title').text().trim();
          const link = $(el).find('link').text().trim();
          const companyMatch = $(el).find('author').text().trim();
          const company = companyMatch || 'Company';
          const location =
            $(el).find('span.location').text().trim() ||
            $(el).find('location').text().trim() ||
            $(el).find('region').text().trim() ||
            'Remote';
          const tags = $(el)
            .find('category')
            .toArray()
            .map((c) => $(c).text().trim())
            .filter(Boolean)
            .join(' ');

          if (link && title) {
            await processNewJob({
              id: link,
              source: 'StackOverflow',
              title,
              company,
              location,
              link,
              tags,
            });
          }
        }
        await sleep(500);
      } catch (feedErr) {
        // Continue with other feeds
      }
    }
  } catch (err) {
    console.error('⚠️ StackOverflow Jobs error:', err.message);
  }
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
      console.error(`⚠️ Temporary LinkedIn error (${query}):`, err.message);
    }
  }
}

// ==========================================
// Source 2: Wuzzuf (Latest Tech Jobs in Egypt)
// ==========================================
async function fetchWuzzufJobs() {
  console.log('🔍 Checking Wuzzuf...');
  const wuzzufUrls = [
    'https://wuzzuf.net/search/jobs/?q=frontend&a=hpb',
    'https://wuzzuf.net/search/jobs/?q=react&a=hpb',
    'https://wuzzuf.net/search/jobs/?q=full%20stack&a=hpb',
    'https://wuzzuf.net/search/jobs/?q=javascript&a=hpb'
  ];

  for (const url of wuzzufUrls) {
    try {
      const { data } = await fetchWithRetry(url, { timeout: 12000, retries: 2 });

      const $ = cheerio.load(data);
      const jobCards = $('div.css-1gatmva').toArray();

      for (const el of jobCards) {
        const titleAnchor = $(el).find('h2.css-m604qf a');
        const title = titleAnchor.text().trim();
        const href = titleAnchor.attr('href');
        const fullLink = href
          ? href.startsWith('http')
            ? href.split('?')[0]
            : `https://wuzzuf.net${href.split('?')[0]}`
          : null;
        const company = $(el).find('a.css-17s97q8').text().replace(/-/g, '').trim() || 'Company on Wuzzuf';
        const location = $(el).find('span.css-5wys0k').text().trim() || 'Cairo, Egypt';
        const workType = $(el).find('span.css-1ve4b75').text().trim();

        if (fullLink && title) {
          await processNewJob({
            id: fullLink,
            source: 'Wuzzuf',
            title,
            company,
            location: workType ? `${location} (${workType})` : location,
            link: fullLink,
          });
        }
      }
      await sleep(800);
    } catch (err) {
      console.error('⚠️ Temporary Wuzzuf error:', err.message);
    }
  }
}

// ==========================================
// Source 3: RemoteOK Public API (Global Remote Jobs)
// ==========================================
async function fetchRemoteOKJobs() {
  console.log('🔍 Checking RemoteOK API...');
  try {
    const { data } = await fetchWithRetry('https://remoteok.com/api', {
      timeout: 15000,
      retries: 1,
      extraHeaders: { Accept: 'application/json' },
    });

    if (!Array.isArray(data)) return;

    const jobs = data.slice(1, 40);

    for (const item of jobs) {
      if (!item.id || !item.position || !item.url) continue;
      const tagsText = Array.isArray(item.tags) ? item.tags.join(' ') : '';

      await processNewJob({
        id: `remoteok_${item.id}`,
        source: 'RemoteOK',
        title: item.position,
        company: item.company || 'Remote Company',
        location: item.location ? `Remote (${item.location})` : 'Remote (Worldwide)',
        link: item.url,
        tags: tagsText,
      });
    }
  } catch (err) {
    console.error('⚠️ Temporary RemoteOK error:', err.message);
  }
}

// ==========================================
// Source 4: Arbeitnow Public API (Remote / Tech Jobs)
// ==========================================
async function fetchArbeitnowJobs() {
  console.log('🔍 Checking Arbeitnow API...');
  try {
    const { data } = await fetchWithRetry('https://www.arbeitnow.com/api/job-board-api', {
      timeout: 15000,
      retries: 1,
    });

    if (!data || !Array.isArray(data.data)) return;

    const recentJobs = data.data.slice(0, 40);
    for (const item of recentJobs) {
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
      });
    }
  } catch (err) {
    console.error('⚠️ Temporary Arbeitnow error:', err.message);
  }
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

// Run a single source with full isolation: one source failing must never
// stop the others. Saves seen_jobs after every source so progress is durable.
async function runSource(name, fn) {
  const before = new Set(seenJobs);
  try {
    await fn();
  } catch (err) {
    console.error(`⚠️ [${name}] source failed:`, err.message);
  }
  await saveSeenJobs();
  const added = seenJobs.filter((id) => !before.has(id)).length;
  console.log(`   [${name}] +${added} new seen jobs (running total ${seenJobs.length})`);
}

// Pure helpers exported for unit testing (index.test.js)
export {
  scoreJob,
  meetsSalaryRequirement,
  isMatchingJob,
  parseSalaryToMonthlyUSD,
  escapeHtml,
  trimSeenJobs,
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
    ['StackOverflow RSS', fetchStackOverflowJobs],
    ['LinkedIn (Egypt)', fetchLinkedInJobs],
    ['Wuzzuf (Egypt)', fetchWuzzufJobs],
  ];

  for (const [name, fn] of sources) {
    await runSource(name, fn);
  }

  console.log(
    `🏁 Search completed. Alerts sent this cycle: ${jobsAlerted}. Total seen records: ${seenJobs.length}.`
  );
}

// Only run the scraper when executed directly (node index.js), not when imported by tests
const isMain = Boolean(process.argv[1] && process.argv[1].toLowerCase().endsWith('index.js'));
if (isMain && process.env.NODE_ENV !== 'test') {
  main().catch((err) => {
    console.error('💥 Unhandled error in job search cycle:', err.message);
    try {
      saveSeenJobs();
    } catch (saveErr) {
      console.error('⚠️ Could not save seen_jobs.json after error:', saveErr.message);
    }
  });
}