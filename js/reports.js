/* Turns report files into the shape the page draws (see the README).
   JUnit XML, one file per run -> runs, suites, flaky.
   SARIF 2.1.0                 -> rule sets, findings. */
(function (root) {
  "use strict";

  /* A small reader for the XML test runners write: elements, attributes, text
     and CDATA. No DOMParser, so it also runs under node for the tests. */
  const ENTITY = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
  function decode(s) {
    return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e) => {
      if (e[0] !== "#") return ENTITY[e] || all;
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : all;
    });
  }

  function parseXML(text) {
    const top = { name: "", attrs: {}, children: [], text: "" };
    const stack = [top];
    const token = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!(?!-)[^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
    let m;
    while ((m = token.exec(text))) {
      const here = stack[stack.length - 1];
      if (m[1] !== undefined) here.text += m[1];
      else if (m[2]) {
        const at = stack.map((n) => n.name).lastIndexOf(m[2]);
        if (at > 0) stack.length = at;
      } else if (m[3]) {
        const node = { name: m[3], attrs: {}, children: [], text: "" };
        for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) node.attrs[a[1]] = decode(a[2] !== undefined ? a[2] : a[3]);
        here.children.push(node);
        if (!m[5]) stack.push(node);
      } else if (m[6]) here.text += decode(m[6]);
    }
    return top;
  }

  const seconds = (v) => { const n = parseFloat(String(v || "").replace(/,/g, "")); return Number.isFinite(n) && n > 0 ? n : 0; };
  const byName = (a, b) => a.localeCompare(b, "en", { numeric: true });

  function readJUnit(name, text) {
    const found = [];
    const walk = (node, suite) => {
      for (const n of node.children) {
        if (n.name === "testsuite") walk(n, n);
        else if (n.name === "testsuites") walk(n, suite);
        else if (n.name === "testcase") found.push({ node: n, suite });
      }
    };
    const xml = parseXML(text);
    walk(xml, null);
    const suiteNodes = new Set(found.map((f) => f.suite));
    const seen = new Map();
    const cases = found.map(({ node, suite }) => {
      const a = node.attrs;
      // pytest and friends put everything in one suite; the class says more
      const group = (suiteNodes.size > 1 && suite && suite.attrs.name) || a.classname || (suite && suite.attrs.name) || "tests";
      const bad = node.children.find((c) => c.name === "failure" || c.name === "error");
      const base = a.name || "unnamed test";
      const key = group + "\u0000" + base;
      const nth = (seen.get(key) || 0) + 1;
      seen.set(key, nth);
      const body = bad ? bad.text.replace(/^\s*\n/, "").trimEnd() : "";
      return {
        suite: group,
        name: nth > 1 ? `${base} (${nth})` : base,
        seconds: seconds(a.time),
        status: bad ? "failed" : node.children.some((c) => c.name === "skipped") || /^(skipped|disabled|notrun)$/i.test(a.status || "") ? "skipped" : "passed",
        detail: bad ? { assertion: bad.attrs.message || body.split("\n")[0].trim() || bad.attrs.type || "failed", stack: body } : null,
      };
    });
    const first = xml.children.find((n) => /^testsuites?$/.test(n.name));
    if (!first) return null;
    const stamp = first.attrs.timestamp || first.children.map((c) => c.attrs.timestamp).find(Boolean);
    const total = seconds(first.attrs.time) ||
      first.children.reduce((n, c) => n + (c.name === "testsuite" ? seconds(c.attrs.time) : 0), 0) ||
      cases.reduce((n, c) => n + c.seconds, 0);
    return { name, cases, startedAt: stamp && !Number.isNaN(Date.parse(stamp)) ? new Date(stamp).toISOString() : null, seconds: total };
  }

  const LETTER = { passed: "P", failed: "F", skipped: "S" };

  // One parsed file per run. Oldest first by their timestamps, or by file name
  // when some have none.
  function buildRuns(parsed) {
    const list = parsed.slice().sort(parsed.every((p) => p.startedAt)
      ? (a, b) => (a.startedAt < b.startedAt ? -1 : a.startedAt > b.startedAt ? 1 : byName(a.name, b.name))
      : (a, b) => byName(a.name, b.name));
    const suites = new Map();
    const runs = list.map((p, i) => {
      const run = { id: i + 1, message: p.name, startedAt: p.startedAt, stages: [p.seconds], passed: 0, failed: 0, skipped: 0, coverage: null };
      for (const c of p.cases) {
        run[c.status]++;
        if (!suites.has(c.suite)) suites.set(c.suite, new Map());
        const cases = suites.get(c.suite);
        if (!cases.has(c.name)) cases.set(c.name, { name: c.name, marks: Array(list.length).fill("-"), seconds: Array(list.length).fill(0), details: {} });
        const row = cases.get(c.name);
        row.marks[i] = LETTER[c.status];
        row.seconds[i] = c.seconds;
        if (c.detail) row.details[i] = c.detail;
      }
      run.status = run.failed ? "failed" : "passed";
      return run;
    });
    const out = [...suites].sort((a, b) => byName(a[0], b[0])).map(([name, cases]) => ({
      name, cases: [...cases.values()].map(({ marks, ...c }) => ({ ...c, history: marks.join("") })),
    }));
    const flaky = [];
    for (const s of out) for (const c of s.cases) if (/P-*F-*P|F-*P-*F/.test(c.history.replace(/S/g, "-"))) flaky.push({ suite: s.name, test: c.name });
    return { runs, suites: out, flaky, stageNames: ["tests"], own: true, files: list.map((p) => p.name) };
  }

  // A report can come from anywhere, so a line is a number and a text is a text, whatever the file says
  const line = (v) => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  const words = (...list) => { const s = list.find((v) => typeof v === "string" && v); return s || ""; };
  const SEVERITY = { error: "blocker", warning: "major", note: "minor", none: "minor" };

  function readSarif(name, json) {
    if (!json || !Array.isArray(json.runs)) return null;
    const sets = [], findings = [];
    json.runs.filter(Boolean).forEach((run) => {
      const driver = (run.tool && run.tool.driver) || {};
      const rules = Array.isArray(driver.rules) ? driver.rules : [];
      const set = words(driver.name, name);
      sets.push({ name: set, count: rules.length, enabled: true });
      (Array.isArray(run.results) ? run.results : []).filter(Boolean).forEach((r) => {
        const rule = rules[r.ruleIndex] || rules.find((x) => x && x.id === r.ruleId) || {};
        const place = ((r.locations || [])[0] || {}).physicalLocation || {};
        const region = place.region || {};
        const shown = (place.contextRegion && place.contextRegion.snippet && place.contextRegion) || (region.snippet && region);
        const level = r.level || (rule.defaultConfiguration && rule.defaultConfiguration.level) || "warning";
        findings.push({
          sev: SEVERITY[level] || "major",
          rule: words(r.ruleId, rule.id, "no rule id"),
          msg: words(r.message && r.message.text, r.message && r.message.markdown, rule.shortDescription && rule.shortDescription.text),
          file: decodeURI_(words(place.artifactLocation && place.artifactLocation.uri)).replace(/^file:\/+/, "/"),
          line: line(region.startLine),
          snippet: shown ? String(shown.snippet.text || "").replace(/\n$/, "").split("\n") : null,
          snippetFrom: shown ? line(shown.startLine) || line(region.startLine) || 1 : 0,
          set,
        });
      });
    });
    return { sets, findings };
  }

  function decodeURI_(s) { try { return decodeURIComponent(s); } catch (e) { return s; } }

  function buildQuality(parsed, names) {
    const sets = new Map();
    for (const s of parsed.flatMap((p) => p.sets)) {
      const had = sets.get(s.name);
      if (had) had.count = Math.max(had.count, s.count);
      else sets.set(s.name, { ...s });
    }
    const order = { blocker: 0, major: 1, minor: 2 };
    const findings = parsed.flatMap((p) => p.findings).sort((a, b) => order[a.sev] - order[b.sev] || byName(a.file, b.file) || a.line - b.line);
    return { rulesets: [...sets.values()], findings, own: true, files: names };
  }

  // files: [{ name, text }]. Says which ones it could not read, and why.
  function readReports(files) {
    const junit = [], sarif = [], sarifNames = [], problems = [];
    for (const f of files) {
      const text = f.text.replace(/^\uFEFF/, "").trimStart();
      if (text[0] === "<") {
        const r = readJUnit(f.name, text);
        if (r && r.cases.length) junit.push(r);
        else problems.push(r ? `${f.name} has no tests in it.` : `${f.name} is XML, but not a JUnit report.`);
      } else if (text[0] === "{") {
        let json = null;
        try { json = JSON.parse(text); } catch (e) { problems.push(`${f.name} is damaged JSON.`); continue; }
        const r = readSarif(f.name, json);
        if (r && r.sets.length) { sarif.push(r); sarifNames.push(f.name); } else problems.push(`${f.name} is JSON, but not a SARIF report.`);
      } else problems.push(`${f.name} is neither JUnit XML nor SARIF.`);
    }
    return { runs: junit.length ? buildRuns(junit) : null, quality: sarif.length ? buildQuality(sarif, sarifNames) : null, problems };
  }

  const api = { parseXML, readReports };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Reports = api;
})(typeof window === "undefined" ? globalThis : window);
