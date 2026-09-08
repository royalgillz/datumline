// The synthetic transcript generator and the built-in scorer
// (docs/intent/ai-scoring/ai-scoring-design.md: Synthetic Transcripts,
// Scorer Interface, Built-in scorer).
//
// Vitest project 'server'. Test data only: rubric names are the seed's, the
// evaluation IDs are fictional.
import { afterEach, describe, expect, it, vi } from 'vitest';

import { builtInScorer } from '../../../server/services/ai/builtInScorer.js';
import { behaviorLevel, callTranscript, levelOfLine, noiseShift, PHRASE_BANK, transcriptText } from '../../../server/services/ai/transcript.js';

const RUBRICS = Object.freeze([
  { code: 'L1', name: 'Professionalism' },
  { code: 'L2', name: 'Active Listening and Empathy' },
  { code: 'L3', name: 'Tone, Pacing and Health Literacy' },
  { code: 'L4', name: 'Audio and Video Quality' },
]);

const RESULTS = Object.freeze({
  L1: { rating: 5, comment: 'Called the member Jordan Example at 555-0100', evidenceTimestamp: '01:10' },
  L2: { rating: 2, comment: 'MRN 99887766' },
  L3: { rating: 'na', naJustification: 'Not applicable on this call' },
  L4: { rating: 3 },
});

const input = (overrides = {}) => ({ evaluationId: 'EV-9001', versionNumber: 2, rubrics: RUBRICS, results: RESULTS, ...overrides });
const careNavigatorLines = (transcript) => transcript.lines.filter((line) => line.speaker === 'care_navigator' && line.rubricCode);
const seconds = (at) => Number(at.slice(0, 2)) * 60 + Number(at.slice(3, 5));

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('callTranscript', () => {
  // @spec AI-TRANS-001
  it('returns the same transcript for the same input and a different one for another evaluation', () => {
    expect(callTranscript(input())).toEqual(callTranscript(input()));
    const many = Array.from({ length: 12 }, (_, i) => JSON.stringify(callTranscript(input({ evaluationId: `EV-${9100 + i}` })).lines.map((l) => l.text)));
    expect(new Set(many).size).toBeGreaterThan(1);
  });

  // @spec AI-TRANS-002, AI-TRANS-003
  it('opens, has one exchange per numeric rubric in program order, closes, and its times increase', () => {
    const { evaluationId, versionNumber, lines } = callTranscript(input());
    expect(evaluationId).toBe('EV-9001');
    expect(versionNumber).toBe(2);
    expect(lines[0]).toMatchObject({ speaker: 'care_navigator', rubricCode: null });
    expect(lines.at(-1)).toMatchObject({ speaker: 'care_navigator', rubricCode: null });
    const exchanges = lines.slice(1, -1);
    expect(exchanges.map((l) => [l.rubricCode, l.speaker])).toEqual([
      ['L1', 'member'],
      ['L1', 'care_navigator'],
      ['L2', 'member'],
      ['L2', 'care_navigator'],
      ['L4', 'member'],
      ['L4', 'care_navigator'],
    ]);
    // The member line names the rubric topic in lower case.
    expect(exchanges[0].text).toContain('professionalism');
    for (const line of lines) expect(line.at).toMatch(/^\d{2}:\d{2}$/);
    for (let i = 1; i < lines.length; i += 1) expect(seconds(lines[i].at)).toBeGreaterThan(seconds(lines[i - 1].at));
  });

  // @spec AI-TRANS-004
  it('shows each rubric at its manual rating moved by the hashed noise table and clamped', () => {
    expect([0, 0.61, 0.62, 0.77, 0.78, 0.93, 0.94, 0.96, 0.97, 0.999].map(noiseShift)).toEqual([0, 0, 1, 1, -1, -1, 2, 2, -2, -2]);
    expect(behaviorLevel('EV-1', 1, 'L1', 5)).toBeLessThanOrEqual(5);
    for (const line of careNavigatorLines(callTranscript(input()))) {
      const expected = behaviorLevel('EV-9001', 2, line.rubricCode, RESULTS[line.rubricCode].rating);
      expect(levelOfLine(line.text), line.rubricCode).toBe(expected);
      expect(PHRASE_BANK[expected]).toContain(line.text);
    }
    // Over many calls most levels equal the rating and some do not.
    let same = 0;
    let total = 0;
    for (let i = 0; i < 200; i += 1) {
      for (const rating of [1, 2, 3, 4, 5]) {
        const level = behaviorLevel(`EV-${i}`, 1, 'L5', rating);
        expect(level).toBeGreaterThanOrEqual(1);
        expect(level).toBeLessThanOrEqual(5);
        expect(Math.abs(level - rating)).toBeLessThanOrEqual(2);
        total += 1;
        if (level === rating) same += 1;
      }
    }
    expect(same / total).toBeGreaterThan(0.55);
    expect(same / total).toBeLessThan(0.9);
  });

  // @spec AI-TRANS-005
  it('names only roles and reads no comment, MRN or other free text', () => {
    const transcript = callTranscript(input());
    const text = JSON.stringify(transcript);
    for (const fragment of ['Jordan', '555-0100', '99887766', 'Not applicable on this call', '01:10']) expect(text).not.toContain(fragment);
    expect(new Set(transcript.lines.map((l) => l.speaker))).toEqual(new Set(['care_navigator', 'member']));
  });

  // @spec AI-TRANS-006
  it('renders text lines with role names and no rubric codes', () => {
    const transcript = callTranscript(input());
    const rendered = transcriptText(transcript).split('\n');
    expect(rendered).toHaveLength(transcript.lines.length);
    rendered.forEach((line, i) => {
      const speaker = transcript.lines[i].speaker === 'member' ? 'Member' : 'Care Navigator';
      expect(line).toBe(`[${transcript.lines[i].at}] ${speaker}: ${transcript.lines[i].text}`);
      expect(line).not.toMatch(/\bL\d+\b/);
    });
  });
});

describe('builtInScorer', () => {
  // @spec AI-SCORE-001, AI-SCORE-002
  it('rates each requested rubric from its lines and leaves an unrated rubric out', async () => {
    const transcript = callTranscript(input());
    const result = await builtInScorer.score({ transcript, rubrics: RUBRICS });
    expect(result.provider).toBe('built_in');
    expect(builtInScorer.kind).toBe('built_in');
    expect(Object.keys(result.ratings).sort()).toEqual(['L1', 'L2', 'L4']);
    for (const code of ['L1', 'L2', 'L4']) {
      expect(Number.isInteger(result.ratings[code])).toBe(true);
      expect(result.ratings[code]).toBe(behaviorLevel('EV-9001', 2, code, RESULTS[code].rating));
    }
    // Only the requested rubrics are rated.
    const one = await builtInScorer.score({ transcript, rubrics: [RUBRICS[0]] });
    expect(Object.keys(one.ratings)).toEqual(['L1']);
  });

  // @spec AI-SCORE-002
  it('rates with the rounded mean level when a rubric has several lines', async () => {
    const transcript = {
      evaluationId: 'EV-1',
      versionNumber: 1,
      lines: [
        { at: '00:05', speaker: 'care_navigator', rubricCode: 'L1', text: PHRASE_BANK[5][0] },
        { at: '00:30', speaker: 'care_navigator', rubricCode: 'L1', text: PHRASE_BANK[2][0] },
        { at: '00:50', speaker: 'care_navigator', rubricCode: 'L2', text: 'A line no bank holds.' },
      ],
    };
    const { ratings } = await builtInScorer.score({ transcript, rubrics: RUBRICS.slice(0, 2) });
    expect(ratings).toEqual({ L1: 4 });
  });

  // @spec AI-SCORE-003
  it('makes no network request and is deterministic', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const transcript = callTranscript(input());
    const a = await builtInScorer.score({ transcript, rubrics: RUBRICS });
    const b = await builtInScorer.score({ transcript, rubrics: RUBRICS });
    expect(a).toEqual(b);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  // @spec AI-SCORE-004
  it('returns the manual rating for every rubric whose noise shift is zero', async () => {
    let checked = 0;
    for (let i = 0; i < 40; i += 1) {
      const evaluationId = `EV-${7000 + i}`;
      const transcript = callTranscript(input({ evaluationId }));
      const { ratings } = await builtInScorer.score({ transcript, rubrics: RUBRICS });
      for (const code of ['L1', 'L2', 'L4']) {
        const rating = RESULTS[code].rating;
        if (behaviorLevel(evaluationId, 2, code, rating) !== rating) continue;
        expect(ratings[code]).toBe(rating);
        checked += 1;
      }
    }
    expect(checked).toBeGreaterThan(20);
  });
});
