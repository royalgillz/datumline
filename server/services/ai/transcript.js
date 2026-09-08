// Synthetic call transcripts (AI scoring design: Synthetic Transcripts).
//
// The pilot has no recordings, so a closed evaluation's call is represented by
// a transcript generated from its counted version: one exchange per rubric
// rated 1 to 5, the Care Navigator line showing a behavior level equal to the
// manual rating moved by deterministic hashed noise. The generator reads only
// ratings, rubric codes and rubric names; speakers are roles. Pure module.
// Test data only: every line is synthetic text.

/** Two Care Navigator lines per behavior level, 1 (missing) to 5 (strong). */
export const PHRASE_BANK = Object.freeze({
  5: Object.freeze([
    'I have all of that. Let me repeat it back so we are sure, and then walk you through each next step clearly.',
    'That is an important point, thank you. Here is exactly what happens next and how to reach us if anything changes.',
  ]),
  4: Object.freeze(['Got it, thank you. I will take care of that and confirm the next step with you.', 'Understood. Let me check that for you and explain what I find.']),
  3: Object.freeze(['Okay. I can help with that part.', 'Sure, let me look into it.']),
  2: Object.freeze(['Hmm, I am not sure. You may have to call back about that.', 'We can skip that for now, I think it is fine.']),
  1: Object.freeze(['That is not something I deal with. Next question.', 'I do not know. Anyway, moving on.']),
});

const MEMBER_PROMPTS = Object.freeze(['I wanted to ask about {topic}.', 'Can you help me with {topic}?', 'I had a question about {topic}.', 'Could we go over {topic}?']);
const OPENING = 'Thank you for calling the care navigation line. How can I help today?';
const CLOSING = 'Thank you for your time today. Take care.';

const LEVEL_OF_LINE = new Map(Object.entries(PHRASE_BANK).flatMap(([level, lines]) => lines.map((line) => [line, Number(level)])));

/** FNV-1a over `text`, as a fraction in [0, 1). */
function unitHash(text) {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash / 2 ** 32;
}

/** The design's noise table: the level shift for a hashed value `u` in [0, 1). */
export function noiseShift(u) {
  if (u < 0.62) return 0;
  if (u < 0.78) return 1;
  if (u < 0.94) return -1;
  if (u < 0.97) return 2;
  return -2;
}

/** The behavior level a rubric's exchange shows: the manual rating shifted by hashed noise, clamped to 1 to 5. */
// @spec AI-TRANS-004
export function behaviorLevel(evaluationId, versionNumber, rubricCode, rating) {
  const shifted = rating + noiseShift(unitHash(`${evaluationId}:${versionNumber}:${rubricCode}`));
  return Math.min(5, Math.max(1, shifted));
}

/** The behavior level of a Care Navigator line from the phrase bank, or null for a line the bank does not hold. */
export function levelOfLine(text) {
  return LEVEL_OF_LINE.get(text) ?? null;
}

const isRating = (value) => Number.isInteger(value) && value >= 1 && value <= 5;
const clock = (seconds) => `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;

/**
 * The transcript of one evaluation version.
 * @param {{ evaluationId: string, versionNumber: number, rubrics: Array<{ code: string, name: string }>, results: Record<string, { rating: number | 'na' }> }} input
 * @returns {{ evaluationId: string, versionNumber: number, lines: Array<{ at: string, speaker: 'care_navigator' | 'member', rubricCode: string | null, text: string }> }}
 */
// @spec AI-TRANS-001, AI-TRANS-002, AI-TRANS-003, AI-TRANS-004, AI-TRANS-005
export function callTranscript({ evaluationId, versionNumber, rubrics, results }) {
  const key = `${evaluationId}:${versionNumber}`;
  const lines = [];
  let seconds = 5;
  const say = (speaker, rubricCode, text) => {
    lines.push({ at: clock(seconds), speaker, rubricCode, text });
    seconds += 20 + Math.floor(unitHash(`${key}:t${lines.length}`) * 30);
  };
  say('care_navigator', null, OPENING);
  for (const { code, name } of rubrics ?? []) {
    const rating = results?.[code]?.rating;
    if (!isRating(rating)) continue;
    const prompt = MEMBER_PROMPTS[Math.floor(unitHash(`${key}:${code}:m`) * MEMBER_PROMPTS.length)];
    say('member', code, prompt.replace('{topic}', String(name ?? code).toLowerCase()));
    const bank = PHRASE_BANK[behaviorLevel(evaluationId, versionNumber, code, rating)];
    say('care_navigator', code, bank[Math.floor(unitHash(`${key}:${code}:c`) * bank.length)]);
  }
  say('care_navigator', null, CLOSING);
  return { evaluationId, versionNumber, lines };
}

/** The transcript as text lines "[mm:ss] Care Navigator: ...", without rubric codes: what a hosted scorer reads. */
// @spec AI-TRANS-006
export function transcriptText(transcript) {
  return transcript.lines.map((line) => `[${line.at}] ${line.speaker === 'member' ? 'Member' : 'Care Navigator'}: ${line.text}`).join('\n');
}
