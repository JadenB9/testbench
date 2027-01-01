/* Real projects: what GitHub Actions says about each one, kept in one small file.
   scripts/collect.mjs writes that file every hour. The page reads it, and can ask GitHub
   about one project again. Nothing in here touches the page or the network by itself: the
   caller hands over `ask(path)`, which returns the parsed answer of api.github.com. */
(function (root) {
  "use strict";

  const KEEP = 30;       // runs kept for each project
  const PAGES = 4;       // of 100 runs, before giving up on finding 30 that count

  // P passed, F failed, S skipped, C cancelled
  const LETTER = { success: "P", neutral: "P", failure: "F", timed_out: "F", startup_failure: "F", skipped: "S", cancelled: "C", stale: "C" };

  const firstLine = (s, max) => { const t = String(s || "").split("\n")[0].trim(); return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t; };
  const secsBetween = (a, b) => { const n = Math.round((Date.parse(b) - Date.parse(a)) / 1000); return n > 0 ? n : 0; };
  const oldestFirst = (a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id - b.id);

  // "Run actions/checkout@3d3c42e..." changes its name with every update of the action
  const stepName = (s) => firstLine(String(s || "").replace(/^(Run [\w.-]+\/[\w./-]+)@\S+$/, "$1"), 90);
  const isNoise = (s) => /^(Set up job|Complete job|Post .+)$/.test(s);

  // GitHub's own runs, the workflow that merges updates, and the one that writes this file
  const isOurs = (path, name) => !/^dynamic\//.test(path || "") && !/\/(merge-updates|collect)\.ya?ml/.test(path || "") && name !== "Merge updates";
  const counts = (r) => r.status === "completed" && LETTER[r.conclusion] && r.conclusion !== "skipped" && r.event !== "dynamic" && isOurs(r.path, r.name);

  function readWorkflows(answer) {
    const list = (answer.workflows || []).filter((w) => w.state === "active" && isOurs(w.path, w.name));
    const twice = (name) => list.filter((w) => w.name === name).length > 1;
    return list.map((w) => ({ id: w.id, name: twice(w.name) ? `${w.name} (${w.path.split("/").pop()})` : w.name }));
  }

  function readRun(r, workflows, branch) {
    const known = workflows.find((w) => w.id === r.workflow_id);
    return {
      id: r.id, n: r.run_number, workflow: known ? known.name : r.name || "Workflow",
      // a request from a fork can come from a branch that is also called main
      main: !/^pull_request/.test(r.event) && r.head_branch === branch,
      branch: r.head_branch || "", event: r.event, title: firstLine((r.head_commit && r.head_commit.message) || r.display_title, 120),
      sha: String(r.head_sha || "").slice(0, 7), at: r.run_started_at || r.created_at, secs: secsBetween(r.run_started_at || r.created_at, r.updated_at),
      result: LETTER[r.conclusion], attempt: r.run_attempt || 1, jobs: null,
    };
  }

  function readJobs(answer) {
    return (answer.jobs || []).map((j) => {
      const result = LETTER[j.conclusion] || "S";
      return {
        name: firstLine(j.name, 90), result, secs: result === "S" ? 0 : secsBetween(j.started_at, j.completed_at),
        ...(result === "F" ? { id: j.id } : {}),
        steps: (j.steps || []).filter((s) => !isNoise(s.name) || LETTER[s.conclusion] === "F")
          .map((s) => ({ name: stepName(s.name), result: LETTER[s.conclusion] || "S", secs: secsBetween(s.started_at, s.completed_at) })),
      };
    });
  }

  // From the first job's start to the last one's end, without the wait for a machine.
  // After "Re-run failed jobs" the jobs that passed before are listed with their old times.
  function timeOf(run, answer) {
    const from = Date.parse(run.at) - 5000;
    const ran = (answer.jobs || []).filter((j) => j.conclusion !== "skipped" && j.completed_at && Date.parse(j.started_at) >= from);
    if (!ran.length) return run.secs;
    return Math.round((Math.max(...ran.map((j) => Date.parse(j.completed_at))) - Math.min(...ran.map((j) => Date.parse(j.started_at)))) / 1000);
  }

  const EXIT = /^Process completed with exit code/;
  function readErrors(list) {
    const seen = new Set();
    const all = (Array.isArray(list) ? list : []).filter((a) => a.annotation_level === "failure").map((a) => {
      const text = String(a.message || "").replace(/\u001b\[[\d;]*m/g, "").trim();
      const e = { text: text.length > 700 ? text.slice(0, 699) + "…" : text };
      if (a.title) e.title = firstLine(a.title, 200);
      if (a.path && a.path !== ".github") { e.file = a.path; e.line = a.start_line || 0; }
      return e;
    }).filter((e) => {
      // a test that was tried three times says the same thing three times
      const key = e.title || e.text;
      return key && !seen.has(key) && seen.add(key);
    });
    const real = all.filter((e) => !EXIT.test(e.text));
    return (real.length ? real : all).slice(0, 4);
  }

  /* ── one project ────────────────────────────────────────────── */
  /* meta: { owner, name, branch, private }. before: the same project as it was read last.
     Runs that are known already are not asked for again. Returns null when nothing has run. */
  async function readProject(ask, meta, before, opts) {
    const o = Object.assign({ jobs: KEEP, workflows: null }, opts);
    const at = `/repos/${meta.owner}/${meta.name}`;
    const workflows = o.workflows || readWorkflows(await ask(`${at}/actions/workflows?per_page=100`));
    if (!workflows.length) return null;

    const old = new Map(((before && before.runs) || []).map((r) => [r.id, r]));
    const runs = new Map(old);
    const raw = [];
    let going = 0;
    const take = (list) => list.filter(counts).forEach((r) => {
      const run = readRun(r, workflows, meta.branch), had = old.get(r.id);
      runs.set(r.id, had && had.jobs && had.attempt === run.attempt ? { ...run, secs: had.secs, jobs: had.jobs, ...(had.tried ? { tried: had.tried } : {}) } : run);
    });
    for (let page = 1; page <= PAGES; page++) {
      const list = (await ask(`${at}/actions/runs?per_page=100&page=${page}`)).workflow_runs || [];
      raw.push(...list);
      take(list);
      going += list.filter((r) => r.status !== "completed" && r.event !== "dynamic" && isOurs(r.path, r.name)).length;
      if (list.length < 100 || runs.size >= KEEP || list.some((r) => old.has(r.id))) break;
    }

    const sorted = () => [...runs.values()].sort(oldestFirst);
    const kept = new Set(sorted().slice(-KEEP));
    // a quiet workflow can have its last run on the main branch further back than that
    for (const w of workflows) {
      const last = () => sorted().reverse().find((r) => r.main && r.workflow === w.name && r.result !== "C");
      if (!last() && runs.size && w.id && !o.workflows) {
        take((await ask(`${at}/actions/workflows/${w.id}/runs?branch=${encodeURIComponent(meta.branch)}&status=completed&per_page=10`)).workflow_runs || []);
      }
      if (last()) kept.add(last());
    }
    if (!kept.size) return null;

    let left = o.jobs;
    for (const run of [...kept].sort(oldestFirst).reverse()) {
      if (run.jobs || left-- <= 0) continue;
      const jobs = await ask(`${at}/actions/runs/${run.id}/jobs?per_page=100`);
      run.jobs = readJobs(jobs);
      run.secs = timeOf(run, jobs);
      if (run.attempt > 1 && run.result === "P") {
        const first = readJobs(await ask(`${at}/actions/runs/${run.id}/attempts/${run.attempt - 1}/jobs?per_page=100`));
        const tried = first.filter((j) => j.result === "F").map((j) => ({ job: j.name, step: (j.steps.find((s) => s.result === "F") || {}).name || "" }));
        if (tried.length) run.tried = tried;
      }
      if (meta.private) continue;
      for (const j of run.jobs.filter((x) => x.result === "F")) {
        const errors = readErrors(await ask(`${at}/check-runs/${j.id}/annotations?per_page=50`));
        if (errors.length) j.errors = errors;
      }
    }

    const list = [...kept].sort(oldestFirst);
    const updates = await readUpdates(ask, at, raw, workflows);
    return { name: meta.name, branch: meta.branch, ...(meta.private ? { private: true } : {}), ...(meta.page ? { page: meta.page } : {}),
      workflows, failing: failingOf(list, workflows, before), updates, runs: list, going };
  }

  // Open requests from Dependabot, and whether their own checks passed
  async function readUpdates(ask, at, raw, workflows) {
    const open = (await ask(`${at}/pulls?state=open&per_page=50`)).filter((p) => p.user && p.user.login === "dependabot[bot]");
    const out = [];
    for (const p of open) {
      const mine = (list) => list.filter((r) => r.head_sha === p.head.sha && r.event !== "dynamic" && isOurs(r.path, r.name));
      let list = mine(raw);
      if (!list.length) list = mine((await ask(`${at}/actions/runs?head_sha=${p.head.sha}&per_page=20`)).workflow_runs || []);
      const newest = new Map();
      list.filter(counts).map((r) => readRun(r, workflows, "")).sort(oldestFirst).forEach((r) => newest.set(r.workflow, r));
      const bad = [...newest.values()].find((r) => r.result === "F");
      const waits = list.some((r) => r.status !== "completed");
      out.push({ n: p.number, title: firstLine(p.title, 140), result: bad ? "F" : newest.size && !waits ? "P" : "", ...(bad ? { run: bad.id } : {}) });
    }
    return out;
  }

  /* What fails now: the newest run of each workflow on the main branch, leaving out cancelled
     ones. `since` is the first run of the unbroken row of failures; `sure` is false when that
     row starts before the oldest run that is known. */
  function failingOf(runs, workflows, before) {
    const out = [];
    for (const w of workflows) {
      const mine = runs.filter((r) => r.main && r.workflow === w.name && r.result !== "C").sort(oldestFirst);
      const last = mine[mine.length - 1];
      if (!last || last.result !== "F") continue;
      let i = mine.length - 1;
      while (i > 0 && mine[i - 1].result === "F") i--;
      let since = mine[i].at, sure = i > 0 || mine[i].n === 1;
      const was = !sure && ((before && before.failing) || []).find((f) => f.workflow === w.name);
      if (was && was.since <= since) { since = was.since; sure = was.sure; }
      const job = (last.jobs || []).find((j) => j.result === "F");
      const step = job && job.steps.find((s) => s.result === "F");
      out.push({ workflow: w.name, job: job ? job.name : "", step: step ? step.name : "", since, sure, run: last.id });
    }
    return out;
  }

  // Newest finished run of each workflow on the main branch
  function newestOf(p) {
    return p.workflows.map((w) => p.runs.filter((r) => r.main && r.workflow === w.name && r.result !== "C").pop()).filter(Boolean);
  }

  /* ── the file ───────────────────────────────────────────────── */
  /* Names of workflows, branches, events, jobs and steps repeat in every run, so each project
     has one list of them and the runs hold the place in it. */
  function pack(p) {
    const names = [], place = new Map();
    const at = (s) => { if (!place.has(s)) { place.set(s, names.length); names.push(s); } return place.get(s); };
    const runs = p.runs.map((r) => ({
      id: r.id, n: r.n, w: at(r.workflow), ...(r.main ? { m: 1 } : {}),
      ...(p.private ? {} : { b: at(r.branch), e: at(r.event), t: r.title, s: r.sha }),
      at: r.at, d: r.secs, r: r.result, ...(r.attempt > 1 ? { a: r.attempt } : {}),
      ...(r.tried ? { tried: r.tried.map((x) => [at(x.job), at(x.step)]) } : {}),
      ...(r.jobs ? { jobs: r.jobs.map((j) => {
        const more = { ...(j.id ? { id: j.id } : {}), ...(j.errors && !p.private ? { errors: j.errors } : {}) };
        return [at(j.name), j.result, j.secs, j.steps.map((s) => [at(s.name), s.result, s.secs]), ...(Object.keys(more).length ? [more] : [])];
      }) } : {}),
    }));
    return {
      name: p.name, ...(p.private ? { private: true } : { branch: p.branch }), ...(p.page ? { page: p.page } : {}), readAt: p.readAt,
      workflows: p.private ? p.workflows.map((w) => ({ name: w.name })) : p.workflows,
      failing: p.failing, updates: p.updates.map((u) => (p.private ? { n: u.n, result: u.result } : u)), names, runs,
    };
  }

  function unpack(p) {
    const name = (i) => p.names[i];
    return {
      name: p.name, branch: p.branch || "", private: !!p.private, page: /^https:\/\//.test(p.page || "") ? p.page : "", readAt: p.readAt,
      workflows: p.workflows, failing: p.failing || [], updates: p.updates || [],
      runs: p.runs.map((r) => ({
        id: r.id, n: r.n, workflow: name(r.w), main: !!r.m, branch: r.b === undefined ? "" : name(r.b), event: r.e === undefined ? "" : name(r.e),
        title: r.t || "", sha: r.s || "", at: r.at, secs: r.d, result: r.r, attempt: r.a || 1,
        ...(r.tried ? { tried: r.tried.map(([j, s]) => ({ job: name(j), step: name(s) })) } : {}),
        jobs: r.jobs ? r.jobs.map(([j, result, secs, steps, more]) => ({ name: name(j), result, secs, ...(more || {}), steps: steps.map(([s, res, t]) => ({ name: name(s), result: res, secs: t })) })) : null,
      })),
    };
  }

  function readFile(json) {
    if (!json || json.version !== 1 || !Array.isArray(json.projects) || !json.projects.length || Number.isNaN(Date.parse(json.checked))) return null;
    return { owner: String(json.owner), checked: json.checked, projects: json.projects.map(unpack) };
  }

  /* ── the board ──────────────────────────────────────────────── */
  const lastRun = (p) => p.runs[p.runs.length - 1];
  // Failing ones first, then the one that ran last
  const inOrder = (list) => list.slice().sort((a, b) => (b.failing.length > 0) - (a.failing.length > 0) || (lastRun(a).at < lastRun(b).at ? 1 : -1));

  // Workflows run side by side, so a round takes as long as its slowest one
  const takes = (p) => Math.max(0, ...newestOf(p).map((r) => r.secs));

  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + "s"}`;
  // past: for results that are too old to speak of now
  function verdict(projects, past) {
    const n = projects.length, bad = projects.filter((p) => p.failing.length).length, none = projects.filter((p) => !newestOf(p).length).length;
    const text = bad ? `${bad} of ${plural(n, "project")} ${past ? (bad === 1 ? "was" : "were") : bad === 1 ? "is" : "are"} failing`
      : none ? `${n - none} of ${plural(n, "project")} pass${past ? "ed" : ""}, and ${none} ${none === 1 ? "hasn't" : "haven't"} run on the main branch yet`
      : n === 1 ? `The one project pass${past ? "ed" : "es"}` : `All ${n} projects pass${past ? "ed" : ""}`;
    return { failing: bad, text };
  }

  /* ── one project in the shape the page draws ────────────────── */
  /* Jobs become suites and steps become cases, with a letter for each run like every other
     source. Only what GitHub said is filled in. */
  function toBench(p, owner) {
    const url = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(p.name)}`;
    const many = new Set(p.runs.map((r) => r.workflow)).size > 1;
    const suites = new Map();
    const STATUS = { P: "passed", F: "failed", C: "cancelled" };
    const runs = p.runs.map((r) => ({
        id: r.id, n: r.n, label: `${many ? r.workflow + " " : ""}#${r.n}`, status: STATUS[r.result], workflow: r.workflow, main: r.main, branch: r.branch, event: r.event,
        sha: r.sha, message: r.title || (r.main ? "On the main branch" : "On another branch"), startedAt: r.at, stages: [r.secs], attempt: r.attempt, tried: r.tried || null,
        passed: 0, failed: 0, skipped: 0, coverage: null, read: !!r.jobs, url: `${url}/actions/runs/${Number(r.id)}`,
    }));
    // newest first, so jobs and steps stand in the order they have now
    for (let i = p.runs.length - 1; i >= 0; i--) {
      const r = p.runs[i], run = runs[i];
      for (const j of r.jobs || []) {
        const key = many ? `${r.workflow} / ${j.name}` : j.name;
        if (!suites.has(key)) suites.set(key, { cases: new Map(), secs: {} });
        const suite = suites.get(key), used = new Map();
        suite.secs[i] = j.secs;
        // a job that never got a machine has no steps, but it did fail
        const steps = j.steps.length ? j.steps : [{ name: "Start of the job", result: j.result, secs: j.secs }];
        for (const s of steps) {
          const nth = (used.get(s.name) || 0) + 1;
          used.set(s.name, nth);
          const name = nth > 1 ? `${s.name} (${nth})` : s.name;
          if (!suite.cases.has(name)) suite.cases.set(name, { name, marks: Array(p.runs.length).fill("-"), seconds: Array(p.runs.length).fill(0), details: {} });
          const c = suite.cases.get(name);
          c.marks[i] = s.result;
          c.seconds[i] = s.secs;
          run[s.result === "P" ? "passed" : s.result === "F" ? "failed" : "skipped"]++;
          if (s.result === "F") c.details[i] = { errors: j.errors || [], url: j.id ? `${run.url}/job/${Number(j.id)}` : run.url };
        }
      }
    }
    const out = [...suites].map(([name, s]) => ({ name, secs: s.secs, cases: [...s.cases.values()].map(({ marks, ...c }) => ({ ...c, history: marks.join("") })) }));
    return { runs, suites: out, flaky: nowAndThen(p, runs, out, many), stageNames: ["Time"], live: true, many };
  }

  /* Steps that fail now and then: once on the main branch between two runs where they passed,
     or in a run that then passed at a second try with nothing changed. A longer row of
     failures is something that broke and was fixed. */
  function nowAndThen(p, runs, suites, many) {
    const out = [];
    for (const s of suites) for (const c of s.cases) {
      const main = [...c.history].filter((ch, i) => runs[i].main && (ch === "P" || ch === "F"));
      const retried = runs.filter((r) => (r.tried || []).some((t) => t.step === c.name && (many ? `${r.workflow} / ${t.job}` : t.job) === s.name)).length;
      const failed = main.filter((ch) => ch === "F").length;
      if (retried || /PFP|FPF/.test(main.join(""))) out.push({ suite: s.name, test: c.name, failed, ran: main.length, retried });
    }
    return out;
  }

  const api = { KEEP, readProject, readWorkflows, readErrors, failingOf, newestOf, pack, unpack, readFile, verdict, inOrder, lastRun, takes, toBench, stepName };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Projects = api;
})(typeof window === "undefined" ? globalThis : window);
