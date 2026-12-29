import { useCallback, useEffect, useRef, useState } from 'react';

const MAX_RESULTS = 200;
const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 70;

// Lowercase without accents, one character for one, so positions still match
// the original text.
export function fold(text) {
  let result = '';
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    result += char < '\u0080' ? char.toLowerCase() : (char.normalize('NFD')[0].toLowerCase()[0] ?? char);
  }
  return result;
}

// One string for a page: lines are joined, and words split by a hyphen at the
// end of a line are put back together.
function pageText(items) {
  let text = '';
  for (const item of items) {
    if (item.str === undefined) continue;
    text += item.str;
    if (item.hasEOL) text = /\p{L}-$/u.test(text) ? text.slice(0, -1) : `${text} `;
  }
  return text.normalize('NFKC').replace(/\s+/g, ' ');
}

// Every place `query` appears in `text`, as { start, end } positions.
export function findMatches(text, query) {
  const needle = fold(query);
  const matches = [];
  if (!needle) return matches;
  const haystack = fold(text);
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + needle.length)) {
    matches.push({ start: at, end: at + needle.length });
  }
  return matches;
}

const IDLE = { status: 'idle', query: '', results: [], searched: 0, hasText: true, more: false };

// Searches the whole open book, page by page, showing results as they come.
// The text of pages already read is kept, so the next search is quick.
export function usePdfSearch(pdf) {
  const [state, setState] = useState(IDLE);
  const texts = useRef(new Map());
  const run = useRef(0);

  useEffect(() => {
    texts.current = new Map();
    return () => {
      run.current += 1;
    };
  }, [pdf]);

  const clear = useCallback(() => {
    run.current += 1;
    setState(IDLE);
  }, []);

  const search = useCallback(
    async (input) => {
      const query = input.normalize('NFKC').replace(/\s+/g, ' ').trim();
      run.current += 1;
      const id = run.current;
      if (!pdf || query.length < 2) {
        setState(IDLE);
        return;
      }

      const results = [];
      let hasText = false;
      let more = false;
      let page = 1;
      setState({ ...IDLE, status: 'searching', query, hasText: true });
      try {
        for (; page <= pdf.numPages && !more; page += 1) {
          let text = texts.current.get(page);
          if (text === undefined) {
            const content = await (await pdf.getPage(page)).getTextContent();
            text = pageText(content.items);
            texts.current.set(page, text);
          }
          if (run.current !== id) return; // a newer search has started
          if (text.trim()) hasText = true;

          for (const { start, end } of findMatches(text, query)) {
            if (results.length === MAX_RESULTS) {
              more = true;
              break;
            }
            const from = Math.max(0, start - SNIPPET_BEFORE);
            results.push({
              key: `${page}-${start}`,
              page,
              before: (from > 0 ? '…' : '') + text.slice(from, start),
              match: text.slice(start, end),
              after: text.slice(end, end + SNIPPET_AFTER) + (end + SNIPPET_AFTER < text.length ? '…' : ''),
            });
          }
          if (page % 5 === 0) {
            setState({ status: 'searching', query, results: [...results], searched: page, hasText: true, more: false });
          }
        }
        if (run.current === id) setState({ status: 'done', query, results, searched: page - 1, hasText, more });
      } catch {
        if (run.current === id) {
          setState({ status: 'error', query, results: [...results], searched: page - 1, hasText: true, more: false });
        }
      }
    },
    [pdf]
  );

  return { ...state, search, clear };
}
