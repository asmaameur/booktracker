import { useEffect, useState } from 'react';
import { Search } from 'lucide-react';
import Button from '../ui/Button';
import Modal from '../ui/Modal';
import { Spinner } from '../ui/States';
import { plural } from '../../utils/format';

function searchSummary({ status, query, results, searched, hasText, more }, numPages) {
  const found = `${plural(results.length, 'result')} for “${query}”`;
  if (status === 'searching') return `Searching page ${searched} of ${numPages}… ${plural(results.length, 'result')} so far`;
  if (status === 'error') return `The search stopped after page ${searched}. Check your connection and search again.`;
  if (!hasText) return 'This book cannot be searched: its pages are pictures without text.';
  if (results.length === 0) return `“${query}” does not appear in this book.`;
  return more ? `The first ${found}. Add a word to narrow it down.` : found;
}

// The table of contents of the PDF as a flat list, or [] when it has none.
function useContents(pdf) {
  const [entries, setEntries] = useState([]);
  useEffect(() => {
    let current = true;
    pdf
      .getOutline()
      .then((outline) => {
        const flat = [];
        const walk = (items, depth) =>
          items.forEach((item) => {
            if (item.dest && item.title.trim()) flat.push({ key: flat.length, title: item.title.trim(), dest: item.dest, depth });
            walk(item.items || [], Math.min(depth + 1, 3));
          });
        walk(outline || [], 0);
        if (current) setEntries(flat);
      })
      .catch(() => {}); // a damaged outline is the same as none
    return () => {
      current = false;
    };
  }, [pdf]);
  return entries;
}

async function pageOf(pdf, dest) {
  const target = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
  const ref = target?.[0];
  if (Number.isInteger(ref)) return ref + 1;
  return (await pdf.getPageIndex(ref)) + 1;
}

// Search inside the open book, and its table of contents when it has one.
// `finder` comes from usePdfSearch, so results stay after closing the dialog.
export default function BookFinder({ pdf, page, finder, onGoTo, onClose }) {
  const [text, setText] = useState(finder.query);
  const [error, setError] = useState(null);
  const contents = useContents(pdf);
  const searched = finder.status !== 'idle';

  const submit = (event) => {
    event.preventDefault();
    const tooShort = text.trim().length < 2;
    setError(tooShort ? 'Type at least 2 letters.' : null);
    if (!tooShort) finder.search(text);
  };

  const change = (event) => {
    setText(event.target.value);
    setError(null);
    if (!event.target.value) finder.clear();
  };

  const openChapter = async (dest) => {
    try {
      onGoTo(await pageOf(pdf, dest));
    } catch {
      setError('This chapter could not be opened.');
    }
  };

  return (
    <Modal open title={contents.length > 0 ? 'Search and contents' : 'Search this book'} onClose={onClose}>
      <form className="finder__form" role="search" onSubmit={submit}>
        <div className="field__control">
          <label htmlFor="finder-search" className="visually-hidden">
            Search inside this book
          </label>
          <Search className="input-icon" aria-hidden="true" />
          <input
            id="finder-search"
            type="text" // not "search": there, Escape clears the box instead of closing
            enterKeyHint="search"
            className="input input--with-icon"
            placeholder="A word or a phrase"
            value={text}
            onChange={change}
            autoComplete="off"
            data-autofocus
          />
        </div>
        <Button type="submit">Search</Button>
      </form>

      <p className="finder__summary muted" role="status">
        {finder.status === 'searching' && <Spinner />}
        {error || (searched && searchSummary(finder, pdf.numPages))}
      </p>

      {finder.results.length > 0 && (
        <ul className="finder__list" aria-label="Search results">
          {finder.results.map((result) => (
            <li key={result.key}>
              <button
                type="button"
                className="finder__item"
                aria-current={result.page === page ? 'page' : undefined}
                onClick={() => onGoTo(result.page)}
              >
                <strong className="tabular">Page {result.page}</strong>
                <span>
                  {result.before}
                  <mark>{result.match}</mark>
                  {result.after}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}

      {!searched && contents.length > 0 && (
        <>
          <h3 className="finder__heading">Contents</h3>
          <ul className="finder__list" aria-label="Table of contents">
            {contents.map((entry) => (
              <li key={entry.key}>
                <button
                  type="button"
                  className="finder__item"
                  style={{ paddingInlineStart: `calc(var(--space-2) + ${entry.depth} * var(--space-5))` }}
                  onClick={() => openChapter(entry.dest)}
                >
                  {entry.title}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Modal>
  );
}
