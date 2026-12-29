// The collector against made-up answers from GitHub. Run with `node --test`.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { asker, collect } from '../scripts/collect.mjs';

const P = createRequire(import.meta.url)('../js/projects.js');
const NOW = new Date('2026-12-29T07:17:00Z');
const at = (day, h = 5) => `2026-12-${String(day).padStart(2, '0')}T0${h}:00:00Z`;

let id = 1000;
/** One run the way /actions/runs lists it. Newest last here; the fake API turns it around. */
const run = (o) => ({ id: ++id, run_number: o.n, name: 'CI', path: '.github/workflows/ci.yml', workflow_id: 7, event: 'push', head_branch: 'main', head_sha: 'abcdef0123456789', status: 'completed',
  conclusion: 'success', run_attempt: 1, run_started_at: o.day, updated_at: o.day.replace(':00:00Z', ':01:30Z'), head_commit: { message: `Change ${o.n}\n\nmore`, author: { name: 'Somebody' } }, display_title: `Change ${o.n}`, actor: { login: 'JadenB9' }, ...o });
const step = (name, conclusion = 'success') => ({ name, conclusion, started_at: at(1), completed_at: at(1).replace(':00Z', ':04Z') });
const jobs = (r, { fails = /failure|timed_out/.test(r.conclusion) ? 'Run npm test' : '', name = 'test' } = {}) => ({ jobs: [{ id: r.id * 10, name, conclusion: fails ? 'failure' : 'success', started_at: r.run_started_at, completed_at: r.run_started_at.replace(':00:00Z', ':01:10Z'),
  steps: [step('Set up job'), step('Run actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1'), step('Run npm test', fails === 'Run npm test' ? 'failure' : 'success'), step('Run npm run build', fails ? 'skipped' : 'success'), step('Post Run actions/checkout@3d3c42e'), step('Complete job')] }] });

/** A GitHub with the given repositories. `calls` lists what was asked. */
function github(repos, over = {}) {
  const calls = [];
  const ask = async (path) => {
    calls.push(path);
    for (const [part, answer] of Object.entries(over)) if (path.includes(part)) { const a = typeof answer === 'function' ? answer(path) : answer; if (a instanceof Error) throw a; if (a) return a; }
    if (path.startsWith('/users/')) return Object.entries(repos).filter(([, r]) => !r.private).map(([name]) => ({ name, private: false, archived: false, default_branch: 'main', homepage: '' }));
    const m = /^\/repos\/JadenB9\/([^/]+)(.*)$/.exec(path), repo = m && repos[m[1]];
    if (!repo) throw Object.assign(new Error('status 404'), { status: 404 });
    const rest = m[2], runs = repo.runs.slice().reverse();
    if (!rest) return { name: m[1], private: !!repo.private, default_branch: 'main' };
    if (rest.startsWith('/actions/workflows?')) return { workflows: repo.workflows || [{ id: 7, name: 'CI', path: '.github/workflows/ci.yml', state: 'active' }, { id: 8, name: 'Merge updates', path: '.github/workflows/merge-updates.yml', state: 'active' }, { id: 9, name: 'Dependabot Updates', path: 'dynamic/dependabot/dependabot-updates', state: 'active' }] };
    if (rest.startsWith('/actions/workflows/')) return { workflow_runs: runs.filter((r) => rest.includes(`/${r.workflow_id}/`) && r.head_branch === 'main').slice(0, 10) };
    if (rest.startsWith('/actions/runs?head_sha=')) return { workflow_runs: runs.filter((r) => rest.includes(r.head_sha)) };
    if (rest.startsWith('/actions/runs?')) { const page = Number(/page=(\d+)$/.exec(rest)[1]); return { workflow_runs: runs.slice((page - 1) * 100, page * 100) }; }
    if (rest.startsWith('/pulls')) return repo.pulls || [];
    if (rest.startsWith('/check-runs')) return repo.said || [{ annotation_level: 'failure', path: '.github', start_line: 5, message: 'Process completed with exit code 1.' }];
    const j = /^\/actions\/runs\/(\d+)(\/attempts\/\d+)?\/jobs/.exec(rest);
    const r = repo.runs.find((x) => x.id === Number(j[1]));
    return jobs(r, j[2] ? { fails: 'Run npm test' } : repo.jobs);
  };
  return Object.assign(ask, { calls });
}
const go = (ask, more = {}) => collect({ ask, now: NOW, log: () => {}, ...more });
const one = (file, name) => P.unpack(file.projects.find((p) => p.name === name));

test('a project passes, and noise is left out', async () => {
  const ask = github({ shop: { runs: [run({ n: 1, day: at(20) }), run({ n: 2, day: at(21), event: 'dynamic', path: 'dynamic/dependabot/x', name: 'npm in /. - Update #1' }), run({ n: 3, day: at(22), name: 'Merge updates', path: '.github/workflows/merge-updates.yml' }),
    run({ n: 4, day: at(23), conclusion: 'skipped' }), run({ n: 5, day: at(24), status: 'in_progress', conclusion: null })] }, empty: { runs: [], workflows: [] } });
  const file = await go(ask);
  assert.deepEqual(file.projects.map((p) => p.name), ['shop'], 'a repository without workflows is left out');
  const shop = one(file, 'shop');
  assert.deepEqual(shop.runs.map((r) => r.n), [1]);
  assert.deepEqual(shop.failing, []);
  const [job] = shop.runs[0].jobs;
  assert.deepEqual(job.steps.map((s) => s.name), ['Run actions/checkout', 'Run npm test', 'Run npm run build']);
  assert.equal(shop.runs[0].secs, 70, 'from the first job to the last');
  assert.equal(shop.runs[0].title, 'Change 1');
  assert.equal(file.checked, '2026-12-29T07:17:00Z');
});

test('failing since the first run of the unbroken row', async () => {
  const file = await go(github({ shop: { runs: [run({ n: 1, day: at(10), conclusion: 'failure' }), run({ n: 2, day: at(18) }), run({ n: 3, day: at(22), conclusion: 'failure' }), run({ n: 4, day: at(23), conclusion: 'cancelled' }), run({ n: 5, day: at(24), conclusion: 'timed_out' }), run({ n: 6, day: at(25), conclusion: 'cancelled' })],
    said: [{ annotation_level: 'warning', message: 'old' }, { annotation_level: 'failure', path: '.github', message: 'Process completed with exit code 1.' }, { annotation_level: 'failure', path: 'src/cart.ts', start_line: 7, title: 'adds up', message: '\u001b[31mexpected 3\u001b[0m' }, { annotation_level: 'failure', path: 'src/cart.ts', start_line: 7, title: 'adds up', message: 'expected 3 again' }] } }));
  const shop = one(file, 'shop');
  assert.deepEqual(shop.failing, [{ workflow: 'CI', job: 'test', step: 'Run npm test', since: at(22), sure: true, run: shop.runs.find((r) => r.n === 5).id }]);
  assert.deepEqual(shop.runs.find((r) => r.n === 3).jobs[0].errors, [{ text: 'expected 3', title: 'adds up', file: 'src/cart.ts', line: 7 }], 'one message, without the exit code and the colors');
  assert.equal(P.verdict([shop]).text, '1 of 1 project is failing');
});

test('a red run on a branch or from a fork does not make the project fail', async () => {
  const file = await go(github({ shop: { runs: [run({ n: 1, day: at(20) }), run({ n: 2, day: at(21), head_branch: 'dependabot/npm/x', event: 'pull_request', conclusion: 'failure' }), run({ n: 3, day: at(22), head_branch: 'main', event: 'pull_request', conclusion: 'failure' })] } }));
  assert.deepEqual(one(file, 'shop').failing, []);
});

test('one of two workflows fails; a deleted one no longer counts', async () => {
  const lint = { name: 'Lint', path: '.github/workflows/lint.yml', workflow_id: 11 }, gone = { name: 'Old', path: '.github/workflows/old.yml', workflow_id: 12 };
  const workflows = [{ id: 7, name: 'CI', path: '.github/workflows/ci.yml', state: 'active' }, { id: 11, name: 'Lint', path: '.github/workflows/lint.yml', state: 'active' }, { id: 12, name: 'Old', path: '.github/workflows/old.yml', state: 'disabled_manually' }];
  const file = await go(github({ shop: { workflows, runs: [run({ n: 1, day: at(19), conclusion: 'failure', ...gone }), run({ n: 1, day: at(20), conclusion: 'failure', ...lint }), run({ n: 1, day: at(21) })] } }));
  assert.deepEqual(one(file, 'shop').failing.map((f) => f.workflow), ['Lint']);
});

test('the last run of a quiet workflow is found further back', async () => {
  const lint = { name: 'Weekly', path: '.github/workflows/weekly.yml', workflow_id: 11 };
  const old = run({ n: 4, day: at(1), conclusion: 'failure', ...lint });
  const many = Array.from({ length: 120 }, (_, i) => run({ n: i + 1, day: `2026-12-${10 + Math.floor(i / 10)}T0${i % 10}:00:00Z` }));
  const file = await go(github({ shop: { workflows: [{ id: 7, name: 'CI', path: '.github/workflows/ci.yml', state: 'active' }, { id: 11, name: 'Weekly', path: '.github/workflows/weekly.yml', state: 'active' }], runs: [old, ...many] } }));
  const shop = one(file, 'shop');
  assert.equal(shop.runs.length, 31, 'the last 30 and the quiet one');
  assert.deepEqual(shop.failing.map((f) => [f.workflow, f.since, f.sure]), [['Weekly', at(1), false]]);
});

test('since is carried on when the row of failures is longer than what is kept', async () => {
  const bad = Array.from({ length: 40 }, (_, i) => run({ n: i + 5, day: `2026-12-1${Math.floor(i / 10)}T0${i % 10}:00:00Z`, conclusion: 'failure' }));
  const repo = { shop: { runs: [run({ n: 4, day: at(5) }), ...bad.slice(0, 20)] } };
  const first = await go(github(repo));
  assert.deepEqual([one(first, 'shop').failing[0].since, one(first, 'shop').failing[0].sure], [bad[0].run_started_at, true]);
  repo.shop.runs = [run({ n: 4, day: at(5) }), ...bad];
  const second = await go(github(repo), { before: first });
  assert.equal(one(second, 'shop').runs.length, 30);
  assert.deepEqual([one(second, 'shop').failing[0].since, one(second, 'shop').failing[0].sure], [bad[0].run_started_at, true]);
});

test('a run that passed only at the second try says what failed first, and is read again', async () => {
  const r = run({ n: 2, day: at(21), conclusion: 'failure' });
  const repo = { shop: { runs: [run({ n: 1, day: at(20) }), r] } };
  const first = await go(github(repo));
  assert.equal(one(first, 'shop').failing.length, 1);
  Object.assign(r, { conclusion: 'success', run_attempt: 2, run_started_at: at(21, 6), updated_at: at(21, 6) });
  const ask = github(repo);
  const shop = one(await go(ask, { before: first }), 'shop');
  const last = shop.runs.at(-1);
  assert.deepEqual([last.result, last.attempt, last.tried, shop.failing], ['P', 2, [{ job: 'test', step: 'Run npm test' }], []]);
  assert.deepEqual(P.toBench(shop, 'JadenB9').flaky.map((f) => [f.test, f.retried]), [['Run npm test', 1]]);
});

test('what is known is not asked for again, and nothing new writes nothing for three hours', async () => {
  const repo = { shop: { runs: [run({ n: 1, day: at(20) }), run({ n: 2, day: at(21), conclusion: 'failure' }), run({ n: 3, day: at(22) })] } };
  const first = await go(github(repo));
  const ask = github(repo);
  assert.equal(await go(ask, { before: first, now: new Date(+NOW + 2 * 3600e3) }), null);
  assert.equal(ask.calls.length, 4, ask.calls.join('\n'));
  assert.ok(!ask.calls.some((c) => /jobs|check-runs/.test(c)));
  const later = await go(github(repo), { before: first, now: new Date(+NOW + 4 * 3600e3) });
  assert.equal(later.checked, '2026-12-29T11:17:00Z');
  repo.shop.runs.push(run({ n: 4, day: at(23) }));
  const more = github(repo);
  assert.equal(one(await go(more, { before: first }), 'shop').runs.length, 4);
  assert.equal(more.calls.filter((c) => c.includes('/jobs')).length, 1);
});

test('the first time, when there is no branch for the results yet, they are written without any news', async () => {
  const ask = github({ shop: { runs: [run({ n: 1, day: at(20) })] } });
  const first = await go(ask);
  assert.equal(await go(ask, { before: first }), null);
  assert.ok(await go(ask, { before: first, always: true }));
});

test('updates of Dependabot: one that breaks something, one that passes, one still running', async () => {
  const pr = (n, sha, login = 'dependabot[bot]') => ({ number: n, title: `Bump ${n}`, user: { login }, head: { sha } });
  const mine = (n, sha, o) => run({ n, day: at(22), event: 'pull_request', head_branch: `dependabot/${n}`, head_sha: sha, ...o });
  const file = await go(github({ shop: { pulls: [pr(5, 'aaa'), pr(6, 'bbb'), pr(7, 'ccc'), pr(8, 'ddd', 'JadenB9')],
    runs: [run({ n: 1, day: at(20) }), mine(2, 'aaa', { conclusion: 'failure' }), mine(3, 'bbb', {}), mine(4, 'ccc', { status: 'in_progress', conclusion: null })] } }));
  const shop = one(file, 'shop');
  assert.deepEqual(shop.updates.map((u) => [u.n, u.result, !!u.run]), [[5, 'F', true], [6, 'P', false], [7, '', false]]);
  assert.deepEqual(shop.failing, []);
});

test('private projects: only with a token, and only names, results, times and links', async () => {
  const secret = { private: true, runs: [run({ n: 1, day: at(20), head_branch: 'secret-branch', event: 'pull_request', head_sha: 'feedc0de99999999', head_commit: { message: 'Secret title', author: { name: 'Secret Person' } }, display_title: 'Secret title', actor: { login: 'secret-login' } }),
    run({ n: 2, day: at(21), conclusion: 'failure', head_sha: 'feedc0de99999999', head_commit: { message: 'Secret title' } })],
  said: [{ annotation_level: 'failure', path: 'secret/file.ts', message: 'secret error' }], pulls: [{ number: 5, title: 'Secret update', user: { login: 'dependabot[bot]' }, head: { sha: 'feedc0de99999999', ref: 'secret-branch' } }] };
  const repos = { shop: { runs: [run({ n: 1, day: at(20) })] }, netmap: secret, 'hidden-thing': { private: true, runs: [run({ n: 1, day: at(20) })] } };
  assert.deepEqual((await go(github(repos))).projects.map((p) => p.name), ['shop']);

  const askPrivate = github(repos), lines = [];
  const file = await go(github(repos), { askPrivate, log: (l) => lines.push(l) });
  assert.deepEqual(file.projects.map((p) => p.name), ['netmap', 'shop']);
  const text = JSON.stringify(file) + lines.join('\n');
  assert.ok(!/secret|feedc0de|hidden-thing/i.test(text), text);
  assert.ok(!askPrivate.calls.some((c) => c.includes('check-runs')), 'the error text is not even asked for');
  const p = one(file, 'netmap');
  assert.deepEqual([p.private, p.failing[0].step, p.updates[0].n, p.updates[0].result, p.runs[1].main], [true, 'Run npm test', 5, 'F', true]);
  assert.deepEqual(Object.keys(file.projects[0].runs[1]).sort(), ['at', 'd', 'id', 'jobs', 'm', 'n', 'r', 'w']);

  // later without the secret it goes; with one that ran out it stays as it was
  assert.deepEqual((await go(github(repos), { before: file })).projects.map((x) => x.name), ['shop']);
  const dead = async () => { throw Object.assign(new Error('status 401'), { status: 401 }); };
  const kept = await go(github(repos), { before: file, askPrivate: dead, now: new Date(+NOW + 5 * 3600e3) });
  assert.equal(kept.projects.find((x) => x.name === 'netmap').readAt, '2026-12-29T07:17:00Z');
});

test('a project that was public and is private now disappears', async () => {
  const repos = { shop: { runs: [run({ n: 1, day: at(20) })] }, plan: { runs: [run({ n: 1, day: at(20) })] } };
  const first = await go(github(repos));
  repos.plan.private = true;
  assert.deepEqual((await go(github(repos), { before: first })).projects.map((p) => p.name), ['shop']);
});

test('one project without an answer keeps what it had, and says when that was', async () => {
  const repos = { shop: { runs: [run({ n: 1, day: at(20) })] }, plan: { runs: [run({ n: 1, day: at(20) })] } };
  const first = await go(github(repos));
  repos.shop.runs.push(run({ n: 2, day: at(23), conclusion: 'failure' }));
  repos.plan.runs.push(run({ n: 2, day: at(23), conclusion: 'failure' }));
  const later = new Date(+NOW + 3600e3);
  const file = await go(github(repos, { '/plan/actions/runs?': Object.assign(new Error('status 502'), { status: 502 }) }), { before: first, now: later });
  assert.equal(one(file, 'shop').failing.length, 1);
  assert.deepEqual([one(file, 'plan').runs.length, one(file, 'plan').readAt, file.checked], [1, '2026-12-29T07:17:00Z', '2026-12-29T08:17:00Z']);
});

test('GitHub down: nothing is written and nothing is thrown', async () => {
  const down = async () => { throw Object.assign(new Error('status 503'), { status: 503 }); };
  assert.equal(await go(down), null);
  const repos = { shop: { runs: [run({ n: 1, day: at(20) })] } };
  const first = await go(github(repos));
  assert.equal(await go(github(repos, { '/repos/': Object.assign(new Error('no answer in time'), { status: 0 }) }), { before: first, now: new Date(+NOW + 9 * 3600e3) }), null, 'old results must not look freshly checked');
});

test('asking: again after a 502 and a timeout, never after a 404, and a used-up hour stops at once', async () => {
  const answer = (status, body = {}, headers = {}) => new Response(JSON.stringify(body), { status, headers });
  const list = (...answers) => { const left = answers.slice(); return async () => { const a = left.shift(); if (a instanceof Error) throw a; return a; }; };
  const pause = async () => {};
  const ok = asker('t', { fetch: list(answer(502), Object.assign(new Error('x'), { name: 'TimeoutError' }), answer(200, { fine: 1 })), pause });
  assert.deepEqual([await ok('/a'), ok.state.count], [{ fine: 1 }, 3]);
  const gone = asker('t', { fetch: list(answer(404)), pause });
  await assert.rejects(gone('/a'), { status: 404 });
  assert.equal(gone.state.count, 1);
  const spent = asker('t', { fetch: list(answer(403, {}, { 'x-ratelimit-remaining': '0' })), pause });
  await assert.rejects(spent('/a'), { status: 403 });
  await assert.rejects(spent('/b'), { status: 429 });
  assert.equal(spent.state.count, 1, 'the second question is never sent');
  const never = asker('t', { fetch: list(answer(500), answer(500), answer(500)), pause });
  await assert.rejects(never('/a'), { status: 500 });
});
