import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  scoreJob,
  meetsSalaryRequirement,
  isMatchingJob,
  parseSalaryToMonthlyUSD,
  escapeHtml,
  trimSeenJobs,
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

test('meetsSalaryRequirement passes explicit salary above minimum', (t) => {
  assert.ok(meetsSalaryRequirement({ salary: '$2000', company: 'X' }), '$2000 >= 1500 should pass');
  assert.ok(
    !meetsSalaryRequirement({ salary: '$1000', company: 'X' }),
    '$1000 < 1500 should fail'
  );
});

test('meetsSalaryRequirement does not reject jobs with no stated salary', (t) => {
  // Most postings don't list a salary; they should pass through to priority scoring
  assert.ok(meetsSalaryRequirement({ company: 'Startup', location: 'Remote' }), 'no salary should pass');
  assert.ok(meetsSalaryRequirement({}), 'empty job should pass');
});

test('meetsSalaryRequirement passes high-salary companies even without salary', (t) => {
  assert.ok(meetsSalaryRequirement({ company: 'Google', salary: '' }), 'google should pass');
  assert.ok(meetsSalaryRequirement({ company: 'Amazon' }), 'amazon should pass');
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

test('meetsSalaryRequirement checks salary from description too', (t) => {
  assert.ok(meetsSalaryRequirement({ description: 'Salary: $2500 per month' }));
  assert.ok(!meetsSalaryRequirement({ description: 'Salary: $800 per month' }));
});

test('trimSeenJobs removes duplicates and keeps the newest entries', (t) => {
  assert.deepStrictEqual(trimSeenJobs(['a', 'b', 'a', 'c'], 10), ['a', 'b', 'c']);
  assert.deepStrictEqual(trimSeenJobs(['1', '2', '3', '4'], 2), ['3', '4']);
});
