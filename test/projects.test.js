// How the page reads projects.json. Run with `node --test`.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const P = require("../js/projects.js");

const step = (name, result, secs = 3) => ({ name, result, secs });
const run = (n, result, over = {}) => ({
  id: 500 + n, n, workflow: "CI", main: true, branch: "main", event: "push", title: `Change ${n}`, sha: "abc1234", at: `2026-12-${10 + n}T05:00:00Z`, secs: 60 + n, result, attempt: 1,
  jobs: [{ name: "test", result, secs: 50, ...(result === "F" ? { id: 9000 + n, errors: [{ title: "adds up", text: "expected 3", file: "src/cart.ts", line: 7 }] } : {}),
    steps: [step("Install", "P"), step("Run tests", result), step("Build", result === "F" ? "S" : "P")] }], ...over,
});
const project = (runs, over = {}) => ({ name: "shop", branch: "main", private: false, page: "https://example.com/", readAt: "2026-12-29T05:00:00Z", workflows: [{ id: 7, name: "CI" }], updates: [], runs, failing: P.failingOf(runs, [{ name: "CI" }], null), ...over });

test("what is written is what is read", () => {
  const p = project([run(1, "P"), run(2, "F"), run(3, "P", { attempt: 2, tried: [{ job: "test", step: "Run tests" }] }), run(4, "C", { jobs: null })]);
  assert.deepEqual(P.unpack(JSON.parse(JSON.stringify(P.pack(p)))), p);
});

test("a damaged or strange file is refused", () => {
  const good = { version: 1, owner: "JadenB9", checked: "2026-12-29T05:00:00Z", projects: [P.pack(project([run(1, "P")]))] };
  assert.equal(P.readFile(good).projects.length, 1);
  for (const bad of [null, {}, { ...good, version: 2 }, { ...good, projects: null }, { ...good, checked: "soon" }]) assert.equal(P.readFile(bad), null);
  const link = P.readFile({ ...good, projects: [{ ...good.projects[0], page: "javascript:alert(1)" }] });
  assert.equal(link.projects[0].page, "", "only https pages are linked");
});

test("the verdict in words", () => {
  const ok = project([run(1, "P")]), bad = project([run(1, "F")]), side = project([run(1, "P", { main: false })]);
  assert.equal(P.verdict([ok, ok, ok]).text, "All 3 projects pass");
  assert.equal(P.verdict([ok, bad, ok]).text, "1 of 3 projects is failing");
  assert.equal(P.verdict([ok, bad, bad]).text, "2 of 3 projects are failing");
  assert.equal(P.verdict([ok, ok, side]).text, "2 of 3 projects pass, and 1 hasn't run on the main branch yet");
  assert.equal(P.verdict([ok, ok, ok], true).text, "All 3 projects passed", "old results speak of the past");
  assert.equal(P.verdict([ok, bad, bad], true).text, "2 of 3 projects were failing");
});

test("failing ones first, then the one that ran last", () => {
  const a = project([run(9, "P")], { name: "a" }), b = project([run(2, "F")], { name: "b" }), c = project([run(12, "P")], { name: "c" });
  assert.deepEqual(P.inOrder([a, b, c]).map((p) => p.name), ["b", "c", "a"]);
});

test("jobs and steps in the shape the page draws", () => {
  const F = P.toBench(project([run(1, "P"), run(2, "F"), run(3, "P")]), "JadenB9");
  assert.deepEqual(F.runs.map((r) => [r.label, r.status, r.passed, r.failed, r.skipped]), [["#1", "passed", 3, 0, 0], ["#2", "failed", 1, 1, 1], ["#3", "passed", 3, 0, 0]]);
  assert.deepEqual(F.suites[0].cases.map((c) => [c.name, c.history]), [["Install", "PPP"], ["Run tests", "PFP"], ["Build", "PSP"]]);
  const detail = F.suites[0].cases[1].details[1];
  assert.equal(detail.errors[0].text, "expected 3");
  assert.equal(detail.url, "https://github.com/JadenB9/shop/actions/runs/502/job/9002");
  assert.deepEqual(F.flaky, [{ suite: "test", test: "Run tests", failed: 1, ran: 3, retried: 0 }]);
  assert.ok(F.runs.every((r) => r.coverage === null && !("author" in r)), "nothing that GitHub didn't say");
});

test("a step that broke and was fixed once is not one that fails now and then", () => {
  const F = P.toBench(project([run(1, "F"), run(2, "F"), run(3, "P"), run(4, "P")]), "JadenB9");
  assert.deepEqual(F.flaky, []);
  const long = P.toBench(project([run(1, "P"), run(2, "F"), run(3, "F"), run(4, "P")]), "JadenB9");
  assert.deepEqual(long.flaky, []);
  const branch = P.toBench(project([run(1, "P"), run(2, "F", { main: false }), run(3, "P")]), "JadenB9");
  assert.deepEqual(branch.flaky, [], "a red branch says nothing about the step");
});

test("two workflows keep their runs, jobs and numbers apart", () => {
  const lint = (n, result) => run(n, result, { id: 700 + n, workflow: "Lint" });
  const F = P.toBench(project([run(1, "P"), lint(2, "P"), run(3, "P")], { workflows: [{ name: "CI" }, { name: "Lint" }] }), "JadenB9");
  assert.deepEqual(F.runs.map((r) => r.label), ["CI #1", "Lint #2", "CI #3"]);
  assert.deepEqual(F.suites.map((s) => [s.name, s.cases[0].history]), [["CI / test", "P-P"], ["Lint / test", "-P-"]]);
});

test("a run that never started, and one whose steps were not read", () => {
  const F = P.toBench(project([run(1, "F", { jobs: [{ name: "test", result: "F", secs: 0, id: 5, steps: [] }] }), run(2, "P", { jobs: null })]), "JadenB9");
  assert.deepEqual(F.suites[0].cases.map((c) => [c.name, c.history]), [["Start of the job", "F-"]]);
  assert.deepEqual(F.runs.map((r) => r.read), [true, false]);
});

test("the copy that is part of the page", () => {
  const text = fs.readFileSync(path.join(__dirname, "../data/projects.json"), "utf8");
  assert.ok(text.length < 400 * 1024);
  const file = P.readFile(JSON.parse(text));
  assert.ok(file.projects.length > 10);
  for (const p of file.projects) {
    assert.equal(p.private, false, p.name);
    assert.ok(p.runs.length > 0 && p.runs.length <= P.KEEP + p.workflows.length, p.name);
    const F = P.toBench(p, file.owner);
    F.suites.forEach((s) => s.cases.forEach((c) => assert.equal(c.history.length, F.runs.length)));
    assert.deepEqual(p.runs.map((r) => r.at), p.runs.map((r) => r.at).sort(), p.name + " is oldest first");
  }
});
