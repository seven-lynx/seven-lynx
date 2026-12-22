#!/usr/bin/env node
// GitHub profile info box: reads the GitHub GraphQL API once per year of history and
// renders output/profile-stats.svg (languages by bytes, streaks, repos, stars, commits, PRs).
// Usage:
//   node scripts/profile-stats.mjs            (needs GITHUB_TOKEN)
//   node scripts/profile-stats.mjs --check    (offline: card and README are consistent)
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LOGIN = 'seven-lynx';
const OUT = join(ROOT, 'output', 'profile-stats.svg');
const README = join(ROOT, 'README.md');
const CARD_REF = 'output/profile-stats.svg';

const args = process.argv.slice(2);
const CHECK = args.includes('--check');
const token = process.env.GITHUB_TOKEN || '';

const QUERY = `query($login:String!,$from:DateTime!,$to:DateTime!){
  user(login:$login){
    createdAt
    repositories(first:100, ownerAffiliations:OWNER, privacy:PUBLIC, orderBy:{field:STARGAZERS, direction:DESC}){
      totalCount
      nodes{
        stargazerCount
        languages(first:8, orderBy:{field:SIZE, direction:DESC}){ edges{ size node{ name color } } }
      }
    }
    contributionsCollection(from:$from, to:$to){
      totalCommitContributions
      totalPullRequestContributions
      contributionCalendar{ weeks{ contributionDays{ date contributionCount } } }
    }
  }
}`;

function escapeXml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
}

function ymd(d) {
  return d.toISOString().slice(0, 10);
}

async function gql(from, to) {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { Authorization: `bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'seven-lynx-profile-stats' },
    body: JSON.stringify({ query: QUERY, variables: { login: LOGIN, from, to } }),
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const body = await res.json();
  if (body.errors) throw new Error('GraphQL errors: ' + body.errors.map((e) => e.message).join('; '));
  return body.data.user;
}

async function collect() {
  const today = new Date();
  const to = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate(), 23, 59, 59)).toISOString();
  const probe = await gql(new Date(Date.UTC(today.getUTCFullYear(), 0, 1)).toISOString(), to);
  const created = new Date(probe.createdAt);
  let commits = 0;
  let prs = 0;
  const days = new Map();
  for (let y = created.getUTCFullYear(); y <= today.getUTCFullYear(); y += 1) {
    const from = new Date(Date.UTC(y, 0, 1)).toISOString();
    const until = new Date(Date.UTC(y, 11, 31, 23, 59, 59)).toISOString();
    const user = y === today.getUTCFullYear() ? probe : await gql(from, until);
    commits += user.contributionsCollection.totalCommitContributions;
    prs += user.contributionsCollection.totalPullRequestContributions;
    for (const week of user.contributionsCollection.contributionCalendar.weeks) {
      for (const day of week.contributionDays) {
        if (day.contributionCount > 0) days.set(day.date, day.contributionCount);
      }
    }
  }
  const langs = new Map();
  let stars = 0;
  for (const repo of probe.repositories.nodes) {
    stars += repo.stargazerCount || 0;
    for (const edge of repo.languages.edges) {
      const name = edge.node.name;
      const color = edge.node.color || '#8b949e';
      const cur = langs.get(name) || { bytes: 0, color };
      cur.bytes += edge.size;
      langs.set(name, cur);
    }
  }
  const totalBytes = [...langs.values()].reduce((a, b) => a + b.bytes, 0) || 1;
  const topLangs = [...langs.entries()].sort((a, b) => b[1].bytes - a[1].bytes).slice(0, 5);

  // Streaks: walk the days that have contributions.
  const sorted = [...days.keys()].sort();
  let longest = 0;
  let run = 0;
  let prev = '';
  for (const d of sorted) {
    if (prev) {
      const gap = (Date.parse(d) - Date.parse(prev)) / 86400000;
      run = gap === 1 ? run + 1 : 1;
    } else run = 1;
    if (run > longest) longest = run;
    prev = d;
  }
  let current = 0;
  let cursor = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  if (!days.has(ymd(cursor))) cursor = new Date(cursor.getTime() - 86400000);
  while (days.has(ymd(cursor))) {
    current += 1;
    cursor = new Date(cursor.getTime() - 86400000);
  }
  return { repos: probe.repositories.totalCount, stars, commits, prs, topLangs, totalBytes, languages: langs.size, current, longest, today: ymd(today) };
}

function render(s) {
  const W = 480;
  const H = 202;
  const lines = [];
  lines.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="GitHub stats for ${LOGIN}">`);
  lines.push(`  <style>`);
  lines.push(`    .bg{fill:#0d1117}.bd{fill:none;stroke:#30363d;stroke-width:1}`);
  lines.push(`    .t{fill:#c9d1d9;font-family:Segoe UI,Helvetica,Arial,sans-serif}.m{fill:#8b949e;font-family:Segoe UI,Helvetica,Arial,sans-serif}`);
  lines.push(`    .b{font-weight:600}.s{font-size:12px}.n{font-size:20px}.h{font-size:16px}.sm{font-size:10px}`);
  lines.push(`  </style>`);
  lines.push(`  <rect class="bg" x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="8" class="bg"/>`);
  lines.push(`  <rect class="bd" x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="8" fill="none"/>`);
  lines.push(`  <text class="t b h" x="20" y="30">${escapeXml(LOGIN)}</text>`);
  lines.push(`  <text class="m s" x="${W - 20}" y="30" text-anchor="end">updated ${s.today}</text>`);
  const stats = [
    ['Repos', s.repos],
    ['Stars', s.stars],
    ['Commits', s.commits],
    ['PRs', s.prs],
  ];
  stats.forEach(([label, value], i) => {
    const x = 20 + i * 112;
    lines.push(`  <text class="m s" x="${x}" y="58">${label}</text>`);
    lines.push(`  <text class="t b n" x="${x}" y="82">${value}</text>`);
  });
  lines.push(`  <text class="m s" x="20" y="108">Languages (share of public repo bytes)</text>`);
  s.topLangs.forEach(([name, v], i) => {
    const pct = Math.round((1000 * v.bytes) / s.totalBytes) / 10;
    const y = 122 + i * 13;
    const w = Math.max(2, Math.round((210 * v.bytes) / s.totalBytes));
    lines.push(`  <text class="t sm" x="20" y="${y + 8}">${escapeXml(name)}</text>`);
    lines.push(`  <rect x="110" y="${y}" width="${w}" height="8" rx="2" fill="${escapeXml(v.color)}"/>`);
    lines.push(`  <text class="m sm" x="${116 + w}" y="${y + 8}">${pct}%</text>`);
  });
  const sy = 122;
  lines.push(`  <text class="m s" x="360" y="${sy}">Streak</text>`);
  lines.push(`  <text class="t sm" x="360" y="${sy + 16}">current ${s.current} d</text>`);
  lines.push(`  <text class="t sm" x="360" y="${sy + 30}">longest ${s.longest} d</text>`);
  lines.push(`  <text class="m sm" x="360" y="${sy + 44}">${s.languages} languages</text>`);
  lines.push(`</svg>`);
  return lines.join('\n') + '\n';
}

function check() {
  const problems = [];
  if (!existsSync(OUT)) problems.push(`missing ${CARD_REF}`);
  else {
    const svg = readFileSync(OUT, 'utf8');
    if (!svg.startsWith('<svg')) problems.push('card does not start with <svg');
    if (!svg.trimEnd().endsWith('</svg>')) problems.push('card does not end with </svg>');
    if (!svg.includes('aria-label=')) problems.push('card lacks an aria-label');
    for (const label of ['Repos', 'Stars', 'Commits', 'PRs', 'Streak']) {
      if (!svg.includes(`>${label}<`)) problems.push(`card lacks the ${label} label`);
    }
    if (!svg.includes('updated ')) problems.push('card has no updated date');
  }
  if (!existsSync(README)) problems.push('missing README.md');
  else {
    const readme = readFileSync(README, 'utf8');
    if (!readme.includes(CARD_REF)) problems.push(`README does not reference ${CARD_REF}`);
    if (readme.includes('github-stats-extended.vercel.app')) problems.push('README still points at the third-party stats card');
  }
  if (problems.length) {
    for (const p of problems) console.error(`FAIL ${p}`);
    process.exit(1);
  }
  console.log('OK profile stats card present and referenced by README');
}

if (CHECK) {
  check();
} else {
  if (!token) {
    console.error('GITHUB_TOKEN is not set; refusing to fetch stats (use --check for the offline check)');
    process.exit(2);
  }
  const stats = await collect();
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, render(stats), 'utf8');
  console.log(`wrote ${CARD_REF}: ${stats.repos} repos, ${stats.stars} stars, ${stats.commits} commits, ${stats.prs} PRs, streak ${stats.current}/${stats.longest}, ${stats.languages} languages (top ${stats.topLangs.length} drawn)`);
}
