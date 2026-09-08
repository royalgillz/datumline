# Datumline

Datumline is a role-based quality-assurance workflow for care-navigation calls. A QA specialist scores a call against the program's rubric, a QA lead reviews the score, operations staff coach the care navigator, and every step runs against a service-level clock with a full audit history.

This is a pilot build. It runs on one machine and every name, call and record in it is synthetic test data. It holds no patient information.

## What it does

- **Scoring and review.** Evaluations move from draft to submitted, reviewed, returned or closed, each step owned by one role and timed by the SLA engine.
- **Coaching and recurrence.** Findings route to coaching, and repeated findings for the same care navigator open a recurrence case.
- **My Work and notifications.** Each role sees its own queue, live updates and reminders before a deadline passes.
- **Insights.** An overview with drill-down, a workflow map, a weekly brief, SLA compliance and a report builder, each scoped to the programs a user may see.
- **AI agreement.** Closed manual audits are the reference that AI ratings are checked against: exact agreement, agreement within one point and the mean difference, per rubric, with the largest disagreements. A built-in offline scorer runs by default over synthetic transcripts; a hosted model scorer turns on only when a key and model are configured. AI ratings never change an evaluation.
- **Administration.** Users, programs, rubrics, calendars, breach categories and system health, all audited.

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
npm run test:e2e       # Playwright, every role, light and dark
```

## Deploy

`DEPLOY.md` covers running Datumline beyond localhost: the container image, the settings it needs, the first administrator, a reverse proxy with HTTPS, the optional inactivity timeout and backups.

## Data

Every person, program and call in this repository is invented for testing. Do not load real patient or member information into a pilot store.
