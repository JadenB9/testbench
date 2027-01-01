# testbench

Do all my projects still pass their tests, and if not, what broke, where and since when?

Live: **https://j4den.com/testbench/**

Each project runs its tests on GitHub Actions, on a page of its own. This puts them
all on one: a row per project with the failing ones first, its last 30 runs, what is
wrong in words, how long the tests take, and the dependency updates that are waiting.

Choose a project for its runs on one chart, the jobs and steps of each run, the error
GitHub noted, the steps that fail now and then, and links to the run and its log.
**Check now** asks GitHub from the browser, which allows 60 questions an hour.

The view is in the address, so a link opens on the same project and run. Light and
dark follow the `theme` key the rest of j4den.com uses. `?` lists the keys.

It also opens files of your own: JUnit XML, one file per run, and SARIF. They are read
in the browser, never uploaded, and kept in `localStorage` until you remove them. There
is a sample for a project that doesn't exist, to see what those views look like.

## Where the results come from

`scripts/collect.mjs` runs every hour (`.github/workflows/collect.yml`). It lists the
public repositories, keeps the ones that have workflows, reads their runs through
GitHub's API and writes `projects.json`. The workflow puts that file on the branch
`data`, which always has one commit with one file. The page reads it from there:

    https://raw.githubusercontent.com/JadenB9/testbench/data/projects.json

- A project fails when the newest finished run of one of its workflows on the default
  branch failed. "Since" is the first run of that unbroken row of failures.
- Runs already in the file aren't asked for again, so most hours take about 70 questions.
- If a project can't be read, its old results stay with the time they were read. If
  GitHub doesn't answer at all, nothing is written, and the page says how old its file is.
- When nothing changed, the file is only written again after three hours.
- `data/projects.json` is a copy for when the branch can't be reached.

### Private projects

The ones named at the top of `scripts/collect.mjs` are added when the repository has a
secret `PROJECTS_TOKEN`: a fine-grained token for just those repositories, with
**Actions: read** and **Pull requests: read** (Metadata: read comes with them). Their
part of the file has the names of the project, workflows, jobs and steps, the results,
the times, and links that only open for someone with access. Commit messages, branches,
hashes, people and error text are never written. No other private repository is named.

## Running it

No build step and no dependencies.

```bash
python3 -m http.server 8000     # then open http://localhost:8000
node --test
GITHUB_TOKEN=$(gh auth token) node scripts/collect.mjs --before data/projects.json --out projects.json
```

## Layout

```
index.html              all views, the details panel and the key list
css/testbench.css       light and dark
js/projects.js          GitHub's answers into projects, for the page and the collector
js/reports.js           reads JUnit XML and SARIF
js/fixtures.js          the sample
js/testbench.js         drawing and interaction
scripts/collect.mjs     the hourly check
data/projects.json      a copy of the results
fonts/                  J4 Sans, Space Grotesk and JetBrains Mono
test/                   the collector, the readers and the sample
```

## The file

`{version, owner, checked, projects[]}`, and for each project:

| key | what |
|---|---|
| `name`, `branch`, `page`, `private`, `readAt` | the repository, its default branch and homepage, and when it was last read |
| `workflows` | the ones that count, without automatic ones such as Dependabot's |
| `failing` | `{workflow, job, step, since, sure, run}` for each failing workflow. `sure` is false when the row of failures may have started before the oldest run in the file |
| `updates` | open Dependabot requests: number, title, result, and the run that failed |
| `names` | names of jobs and steps; the runs refer to them by position |
| `runs` | the last 30, oldest first: number, workflow, branch, event, title, hash, start, seconds, result, attempt, and the jobs with their steps |

Results are one letter: `P` passed, `F` failed, `C` cancelled, `S` skipped. The short
keys are written and read by `pack` and `unpack` in `js/projects.js`.

## Licence

MIT. J4 Sans (IBM Plex Sans, cut down and renamed), Space Grotesk and JetBrains Mono are under the SIL Open Font License 1.1, see `fonts/OFL.txt`.
