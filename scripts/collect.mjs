// Reads the test runs of my projects from GitHub Actions and writes them to one file for the page.
//   GITHUB_TOKEN=... node scripts/collect.mjs --out projects.json [--before old.json] [--always]
// PROJECTS_TOKEN is optional: with it the private projects named below are read too, and of those
// only names of workflows, jobs and steps, results, times and links are written.
// What was read before is not asked for again. A project GitHub doesn't answer for keeps what it had.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const P = createRequire(import.meta.url)('../js/projects.js');

export const OWNER = 'JadenB9';
export const PRIVATE = ['j4den', 'netmap', 'planfortwo'];
// Where a project can be opened, when its page on GitHub doesn't say
export const PAGES = {
  'AI-Day-Trader': 'https://j4den.com/trader', Apartments: 'https://j4den.com/apartments/', Assembly: 'https://j4den.com/assembly/',
  CanvasApp: 'https://j4den.com/projects/canvasapp', ClashIdleGame: 'https://j4den.com/clashidle/', customls: 'https://j4den.com/projects/customls',
  ERdiagrams: 'https://j4den.com/erdiagram/', 'langide-web': 'https://j4den.com/langide/', microlm: 'https://j4den.com/projects/microlm',
  mode: 'https://j4den.com/projects/mode', 'mode-terminal': 'https://j4den.com/projects/mode', ncloutline: 'https://j4den.com/NCLtest',
  NeuralNet: 'https://j4den.com/projects/neuralnet', projectmaker: 'https://j4den.com/projects/projectmaker', RustBibleLookup: 'https://j4den.com/projects/rustbible',
  'student-planner': 'https://j4den.com/scheduling', testbench: 'https://j4den.com/testbench/',
  j4den: 'https://j4den.com/', netmap: 'https://j4den.com/netmap/', planfortwo: 'https://planfortwo.j4den.com/',
};
const QUIET = 3 * 3600e3;   // with nothing new, the file is written again after this long

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** ask(path) for one token. Tries again after a timeout or a 5xx; when GitHub says the hour's
 *  requests are used up, every later question fails at once instead of waiting. */
export function asker(token, { fetch = globalThis.fetch, pause = wait, timeout = 15000 } = {}) {
  const state = { count: 0, spent: false };
  const ask = async (path) => {
    for (let attempt = 0; ; attempt++) {
      if (state.spent) throw Object.assign(new Error('no requests left this hour'), { status: 429 });
      state.count++;
      let res = null, why = '';
      try {
        res = await fetch('https://api.github.com' + path, {
          headers: { accept: 'application/vnd.github+json', 'user-agent': 'testbench-collect', ...(token ? { authorization: `Bearer ${token}` } : {}) },
          signal: AbortSignal.timeout(timeout),
        });
        if (res.ok) return await res.json();
        why = `status ${res.status}`;
      } catch (e) { why = e.name === 'TimeoutError' ? 'no answer in time' : e.message; res = null; }
      const limited = res && (res.status === 429 || (res.status === 403 && (res.headers.get('x-ratelimit-remaining') === '0' || res.headers.get('retry-after'))));
      if (limited) state.spent = true;
      if (limited || (res && res.status < 500) || attempt >= 2) throw Object.assign(new Error(why), { status: res ? res.status : 0 });
      await pause(1000 * 3 ** attempt);
    }
  };
  return Object.assign(ask, { state });
}

/** The projects to read: every public repository of the owner, and the named private ones if
 *  there is a token for them. */
async function listProjects(ask, askPrivate, before, log) {
  const list = [];
  for (let page = 1; page <= 5; page++) {
    const got = await ask(`/users/${OWNER}/repos?type=owner&per_page=100&page=${page}`);
    for (const r of got) if (!r.private && !r.archived) list.push({ owner: OWNER, name: r.name, branch: r.default_branch, page: PAGES[r.name] || r.homepage || '', private: false });
    if (got.length < 100) break;
  }
  if (!askPrivate) return list;
  for (const name of PRIVATE.filter((n) => !list.some((r) => r.name === n))) {
    try {
      const r = await askPrivate(`/repos/${OWNER}/${name}`);
      list.push({ owner: OWNER, name, branch: r.default_branch, page: PAGES[name] || '', private: r.private !== false });
    } catch (e) {
      // a token that ran out must not make a project disappear without a word
      log(`${name}: ${e.message}, kept as it was`);
      if (before.has(name)) list.push({ name, stale: true });
    }
  }
  return list;
}

const withoutTimes = (file) => JSON.stringify({ ...file, checked: '', projects: file.projects.map((p) => ({ ...p, readAt: '' })) });

/** Returns the new file, or null when there is nothing worth writing. */
export async function collect({ ask, askPrivate = null, before = null, always = false, now = new Date(), log = console.log }) {
  const time = now.toISOString().replace(/\.\d+Z$/, 'Z');
  const old = new Map(((before && before.version === 1 && before.projects) || []).map((p) => [p.name, p]));
  let list;
  try { list = await listProjects(ask, askPrivate, old, log); } catch (e) { log(`The list of projects: ${e.message}. Nothing was written.`); return null; }

  const done = [], queue = list.slice();
  let read = 0;
  const one = async (meta) => {
    const had = old.get(meta.name);
    if (meta.stale) return void done.push(had);
    try {
      const p = await P.readProject(meta.private ? askPrivate : ask, meta, had ? P.unpack(had) : null);
      read++;
      if (!p) return;
      const known = new Set(had ? had.runs.map((r) => `${r.id}/${r.a || 1}`) : []);
      const fresh = p.runs.filter((r) => !known.has(`${r.id}/${r.attempt}`)).length;
      log(`${meta.name}: ${p.runs.length} runs, ${fresh} new${p.failing.length ? ', FAILING' : ''}${p.updates.length ? `, ${p.updates.length} updates open` : ''}`);
      done.push(P.pack({ ...p, readAt: time }));
    } catch (e) {
      log(`${meta.name}: ${e.message}${had ? ', kept as it was' : ''}`);
      // a public copy from before must not stand in for a project that is private now
      if (had && !!had.private === meta.private) done.push(had);
    }
  };
  await Promise.all(Array.from({ length: 5 }, async () => { while (queue.length) await one(queue.shift()); }));
  if (!read || !done.length) { log('No project could be read. Nothing was written.'); return null; }

  done.sort((a, b) => a.name.localeCompare(b.name, 'en'));
  const file = { version: 1, owner: OWNER, checked: time, projects: done };
  if (!always && before && before.version === 1 && withoutTimes(before) === withoutTimes(file) && now - Date.parse(before.checked) < QUIET) {
    log('Nothing new since the last time.');
    return null;
  }
  return file;
}

async function main() {
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : ''; };
  const out = arg('--out');
  if (!out) throw new Error('Say where to write: --out projects.json');
  let before = null;
  if (arg('--before') && existsSync(arg('--before'))) {
    try { before = JSON.parse(readFileSync(arg('--before'), 'utf8')); } catch { console.log('The file from before is damaged, so everything is read again.'); }
  }
  const ask = asker(process.env.GITHUB_TOKEN);
  const askPrivate = process.env.PROJECTS_TOKEN ? asker(process.env.PROJECTS_TOKEN) : null;
  const file = await collect({ ask, askPrivate, before, always: process.argv.includes('--always') });
  if (file) writeFileSync(out, JSON.stringify(file) + '\n');
  console.log(`${ask.state.count + (askPrivate ? askPrivate.state.count : 0)} requests${file ? `, ${Math.round(JSON.stringify(file).length / 1024)} KB` : ''}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${!!file}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main().catch((e) => {
    // Nobody wants a mail every hour. The page says when its results are old, and a push shows it in red.
    console.log(`::warning::${e.message}`);
    if (process.env.GITHUB_EVENT_NAME !== 'schedule') process.exitCode = 1;
  });
}
