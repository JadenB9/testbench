# testbench

A bench for test results: every run on one roll of chart paper, with the suites,
the failure and the flaky tests underneath. A second tab does the same for static
analysis findings.

Live: **https://j4den.com/testbench/**

It opens on sample data for a project that doesn't exist. **Open your results**
(or drop files on the page) to use your own: JUnit XML, one file per run, and
SARIF. Files are read in the browser and never uploaded. They are remembered in
`localStorage` until you go back to the sample.

## What it does

**Test runs.** Passed, failed, skipped, time and coverage share one axis, and a
line runs through the run you picked. Click a column, use the list, or press `j`
and `k`. Below are the suites with each test's record over every run, the
assertion with its diff and stack trace, and the tests that keep changing their
mind. The details panel has the commit, the time per stage, a comparison with any
other run, and the run as a log or as JUnit XML.

**Code quality.** Rule sets to switch on and off, findings by severity with the
flagged lines, coverage against complexity, and the complex files that change most.
What is showing can be saved as SARIF 2.1.0.

The run, tab, filters and test are in the address, so a link opens on the same
view. Light and dark follow the `theme` key the rest of j4den.com uses. `?` lists
the keys.

What a report file can't say isn't filled in: JUnit has no branch, author or
coverage, and SARIF has no complexity or churn, so those parts are left out.

## Running it

No build step and no dependencies.

```bash
python3 -m http.server 8000     # then open http://localhost:8000
node --test test/*.test.js
```

## Layout

```
index.html              both tabs, the details panel and the key list
css/testbench.css       light and dark
js/fixtures.js          the sample data
js/reports.js           reads JUnit XML and SARIF into the same shape
js/testbench.js         drawing and interaction
fonts/                  IBM Plex Sans, Space Grotesk and JetBrains Mono
test/                   the sample agrees with itself; the readers read
```

## The data

Everything is drawn from one object. In the sample:

| key | shape |
|---|---|
| `runs` | `{id, status, branch, sha, author, trigger, pr?, message, startedAt, stages[], passed, failed, skipped, coverage, failedBy?}`, oldest first |
| `suites` | `{name, total, skipped, duration, cases[]}`, a case is `{name, duration, history, detail?}` |
| `flaky` | `{suite, test, owner}` |
| `rulesets` | `{name, prefix, count, enabled}` |
| `findings` | `{sev, rule, msg, file, line, snippet[3]}` |
| `files` | `{file, churn, complexity, coverage}` |
| `scan` | the figures at the top of the code quality tab |

- A case's `history` has one letter per run: `P`, `F`, `S`, or `-` when it didn't
  run. First failure and flakiness are worked out from it.
- The sample lists only some cases of each suite, so `failedBy` holds the full
  count per suite.
- "12 min ago" is measured from `now` in the sample, so it reads the same any day.

Runs read from files have a verdict, a time and a failure for every case in every
run instead (see `js/reports.js`).

## Licence

MIT. IBM Plex Sans, Space Grotesk and JetBrains Mono are under the SIL Open Font License 1.1, see `fonts/OFL.txt`.
