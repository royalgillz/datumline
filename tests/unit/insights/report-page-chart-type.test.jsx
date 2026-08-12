// The report page renders a run only once its definition is read (reporting
// design, Report screens; RPT-SCREEN-011, RPT-VIEW-001): the definition's
// chart type decides how the figures render, so a run that answers before the
// definition read keeps the first-load skeleton instead of drawing the
// figures in another form (a table) and swapping it for the chart a moment
// later, which a reader saw as a flash and which took a drill link away from
// under a click.
import { waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { installPrimitiveDomShims } from '../helpers/primitives-part1.jsx';
import { installResizeObserverStub } from '../helpers/primitives-part2.jsx';
import { resetBrowserState, setViewportWidth } from '../helpers/shell.jsx';
import { deferred, reply } from '../../helpers/server/boot-fake-api.js';
import { closeReportBoot, definitionFixture, FIND, reportBoot, reportResultFixture, reportRunBody, RUN_PATH } from '../../helpers/ui/report-fixtures.js';

beforeAll(async () => {
  installPrimitiveDomShims();
  installResizeObserverStub();
  await import('../../../src/app/App.jsx');
}, 60000);

beforeEach(() => {
  resetBrowserState();
  setViewportWidth(1280);
});

afterEach(() => {
  closeReportBoot();
  resetBrowserState();
});

const main = () => document.getElementById('main-content');

describe('a run that answers before the definition', () => {
  // @spec RPT-SCREEN-011
  it('keeps the skeleton until the definition is read, then draws the chart type it names and never a table first', async () => {
    const definition = definitionFixture({ n: 71, status: 'published', versions: 1, content: { name: 'Bars by program', groupBy: 'program', chartType: 'bar' } });
    const latest = definition.publishedVersions.at(-1);
    const runBody = reportRunBody(
      reportResultFixture({
        groupBy: latest.content.groupBy,
        chartType: latest.content.chartType,
        metrics: latest.content.metrics.map((m) => m.key),
        definitionId: definition.id,
        publishedVersion: latest.publishedVersion,
      }),
    );
    const read = deferred();
    await reportBoot({
      role: 'qa_lead',
      hash: `#/reports/${definition.id}`,
      definitions: [definition],
      responses: { [`GET /api/report-definitions/${definition.id}`]: [read], [`POST ${RUN_PATH}`]: [() => reply(200, runBody)] },
    });

    await waitFor(() => expect(main().querySelector('[data-slot="skeleton"]')).not.toBeNull(), FIND);
    // The run has answered; with no definition yet nothing is drawn as a table.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(main().querySelector('table')).toBeNull();
    expect(main().querySelector('a[href^="#/insights/drill?"]')).toBeNull();

    read.release(reply(200, { data: definition, meta: { storeRev: 42 } }));
    await waitFor(() => expect(main().querySelector('[data-slot="skeleton"]')).toBeNull(), FIND);
    // A bar chart: the figures in a chart frame with its data-table toggle, not a table on the page.
    expect(main().querySelector('table')).toBeNull();
    expect([...main().querySelectorAll('button')].some((b) => b.textContent.trim() === 'Show data table')).toBe(true);
  });
});
