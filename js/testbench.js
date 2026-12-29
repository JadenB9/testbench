/* Draws both tabs from one object: window.FIXTURES, or report files the visitor
   opened (reports.js turns those into the same shape). */
(() => {
  "use strict";

  const SAMPLE = window.FIXTURES;
  let F = SAMPLE;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, html) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html !== undefined) n.innerHTML = html;
    return n;
  };
  const esc = (s) =>
    String(s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const newest = () => F.runs[F.runs.length - 1];
  let currentRun = newest();
  let activeTab = "runs";
  let runFilter = "all";     // all | failed | main
  let runQuery = "";
  let suiteFilter = "all";   // all | failed | slow
  let sevFilter = "all";     // all | blocker | major | minor
  let findingQuery = "";
  let openFinding = -1;      // index into F.findings whose snippet is expanded
  let selectedCase = null;   // { suite, case } shown in the failure panel
  let noticeTimer = null;
  let compareWith = null;    // run id picked in the details panel

  // Same contract as the rest of j4den.com: data-theme="light" on <html>
  // for light, no attribute for dark, the choice saved as localStorage.theme.
  // The inline script in <head> already applied it before paint.
  const THEME_COLOR = { dark: "#181a1b", light: "#ffffff" };

  function currentTheme() {
    return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  }

  function applyTheme(name) {
    if (name === "light") document.documentElement.setAttribute("data-theme", "light");
    else document.documentElement.removeAttribute("data-theme");
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.content = THEME_COLOR[name]; });
    const b = $("theme-toggle");
    b.textContent = name === "light" ? "Dark" : "Light";
    b.setAttribute("aria-label", name === "light" ? "Switch to the dark theme" : "Switch to the light theme");
  }

  // Paths may break after a slash, not in the middle of a name
  const path = (p) => esc(p).replace(/\//g, "/<wbr>");

  function toggleTheme() {
    const next = currentTheme() === "light" ? "dark" : "light";
    applyTheme(next);
    try { localStorage.setItem("theme", next); } catch (e) { /* private mode */ }
  }

  function initTheme() {
    applyTheme(currentTheme());
    $("theme-toggle").addEventListener("click", toggleTheme);
  }

  function notice(msg) {
    const t = $("notice");
    t.textContent = msg;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { t.textContent = ""; }, 3000);
  }

  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // The sample has its own clock, so it reads the same on any day.
  function ago(iso) {
    if (!iso) return "";
    const now = F.runsOwn ? Date.now() : Date.parse(SAMPLE.now);
    const mins = Math.round((now - Date.parse(iso)) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins} min ago`;
    const hrs = Math.round(mins / 60);
    if (hrs < 24) return `${hrs} h ago`;
    const days = Math.round(hrs / 24);
    return days === 1 ? "yesterday" : days < 60 ? `${days} days ago` : fmtDay(iso);
  }

  const fmtDay = (iso) => { const d = new Date(iso); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function fmtDate(ms) {
    const d = new Date(ms);
    const two = (n) => String(n).padStart(2, "0");
    return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
  }

  function fmtSecs(secs) {
    if (secs < 1) return `${Math.round(secs * 1000)} ms`;
    if (secs < 60) return `${Number.isInteger(secs) ? secs : secs.toFixed(1)} s`;
    const whole = Math.round(secs);
    const m = Math.floor(whole / 60);
    return `${m} min ${String(whole - m * 60).padStart(2, "0")} s`;
  }

  const durationOf = (run) => run.stages.reduce((n, s) => n + s, 0);
  const runIndex = (run) => F.runs.indexOf(run);
  const parseCaseDuration = (d) => { const m = /([\d.]+)\s*s/.exec(d); return m ? Number(m[1]) : 0; };

  const VERDICT = { P: "passed", F: "failed", S: "skipped", "-": "not run" };
  const TRIGGER = {
    push: (r) => `push to ${r.branch}`,
    pull_request: (r) => `pull request #${r.pr}`,
    schedule: () => "nightly schedule",
    manual: (r) => `started by ${r.author}`,
  };

  // Drawn by hand, the way someone goes down a check sheet with a pen
  const MARK = {
    passed: '<path d="M2.2 8.9c1.3.8 2.4 2.1 3.2 3.9C7 8.6 9.7 5 13.9 2.3"/>',
    failed: '<path d="M3 3.200c3.1 2.5 6.5 6 10 9.700M12.6 2.600C9.3 5.7 6.4 9 3.3 13.2"/>',
    skipped: '<path d="M2.6 8.400c3.3-.7 7-.8 10.9-.4"/>',
    cancelled: '<path d="M2.6 8.400c3.3-.7 7-.8 10.9-.4"/>',
    "not run": '<path d="M7.5 8h1"/>',
  };
  const mark = (status) => `<svg class="mark m-${status.replace(" ", "-")}" viewBox="0 0 16 16" aria-hidden="true">${MARK[status]}</svg>`;

  // One tick per run, oldest first
  function strip(hist, cur, big) {
    const cls = { P: "h-p", F: "h-f", S: "h-s", "-": "h-x" };
    const fails = [...hist].filter((ch) => ch === "F").length;
    const from = Math.max(0, hist.length - 60);
    const ticks = [...hist].slice(from).map((ch, k) => {
      const i = k + from;
      const t = big ? ` title="#${F.runs[i].id} ${VERDICT[ch]}"` : "";
      return `<i class="${cls[ch]}${i === cur ? " is-now" : ""}"${t}></i>`;
    }).join("");
    return `<span class="hist${big ? " hist-big" : ""}" role="img" aria-label="failed ${fails} of ${hist.length} runs">${ticks}</span>`;
  }

  function flipsOf(hist) {
    let flips = 0, pairs = 0;
    for (let i = 1; i < hist.length; i++) {
      if (hist[i] === "-" || hist[i - 1] === "-") continue;
      pairs++;
      if (hist[i] !== hist[i - 1]) flips++;
    }
    return { flips, pairs };
  }

  // Everything you can click into is in the query string, so a link to a
  // failing run opens on that run. Defaults are left out to keep it short.
  function readState() {
    const p = new URLSearchParams(location.search);
    activeTab = p.get("tab") === "quality" || location.hash === "#quality" ? "quality" : "runs";
    currentRun = F.runs.find((r) => String(r.id) === p.get("run")) || newest();
    runFilter = ["failed", "main"].includes(p.get("runs")) ? p.get("runs") : "all";
    runQuery = p.get("q") || "";
    suiteFilter = ["failed", "slow"].includes(p.get("suites")) ? p.get("suites") : "all";
    sevFilter = ["blocker", "major", "minor"].includes(p.get("sev")) ? p.get("sev") : "all";
    findingQuery = p.get("find") || "";
    selectedCase = firstFailure(currentRun);
    const c = /^(.+):(\d+)$/.exec(p.get("case") || "");
    if (c) {
      const suite = F.suites.find((s) => s.name === c[1]);
      const cs = suite && suite.cases[Number(c[2])];
      if (cs) selectedCase = { suite: suite.name, case: withStatus(cs, currentRun) };
    }
    return p.get("details") === "1";
  }

  function writeState() {
    const p = new URLSearchParams();
    if (activeTab !== "runs") p.set("tab", activeTab);
    if (currentRun !== newest()) p.set("run", currentRun.id);
    if (runFilter !== "all") p.set("runs", runFilter);
    if (runQuery) p.set("q", runQuery);
    if (suiteFilter !== "all") p.set("suites", suiteFilter);
    const first = firstFailure(currentRun);
    if (selectedCase && !(first && first.case.name === selectedCase.case.name && first.suite === selectedCase.suite)) {
      const suite = F.suites.find((s) => s.name === selectedCase.suite);
      if (suite) p.set("case", `${suite.name}:${suite.cases.findIndex((c) => c.name === selectedCase.case.name)}`);
    }
    if (sevFilter !== "all") p.set("sev", sevFilter);
    if (findingQuery) p.set("find", findingQuery);
    if ($("drawer").open) p.set("details", "1");
    const qs = p.toString();
    window.history.replaceState(null, "", location.pathname + (qs ? "?" + qs : ""));
  }

  /* ── top-level tabs ─────────────────────────────────────────── */
  function showTab(name, focus) {
    activeTab = name;
    document.querySelectorAll(".tab").forEach((t) => {
      const on = t.dataset.tab === name;
      t.setAttribute("aria-selected", String(on));
      t.tabIndex = on ? 0 : -1;
      if (on && focus) t.focus();
    });
    document.querySelectorAll(".pane").forEach((p) => { p.hidden = p.dataset.pane !== name; });
    renderSource();
    renderSized();
    writeState();
  }

  function initTabs() {
    const tabs = [...document.querySelectorAll(".tab")];
    tabs.forEach((tab, i) => {
      tab.addEventListener("click", () => {
        showTab(tab.dataset.tab);
        window.scrollTo({ top: 0 });
      });
      tab.addEventListener("keydown", (e) => {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
        const next = tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length];
        next.click();
        next.focus();
      });
    });
  }

  /* ── per-run suite results ──────────────────────────────────── */
  // A case's verdict is its history letter for that run. The sample lists only
  // some cases of each suite, so its counts come from the run's `failedBy`, and a
  // change in skips lands on the largest suite to keep the totals right.
  function withStatus(c, run) {
    const i = runIndex(run);
    if (!F.runsOwn) return { ...c, status: VERDICT[c.history[i]] };
    return { ...c, status: VERDICT[c.history[i]], duration: fmtSecs(c.seconds[i]), detail: c.details[i] };
  }

  function suitesFor(run) {
    if (F.runsOwn) {
      const i = runIndex(run);
      return F.suites.map((s) => {
        const n = { P: 0, F: 0, S: 0, "-": 0 };
        s.cases.forEach((c) => n[c.history[i]]++);
        return {
          name: s.name, duration: s.cases.reduce((t, c) => t + c.seconds[i], 0), total: n.P + n.F + n.S,
          failed: n.F, skipped: n.S, passed: n.P,
          cases: s.cases.filter((c) => c.history[i] !== "-").map((c) => withStatus(c, run)),
        };
      }).filter((s) => s.total);
    }
    const failedBy = run.failedBy || {};
    const baseSkipped = F.suites.reduce((n, s) => n + s.skipped, 0);
    const largest = F.suites.reduce((a, b) => (b.total > a.total ? b : a));
    return F.suites.map((s) => {
      const failed = failedBy[s.name] || 0;
      const skipped = s.skipped + (s === largest ? run.skipped - baseSkipped : 0);
      return {
        name: s.name, duration: s.duration, total: s.total,
        failed, skipped, passed: s.total - failed - skipped,
        cases: s.cases.map((c) => withStatus(c, run)),
      };
    });
  }

  function firstFailure(run) {
    for (const s of suitesFor(run)) {
      const c = s.cases.find((x) => x.status === "failed");
      if (c) return { suite: s.name, case: c };
    }
    return null;
  }

  function findCase(suiteName, caseName) {
    const s = F.suites.find((x) => x.name === suiteName);
    return s && s.cases.find((c) => c.name === caseName);
  }

  function selectRun(run) {
    currentRun = run;
    compareWith = null;
    selectedCase = firstFailure(run);
    renderRunsTab();
  }

  function renderRunsTab() {
    renderRuns();
    renderRunHeader();
    renderPaper();
    renderTree();
    renderDetail();
    renderFlaky();
    if ($("drawer").open) renderDrawer();
    writeState();
  }

  function visibleRuns() {
    const q = runQuery.trim().toLowerCase();
    return F.runs.slice().reverse().filter((r) => {
      if (runFilter === "failed" && r.status !== "failed") return false;
      if (runFilter === "main" && r.branch !== "main") return false;
      if (!q) return true;
      return [`#${r.id}`, r.sha, r.branch, r.author, r.message, r.status].some((s) => s && s.toLowerCase().includes(q));
    });
  }

  function renderRuns() {
    const box = $("run-list");
    box.innerHTML = "";
    const list = visibleRuns();
    list.forEach((run) => {
      const active = run.id === currentRun.id;
      const b = el("button", "run-item" + (active ? " is-active" : ""));
      if (active) b.setAttribute("aria-current", "true");
      b.innerHTML = mark(run.status) +
        `<span class="ri-id">#${run.id}</span><span class="ri-when">${esc(ago(run.startedAt))}</span>` +
        `<span class="ri-msg">${esc(run.message)}</span>` +
        (run.branch ? `<span class="ri-meta">${esc(run.branch)}, ${esc(run.author)}</span>` : "") +
        `<span class="sr">${esc(run.status)}</span>`;
      b.addEventListener("click", () => selectRun(run));
      box.appendChild(b);
    });
    if (!list.length) box.appendChild(el("div", "empty", "No run matches. Clear the search or pick All."));

    const failed = F.runs.filter((r) => r.status === "failed").length;
    $("run-count").textContent = list.length === F.runs.length
      ? `${F.runs.length} ${F.runs.length === 1 ? "run" : "runs"}, ${failed} failed`
      : `${list.length} of ${F.runs.length} runs`;
  }

  function renderRunHeader() {
    const r = currentRun;
    $("run-title").textContent = `Run #${r.id}`;
    const v = $("run-verdict");
    v.textContent = r.status[0].toUpperCase() + r.status.slice(1);
    v.dataset.status = r.status;
    $("run-msg").textContent = r.message;
    const facts = r.branch
      ? `<code>${esc(r.sha)}</code> on ${esc(r.branch)} by ${esc(r.author)}, ${esc(TRIGGER[r.trigger](r))}, ${esc(ago(r.startedAt))}`
      : r.startedAt ? esc(fmtDate(Date.parse(r.startedAt))) : "The file doesn't say when it ran.";
    $("run-sub").innerHTML = facts;
    $("btn-copy").disabled = !firstFailure(r);
  }

  // Every measurement in a row of its own, the same runs across, and a line
  // through the run being read.
  function channels() {
    const r = currentRun, i = runIndex(r);
    const before = F.runs[i - 1];
    const done = (f) => F.runs.map((x) => (x.status === "cancelled" ? null : f(x)));
    const ran = r.passed + r.failed;
    const total = ran + r.skipped;
    const list = [
      { key: "passed", label: "Passed", value: r.passed,
        note: r.status === "cancelled" ? `before it was stopped` : ran ? `${((r.passed / ran) * 100).toFixed(1)}% of ${ran} run` : "nothing ran",
        line: done((x) => (x.passed + x.failed ? (x.passed / (x.passed + x.failed)) * 100 : null)), unit: "%" },
      { key: "failed", label: "Failed", value: r.failed, note: r.failed ? `of ${total} tests` : "", bars: F.runs.map((x) => x.failed) },
      { key: "skipped", label: "Skipped", value: r.skipped, note: r.status === "cancelled" ? "never ran" : "", bars: done((x) => x.skipped) },
      { key: "time", label: "Time", value: fmtSecs(durationOf(r)), note: "", line: done(durationOf), unit: "s" },
    ];
    if (F.runs.some((x) => x.coverage != null)) {
      const d = before && before.coverage != null && r.coverage != null ? r.coverage - before.coverage : null;
      list.push({ key: "coverage", label: "Coverage", value: r.coverage != null ? `${r.coverage}%` : "None", unit: "%",
        note: d == null ? (r.coverage == null ? "not collected" : "") : Math.abs(d) < 0.05 ? "no change" : `${d > 0 ? "up" : "down"} ${Math.abs(d).toFixed(1)} points`,
        line: F.runs.map((x) => x.coverage) });
    }
    return list;
  }

  const ROW = 58;
  function renderPaper() {
    const box = $("paper");
    const n = F.runs.length;
    const focused = document.activeElement && document.activeElement.dataset.pick;
    box.innerHTML = channels().map((c) =>
      `<div class="ch ch-${c.key}"><div class="ch-label">${c.label}</div><div class="ch-plot" data-key="${c.key}"></div>` +
      `<div class="ch-read"><b${c.value ? "" : ' class="none"'}>${esc(c.value)}</b><span>${esc(c.note)}</span></div></div>`).join("") +
      `<div class="ch ch-axis"><div class="ch-label">Run</div><div class="ch-plot" data-key="axis"></div><div class="ch-read"></div></div>`;
    const W = Math.max(120, box.querySelector(".ch-plot").clientWidth);
    const step = W / n;
    const x = (i) => (i + 0.5) * step;
    const cur = runIndex(currentRun);
    const now = `<rect class="now" x="${(cur * step).toFixed(1)}" y="0" width="${step.toFixed(1)}" height="${ROW}"/>`;
    channels().forEach((c) => {
      let body = "";
      if (c.bars) {
        const max = Math.max(4, ...c.bars.map((v) => v || 0));
        const w = Math.max(1.5, Math.min(14, step * 0.55));
        c.bars.forEach((v, i) => {
          if (!v) return;
          const h = Math.max(2, (v / max) * (ROW - 18));
          body += `<rect class="bar" x="${(x(i) - w / 2).toFixed(1)}" y="${(ROW - 2 - h).toFixed(1)}" width="${w.toFixed(1)}" height="${h.toFixed(1)}"/>`;
          if (step > 24) body += `<text x="${x(i).toFixed(1)}" y="${(ROW - 6 - h).toFixed(1)}" text-anchor="middle">${v}</text>`;
        });
      } else {
        const nums = c.line.filter((v) => v != null);
        const lo = Math.min(...nums), hi = Math.max(...nums);
        body = `<path class="now-line" d="M${x(cur).toFixed(1)} 0V${ROW}"/>`;
        const y = (v) => (hi === lo ? ROW / 2 : 10 + (1 - (v - lo) / (hi - lo)) * (ROW - 20));
        let d = "", pen = false;
        c.line.forEach((v, i) => {
          if (v == null) { pen = false; return; }
          d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
          if (!pen && c.line[i + 1] == null) d += "h.1";
          pen = true;
        });
        if (nums.length) body += `<path class="trace" d="${d}"/>`;
        if (c.line[cur] != null) body += `<circle class="nib" cx="${x(cur).toFixed(1)}" cy="${y(c.line[cur]).toFixed(1)}" r="4"/>`;
      }
      box.querySelector(`[data-key="${c.key}"]`).innerHTML =
        `<svg width="${W}" height="${ROW}" viewBox="0 0 ${W} ${ROW}" aria-hidden="true">${now}${body}</svg>`;
    });
    // the axis carries the buttons, tall enough to cover the whole chart
    const every = Math.ceil(38 / step);
    box.querySelector('[data-key="axis"]').innerHTML = F.runs.map((run, i) => {
      const named = i === cur || ((n - 1 - i) % every === 0 && Math.abs(i - cur) * step >= 38);
      const label = `Run #${run.id}: ${run.passed} passed, ${run.failed} failed, ${run.skipped} skipped`;
      return `<button class="pick${i === cur ? " is-now" : ""}" data-pick="${run.id}" tabindex="${i === cur ? 0 : -1}" title="${label}" aria-label="${label}"${i === cur ? ' aria-current="true"' : ""}>${named ? run.id : ""}</button>`;
    }).join("");
    if (focused) { const b = box.querySelector(".pick.is-now"); if (b) b.focus({ preventScroll: true }); }
    $("btn-older").disabled = cur <= 0;
    $("btn-newer").disabled = cur >= n - 1;
    const gap = F.runs.find((x) => x.status === "cancelled");
    $("paper-note").textContent = n === 1 ? "One run so far. Open several files at once to see them side by side."
      : (matchMedia("(pointer: coarse)").matches ? "Tap the chart or slide along it to pick a run." : "Pick a run anywhere on the chart.") + (gap ? ` The gap is run #${gap.id}, which was cancelled.` : "");
  }

  function visibleSuites(list) {
    if (suiteFilter === "failed") return list.filter((s) => s.failed > 0);
    if (suiteFilter === "slow") return list.slice().sort((a, b) => b.duration - a.duration).slice(0, 3);
    return list;
  }

  function renderTree() {
    const box = $("tree");
    box.innerHTML = "";
    const r = currentRun;
    const i = runIndex(r);

    if (r.status === "cancelled") {
      $("suite-note").textContent = "";
      box.innerHTML =
        `<div class="empty">Run #${r.id} was stopped after ${esc(fmtSecs(durationOf(r)))}. ` +
        `${r.passed} tests had passed and ${r.skipped} never ran.</div>`;
      return;
    }

    const all = suitesFor(r);
    const failing = all.filter((s) => s.failed).length;
    $("suite-note").textContent = failing ? `${failing} of ${all.length} failing` : `all ${all.length} passing`;
    const list = visibleSuites(all);

    if (!list.length) {
      box.innerHTML = `<div class="empty">Nothing failed in run #${r.id}.</div>`;
      return;
    }

    list.forEach((suite) => {
      const open = selectedCase && selectedCase.suite === suite.name;
      const wrap = el("div", "tree-suite" + (open ? " is-open" : ""));

      const row = el("button", "suite-row");
      row.setAttribute("aria-expanded", String(open));
      row.innerHTML =
        `<span class="suite-name">${esc(suite.name)}</span>` +
        `<span class="suite-counts">${suite.failed ? `<b class="t-fail">${suite.failed} failed</b>, ` : ""}${suite.passed} passed${suite.skipped ? `, ${suite.skipped} skipped` : ""}</span>` +
        `<span class="suite-dur">${esc(fmtSecs(suite.duration))}</span>`;
      row.addEventListener("click", () => {
        const now = wrap.classList.toggle("is-open");
        row.setAttribute("aria-expanded", String(now));
      });
      wrap.appendChild(row);

      const cases = el("div", "case-list");
      suite.cases.forEach((c) => {
        const picked = selectedCase && selectedCase.suite === suite.name && selectedCase.case.name === c.name;
        const cr = el("button", "case-row" + (c.status === "failed" ? " is-failed" : "") + (picked ? " is-picked" : ""));
        cr.innerHTML =
          mark(c.status) +
          `<span class="case-name">${esc(c.name)}</span>` +
          strip(c.history, i, false) +
          `<span class="case-dur">${esc(c.duration)}</span>`;
        cr.setAttribute("aria-label", `${c.name}, ${c.status}`);
        cr.addEventListener("click", () => {
          selectedCase = { suite: suite.name, case: c };
          renderTree();
          renderDetail();
          writeState();
        });
        cases.appendChild(cr);
      });
      const hidden = suite.total - suite.cases.length;
      if (hidden > 0) cases.appendChild(el("div", "case-more", `and ${hidden} more that the sample doesn't list`));
      wrap.appendChild(cases);
      box.appendChild(wrap);
    });
  }

  function historyLine(c, i) {
    const fails = [...c.history].filter((ch) => ch === "F").length;
    const ran = [...c.history].filter((ch) => ch === "P" || ch === "F").length;
    const firstFail = c.history.indexOf("F");
    const { flips } = flipsOf(c.history);
    const flaky = F.flaky.some((f) => f.test === c.name);
    const words = fails
      ? `Failed ${fails} of ${ran} runs, first in #${F.runs[firstFail].id}.` + (flaky ? ` Changed its mind ${flips} times.` : "")
      : ran ? "Passed every run it was in." : "Has never run.";
    return `<div class="fail-hist">${strip(c.history, i, true)}<p>${esc(words)}</p></div>`;
  }

  function renderDetail() {
    const body = $("detail-body");
    const r = currentRun;
    const i = runIndex(r);
    if (!selectedCase) {
      $("detail-case").textContent = "";
      body.innerHTML = r.status === "cancelled"
        ? `<div class="empty">A cancelled run has no results to show.</div>`
        : `<div class="empty">Nothing failed in run #${r.id}. Open a suite and pick a test to see how it has done.</div>`;
      return;
    }
    const { suite, case: c } = selectedCase;
    $("detail-case").textContent = suite;
    const d = c.status === "failed" ? c.detail : null;
    body.innerHTML = `<p class="test-name">${mark(c.status)}${esc(c.name)}</p>` +
      (d ? `<p class="assertion">${esc(d.assertion)}</p>` : "") +
      historyLine(c, i) +
      `<p class="soft">${c.status === "failed" ? "Failed" : c.status === "skipped" ? "Skipped" : c.status === "passed" ? "Passed" : "Did not run"} in run #${r.id}` +
      (c.status === "passed" || c.status === "failed" ? `, took ${esc(c.duration)}` : "") + (d && d.retries ? `, retries: ${esc(d.retries)}` : "") + ".</p>" +
      (d && d.diff ? `<h4>Expected and received</h4><pre>${diffHTML(d.diff)}</pre>` : "") +
      (d && d.stack ? `<h4>${d.diff ? "Where" : "What it printed"}</h4><pre>${d.diff ? esc(d.stack) : diffHTML(d.stack)}</pre>` : "");
  }

  function diffHTML(text) {
    return text.split("\n").map((line) => {
      const cls = line.startsWith("- ") ? "d-del" : line.startsWith("+ ") ? "d-add" : "";
      return cls ? `<span class="${cls}">${esc(line)}</span>` : esc(line);
    }).join("\n");
  }

  function renderFlaky() {
    const i = runIndex(currentRun);
    const rows = F.flaky
      .map((f) => ({ ...f, case: findCase(f.suite, f.test) }))
      .map((f) => ({ ...f, rate: (({ flips, pairs }) => flips / pairs)(flipsOf(f.case.history)) }))
      .sort((a, b) => b.rate - a.rate);
    $("flaky-note").textContent = F.runsOwn ? "went back and forth between passing and failing" : "tagged by the team";
    $("flaky-body").closest("table").classList.toggle("no-owner", !!F.runsOwn);
    $("flaky-body").innerHTML = rows.length ? rows
      .map(
        (f) =>
          `<tr><td><button class="link" data-suite="${esc(f.suite)}" data-test="${esc(f.test)}">${esc(f.test.split(" › ").pop())}</button></td><td class="file">${path(f.suite)}</td>` +
          `<td class="num">${(f.rate * 100).toFixed(0)}% of runs</td>` +
          `<td>${strip(f.case.history, i, true)}</td>` +
          `<td class="owner">${esc(f.owner || "")}</td></tr>`
      )
      .join("") : `<tr><td colspan="5" class="empty">${F.runs.length < 3 ? "It takes at least three runs to tell." : "None. Every test that broke stayed broken until it was fixed."}</td></tr>`;
  }

  function openDrawer() {
    const d = $("drawer");
    if (d.open) return;
    renderDrawer();
    d.showModal();
    writeState();
  }

  const facts = (rows) => `<table class="facts"><tbody>${rows.map(([k, v]) => `<tr><th scope="row">${k}</th><td>${v}</td></tr>`).join("")}</tbody></table>`;

  function renderDrawer() {
    const r = currentRun;
    const i = runIndex(r);
    const prev = F.runs.find((x) => x.id === compareWith) || F.runs[i - 1] || F.runs[i + 1];
    const p = prev ? runIndex(prev) : -1;
    const dur = durationOf(r);
    const start = r.startedAt ? Date.parse(r.startedAt) : null;
    $("drawer-title").textContent = `Run #${r.id}`;

    const stages = r.stages.map((s, k) =>
      `<span class="stage stage-${F.stageNames[k]}" style="flex-grow:${s || 0.001}" title="${F.stageNames[k]} ${fmtSecs(s)}">${s / dur > 0.12 ? F.stageNames[k] : ""}</span>`).join("");
    let changes = "";
    if (prev) {
      const delta = (k) => { const n = r[k] - prev[k]; return `${n >= 0 ? "+" : ""}${n}`; };
      const cov = r.coverage != null && prev.coverage != null ? `${(r.coverage - prev.coverage) >= 0 ? "+" : ""}${(r.coverage - prev.coverage).toFixed(1)} pts` : "none";
      const moved = [];
      F.suites.forEach((s) => s.cases.forEach((c) => {
        const a = c.history[p], b = c.history[i];
        if (a !== b && a !== "-" && b !== "-") moved.push(`<li>${mark(VERDICT[a])}${mark(VERDICT[b])}<span>${esc(c.name)}<span class="soft"> ${VERDICT[a]}, now ${VERDICT[b]}</span></span></li>`);
      }));
      changes =
        `<h3><label for="compare">Compared with</label> <select id="compare">${F.runs.slice().reverse().filter((x) => x !== r).map((x) => `<option value="${x.id}"${x === prev ? " selected" : ""}>#${x.id} ${esc(x.message.slice(0, 48))}</option>`).join("")}</select></h3>` +
        facts([["Passed", delta("passed")], ["Failed", delta("failed")], ["Skipped", delta("skipped")], ...(r.coverage != null || prev.coverage != null ? [["Coverage", cov]] : [])]) +
        (moved.length
          ? `<ul class="changed">${moved.join("")}</ul>`
          : `<p class="soft">No listed test came out differently in #${prev.id}.</p>`);
    }

    $("drawer-body").innerHTML =
      `<p class="run-msg">${esc(r.message)}</p>` +
      facts([
        ...(r.branch ? [["Commit", `<code>${esc(r.sha)}</code> on ${esc(r.branch)}`], ["Author", esc(r.author)], ["Started by", esc(TRIGGER[r.trigger](r))]] : []),
        ["Result", esc(r.status)],
        ...(start ? [["Started", esc(fmtDate(start))], ["Finished", esc(fmtDate(start + dur * 1000))]] : []),
        ...(F.runsOwn ? [] : [["Runner", esc(F.runner)], ["Coverage", r.coverage != null ? r.coverage + "%" : "not collected"]]),
      ]) +
      `<h3>Time</h3>` +
      (r.stages.length > 1 ? `<div class="stages" role="img" aria-label="${r.stages.map((s, k) => `${F.stageNames[k]} ${fmtSecs(s)}`).join(", ")}">${stages}</div>` : "") +
      facts([...r.stages.map((s, k) => [F.stageNames[k], s ? fmtSecs(s) : r.status === "cancelled" ? "did not run" : "0 s"]), ...(r.stages.length > 1 ? [["Total", fmtSecs(dur)]] : [])]) +
      changes +
      `<h3>Files</h3><div class="actions">` +
      `<button class="btn" id="art-log">run-${r.id}.log</button>` +
      `<button class="btn" id="art-junit">junit-${r.id}.xml</button></div>`;

    const pick = $("compare");
    if (pick) pick.addEventListener("change", () => { compareWith = Number(pick.value); renderDrawer(); $("compare").focus(); });
    $("art-log").addEventListener("click", () => {
      download(`run-${r.id}.log`, runLog(r), "text/plain");
      notice(`Saved run-${r.id}.log`);
    });
    $("art-junit").addEventListener("click", () => {
      download(`junit-${r.id}.xml`, junitXML(r), "application/xml");
      notice(`Saved junit-${r.id}.xml`);
    });
  }

  function runLog(run) {
    const lines = [
      ...(F.runsOwn ? [] : ["# testbench sample data, no real runner involved"]),
      `run #${run.id}  ${run.status}  ${run.branch ? `${run.branch}@${run.sha}  by ${run.author}  ` : ""}(${fmtSecs(durationOf(run))})`,
      `# ${run.message}`,
      "",
    ];
    run.stages.forEach((s, k) => lines.push(`stage ${F.stageNames[k].padEnd(8)} ${s ? fmtSecs(s) : "skipped"}`));
    lines.push("");
    if (run.status === "cancelled") {
      lines.push(`cancelled: ${run.passed} passed, ${run.skipped} never ran`);
    } else {
      suitesFor(run).forEach((s) => {
        lines.push(`${s.failed ? "FAIL" : "PASS"}  ${s.name.padEnd(16)} ${s.passed} passed, ${s.failed} failed, ${s.skipped} skipped  ${fmtSecs(s.duration)}`);
        s.cases.filter((c) => c.status === "failed" && c.detail).forEach((c) => {
          lines.push(`      ✗ ${c.name}`, `        ${c.detail.assertion}`);
        });
      });
    }
    lines.push("", `${run.passed} passed, ${run.failed} failed, ${run.skipped} skipped`);
    return lines.join("\n") + "\n";
  }

  // Real JUnit XML for the run, the shape most CI tools ingest.
  function junitXML(run) {
    const x = (s) => String(s).replace(/[<>&"']/g, (c) =>
      ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" }[c]));
    const out = [`<?xml version="1.0" encoding="UTF-8"?>`,
      ...(F.runsOwn ? [] : [`<!-- testbench sample data; ${run.status === "cancelled" ? "run was cancelled" : "listed cases are a sample of each suite"} -->`]),
      `<testsuites name="run-${run.id}" tests="${run.passed + run.failed + run.skipped}" failures="${run.failed}" skipped="${run.skipped}" time="${durationOf(run)}">`];
    if (run.status !== "cancelled") {
      suitesFor(run).forEach((s) => {
        out.push(`  <testsuite name="${x(s.name)}" tests="${s.total}" failures="${s.failed}" skipped="${s.skipped}" time="${s.duration}">`);
        s.cases.forEach((c) => {
          const open = `    <testcase classname="${x(s.name)}" name="${x(c.name)}" time="${c.seconds ? c.seconds[runIndex(run)] : parseCaseDuration(c.duration)}"`;
          if (c.status === "failed" && c.detail) {
            out.push(`${open}>`, `      <failure message="${x(c.detail.assertion)}">${x(c.detail.stack)}</failure>`, `    </testcase>`);
          } else if (c.status === "skipped") {
            out.push(`${open}><skipped/></testcase>`);
          } else {
            out.push(`${open}/>`);
          }
        });
        const hidden = s.total - s.cases.length;
        if (hidden > 0) out.push(`    <!-- ${hidden} more tests in ${x(s.name)} are not in the sample -->`);
        out.push(`  </testsuite>`);
      });
    }
    out.push(`</testsuites>`);
    return out.join("\n") + "\n";
  }

  const inSet = (f, rs) => (rs.prefix ? f.rule.startsWith(rs.prefix) : f.set === rs.name);

  // Turning a rule set off hides its findings everywhere on the tab.
  function activeFindings() {
    const on = F.rulesets.filter((rs) => rs.enabled);
    return F.findings.filter((f) => on.some((rs) => inSet(f, rs)));
  }

  function severityCounts(list) {
    const counts = { blocker: 0, major: 0, minor: 0 };
    list.forEach((f) => counts[f.sev]++);
    return counts;
  }

  function renderQuality() {
    renderRulesets();
    renderQualityMetrics();
    renderSevBars();
    renderFindings();
  }

  function renderRulesets() {
    const box = $("ruleset-list");
    box.innerHTML = "";
    F.rulesets.forEach((rs) => {
      const n = F.findings.filter((f) => inSet(f, rs)).length;
      const d = el("label", "rs-item" + (rs.enabled ? "" : " is-off"));
      d.innerHTML =
        `<input type="checkbox"${rs.enabled ? " checked" : ""}><span class="rs-name">${esc(rs.name)}</span>` +
        `<span class="rs-count">${n} ${n === 1 ? "finding" : "findings"}${rs.count ? ` from ${rs.count} rules` : ""}</span>`;
      d.firstChild.addEventListener("change", (e) => {
        rs.enabled = e.target.checked;
        const at = F.rulesets.indexOf(rs);
        renderQuality();
        $("ruleset-list").querySelectorAll("input")[at].focus();
      });
      box.appendChild(d);
    });
    const on = F.rulesets.filter((rs) => rs.enabled).length;
    $("ruleset-count").textContent = `${on} of ${F.rulesets.length} switched on`;
  }

  function renderQualityMetrics() {
    const counts = severityCounts(activeFindings());
    const s = F.scan;
    const v = $("q-verdict");
    v.textContent = counts.blocker ? `${counts.blocker} blocking` : "Nothing blocking";
    v.dataset.status = counts.blocker ? "failed" : "passed";
    $("scan-sub").innerHTML = F.qualityOwn
      ? `${F.findings.length} findings in ${new Set(F.findings.map((f) => f.file)).size} files`
      : `${s.files} files, ${s.lines.toLocaleString("en-US")} lines, scanned in ${esc(s.took)} at <code>${esc(s.sha)}</code>`;
    $("q-measures").innerHTML = F.qualityOwn ? "" : "<tbody>" + [
      ["Debt", s.debt, s.debtTime.replace(/^est\. /, "about ")],
      ["Copied code", s.duplication, `${s.duplicatedLines.toLocaleString("en-US")} lines`],
      ["Maintainability", s.maintainability, `was ${s.previousGrade} at the last scan`],
    ].map(([k, v, note]) => `<tr><th scope="row">${k}</th><td>${esc(v)}</td><td class="soft">${esc(note)}</td></tr>`).join("") + "</tbody>";
    $("scatter-section").hidden = $("hotspot-section").hidden = !!F.qualityOwn;
    $("q-top").classList.toggle("is-single", !!F.qualityOwn);
  }

  function renderSevBars() {
    const counts = severityCounts(activeFindings());
    const max = Math.max(1, ...Object.values(counts));
    const what = { blocker: "fix before merging", major: "fix soon", minor: "when there is time" };
    $("sev-bars").innerHTML = ["blocker", "major", "minor"].map((k) =>
      `<div class="sev-row"><span class="sev-label sev-${k}">${k[0].toUpperCase() + k.slice(1)}</span><b>${counts[k]}</b>` +
      `<span class="sev-track"><span class="sev-fill ${k}" style="width:${(counts[k] / max) * 100}%"></span></span><span class="soft">${what[k]}</span></div>`).join("");
  }

  function snippetHTML(f) {
    if (!f.snippet) return "The report has no code for this one.";
    const start = f.snippetFrom || Math.max(1, f.line - 1);
    return f.snippet.map((text, k) => {
      const n = start + k;
      return `<span class="sn-line${n === f.line ? " is-hit" : ""}"><span class="sn-no">${n}</span>${esc(text) || " "}</span>`;
    }).join("");
  }

  function renderFindings() {
    const q = findingQuery.trim().toLowerCase();
    const rows = activeFindings()
      .filter((f) => sevFilter === "all" || f.sev === sevFilter)
      .filter((f) => !q || [f.rule, f.msg, f.file].some((s) => s.toLowerCase().includes(q)));
    $("findings-count").textContent = `${rows.length} of ${activeFindings().length}`;
    $("findings-body").innerHTML = rows.length
      ? rows
          .map((f) => {
            const i = F.findings.indexOf(f);
            const open = i === openFinding;
            return `<tr class="finding${open ? " is-open" : ""}" data-i="${i}">` +
              `<td><span class="sev-${f.sev}">${f.sev[0].toUpperCase() + f.sev.slice(1)}</span></td>` +
              `<td><button class="finding-toggle" aria-expanded="${open}" aria-controls="snippet-${i}">${esc(f.rule)}</button></td>` +
              `<td>${esc(f.msg)}</td>` +
              `<td class="file">${path(f.file)}</td><td class="num">${f.line || ""}</td></tr>` +
              (open
                ? `<tr class="snippet-row" id="snippet-${i}"><td colspan="5"><pre class="snippet">${snippetHTML(f)}</pre></td></tr>`
                : "");
          })
          .join("")
      : `<tr><td colspan="5" class="empty">Nothing matches. Clear the search, pick All, or switch a rule set back on.</td></tr>`;
  }

  // SARIF 2.1.0, with the findings of the rule sets that are on
  function sarif() {
    const list = activeFindings();
    const level = { blocker: "error", major: "warning", minor: "note" };
    return {
      $schema: "https://json.schemastore.org/sarif-2.1.0.json",
      version: "2.1.0",
      runs: [{
        tool: { driver: { name: "testbench", informationUri: "https://github.com/JadenB9/testbench",
          rules: [...new Set(list.map((f) => f.rule))].map((id) => ({ id })) } },
        ...(F.qualityOwn ? {} : { properties: { note: "sample data" } }),
        results: list.map((f) => ({
          ruleId: f.rule,
          level: level[f.sev],
          message: { text: f.msg },
          locations: [{ physicalLocation: { artifactLocation: { uri: f.file }, ...(f.line ? { region: { startLine: f.line } } : {}) } }],
        })),
      }],
    };
  }

  function renderScatter() {
    const box = $("scatter");
    const W = Math.max(260, box.clientWidth), H = 260, L = 44, B = 40, T = 12, R = 14;
    const maxX = Math.ceil((Math.max(...F.files.map((f) => f.complexity)) + 1) / 5) * 5;
    const x = (v) => L + (v / maxX) * (W - L - R);
    const y = (v) => T + (1 - v / 100) * (H - T - B);
    let out = `<rect class="risk-zone" x="${x(14)}" y="${y(70)}" width="${x(maxX) - x(14)}" height="${y(0) - y(70)}"/>`;
    for (let g = 0; g <= 100; g += 25) out += `<path class="grid" d="M${L} ${y(g)}H${W - R}"/><text x="${L - 8}" y="${y(g) + 4}" text-anchor="end">${g}</text>`;
    for (let g = 0; g <= maxX; g += 5) out += `<path class="grid" d="M${x(g)} ${T}V${H - B}"/><text x="${x(g)}" y="${H - B + 17}" text-anchor="middle">${g}</text>`;
    out += `<text x="${L}" y="${H - 5}">Complexity</text><text transform="translate(12 ${H - B}) rotate(-90)">Covered, %</text>`;
    const risky = (p) => p.complexity > 14 && p.coverage < 70;
    const taken = F.files.map((p) => ({ l: x(p.complexity) - 6, r: x(p.complexity) + 6, t: y(p.coverage) - 6, b: y(p.coverage) + 6 }));
    F.files.forEach((p) => {
      const px = x(p.complexity), py = y(p.coverage);
      out += `<circle class="pt${risky(p) ? " is-risk" : ""}" cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="5"><title>${esc(p.file)}: complexity ${p.complexity}, ${p.coverage}% covered</title></circle>`;
      if (!risky(p)) return;
      // the first free spot around the point; the tooltip has the rest
      const name = p.file.split("/").pop();
      const w = name.length * 7.3;
      const spot = [[-9 - w, 4], [9, 4], [-w / 2, 19], [-w / 2, -10], [-9 - w, 17], [9, 17], [9, -9], [-9 - w, -9]]
        .map(([dx, dy]) => ({ l: px + dx, r: px + dx + w, t: py + dy - 10, b: py + dy + 3, y: py + dy }))
        .find((b) => b.r < W - 2 && b.l > L && b.b < H - B && !taken.some((t) => b.l < t.r && b.r > t.l && b.t < t.b && b.b > t.t));
      if (!spot) return;
      taken.push(spot);
      out += `<text class="pt-name" x="${spot.l.toFixed(1)}" y="${spot.y.toFixed(1)}">${esc(name)}</text>`;
    });
    box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Test coverage of each file against its complexity">${out}</svg>`;
  }

  function renderHotspots() {
    const scored = F.files.map((f) => ({ ...f, score: f.churn * f.complexity })).sort((a, b) => b.score - a.score).slice(0, 8);
    $("hotspots").innerHTML = scored.map((h) =>
      `<tr><td class="file">${path(h.file)}</td><td class="risk"><span class="hs-bar" style="width:${(h.score / scored[0].score) * 100}%"></span></td>` +
      `<td class="num">${h.churn}</td><td class="num">${h.complexity}</td><td class="num">${h.coverage}%</td></tr>`).join("");
  }

  function chips(groupId, onPick) {
    const group = $(groupId);
    const all = group.querySelectorAll("button");
    const set = (value) => all.forEach((c) => {
      const on = c.dataset.value === value;
      c.setAttribute("aria-pressed", String(on));
    });
    group.addEventListener("click", (e) => {
      const chip = e.target.closest("button");
      if (!chip) return;
      set(chip.dataset.value);
      onPick(chip.dataset.value);
    });
    return set;
  }

  let setRunChip, setSuiteChip, setSevChip;

  function setFilters() {
    runFilter = suiteFilter = sevFilter = "all";
    runQuery = findingQuery = $("run-search").value = $("finding-search").value = "";
    setRunChip("all");
    setSuiteChip("all");
    setSevChip("all");
  }

  function initFilters() {
    setRunChip = chips("run-filter", (v) => { runFilter = v; renderRuns(); writeState(); });
    setSuiteChip = chips("suite-filter", (v) => { suiteFilter = v; renderTree(); writeState(); });
    setSevChip = chips("finding-filter", (v) => { sevFilter = v; renderFindings(); writeState(); });
    setRunChip(runFilter);
    setSuiteChip(suiteFilter);
    setSevChip(sevFilter);

    const rs = $("run-search");
    rs.value = runQuery;
    rs.addEventListener("input", () => { runQuery = rs.value; renderRuns(); writeState(); });
    const fs = $("finding-search");
    fs.value = findingQuery;
    fs.addEventListener("input", () => { findingQuery = fs.value; renderFindings(); writeState(); });

    $("btn-log").addEventListener("click", () => {
      download(`run-${currentRun.id}.log`, runLog(currentRun), "text/plain");
      notice(`Saved run-${currentRun.id}.log`);
    });
    $("btn-copy").addEventListener("click", () => {
      const names = suitesFor(currentRun).flatMap((s) => s.cases.filter((c) => c.status === "failed").map((c) => `${s.name}: ${c.name}`));
      navigator.clipboard.writeText(names.join("\n")).then(
        () => notice(`Copied ${names.length} ${names.length === 1 ? "name" : "names"}`),
        () => notice("The browser didn't allow copying. The log has the same list."));
    });
    $("btn-details").addEventListener("click", openDrawer);
    $("drawer-close").addEventListener("click", () => $("drawer").close());
    $("drawer").addEventListener("close", writeState);
    // a click on the backdrop lands on the dialog element itself
    $("drawer").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
    $("help").addEventListener("click", (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
    $("help-close").addEventListener("click", () => $("help").close());
    $("btn-help").addEventListener("click", () => $("help").showModal());

    $("btn-sarif").addEventListener("click", () => {
      download("testbench.sarif", JSON.stringify(sarif(), null, 2), "application/sarif+json");
      notice(`Saved ${activeFindings().length} findings as testbench.sarif`);
    });

    $("findings-body").addEventListener("click", (e) => {
      const row = e.target.closest("tr.finding");
      if (!row) return;
      const i = Number(row.dataset.i);
      openFinding = openFinding === i ? -1 : i;
      renderFindings();
      const btn = $("findings-body").querySelector(`tr[data-i="${i}"] .finding-toggle`);
      if (btn && e.target.closest(".finding-toggle")) btn.focus();
    });

    // A click anywhere on the paper picks the run in that column
    $("paper").addEventListener("click", (e) => {
      const plot = $("paper").querySelector(".ch-plot").getBoundingClientRect();
      if (e.clientX < plot.left || e.clientX >= plot.right) return;
      selectRun(F.runs[Math.min(F.runs.length - 1, Math.floor(((e.clientX - plot.left) / plot.width) * F.runs.length))]);
    });
    // A finger can slide along the chart; the runs are too narrow to hit one by one
    const slide = (e) => {
      if (e.pointerType !== "touch") return;
      const plot = $("paper").querySelector(".ch-plot").getBoundingClientRect();
      const i = Math.floor(((e.clientX - plot.left) / plot.width) * F.runs.length);
      const run = F.runs[Math.min(F.runs.length - 1, Math.max(0, i))];
      if (run !== currentRun) selectRun(run);
    };
    // every run draws the chart again, so the box itself has to hold on to the finger
    $("paper").addEventListener("pointerdown", (e) => { if (e.pointerType === "touch") $("paper").setPointerCapture(e.pointerId); });
    $("paper").addEventListener("pointermove", slide);
    $("btn-older").addEventListener("click", () => stepChart(-1));
    $("btn-newer").addEventListener("click", () => stepChart(1));
    $("paper").addEventListener("keydown", (e) => {
      const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      const next = d && e.target.dataset.pick && F.runs[runIndex(currentRun) + d];
      if (next) { e.preventDefault(); selectRun(next); }
    });
    $("flaky-body").addEventListener("click", (e) => {
      const b = e.target.closest("[data-test]");
      if (!b) return;
      selectedCase = { suite: b.dataset.suite, case: withStatus(findCase(b.dataset.suite, b.dataset.test), currentRun) };
      renderTree();
      renderDetail();
      writeState();
      $("detail-body").scrollIntoView({ block: "center" });
    });

    let resizeTimer = null;
    window.addEventListener("resize", () => {
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(renderSized, 120);
    });
  }

  // Charts are drawn to fit, so they wait until their tab is showing
  function renderSized() {
    if (activeTab === "runs") renderPaper();
    else if (!F.qualityOwn) renderScatter();
  }

  function stepChart(delta) {
    const next = F.runs[runIndex(currentRun) + delta];
    if (next) selectRun(next);
  }

  function stepRun(delta, focusItem) {
    const list = visibleRuns();
    const next = list[list.indexOf(currentRun) + delta];
    if (!next) return;
    selectRun(next);
    const item = $("run-list").querySelector(".run-item.is-active");
    if (item) {
      item.scrollIntoView({ block: "nearest" });
      if (focusItem) item.focus();
    }
  }

  function initKeys() {
    document.addEventListener("keydown", (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      const typing = t && ["INPUT", "SELECT", "TEXTAREA"].includes(t.tagName) && t.type !== "checkbox";
      if (typing) {
        if (e.key === "Escape") t.blur();
        return;
      }
      if (document.querySelector("dialog[open]")) return; // dialogs handle Escape themselves
      const inRail = t && t.closest && t.closest("#run-list");
      switch (e.key) {
        case "j": if (activeTab === "runs") stepRun(1, inRail); break;
        case "k": if (activeTab === "runs") stepRun(-1, inRail); break;
        case "ArrowDown": if (inRail) { e.preventDefault(); stepRun(1, true); } break;
        case "ArrowUp": if (inRail) { e.preventDefault(); stepRun(-1, true); } break;
        case "1": showTab("runs"); break;
        case "2": showTab("quality"); break;
        case "i": if (activeTab === "runs") openDrawer(); break;
        case "/": e.preventDefault(); (activeTab === "runs" ? $("run-search") : $("finding-search")).focus(); break;
        case "t": toggleTheme(); break;
        case "o": $("file-input").click(); break;
        case "?": $("help").showModal(); break;
        default: return;
      }
    });
  }

  const STORE = "testbench.reports";

  // Opened reports replace the sample on the tab they belong to
  function use(own) {
    F = { ...SAMPLE };
    if (own.runs) Object.assign(F, { runs: own.runs.runs, suites: own.runs.suites, flaky: own.runs.flaky, stageNames: own.runs.stageNames, runsOwn: own.runs.files });
    if (own.quality) Object.assign(F, { rulesets: own.quality.rulesets, findings: own.quality.findings, qualityOwn: own.quality.files });
    openFinding = -1;
    compareWith = null;
  }

  function renderSource() {
    const files = activeTab === "runs" ? F.runsOwn : F.qualityOwn;
    $("source-text").textContent = files
      ? (files.length === 1 ? `Showing ${files[0]}.` : `Showing ${files.length} files of yours.`) + " Nothing was uploaded."
      : activeTab === "runs"
        ? "These runs are made up, for a project that doesn't exist. Open JUnit XML files to see your own, one file per run."
        : "These findings are made up, for a project that doesn't exist. Open a SARIF file to see your own.";
    $("btn-sample").hidden = !F.runsOwn && !F.qualityOwn;
    const onMain = $("run-filter").querySelector('[data-value="main"]');
    onMain.hidden = !!F.runsOwn;
  }

  function renderAll() {
    renderSource();
    renderRunsTab();
    renderQuality();
    renderHotspots();
    renderSized();
  }

  let own = {};
  try { own = JSON.parse(localStorage.getItem(STORE)) || {}; } catch (e) { own = {}; }

  async function openFiles(list) {
    const files = await Promise.all([...list].map(async (f) => ({ name: f.name, text: await f.text() })));
    if (!files.length) return;
    const got = window.Reports.readReports(files);
    const box = $("problems");
    box.textContent = got.problems.join(" ");
    box.hidden = !got.problems.length;
    if (!got.runs && !got.quality) return;
    own = { runs: got.runs || own.runs, quality: got.quality || own.quality };
    let kept = true;
    try { localStorage.setItem(STORE, JSON.stringify(own)); } catch (e) { kept = false; localStorage.removeItem(STORE); }
    use(own);
    setFilters();
    selectRunQuietly(newest());
    if (!got.runs) activeTab = "quality";
    else if (activeTab === "quality" && !got.quality) activeTab = "runs";
    showTab(activeTab);
    renderAll();
    if (!kept) notice("Too big to remember, so open the files again next time.");
  }

  function selectRunQuietly(run) {
    currentRun = run;
    selectedCase = firstFailure(run);
  }

  function initSource() {
    // an iPhone doesn't know SARIF and would gray those files out
    if (matchMedia("(pointer: coarse)").matches) $("file-input").removeAttribute("accept");
    $("btn-open").addEventListener("click", () => $("file-input").click());
    $("file-input").addEventListener("change", (e) => { openFiles(e.target.files); e.target.value = ""; });
    $("btn-sample").addEventListener("click", () => {
      own = {};
      try { localStorage.removeItem(STORE); } catch (e) { /* storage off */ }
      $("problems").hidden = true;
      use(own);
      setFilters();
      selectRunQuietly(newest());
      showTab(activeTab);
      renderAll();
      $("btn-open").focus();
    });
    document.addEventListener("dragover", (e) => { if (e.dataTransfer.types.includes("Files")) e.preventDefault(); });
    document.addEventListener("drop", (e) => {
      if (!e.dataTransfer.files.length) return;
      e.preventDefault();
      openFiles(e.dataTransfer.files);
    });
  }

  try { use(own); if (!newest()) throw new Error("empty"); } catch (e) { own = {}; use(own); }
  currentRun = newest();
  initTheme();
  initTabs();
  const wantDrawer = readState();
  initFilters();
  initSource();
  initKeys();
  showTab(activeTab);
  renderAll();
  if (wantDrawer) openDrawer();
  if (document.fonts) document.fonts.ready.then(renderSized);
})();
