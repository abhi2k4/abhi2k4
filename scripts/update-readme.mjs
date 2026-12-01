// Refreshes the self-hosted parts of the profile README:
//   - assets/pulse-{light,dark}.svg  weekly contributions for the last 52 weeks
//   - <!-- ACTIVITY:START/END -->     latest public activity
//   - <!-- LAST_UPDATED:START/END --> timestamp
// No dependencies. Needs GITHUB_TOKEN (the default Actions token is enough).

import { readFileSync, writeFileSync } from "node:fs";

const USER = process.env.GH_USER || "abhi2k4";
const TOKEN = process.env.GITHUB_TOKEN;
if (!TOKEN) throw new Error("GITHUB_TOKEN is required");

const headers = {
  Authorization: `Bearer ${TOKEN}`,
  "User-Agent": "profile-readme-updater",
  Accept: "application/vnd.github+json",
};

async function gql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers,
    body: JSON.stringify({ query, variables }),
  });
  const json = await res.json();
  if (json.errors) throw new Error(JSON.stringify(json.errors));
  return json.data;
}

async function rest(path) {
  const res = await fetch(`https://api.github.com${path}`, { headers });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

// ---------- contribution pulse ----------

const { user } = await gql(
  `query($login: String!) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks { contributionDays { date contributionCount } }
        }
      }
    }
  }`,
  { login: USER },
);

const cal = user.contributionsCollection.contributionCalendar;
const weeks = cal.weeks.slice(-52).map((w) => ({
  start: w.contributionDays[0].date,
  count: w.contributionDays.reduce((n, d) => n + d.contributionCount, 0),
}));

const days = cal.weeks.flatMap((w) => w.contributionDays);
const activeDays = days.filter((d) => d.contributionCount > 0).length;
let streak = 0;
for (let i = days.length - 1; i >= 0; i--) {
  if (days[i].contributionCount > 0) streak++;
  else if (i === days.length - 1) continue; // today may not have activity yet
  else break;
}
const best = weeks.reduce((a, b) => (b.count > a.count ? b : a), weeks[0]);

const themes = {
  light: { bg: "#F2EDE4", fg: "#141210", sub: "#5E5850", grid: "#E2D9C9", bar: "#2F3CF5", hot: "#FF5A36" },
  dark: { bg: "#141210", fg: "#F2EDE4", sub: "#A39B8F", grid: "#26231F", bar: "#5B66FF", hot: "#FF5A36" },
};

const W = 1200, H = 300, padL = 56, padR = 56, chartTop = 120, chartBottom = 250;
const max = Math.max(1, ...weeks.map((w) => w.count));
const step = (W - padL - padR) / weeks.length;
const barW = Math.max(4, step - 6);
const fmtDate = (iso) =>
  new Date(iso + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function pulse(t) {
  const bars = weeks
    .map((w, i) => {
      const h = w.count ? Math.max(4, ((chartBottom - chartTop) * w.count) / max) : 2;
      const x = padL + i * step + (step - barW) / 2;
      const y = chartBottom - h;
      const fill = w === best ? t.hot : t.bar;
      const o = w.count ? 0.5 + 0.5 * (w.count / max) : 0.25;
      return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${w.count ? fill : t.grid}" fill-opacity="${w === best ? 1 : o.toFixed(2)}"><title>Week of ${fmtDate(w.start)}: ${w.count}</title></rect>`;
    })
    .join("");

  // month labels at the first week of each month
  let last = "";
  const months = weeks
    .map((w, i) => {
      const m = new Date(w.start + "T00:00:00Z").toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
      if (m === last) return "";
      last = m;
      return i === 0 ? "" : `<text x="${(padL + i * step).toFixed(1)}" y="${chartBottom + 26}" class="m" font-size="12" fill="${t.sub}">${m}</text>`;
    })
    .join("");

  const stat = (x, value, label) =>
    `<text x="${x}" y="72" class="d" font-size="40" font-weight="800" letter-spacing="-1.2" fill="${t.fg}">${esc(value)}</text>` +
    `<text x="${x}" y="96" class="d" font-size="15" fill="${t.sub}">${esc(label)}</text>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="${cal.totalContributions} contributions in the last year">
<style>.d{font-family:"Helvetica Neue",Helvetica,Arial,sans-serif}.m{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}</style>
<rect width="${W}" height="${H}" rx="20" fill="${t.bg}"/>
${stat(padL, cal.totalContributions.toLocaleString("en-US"), "contributions in the last year")}
${stat(400, activeDays, "days with activity")}
${stat(640, streak ? `${streak}d` : "0d", "current streak")}
${stat(860, best.count, `busiest week, ${fmtDate(best.start)}`)}
<line x1="${padL}" y1="${chartBottom + 0.5}" x2="${W - padR}" y2="${chartBottom + 0.5}" stroke="${t.grid}"/>
${bars}
${months}
</svg>`;
}

for (const [name, t] of Object.entries(themes)) writeFileSync(`assets/pulse-${name}.svg`, pulse(t));

// ---------- recent activity ----------

const events = await rest(`/users/${USER}/events/public?per_page=100`);
const repoLink = (full) => `[${full.split("/")[1]}](https://github.com/${full})`;
const when = (iso) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

const lines = [];
const seen = new Set();
for (const e of events) {
  const repo = e.repo.name;
  const p = e.payload || {};
  let text = null;
  let key = `${e.type}:${repo}`;
  switch (e.type) {
    case "PushEvent":
      text = `Pushed to ${repoLink(repo)}`;
      break;
    case "PullRequestEvent": {
      // the events feed trims pull_request; fetch the PR for title + merged state
      const n = p.number ?? p.pull_request?.number;
      if (!n || !["opened", "closed"].includes(p.action)) break;
      const pr = await rest(`/repos/${repo}/pulls/${n}`).catch(() => null);
      if (p.action === "closed" && !pr?.merged_at) break;
      const verb = p.action === "opened" ? "Opened" : "Merged";
      text = `${verb} [#${n}](https://github.com/${repo}/pull/${n}) in ${repoLink(repo)}${pr?.title ? `: ${esc(pr.title)}` : ""}`;
      key += `:${n}:${p.action}`;
      break;
    }
    case "CreateEvent":
      if (p.ref_type === "repository") text = `Created ${repoLink(repo)}`;
      break;
    case "ReleaseEvent":
      if (p.action === "published") {
        text = `Released [${esc(p.release.tag_name)}](https://github.com/${repo}/releases/tag/${encodeURIComponent(p.release.tag_name)}) of ${repoLink(repo)}`;
        key += `:${p.release.tag_name}`;
      }
      break;
    case "IssuesEvent":
      if (p.action === "opened") {
        text = `Opened issue [#${p.issue.number}](https://github.com/${repo}/issues/${p.issue.number}) in ${repoLink(repo)}`;
        key += `:${p.issue.number}`;
      }
      break;
    case "PublicEvent":
      text = `Open-sourced ${repoLink(repo)}`;
      break;
  }
  if (!text || seen.has(key)) continue;
  seen.add(key);
  lines.push(`- <sub>${when(e.created_at)}</sub>&nbsp; ${text}`);
  if (lines.length === 6) break;
}

const activity = lines.length
  ? lines.join("\n")
  : "_Quiet week in public. Probably deep in something private._";

// ---------- banner (live: real grid + what I'm deep in) ----------

const twoWeeksAgo = Date.now() - 14 * 864e5;
const repoHeat = {};
for (const e of events) {
  if (new Date(e.created_at).getTime() < twoWeeksAgo) continue;
  if (!["PushEvent", "PullRequestEvent", "CreateEvent", "ReleaseEvent"].includes(e.type)) continue;
  repoHeat[e.repo.name] = (repoHeat[e.repo.name] || 0) + 1;
}
const focus = Object.entries(repoHeat).sort((a, b) => b[1] - a[1])[0]?.[0]?.split("/")[1];

const GW = 20; // weeks shown in the banner grid
const recent = cal.weeks.slice(-GW);
const recentDays = recent.flatMap((w) => w.contributionDays);
const recentTotal = recentDays.reduce((n, d) => n + d.contributionCount, 0);
const today = days[days.length - 1].date;
const levels = (() => {
  const nz = recentDays.map((d) => d.contributionCount).filter(Boolean).sort((a, b) => a - b);
  const q = (p) => nz[Math.floor(p * (nz.length - 1))] ?? 1;
  const [q1, q2, q3] = [q(0.25), q(0.5), q(0.75)];
  return (c) => (c === 0 ? 0 : c <= q1 ? 1 : c <= q2 ? 2 : c <= q3 ? 3 : 4);
})();
const refreshed = new Date().toLocaleString("en-US", {
  month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata",
});

const bannerThemes = {
  light: { bg: "#F2EDE4", fg: "#141210", sub: "#5E5850", line: "#D9D0C0", cell: "#2F3CF5", empty: "#E5DCCB", scan: "#FFFFFF", stampInk: "#141210" },
  dark: { bg: "#141210", fg: "#F2EDE4", sub: "#A39B8F", line: "#2A2724", cell: "#6A74FF", empty: "#211F1B", scan: "#FFFFFF", stampInk: "#141210" },
};

function banner(t) {
  const BW = 1200, BH = 360;
  const size = 16, gap = 4, gx = BW - 56 - GW * (size + gap) + gap, gy = 92;
  const op = [1, 0.3, 0.52, 0.76, 1];
  const cells = recent
    .map((w, c) =>
      w.contributionDays
        .map((d) => {
          const r = new Date(d.date + "T00:00:00Z").getUTCDay();
          const x = gx + c * (size + gap), y = gy + r * (size + gap);
          const lvl = levels(d.contributionCount);
          if (d.date === today) {
            return lvl
              ? `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="4" fill="#FF5A36"/>`
              : `<rect x="${x + 1}" y="${y + 1}" width="${size - 2}" height="${size - 2}" rx="3.5" fill="none" stroke="#FF5A36" stroke-width="2"/>`;
          }
          return `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="4" fill="${lvl ? t.cell : t.empty}" fill-opacity="${op[lvl]}"><title>${d.date}: ${d.contributionCount}</title></rect>`;
        })
        .join(""),
    )
    .join("");
  const gridW = GW * (size + gap) - gap, gridH = 7 * (size + gap) - gap;
  const firstMonth = fmtDate(recent[0].contributionDays[0].date);

  // stamp: slightly tilted, overlapping the grid's lower-left corner
  const stamp = `<g transform="translate(${gx - 34} ${gy + gridH + 4}) rotate(-5)">
<rect width="214" height="40" rx="6" fill="#FF5A36"/>
<text x="16" y="26" class="m" font-size="14" font-weight="600" fill="${t.stampInk}">open to full-time roles</text></g>`;

  const now = focus
    ? `<tspan fill="${t.sub}">lately deep in </tspan><tspan fill="${t.fg}" font-weight="700">${esc(focus)}</tspan>`
    : `<tspan fill="${t.sub}">heads down on something private</tspan>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${BW}" height="${BH}" viewBox="0 0 ${BW} ${BH}" role="img" aria-label="Abhishek Thormothe, software engineer. ${recentTotal} contributions in the last ${GW} weeks.">
<defs>
<clipPath id="gc"><rect x="${gx}" y="${gy}" width="${gridW}" height="${gridH}"/></clipPath>
<linearGradient id="sg" x1="0" x2="1"><stop offset="0" stop-color="${t.scan}" stop-opacity="0"/><stop offset=".5" stop-color="${t.scan}" stop-opacity=".55"/><stop offset="1" stop-color="${t.scan}" stop-opacity="0"/></linearGradient>
</defs>
<style>
.d{font-family:"Helvetica Neue",Helvetica,Arial,sans-serif}
.m{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.scan{opacity:0}
@media (prefers-reduced-motion:no-preference){.scan{animation:sweep 1.8s cubic-bezier(.6,0,.3,1) .4s 1 both}}
@keyframes sweep{0%{opacity:1;transform:translateX(-90px)}90%{opacity:1}100%{opacity:0;transform:translateX(${gridW + 90}px)}}
</style>
<rect width="${BW}" height="${BH}" rx="22" fill="${t.bg}"/>
<text x="58" y="74" class="m" font-size="14" fill="${t.sub}">~/abhi2k4</text>
<text x="54" y="160" class="d" font-size="84" font-weight="800" letter-spacing="-3.5" fill="${t.fg}">Abhishek</text>
<text x="54" y="240" class="d" font-size="84" font-weight="800" letter-spacing="-3.5" fill="${t.fg}">Thormothe<tspan fill="${t.cell}">.</tspan></text>
<text x="58" y="282" class="d" font-size="22" font-weight="500" fill="${t.sub}">I build backend, data and AI systems that survive the demo.</text>
<g>${cells}</g>
<g clip-path="url(#gc)"><rect class="scan" x="${gx}" y="${gy}" width="90" height="${gridH}" fill="url(#sg)"/></g>
<text x="${gx + gridW}" y="74" class="m" font-size="12" fill="${t.sub}" text-anchor="end">${recentTotal} contributions since ${firstMonth}</text>
${stamp}
<line x1="56" y1="312" x2="${BW - 56}" y2="312" stroke="${t.line}"/>
<text x="58" y="338" class="m" font-size="14">${now}</text>
<text x="${BW - 56}" y="338" class="m" font-size="14" fill="${t.sub}" text-anchor="end">Mumbai, IN · refreshed ${esc(refreshed)} IST</text>
</svg>`;
}

for (const [name, t] of Object.entries(bannerThemes)) writeFileSync(`assets/banner-${name}.svg`, banner(t));

// ---------- write README ----------

const replaceBlock = (src, tag, body) => {
  const re = new RegExp(`(<!-- ${tag}:START -->)[\\s\\S]*?(<!-- ${tag}:END -->)`);
  if (!re.test(src)) throw new Error(`marker ${tag} not found`);
  return src.replace(re, `$1\n${body}\n$2`);
};

const stamp = new Date().toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Kolkata" });
let readme = readFileSync("README.md", "utf8");
readme = replaceBlock(readme, "ACTIVITY", activity);
readme = replaceBlock(readme, "LAST_UPDATED", `<sub>Refreshed automatically · ${stamp}</sub>`);
writeFileSync("README.md", readme);

console.log(`pulse: ${cal.totalContributions} contributions, ${activeDays} active days, streak ${streak}; activity: ${lines.length} items`);
