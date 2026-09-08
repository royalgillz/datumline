// The built-in scorer (AI scoring design: Scorer Interface, Built-in scorer):
// deterministic and offline. Each requested rubric is rated with the rounded
// mean behavior level of its Care Navigator lines; a rubric with no
// recognised line is left unrated.
import { levelOfLine } from './transcript.js';

// @spec AI-SCORE-001, AI-SCORE-002, AI-SCORE-003, AI-SCORE-004
export const builtInScorer = Object.freeze({
  kind: 'built_in',
  async score({ transcript, rubrics }) {
    const ratings = {};
    for (const { code } of rubrics) {
      const levels = transcript.lines
        .filter((line) => line.speaker === 'care_navigator' && line.rubricCode === code)
        .map((line) => levelOfLine(line.text))
        .filter((level) => level !== null);
      if (levels.length > 0) ratings[code] = Math.round(levels.reduce((a, b) => a + b, 0) / levels.length);
    }
    return { ratings, provider: 'built_in' };
  },
});
