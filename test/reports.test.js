// Reading JUnit XML and SARIF. Run with `node --test`.
const test = require("node:test");
const assert = require("node:assert/strict");
const { parseXML, readReports } = require("../js/reports.js");

const junit = (stamp, cases) => `<?xml version="1.0"?>\n<testsuites><testsuite name="pytest" timestamp="${stamp}" time="2.5">${cases}</testsuite></testsuites>`;
const pass = (n) => `<testcase classname="tests.cart" name="${n}" time="0.1"/>`;
const fail = (n) => `<testcase classname="tests.cart" name="${n}" time="0.2"><failure message="1 &lt; 2 &amp; &#39;x&#39;"><![CDATA[Traceback <here>\nE  assert]]></failure></testcase>`;

test("xml: attributes, entities, CDATA, comments, stray end tags", () => {
  const x = parseXML("<!DOCTYPE a><a b='1 > 0'><!-- <c/> --><c>x &#x41;<![CDATA[<y>]]></c></z></a>");
  assert.equal(x.children[0].attrs.b, "1 > 0");
  assert.equal(x.children[0].children.length, 1);
  assert.equal(x.children[0].children[0].text, "x A<y>");
});

test("junit: several files become runs in time order", () => {
  const { runs: r, problems } = readReports([
    { name: "b.xml", text: junit("2026-01-02T10:00:00", fail("adds") + pass("empties")) },
    { name: "a.xml", text: "\uFEFF" + junit("2026-01-03T10:00:00", pass("adds") + pass("empties")) },
    { name: "c.xml", text: junit("2026-01-01T10:00:00", pass("adds") + '<testcase classname="tests.user" name="new"><skipped/></testcase>') },
  ]);
  assert.deepEqual(problems, []);
  assert.deepEqual(r.runs.map((x) => [x.message, x.status, x.passed, x.failed, x.skipped]), [["c.xml", "passed", 1, 0, 1], ["b.xml", "failed", 1, 1, 0], ["a.xml", "passed", 2, 0, 0]]);
  assert.deepEqual(r.suites.map((s) => [s.name, s.cases.map((c) => c.history)]), [["tests.cart", ["PFP", "-PP"]], ["tests.user", ["S--"]]]);
  assert.equal(r.suites[0].cases[0].details[1].assertion, "1 < 2 & 'x'");
  assert.match(r.suites[0].cases[0].details[1].stack, /Traceback <here>/);
  assert.deepEqual(r.flaky, [{ suite: "tests.cart", test: "adds" }]);
  assert.equal(r.runs[0].stages[0], 2.5);
});

test("junit: no timestamps means file-name order; same name twice is kept apart", () => {
  const one = '<testsuite name="s"><testcase name="t" time="1,200.5"/><testcase name="t"><error type="Boom"/></testcase></testsuite>';
  const { runs: r } = readReports([{ name: "run-10.xml", text: one }, { name: "run-9.xml", text: one }]);
  assert.deepEqual(r.runs.map((x) => x.message), ["run-9.xml", "run-10.xml"]);
  assert.deepEqual(r.suites[0].cases.map((c) => c.name), ["t", "t (2)"]);
  assert.equal(r.suites[0].cases[1].details[0].assertion, "Boom");
  assert.equal(r.suites[0].cases[0].seconds[0], 1200.5);
});

test("sarif: levels, default levels, snippets", () => {
  const doc = { version: "2.1.0", runs: [{ tool: { driver: { name: "lint", rules: [{ id: "a", defaultConfiguration: { level: "error" } }, { id: "b" }] } }, results: [
    { ruleId: "b", message: { text: "second" }, locations: [{ physicalLocation: { artifactLocation: { uri: "src/a%20b.js" }, region: { startLine: 7, snippet: { text: "let x\n" } } } }] },
    { ruleIndex: 0, message: { text: "first" } },
  ] }] };
  const { quality: q } = readReports([{ name: "x.sarif", text: JSON.stringify(doc) }]);
  assert.deepEqual(q.findings.map((f) => [f.sev, f.rule, f.file, f.line]), [["blocker", "a", "", 0], ["major", "b", "src/a b.js", 7]]);
  assert.deepEqual(q.findings[1].snippet, ["let x"]);
  assert.deepEqual(q.rulesets, [{ name: "lint", count: 2, enabled: true }]);
});

test("sarif: a file from somebody else can't put markup in place of a line number", () => {
  const bad = '<img src=x onerror=alert(1)>';
  const doc = { runs: [null, { tool: null, results: [null, { ruleId: { a: 1 }, message: { text: 5 }, locations: [{ physicalLocation: { artifactLocation: { uri: 7 }, region: { startLine: bad, snippet: { text: "x" } } } }] },
    { ruleId: "a", message: { text: "b" }, locations: [{ physicalLocation: { region: { startLine: "7" } } }] }] }] };
  const { quality: q } = readReports([{ name: "x.sarif", text: JSON.stringify(doc) }]);
  assert.deepEqual(q.findings.map((f) => [f.rule, f.msg, f.file, f.line, f.snippetFrom]), [["no rule id", "", "", 0, 1], ["a", "b", "", 7, 0]]);
  assert.match(readReports([{ name: "y.sarif", text: '{"runs":[null]}' }]).problems[0], /not a SARIF report/);
});

test("other files are named, not swallowed", () => {
  const { runs, quality, problems } = readReports([
    { name: "a.txt", text: "hello" }, { name: "b.json", text: "{}" }, { name: "c.json", text: "{" }, { name: "d.xml", text: "<note/>" }, { name: "e.xml", text: "<testsuite/>" }, { name: "f.xml", text: "" },
  ]);
  assert.equal(runs, null);
  assert.equal(quality, null);
  assert.equal(problems.length, 6);
});
