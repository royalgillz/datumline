// The one polite announcement a reporting view makes each time refreshed
// figures replace earlier ones (reporting design, View states). Shared by the
// Insights pages, the report page and the drill page.
import { useEffect, useRef, useState } from 'react';

// A second refresh in the same minute carries the same words; a zero-width
// space on every other announcement changes the live region's text, so a
// screen reader announces it again. Screen readers do not read the character.
const REPEAT_MARK = '​';

/**
 * The text of the view's polite live region: empty until the first refresh,
 * then `text` once per change of `data` (a new object per arrived load; the
 * first load is not announced, and `undefined` while nothing is shown resets it).
 * @spec RPT-VIEW-003
 */
export function useRefreshAnnouncement(data, text) {
  const [announced, setAnnounced] = useState({ text: '', count: 0 });
  const previous = useRef(undefined);
  useEffect(() => {
    if (data && previous.current && data !== previous.current) setAnnounced((held) => ({ text, count: held.count + 1 }));
    previous.current = data;
  }, [data, text]);
  if (announced.count === 0) return '';
  return announced.count % 2 === 1 ? announced.text : `${announced.text}${REPEAT_MARK}`;
}
