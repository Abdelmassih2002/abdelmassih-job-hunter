import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  scoreJob,
  meetsSalaryRequirement,
  isMatchingJob,
  parseSalaryToMonthlyUSD,
  escapeHtml,
  trimSeenJobs,
  containsWord,
  stripHtml,
  jobDedupeKey,
  isEligibleJob,
  extractSalaryFromText,
  parseSalary,
  updateSourceHealth,
  updateCycleHealth,
  allSourcesFailed,
} from './index.js';

test('escapeHtml escapes HTML special characters', (t) => {
  assert.strictEqual(escapeHtml('&'), '&amp;');
  assert.strictEqual(escapeHtml('<'), '&lt;');
  assert.strictEqual(escapeHtml('>'), '&gt;');
  assert.strictEqual(escapeHtml('"'), '&quot;');
  assert.strictEqual(
    escapeHtml('Tom & Jerry <script>alert("x")</script>'),
    'Tom &amp; Jerry &lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;'
  );
  assert.strictEqual(escapeHtml(null), '');
  assert.strictEqual(escapeHtml(undefined), '');
  assert.strictEqual(escapeHtml('plain text'), 'plain text');
});

test('scoreJob returns a value between 0 and 100', (t) => {
  const job = {
    title: 'Junior Frontend Developer',
    company: 'Tech Corp',
    location: 'Remote (Egypt)',
    tags: 'react, javascript',
  };
  const score = scoreJob(job);
  assert.ok(Number.isInteger(score));
  assert.ok(score >= 0 && score <= 100);
});

test('scoreJob rewards remote + junior + core stack', (t) => {
  const base = { title: 'Developer', company: 'X', location: 'Cairo', tags: '' };
  const low = scoreJob(base);

  const high = scoreJob({
    title: 'Junior React Frontend Developer',
    company: 'Google',
    location: 'Fully Remote',
    tags: 'react, next.js, typescript',
  });
  assert.ok(high > low, `expected high=${high} > low=${low}`);
  assert.ok(high >= 60, `expected high priority score, got ${high}`);
});

test('isMatchingJob includes target keywords and excludes unwanted ones', (t) => {
  assert.ok(isMatchingJob('Junior React Developer'), 'junior react should match');
  assert.ok(isMatchingJob('Frontend Intern', 'react'), 'frontend + react tag should match');
  assert.ok(!isMatchingJob('Senior WordPress Developer'), 'wordpress should be excluded');
  assert.ok(!isMatchingJob('Sales Manager'), 'sales/manager should be excluded');
  assert.ok(!isMatchingJob('DevOps Engineer'), 'no include keyword should not match');
  assert.ok(!isMatchingJob('Lead Developer'), 'lead should be excluded');
});

test('isMatchingJob uses whole words and checks exclusions in tags', (t) => {
  assert.ok(!isMatchingJob('Reactive Systems Engineer'), 'react must not match reactive');
  assert.ok(!isMatchingJob('Frontend Developer', 'react sales'), 'excluded word in tags should skip job');
  assert.ok(!isMatchingJob('Senior Frontend Developer'), 'senior should always be excluded');
  assert.ok(isMatchingJob('React Developer'), 'react should match as a whole word');
  assert.ok(isMatchingJob('Frontend Developer', 'react typescript'), 'tags should help matching');
});

test('containsWord matches whole words only', (t) => {
  assert.ok(containsWord('we need a react developer', 'react'));
  assert.ok(!containsWord('reactive systems', 'react'));
  assert.ok(containsWord('next.js developer', 'next.js'));
  assert.ok(!containsWord('', 'react'));
});

test('meetsSalaryRequirement passes explicit salary above minimum', (t) => {
  assert.ok(meetsSalaryRequirement({ salary: '$600 monthly', company: 'X' }), '$600 >= 600 should pass');
  assert.ok(meetsSalaryRequirement({ salary: '$2000', company: 'X' }), '$2000 >= 600 should pass');
  assert.ok(
    !meetsSalaryRequirement({ salary: '$500 monthly', company: 'X' }),
    '$500 < 600 should fail'
  );
});

test('meetsSalaryRequirement uses annual USD equivalent ($7,200/year)', (t) => {
  assert.ok(meetsSalaryRequirement({ salary: '$7200 per year' }), '7200/year = 600/month should pass');
  assert.ok(!meetsSalaryRequirement({ salary: '$6000 per year' }), '6000/year = 500/month should fail');
  assert.ok(meetsSalaryRequirement({ salary: '$84000 per year' }), '84000/year = 7000/month should pass');
});

test('meetsSalaryRequirement does not reject jobs with no stated salary', (t) => {
  assert.ok(meetsSalaryRequirement({ company: 'Startup', location: 'Remote' }), 'no salary should pass');
  assert.ok(meetsSalaryRequirement({}), 'empty job should pass');
});

test('meetsSalaryRequirement passes high-salary companies even without salary', (t) => {
  assert.ok(meetsSalaryRequirement({ company: 'Google', salary: '' }), 'google should pass');
  assert.ok(meetsSalaryRequirement({ company: 'Amazon' }), 'amazon should pass');
});

test('meetsSalaryRequirement uses EGP minimum (15,000/month)', (t) => {
  assert.ok(meetsSalaryRequirement({ salary: '15000 EGP monthly' }), '15000 EGP/month should pass');
  assert.ok(!meetsSalaryRequirement({ salary: '12000 EGP monthly' }), '12000 EGP/month should fail');
  assert.ok(meetsSalaryRequirement({ salary: '180000 EGP per year' }), '180000 EGP/year should pass');
  assert.ok(!meetsSalaryRequirement({ salary: '150000 EGP per year' }), '150000 EGP/year should fail');
});

test('parseSalary detects currency codes and symbols', (t) => {
  assert.deepStrictEqual(parseSalary('3000 AED monthly'), { monthly: 3000, currency: 'AED' });
  assert.deepStrictEqual(parseSalary('€2,500 per month'), { monthly: 2500, currency: 'EUR' });
  assert.deepStrictEqual(parseSalary('£3,000 monthly'), { monthly: 3000, currency: 'GBP' });
  assert.deepStrictEqual(parseSalary('4000 SAR monthly'), { monthly: 4000, currency: 'SAR' });
  assert.deepStrictEqual(parseSalary('15000 EGP monthly'), { monthly: 15000, currency: 'EGP' });
  assert.deepStrictEqual(parseSalary('$2000 monthly'), { monthly: 2000, currency: 'USD' });
});

test('meetsSalaryRequirement converts other currencies to USD', (t) => {
  // AED: ~3.67 AED per USD → 600 USD ≈ 2,202 AED per month
  assert.ok(meetsSalaryRequirement({ salary: '3000 AED monthly' }), '3000 AED (~817 USD) should pass');
  assert.ok(!meetsSalaryRequirement({ salary: '1500 AED monthly' }), '1500 AED (~409 USD) should fail');
  // EUR
  assert.ok(meetsSalaryRequirement({ salary: '€1000 monthly' }), '1000 EUR (~1080 USD) should pass');
  assert.ok(!meetsSalaryRequirement({ salary: '€500 monthly' }), '500 EUR (~540 USD) should fail');
  // GBP
  assert.ok(meetsSalaryRequirement({ salary: '£1000 monthly' }), '1000 GBP (~1270 USD) should pass');
  assert.ok(!meetsSalaryRequirement({ salary: '£300 monthly' }), '300 GBP (~381 USD) should fail');
  // SAR: ~3.75 SAR per USD → 600 USD = 2250 SAR per month
  assert.ok(meetsSalaryRequirement({ salary: '3000 SAR monthly' }), '3000 SAR (~800 USD) should pass');
  assert.ok(!meetsSalaryRequirement({ salary: '1500 SAR monthly' }), '1500 SAR (~400 USD) should fail');
});

test('meetsSalaryRequirement checks salary from description too', (t) => {
  assert.ok(meetsSalaryRequirement({ description: 'Salary: $2500 per month' }));
  assert.ok(!meetsSalaryRequirement({ description: 'Salary: $400 per month' }));
});

test('meetsSalaryRequirement ignores random numbers in description', (t) => {
  assert.ok(
    meetsSalaryRequirement({
      description: 'We have 100 employees and were founded in 2015. Competitive pay.',
    }),
    'team size and year must not be read as salary'
  );
  assert.strictEqual(extractSalaryFromText('Founded in 2015 with 100 people'), null);
});

test('parseSalaryToMonthlyUSD parses common formats', (t) => {
  assert.strictEqual(parseSalaryToMonthlyUSD('$5000'), 5000);
  assert.strictEqual(parseSalaryToMonthlyUSD(null), null);
  assert.strictEqual(parseSalaryToMonthlyUSD(''), null);
  // annual → monthly
  const annual = parseSalaryToMonthlyUSD('80000 annual');
  assert.ok(Math.abs(annual - 80000 / 12) < 0.01, `expected ${80000 / 12}, got ${annual}`);
  // monthly keyword
  assert.strictEqual(parseSalaryToMonthlyUSD('3000 monthly'), 3000);
  // USD annual range -> uses the top of the range, per month
  const range = parseSalaryToMonthlyUSD('$60,000 - $80,000 per year');
  assert.ok(Math.abs(range - 80000 / 12) < 0.01, `expected ${80000 / 12}, got ${range}`);
  // hourly -> monthly (160 hours)
  assert.strictEqual(parseSalaryToMonthlyUSD('$20/hour'), 3200);
  // "k" suffix
  assert.strictEqual(parseSalaryToMonthlyUSD('$1.5k monthly'), 1500);
  // EGP converted to USD (approx 50 EGP/USD)
  assert.ok(Math.abs(parseSalaryToMonthlyUSD('50000 EGP monthly') - 1000) < 0.01);
  // bare large number is treated as annual
  assert.ok(Math.abs(parseSalaryToMonthlyUSD('$60000') - 5000) < 0.01);
});

test('trimSeenJobs removes duplicates and keeps the newest entries', (t) => {
  assert.deepStrictEqual(trimSeenJobs(['a', 'b', 'a', 'c'], 10), ['a', 'b', 'c']);
  assert.deepStrictEqual(trimSeenJobs(['1', '2', '3', '4'], 2), ['3', '4']);
});

test('stripHtml removes tags and decodes entities', (t) => {
  assert.strictEqual(stripHtml('<p>Hello&nbsp;<b>World</b> &amp; more</p>'), 'Hello World & more');
  assert.strictEqual(stripHtml(''), '');
  assert.strictEqual(stripHtml(null), '');
});

test('jobDedupeKey normalizes company and title for cross-source dedupe', (t) => {
  const a = jobDedupeKey({ company: 'Tech Corp.', title: 'Junior React Developer (Remote)' });
  const b = jobDedupeKey({ company: 'tech corp', title: 'junior react developer remote' });
  assert.ok(a);
  assert.strictEqual(a, b);
  assert.notStrictEqual(a, jobDedupeKey({ company: 'Tech Corp', title: 'Frontend Developer' }));
  assert.strictEqual(jobDedupeKey({ company: 'Not specified', title: 'Frontend Developer' }), null);
  assert.strictEqual(jobDedupeKey({ company: 'Company', title: 'Frontend Developer' }), null);
});

test('isEligibleJob rejects on-site and country-restricted jobs', (t) => {
  assert.ok(isEligibleJob({ title: 'Frontend Developer', location: 'Remote (Worldwide)' }));
  assert.ok(isEligibleJob({ title: 'Frontend Developer', location: 'Cairo, Egypt' }));
  assert.ok(isEligibleJob({ title: 'Frontend Developer', location: 'Remote' }));
  assert.ok(!isEligibleJob({ title: 'Frontend Developer', location: 'Remote (USA)' }));
  assert.ok(!isEligibleJob({ title: 'Frontend Developer', location: 'Remote (Germany)' }));
  assert.ok(
    !isEligibleJob({
      title: 'Frontend Developer',
      location: 'Remote',
      description: 'This is an on-site role in Cairo.',
    })
  );
  assert.ok(
    !isEligibleJob({
      title: 'Frontend Developer',
      location: 'Remote',
      description: 'You must be authorized to work in the US.',
    })
  );
  assert.ok(
    !isEligibleJob({
      title: 'Frontend Developer',
      location: 'Remote',
      description: 'Must be based in Europe.',
    })
  );
});

test('updateSourceHealth counts failures and alerts once at threshold', (t) => {
  const state = { sources: {} };
  assert.strictEqual(updateSourceHealth(state, 'A', { ok: true, found: 5 }).shouldAlert, false);
  assert.strictEqual(updateSourceHealth(state, 'A', { ok: false, error: '403' }).shouldAlert, false);
  assert.strictEqual(updateSourceHealth(state, 'A', { ok: false, error: '403' }).shouldAlert, false);
  const third = updateSourceHealth(state, 'A', { ok: false, error: '403' });
  assert.strictEqual(third.failures, 3);
  assert.strictEqual(third.shouldAlert, true);
  assert.strictEqual(state.sources.A.failures, 3);
  assert.strictEqual(updateSourceHealth(state, 'A', { ok: false, error: '403' }).shouldAlert, false);
  const recovered = updateSourceHealth(state, 'A', { ok: true, found: 2 });
  assert.strictEqual(recovered.failures, 0);
  assert.strictEqual(state.sources.A.failures, 0);
});

test('allSourcesFailed is true only when every source has an error', (t) => {
  assert.strictEqual(allSourcesFailed([{ error: '403' }, { error: 'timeout' }]), true);
  assert.strictEqual(allSourcesFailed([{ error: '403' }, { error: null }]), false);
  assert.strictEqual(allSourcesFailed([]), false);
});

test('updateCycleHealth alerts when all sources are empty for 3 cycles', (t) => {
  const state = { allEmptyCycles: 0 };
  assert.strictEqual(updateCycleHealth(state, 0), false);
  assert.strictEqual(updateCycleHealth(state, 0), false);
  assert.strictEqual(updateCycleHealth(state, 0), true);
  assert.strictEqual(state.allEmptyCycles, 3);
  assert.strictEqual(updateCycleHealth(state, 10), false);
  assert.strictEqual(state.allEmptyCycles, 0);
});
