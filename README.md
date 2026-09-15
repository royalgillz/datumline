# Datumline

[![Tests](https://github.com/royalgillz/datumline/actions/workflows/test.yml/badge.svg)](https://github.com/royalgillz/datumline/actions/workflows/test.yml) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Datumline is a role-based quality-assurance workflow for care-navigation calls. A QA specialist scores a call against the program's rubric, a QA lead reviews the score, operations staff coach the care navigator, and every step runs against a service-level clock with a full audit history.

This is a pilot build. It runs on one machine and every name, call and record in it is synthetic test data. It holds no patient information.

![A QA Lead moves from My Work to the Pipeline board, opens an evaluation in the side panel and on its own page, then checks Insights and AI agreement](.github/screens/tour.gif)

## What it does

- **Scoring and review.** Evaluations move from draft to submitted, reviewed, returned or closed, each step owned by one role and timed by the SLA engine.
- **Coaching and recurrence.** Findings route to coaching, and repeated findings for the same care navigator open a recurrence case.
- **My Work and notifications.** Each role sees its own queue, live updates and reminders before a deadline passes.
- **Insights.** An overview with drill-down, a workflow map, a weekly brief, SLA compliance and a report builder, each scoped to the programs a user may see.
- **AI agreement.** Closed manual audits are the reference that AI ratings are checked against: exact agreement, agreement within one point and the mean difference, per rubric, with the largest disagreements. A built-in offline scorer runs by default over synthetic transcripts; a hosted model scorer turns on only when a key and model are configured. AI ratings never change an evaluation.
- **Administration.** Users, programs, rubrics, calendars, breach categories and system health, all audited.

## Screens

| | |
|---|---|
| ![My Work for the QA Lead: overdue and due-soon items, each with its SLA clock](.github/screens/my-work.png) | ![The Pipeline board: evaluations by stage with score, classification and SLA state](.github/screens/pipeline.png) |
| **My Work.** Each role's own queue, ordered by deadline. | **Pipeline.** Every open evaluation by stage, with its clock. |
| ![An evaluation under QA Lead review: stage track, score bands, rubric results and the review decision](.github/screens/evaluation.png) | ![Insights overview for the Program Director: score, classification and SLA figures for the last 30 days](.github/screens/insights.png) |
| **Evaluation.** Rubric results, stage history and the review decision. | **Insights.** Scores, classification and SLA compliance by period. |
| ![AI agreement: built-in scorer ratings compared with QA Lead validated ratings, overall and per rubric](.github/screens/ai-agreement.png) | |
| **AI agreement.** AI ratings checked against closed manual audits. | |

## Roles

QA Specialist, QA Lead, Operations, Operational Lead, Program Director and Administrator. Each role sees only its own capabilities and programs.

## Stack

Node 24, Express 5 and a JSON file store on the server; React 19, Vite 8 and Tailwind CSS 4 in the browser. Tests use Vitest and Playwright.

## Run it locally

```
npm install
npm run iam:init-env   # once: writes the session secret to .env
npm run seed           # once: creates a store with about three months of synthetic history
npm run dev            # API on 127.0.0.1:3101, app on http://localhost:5174
```

Sign in with one of the test accounts listed in `START-HERE.txt`. Running the app writes to `server/store/data.json`, with rolling backups beside it. Store shape changes ship as migration steps run by `npm run store:migrate`.

## Tests

```
npm run test:unit      # browser code (Vitest, jsdom)
npm run test:server    # server code
npm run test:api       # HTTP API against a real server
npm run test:e2e       # Playwright, every role (about two hours with two workers)
```

## Deploy

`DEPLOY.md` covers running Datumline beyond localhost: the container image, the settings it needs, the first administrator, a reverse proxy with HTTPS, the optional inactivity timeout and backups.

## Data

Every person, program and call in this repository is invented for testing. Do not load real patient or member information into a pilot store.

## License

MIT. See `LICENSE`.
