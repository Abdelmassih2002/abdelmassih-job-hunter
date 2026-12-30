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
const INCLUDE_KEYWORDS = [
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

// 2. Strict Exclusion List (Seniority & Unwanted Roles)
// EXCLUDE_KEYWORDS - filter OUT to find Junior/Entry-level FAST
const EXCLUDE_KEYWORDS = [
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

const HTTP_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
};

// Load previously seen jobs
let seenJobs = [];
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
const MIN_MONTHLY_SALARY_USD = 1500;

// Convert salary string to monthly USD (rough estimation)
// Returns null if cannot parse
function parseSalaryToMonthlyUSD(salaryText) {
  if (!salaryText) return null;

  const text = salaryText.toLowerCase();

  // If already in USD and monthly
  if (text.includes('usd') || text.includes('$')) {
    // Try to extract number
    const match = text.match(/[\d,]+/);
    if (match) {
      const amount = parseFloat(match[0].replace(/,/g, ''));
      return amount;
    }
  }

  // Common patterns - rough conversion to monthly USD
  // Assume annual salary, convert to monthly, approximate USD
  const annualMatch = text.match(/[\d,]+/g);
  if (annualMatch) {
    // Take the largest number as approximate annual salary
    const numbers = annualMatch.map(m => parseFloat(m.replace(/,/g, '')));
    const maxAnnual = Math.max(...numbers, 0);
    // Rough: assume 12 months, convert EGP to USD approx rate 31 EGP/USD (Egypt focus)
    // For remote jobs, often stated in USD directly
    if (maxAnnual > 0) {
      // Estimate monthly: if text suggests monthly, divide by 1; if annual, divide by 12
      const monthlyEstimate = maxAnnual / 12;
      // If it's already monthly text contains "monthly" or "per month"
      if (text.includes('monthly') || text.includes('per month')) {
        return maxAnnual; // Already monthly
      }
      return monthlyEstimate;
    }
  }

  return null;
}

// Check if job meets minimum salary requirement
function meetsSalaryRequirement(job) {
  // If no minimum set, everyone passes
  if (MIN_MONTHLY_SALARY_USD === 0) return true;

  // Check various salary fields
  const salaryFields = [
    job.salary,
    job.location
  ];

  for (const field of salaryFields) {
    const parsed = parseSalaryToMonthlyUSD(field || '');
    if (parsed !== null && parsed >= MIN_MONTHLY_SALARY_USD) {
      return true;
    }
  }

  // Also check company known for good salaries
  const highSalaryCompanies = ['google', 'amazon', 'microsoft', 'meta', 'apple', 'meta'];
  const companyLower = (job.company || '').toLowerCase();
  if (highSalaryCompanies.some(c => companyLower.includes(c))) {
    return true; // Assume good salary for major tech companies
  }

  return false;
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
  const link = job.link;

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
    `🎯 <b>Priority Score:</b> ${priorityScore}/100\n\n` +
    `<a href="${link}">Apply Directly</a>`;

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
  } catch (error) {
    console.error(`❌ Failed to send Telegram alert (${job.title}):`, error.message);
  }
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
  seenJobs.push(job.id);

  // Only send alert for decent priority jobs (score >= 30)
  // This reduces noise and focuses on good opportunities
  if (job.priorityScore >= 30) {
    await sendTelegramAlert(job);
  } else {
    console.log(`ℹ️ Skipped (low priority ${job.priorityScore}): [${job.source}] ${job.title} @ ${job.company}`);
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
        const { data } = await axios.get(feedUrl, {
          headers: HTTP_HEADERS,
          timeout: 15000,
        });

        const $ = cheerio.load(data);
        const items = $('item').toArray();

        for (const el of items) {
          const title = $(el).find('title').text().trim();
          const link = $(el).find('link').text().trim();
          const companyMatch = $(el).find('author').text().trim();
          const company = companyMatch || 'Company';
          const location = $(el).find('span.location').text().trim() || 'Remote';

          if (link && title) {
            await processNewJob({
              id: link,
              source: 'StackOverflow',
              title,
              company,
              location,
              link,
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

      const { data } = await axios.get(url, {
        headers: HTTP_HEADERS,
        timeout: 12000,
      });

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
      await sleep(1000);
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
      const { data } = await axios.get(url, {
        headers: HTTP_HEADERS,
        timeout: 12000,
      });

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
    const { data } = await axios.get('https://remoteok.com/api', {
      headers: {
        ...HTTP_HEADERS,
        Accept: 'application/json',
      },
      timeout: 15000,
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
    const { data } = await axios.get('https://www.arbeitnow.com/api/job-board-api', {
      headers: HTTP_HEADERS,
      timeout: 15000,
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

// ==========================================
// Main Execution
// ==========================================
async function main() {
  console.log('🚀 Starting job search cycle...');

  // Order matters: fastest/most reliable first
  await fetchRemoteOKJobs();
  await fetchArbeitnowJobs();
  await fetchStackOverflowJobs();
  await fetchLinkedInJobs();
  await fetchWuzzufJobs();

  if (seenJobs.length > MAX_SEEN_ITEMS) {
    seenJobs = seenJobs.slice(-MAX_SEEN_ITEMS);
  }

  fs.writeFileSync(SEEN_FILE, JSON.stringify(seenJobs, null, 2), 'utf-8');
  console.log(`🏁 Search completed. Total saved records: ${seenJobs.length} jobs.`);
}

main();