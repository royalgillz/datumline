// Every primitive in src/ui forwards its ref to the DOM element it renders.
// Covers the primitives of area 4 and the value primitives: overlays, menus,
// tooltip, feedback, entity link, values, brand marks and status markers.
// Overlays open with defaultOpen so their content is in the DOM. A last case
// checks that this file and forwardRef.test.jsx together cover every
// component export of src/ui/index.js.
import '../helpers/primitives-part1.jsx';
import { createRef } from 'react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { render } from '@testing-library/react';
import * as ui from '@/ui/index.js';
import { SessionProvider } from '@/app/session.jsx';
import { HashRouterProvider } from '@/shell/router.jsx';
import { capabilitiesFor } from '@/domain/capabilities.js';
import { REPO_ROOT } from '../helpers/tokens-theme-build.js';

const {
  Button,
  Dialog,
  ConfirmDialog,
  Sheet,
  Popover,
  PopoverTrigger,
  PopoverContent,
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  TooltipProvider,
  Tooltip,
  Banner,
  EmptyState,
  StaleMarker,
  PreservedText,
  EntityLink,
  DateTime,
  Encounter,
  Score,
  MrnText,
  Kbd,
  BrandMark,
  BrandTile,
  ClassificationBadge,
  SeverityBadge,
  StatusPill,
  FlagTag,
  Field,
  FieldHint,
  FieldError,
  Input,
  ThresholdBand,
} = ui;

const menu = (part) => (
  <DropdownMenu defaultOpen>
    <DropdownMenuTrigger asChild>
      <Button>Row actions</Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent>{part}</DropdownMenuContent>
  </DropdownMenu>
);

const ENTITY_SESSION = { user: null, capabilities: capabilitiesFor('qa_lead'), branding: null, environmentName: null };

// Each case: [name, (ref) => element, check(node)].
const CASES = [
  [
    'Dialog',
    (ref) => (
      <Dialog ref={ref} defaultOpen title="Edit note">
        Body
      </Dialog>
    ),
    (n) => expect(n).toHaveAttribute('role', 'dialog'),
  ],
  [
    'ConfirmDialog',
    (ref) => <ConfirmDialog ref={ref} defaultOpen title="Delete draft EV-9003?" confirmLabel="Delete draft" onConfirm={() => true} />,
    (n) => expect(n).toHaveAttribute('role', 'alertdialog'),
  ],
  [
    'Sheet',
    (ref) => (
      <Sheet ref={ref} defaultOpen title="Edit category">
        Body
      </Sheet>
    ),
    (n) => expect(n).toHaveAttribute('role', 'dialog'),
  ],
  [
    'PopoverContent',
    (ref) => (
      <Popover defaultOpen>
        <PopoverTrigger asChild>
          <Button>Open popover</Button>
        </PopoverTrigger>
        <PopoverContent ref={ref} aria-label="Filter help">
          Help
        </PopoverContent>
      </Popover>
    ),
    (n) => expect(n).toBeInstanceOf(HTMLElement),
  ],
  [
    'DropdownMenuContent',
    (ref) => (
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger asChild>
          <Button>Row actions</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent ref={ref}>
          <DropdownMenuItem>Open</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    ),
    (n) => expect(n).toHaveAttribute('role', 'menu'),
  ],
  ['DropdownMenuItem', (ref) => menu(<DropdownMenuItem ref={ref}>Open</DropdownMenuItem>), (n) => expect(n).toHaveAttribute('role', 'menuitem')],
  ['DropdownMenuLabel', (ref) => menu(<DropdownMenuLabel ref={ref}>Evaluation</DropdownMenuLabel>), (n) => expect(n).toBeInstanceOf(HTMLElement)],
  ['DropdownMenuSeparator', (ref) => menu(<DropdownMenuSeparator ref={ref} />), (n) => expect(n).toHaveAttribute('role', 'separator')],
  [
    'DropdownMenuRadioItem',
    (ref) =>
      menu(
        <DropdownMenuRadioGroup value="due">
          <DropdownMenuRadioItem ref={ref} value="due">
            Due date
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>,
      ),
    (n) => expect(n).toHaveAttribute('role', 'menuitemradio'),
  ],
  [
    'Tooltip',
    (ref) => (
      <TooltipProvider>
        <Tooltip ref={ref} content="Opens the evaluation" defaultOpen>
          <Button>Open</Button>
        </Tooltip>
      </TooltipProvider>
    ),
    (n) => expect(n).toBeInstanceOf(HTMLElement),
  ],
  [
    'Banner',
    (ref) => (
      <Banner ref={ref} variant="info" title="Live updates paused">
        The list refreshes when the connection returns.
      </Banner>
    ),
    (n) => expect(n).toHaveAttribute('role'),
  ],
  ['EmptyState', (ref) => <EmptyState ref={ref} variant="no-access" description="An Administrator can change your access." />, (n) => expect(n).toBeInstanceOf(HTMLElement)],
  [
    'StaleMarker',
    (ref) => (
      <StaleMarker
        ref={ref}
        status={{ state: 'failed', lastLoadedAtIso: '2026-10-05T16:29:00Z' }}
        timeZone="America/New_York"
        onRetry={() => {}}
      />
    ),
    (n) => expect(n).toHaveAttribute('role', 'status'),
  ],
  ['PreservedText', (ref) => <PreservedText ref={ref} title="Not sent" text="Test note text." onDismiss={() => {}} />, (n) => expect(n).toBeInstanceOf(HTMLElement)],
  [
    'EntityLink (link)',
    (ref) => (
      <SessionProvider value={ENTITY_SESSION}>
        <HashRouterProvider>
          <EntityLink ref={ref} type="evaluation" id="EV-9004" label="Evaluation EV-9004" />
        </HashRouterProvider>
      </SessionProvider>
    ),
    (n) => expect(n.tagName).toBe('A'),
  ],
  [
    'EntityLink (plain text)',
    (ref) => (
      <SessionProvider value={ENTITY_SESSION}>
        <HashRouterProvider>
          <EntityLink ref={ref} type="user" id="USR-9005" label="Test User" />
        </HashRouterProvider>
      </SessionProvider>
    ),
    (n) => expect(n.tagName).toBe('SPAN'),
  ],
  ['DateTime', (ref) => <DateTime ref={ref} iso="2026-10-05T16:29:00Z" timeZone="America/New_York" />, (n) => expect(n.tagName).toBe('TIME')],
  ['DateTime (no value)', (ref) => <DateTime ref={ref} iso={null} timeZone="America/New_York" />, (n) => expect(n.tagName).toBe('SPAN')],
  [
    'Encounter',
    (ref) => <Encounter ref={ref} content={{ encounterLocal: '2026-10-02T14:10', timezone: 'America/New_York' }} />,
    (n) => expect(n.tagName).toBe('SPAN'),
  ],
  ['Score', (ref) => <Score ref={ref} value={77.4} />, (n) => expect(n.tagName).toBe('SPAN')],
  ['MrnText', (ref) => <MrnText ref={ref} view={{ mrnMasked: '•••• 1034' }} />, (n) => expect(n.tagName).toBe('SPAN')],
  ['Kbd', (ref) => <Kbd ref={ref}>K</Kbd>, (n) => expect(n.tagName).toBe('KBD')],
  ['BrandMark (16 px)', (ref) => <BrandMark ref={ref} size={16} />, (n) => expect(n.tagName).toBe('IMG')],
  ['BrandMark (24 px mono)', (ref) => <BrandMark ref={ref} size={24} tone="mono" />, (n) => expect(n.tagName.toLowerCase()).toBe('svg')],
  ['BrandMark (48 px colour)', (ref) => <BrandMark ref={ref} size={48} />, (n) => expect(n.tagName).toBe('SPAN')],
  ['BrandTile', (ref) => <BrandTile ref={ref} />, (n) => expect(n.tagName).toBe('SPAN')],
  ['ClassificationBadge', (ref) => <ClassificationBadge ref={ref} classification="high" />, (n) => expect(n.tagName).toBe('SPAN')],
  ['SeverityBadge', (ref) => <SeverityBadge ref={ref} severity="critical" criticalFailureOverride />, (n) => expect(n.tagName).toBe('SPAN')],
  ['StatusPill', (ref) => <StatusPill ref={ref} status="draft" />, (n) => expect(n.tagName).toBe('SPAN')],
  ['FlagTag', (ref) => <FlagTag ref={ref} code="RF-04" name="Test flag" kind="red_flag" />, (n) => expect(n.tagName).toBe('SPAN')],
  [
    'Field',
    (ref) => (
      <Field ref={ref} label="Sample field">
        <Input />
      </Field>
    ),
    (n) => expect(n).toHaveAttribute('data-slot', 'field'),
  ],
  ['FieldHint', (ref) => <FieldHint ref={ref}>Hint</FieldHint>, (n) => expect(n.tagName).toBe('P')],
  ['FieldError', (ref) => <FieldError ref={ref}>Error</FieldError>, (n) => expect(n.tagName).toBe('P')],
  [
    'ThresholdBand',
    (ref) => (
      <ThresholdBand
        ref={ref}
        bands={[
          { key: 'critical', minScore: 0 },
          { key: 'high', minScore: 70 },
          { key: 'medium', minScore: 80 },
          { key: 'meets_standard', minScore: 90 },
        ]}
        score={84}
      />
    ),
    (n) => expect(n).toHaveAttribute('data-slot', 'threshold-band'),
  ],
];

describe('area 4 and value primitives forward refs', () => {
  // @spec UI-DS-PRIM-003
  it.each(CASES)('%s forwards its ref to the rendered DOM element', (_name, build, check) => {
    const ref = createRef();
    render(build(ref));
    expect(ref.current).not.toBeNull();
    expect(ref.current).toBeInstanceOf(Element);
    expect(ref.current.isConnected).toBe(true);
    check(ref.current);
  });

  // @spec UI-DS-PRIM-003
  it('covers every component export of src/ui/index.js that renders an element of its own', () => {
    const area3 = readFileSync(path.join(REPO_ROOT, 'tests/unit/primitives/forwardRef.test.jsx'), 'utf8');
    const area3Names = [...area3.matchAll(/^\s*\[?\s*'([A-Z]\w*)'/gm)].map((m) => m[1]);
    const area4Names = CASES.map(([name]) => name.split(' ')[0]);
    const covered = new Set([...area3Names, ...area4Names]);
    // Context providers, roots and triggers render no element of their own
    // (Radix roots, asChild triggers and radio groups), and the toast hook is
    // not a component.
    const NO_ELEMENT = new Set([
      'TooltipProvider',
      'ToastProvider',
      'Popover',
      'PopoverTrigger',
      'DropdownMenu',
      'DropdownMenuTrigger',
      'DropdownMenuRadioGroup',
    ]);
    const components = Object.keys(ui).filter((n) => /^[A-Z]/.test(n) && !NO_ELEMENT.has(n));
    expect(components.filter((n) => !covered.has(n))).toEqual([]);
  });
});
