import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Document, Page, pdfjs } from 'react-pdf';
import 'react-pdf/dist/Page/TextLayer.css';
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CloudUpload,
  Eye,
  FileX,
  Palette,
  Save,
  Search,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import Button from '../../components/ui/Button';
import BookFinder from '../../components/books/BookFinder';
import BookmarksDialog from '../../components/books/BookmarksDialog';
import { ConfirmDialog } from '../../components/ui/Modal';
import { ThemeToggle } from '../../components/layout/Brand';
import { EmptyState, ErrorState, LoadingState, Spinner } from '../../components/ui/States';
import { booksApi, libraryApi } from '../../api';
import { useToast } from '../../context/ToastContext';
import { useApi } from '../../hooks/useApi';
import { useDocumentTitle } from '../../hooks/misc';
import { findMatches, usePdfSearch } from '../../hooks/usePdfSearch';
import { formatRelative } from '../../utils/format';

pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();

const ZOOM_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const DEFAULT_ZOOM = 2;
const MAX_PAGE_WIDTH = 860;
const AUTOSAVE_DELAY_MS = 1200;

// Decoders and fonts that PDF.js loads when a book needs them (vite.config.js).
const pdfAssets = (folder) => new URL(`${import.meta.env.BASE_URL}pdfjs/${folder}/`, window.location.href).href;

// Only the parts of the file that a page needs are downloaded.
const PDF_OPTIONS = {
  disableAutoFetch: true,
  disableStream: true,
  rangeChunkSize: 256 * 1024,
  wasmUrl: pdfAssets('wasm'),
  standardFontDataUrl: pdfAssets('standard_fonts'),
  cMapUrl: pdfAssets('cmaps'),
};

const PAGE_COLOURS = [
  { value: 'white', label: 'White' },
  { value: 'sepia', label: 'Sepia' },
  { value: 'night', label: 'Night' },
];
const PAGE_COLOUR_KEY = 'booktracker.pageColour';

// The colour of the book's pages, remembered on this device.
function usePageColour() {
  const [colour, setColour] = useState(() => {
    try {
      const saved = localStorage.getItem(PAGE_COLOUR_KEY);
      return PAGE_COLOURS.find((c) => c.value === saved) ?? PAGE_COLOURS[0];
    } catch {
      return PAGE_COLOURS[0];
    }
  });
  const next = PAGE_COLOURS[(PAGE_COLOURS.indexOf(colour) + 1) % PAGE_COLOURS.length];
  const change = () => {
    setColour(next);
    try {
      localStorage.setItem(PAGE_COLOUR_KEY, next.value);
    } catch {
      // Storage can be unavailable (private browsing).
    }
  };
  return { colour, next, change };
}

const escapeHtml = (text) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function useElementWidth(ref) {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return undefined;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

function SaveStatus({ save, isPreview, onRetry }) {
  if (isPreview) {
    return (
      <span className="save-status">
        <Eye aria-hidden="true" /> Preview: progress is not saved for administrators
      </span>
    );
  }
  switch (save.status) {
    case 'pending':
      return <span className="save-status">Unsaved changes</span>;
    case 'saving':
      return (
        <span className="save-status">
          <Spinner /> Saving…
        </span>
      );
    case 'saved':
      return (
        <span className="save-status save-status--ok">
          <CircleCheck aria-hidden="true" /> Saved {formatRelative(save.at)}
        </span>
      );
    case 'error':
      return (
        <span className="save-status save-status--error">
          <CircleAlert aria-hidden="true" /> Not saved.{' '}
          <button type="button" className="text-link" onClick={onRetry}>
            Retry
          </button>
        </span>
      );
    case 'resumed':
      return (
        <span className="save-status">
          <CloudUpload aria-hidden="true" /> Resumed at page {save.page}
        </span>
      );
    default:
      return (
        <span className="save-status">
          <CloudUpload aria-hidden="true" /> Your page is saved automatically
        </span>
      );
  }
}

export default function ReaderPage({ mode = 'reader' }) {
  const isPreview = mode === 'preview';
  const { id } = useParams();
  const bookId = Number(id);
  const toast = useToast();
  const backTo = isPreview ? `/admin/books/${id}` : `/app/books/${id}`;

  // 1. The book and, for readers, their saved position.
  const meta = useApi(
    async (signal) => {
      const [{ book }, progress] = await Promise.all([
        booksApi.get(id, signal),
        isPreview ? null : libraryApi.getProgress(id, signal).then((r) => r.progress),
      ]);
      return { book, progress };
    },
    [id, isPreview]
  );
  const book = meta.data?.book;
  useDocumentTitle(book ? `Reading ${book.title}` : 'Reader');

  // 2. The PDF itself.
  const [attempt, setAttempt] = useState(0);
  // A new object makes PDF.js load the book again (after an error).
  const pdfSource = useMemo(() => booksApi.pdfSource(bookId), [bookId, attempt]);
  const [pdf, setPdf] = useState(null);
  const [pageError, setPageError] = useState(false);
  const retriedRef = useRef(false);

  // 3. Position, zoom and saving.
  const [numPages, setNumPages] = useState(null);
  const [page, setPage] = useState(1);
  const [pageInput, setPageInput] = useState('1');
  const [zoomIndex, setZoomIndex] = useState(DEFAULT_ZOOM);
  const [documentError, setDocumentError] = useState(null);
  const { colour, next: nextColour, change: changeColour } = usePageColour();
  const finder = usePdfSearch(pdf);
  const [showFinder, setShowFinder] = useState(false);
  const [save, setSave] = useState({ status: 'idle' });

  // Someone who skipped ahead to the last page may not have finished the
  // book, so they are asked before it is marked as Read.
  const [askFinished, setAskFinished] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const skippedRef = useRef(false);
  const askedRef = useRef(false);

  // Bookmarks load on their own: the book opens even if they cannot.
  const bookmarks = useApi(
    async (signal) => (isPreview ? [] : (await libraryApi.bookmarks(id, signal)).bookmarks),
    [id, isPreview]
  );
  const [showBookmarks, setShowBookmarks] = useState(false);
  const noteDrafts = useRef(new Map());

  const pageRef = useRef(page);
  const numPagesRef = useRef(numPages);
  const savedPageRef = useRef(null);
  const statusRef = useRef(null);
  pageRef.current = page;
  numPagesRef.current = numPages;

  const stageRef = useRef(null);
  const stageWidth = useElementWidth(stageRef);
  const pageWidth = Math.max(
    200,
    Math.round(Math.min(Math.max(stageWidth - 32, 200), MAX_PAGE_WIDTH) * ZOOM_STEPS[zoomIndex])
  );

  useEffect(() => {
    setPageInput(String(page));
  }, [page]);

  const onDocumentLoad = (loaded) => {
    const total = loaded.numPages;
    setPdf(loaded);
    setDocumentError(null);
    retriedRef.current = false;
    // Loaded again after an error: stay on the same page.
    if (numPagesRef.current === total) return;
    const saved = meta.data?.progress?.currentPage || 0;
    const start = Math.min(Math.max(1, saved), total);
    statusRef.current = meta.data?.progress?.readingStatus ?? null;
    savedPageRef.current = saved > 0 ? start : null;
    // Left on the last page without finishing: ask again rather than assume.
    if (saved > 0 && start === total && statusRef.current !== 'read') skippedRef.current = true;
    setNumPages(total);
    setPage(start);
    if (saved > 1) setSave({ status: 'resumed', page: start });
  };

  // PDF.js does not say why a file could not be fetched, so the API is asked.
  // If the file can be fetched after all, it is loaded again, once.
  const onDocumentError = async (failure) => {
    setPdf(null);
    if (failure?.name === 'InvalidPDFException' || failure?.name === 'PasswordException') {
      setDocumentError({ damaged: true });
      return;
    }
    try {
      await booksApi.checkPdf(bookId);
      if (retriedRef.current) {
        setDocumentError(new Error('The PDF stopped loading. Please try again in a moment.'));
      } else {
        retriedRef.current = true;
        setAttempt((n) => n + 1);
      }
    } catch (error) {
      setDocumentError(error);
    }
  };

  const reloadPdf = () => {
    retriedRef.current = false;
    setPdf(null);
    setDocumentError(null);
    setPageError(false);
    setAttempt((n) => n + 1);
  };

  // Loads the next page ahead, so turning to it is immediate.
  const loadNextPage = () => {
    if (pdf && page < pdf.numPages) {
      pdf
        .getPage(page + 1)
        .then((nextPage) => nextPage.getOperatorList())
        .catch(() => {});
    }
  };

  // Marks the words that were searched for on the page.
  const highlight = useCallback(
    ({ str }) => {
      let html = '';
      let from = 0;
      for (const { start, end } of findMatches(str, finder.query)) {
        html += `${escapeHtml(str.slice(from, start))}<mark>${escapeHtml(str.slice(start, end))}</mark>`;
        from = end;
      }
      return html + escapeHtml(str.slice(from));
    },
    [finder.query]
  );

  const persist = useCallback(
    async (targetPage, { manual = false } = {}) => {
      if (isPreview || !numPagesRef.current) return;
      setSave({ status: 'saving' });
      const skippedToEnd = skippedRef.current && targetPage === numPagesRef.current;
      try {
        const { progress } = await libraryApi.saveProgress(bookId, {
          currentPage: targetPage,
          totalPages: numPagesRef.current,
          finished: !skippedToEnd,
        });
        savedPageRef.current = progress.currentPage;
        setSave({ status: pageRef.current === progress.currentPage ? 'saved' : 'pending', at: progress.updatedAt });
        if (manual) toast.success(`Your place is saved at page ${targetPage}.`, 'Progress saved');
        if (progress.readingStatus === 'read' && statusRef.current !== 'read') {
          toast.success('You reached the last page. The book is now marked as Read.', 'Finished!');
        }
        statusRef.current = progress.readingStatus;
        const stillThere = pageRef.current === targetPage;
        if (skippedToEnd && stillThere && progress.readingStatus !== 'read' && (manual || !askedRef.current)) {
          askedRef.current = true;
          setAskFinished(true);
        }
      } catch (error) {
        setSave({ status: 'error', error });
        if (manual) toast.error(error.message);
      }
    },
    [bookId, isPreview, toast]
  );

  const markFinished = async () => {
    setFinishing(true);
    try {
      const { entry } = await libraryApi.updateStatus(bookId, 'read');
      statusRef.current = entry.readingStatus;
      setAskFinished(false);
      toast.success('The book is now marked as Read.', 'Finished!');
    } catch (error) {
      toast.error(error.message);
    } finally {
      setFinishing(false);
    }
  };

  // Automatic saving, shortly after the reader stops turning pages.
  useEffect(() => {
    if (isPreview || !numPages || page === savedPageRef.current) return undefined;
    setSave((s) => (s.status === 'saving' ? s : { status: 'pending' }));
    const timer = setTimeout(() => persist(page), AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [page, numPages, isPreview, persist]);

  // Save one last time when the reader leaves the page or closes the tab.
  useEffect(() => {
    if (isPreview) return undefined;
    const flush = () => {
      const current = pageRef.current;
      if (!numPagesRef.current || current === savedPageRef.current) return;
      savedPageRef.current = current;
      libraryApi
        .saveProgress(
          bookId,
          {
            currentPage: current,
            totalPages: numPagesRef.current,
            finished: !(skippedRef.current && current === numPagesRef.current),
          },
          { keepalive: true }
        )
        .catch(() => {});
    };
    const onVisibility = () => document.visibilityState === 'hidden' && flush();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flush);
      flush();
    };
  }, [bookId, isPreview]);

  // Closing the reader with the back arrow saves first, so the book page it
  // returns to already shows the new position.
  const navigate = useNavigate();
  const closeReader = async (event) => {
    if (isPreview || !numPagesRef.current || pageRef.current === savedPageRef.current) return;
    event.preventDefault();
    await persist(pageRef.current);
    navigate(backTo);
  };

  const goTo = useCallback((target) => {
    const total = numPagesRef.current || 1;
    const next = Math.min(Math.max(1, target), total);
    if (next > pageRef.current + 1) skippedRef.current = true;
    if (next < total) askedRef.current = false;
    setPage(next);
  }, []);

  // Keyboard: arrows and Page Up/Down turn pages, + and - zoom, Ctrl+F searches
  // the whole book (the browser's own search only sees the current page).
  useEffect(() => {
    const onKey = (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f' && pdf && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        setShowFinder(true);
        return;
      }
      if (event.target.closest('input, select, textarea, [contenteditable]') || event.metaKey || event.ctrlKey) return;
      if (document.querySelector('dialog[open]')) return;
      if (event.key === 'ArrowRight' || event.key === 'PageDown') goTo(pageRef.current + 1);
      else if (event.key === 'ArrowLeft' || event.key === 'PageUp') goTo(pageRef.current - 1);
      else if (event.key === '+' || event.key === '=') setZoomIndex((z) => Math.min(z + 1, ZOOM_STEPS.length - 1));
      else if (event.key === '-') setZoomIndex((z) => Math.max(z - 1, 0));
      else return;
      event.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [goTo, pdf]);

  // Turning the page brings the reader back to its top.
  useEffect(() => {
    stageRef.current?.scrollTo({ top: 0 });
    setPageError(false);
  }, [page]);

  const submitPageInput = (event) => {
    event.preventDefault();
    const target = Number(pageInput);
    if (Number.isInteger(target)) goTo(target);
    else setPageInput(String(page));
  };

  const percent = numPages ? Math.round((page / numPages) * 100) : 0;

  let stageContent;
  if (meta.loading && !meta.data) {
    stageContent = <LoadingState label="Opening the book…" />;
  } else if (meta.error) {
    stageContent = (
      <ErrorState
        title={meta.error.status === 404 ? 'Book not found' : 'This book could not be opened'}
        error={meta.error}
        onRetry={meta.error.status === 404 ? undefined : meta.reload}
      >
        <Button as={Link} to={isPreview ? '/admin/books' : '/app/catalogue'} variant="ghost">
          Back to the catalogue
        </Button>
      </ErrorState>
    );
  } else if (!book.hasPdf) {
    stageContent = (
      <EmptyState icon={FileX} title="No PDF for this book yet" text="The librarian has not added a file for this title.">
        <Button as={Link} to={backTo} variant="secondary">
          Back to the book
        </Button>
      </EmptyState>
    );
  } else if (documentError) {
    stageContent = documentError.damaged ? (
      <ErrorState
        title="This PDF could not be opened"
        message="The file seems to be damaged or is not a valid PDF."
        onRetry={reloadPdf}
      />
    ) : (
      <ErrorState title="The PDF could not be loaded" error={documentError} onRetry={reloadPdf} />
    );
  } else if (pageError) {
    stageContent = (
      <ErrorState
        title={`Page ${page} could not be loaded`}
        message="Check your connection and try again. Your place is safe."
        onRetry={reloadPdf}
      />
    );
  } else {
    stageContent = (
      <Document
        key={attempt}
        file={pdfSource}
        options={PDF_OPTIONS}
        onLoadSuccess={onDocumentLoad}
        onLoadError={onDocumentError}
        error={null}
        loading={<LoadingState label={`Opening “${book.title}”…`} />}
        className={`reader-document reader-document--${colour.value}`}
      >
        {numPages && (
          <Page
            pageNumber={page}
            width={pageWidth}
            renderAnnotationLayer={false}
            customTextRenderer={finder.query ? highlight : undefined}
            onLoadError={() => setPageError(true)}
            onRenderError={() => setPageError(true)}
            onRenderSuccess={loadNextPage}
            error={null}
            className="reader-page"
            loading={<div className="reader-page__placeholder" style={{ width: pageWidth, height: pageWidth * 1.41 }} />}
          />
        )}
      </Document>
    );
  }

  const ready = Boolean(numPages && pdf) && !documentError;
  const isBookmarked = Boolean(bookmarks.data?.some((b) => b.page === page));

  return (
    <div className="reader">
      <header className="reader-bar">
        <Link
          to={backTo}
          onClick={closeReader}
          className="icon-btn reader-bar__back"
          aria-label="Close the reader and go back to the book"
        >
          <ArrowLeft aria-hidden="true" />
        </Link>
        <div className="reader-bar__title">
          <strong>{book?.title || 'Loading…'}</strong>
          {book && <span>{book.author}</span>}
        </div>
        <div className="reader-bar__tools">
          <div className="zoom" role="group" aria-label="Zoom">
            <button
              type="button"
              className="icon-btn"
              onClick={() => setZoomIndex((z) => Math.max(z - 1, 0))}
              disabled={!ready || zoomIndex === 0}
              aria-label="Zoom out"
            >
              <ZoomOut aria-hidden="true" />
            </button>
            <button
              type="button"
              className="zoom__value tabular"
              onClick={() => setZoomIndex(DEFAULT_ZOOM)}
              disabled={!ready}
              aria-label={`Zoom ${Math.round(ZOOM_STEPS[zoomIndex] * 100)}%. Reset to 100%`}
            >
              {Math.round(ZOOM_STEPS[zoomIndex] * 100)}%
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setZoomIndex((z) => Math.min(z + 1, ZOOM_STEPS.length - 1))}
              disabled={!ready || zoomIndex === ZOOM_STEPS.length - 1}
              aria-label="Zoom in"
            >
              <ZoomIn aria-hidden="true" />
            </button>
          </div>
          <button
            type="button"
            className="icon-btn"
            onClick={() => setShowFinder(true)}
            disabled={!ready}
            aria-label="Search and contents"
            title="Search and contents (Ctrl+F)"
          >
            <Search aria-hidden="true" />
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={changeColour}
            aria-label={`Page colour: ${colour.label}. Change to ${nextColour.label}`}
            title={`Page colour: ${colour.label}`}
          >
            <Palette aria-hidden="true" />
          </button>
          <ThemeToggle />
          {!isPreview && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => setShowBookmarks(true)}
              disabled={!ready || !bookmarks.data}
              aria-label={isBookmarked ? 'Bookmarks and notes (this page is bookmarked)' : 'Bookmarks and notes'}
              title="Bookmarks and notes"
            >
              {isBookmarked ? <BookmarkCheck aria-hidden="true" /> : <Bookmark aria-hidden="true" />}
            </button>
          )}
          {!isPreview && (
            <Button
              variant="secondary"
              size="sm"
              icon={Save}
              className="reader-bar__save"
              onClick={() => persist(page, { manual: true })}
              disabled={!ready}
              loading={save.status === 'saving'}
              aria-label="Save my progress"
            >
              <span className="reader-bar__save-label">Save progress</span>
            </Button>
          )}
        </div>
      </header>

      <main className="reader-stage" ref={stageRef} aria-label="Book page" tabIndex={-1}>
        {stageContent}
      </main>

      <footer className="reader-nav">
        <div className="reader-nav__progress">
          <div
            className="meter__track"
            role="progressbar"
            aria-label="Reading progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <div className="meter__fill" style={{ width: `${percent}%` }} />
          </div>
        </div>
        <div className="reader-nav__row">
          <Button variant="secondary" size="sm" icon={ChevronLeft} onClick={() => goTo(page - 1)} disabled={!ready || page <= 1}>
            <span className="reader-nav__label">Previous</span>
          </Button>

          <form className="page-jump" onSubmit={submitPageInput}>
            <label htmlFor="page-input" className="page-jump__label">
              Page
            </label>
            <input
              id="page-input"
              className="input page-jump__input tabular"
              inputMode="numeric"
              value={pageInput}
              onChange={(event) => setPageInput(event.target.value.replace(/\D/g, ''))}
              onBlur={submitPageInput}
              disabled={!ready}
              aria-describedby="page-total"
            />
            <span id="page-total" className="page-jump__total tabular">
              of {numPages ?? '–'}
            </span>
            <span className="page-jump__percent tabular">· {percent}%</span>
          </form>

          <Button
            variant="secondary"
            size="sm"
            iconAfter={ChevronRight}
            onClick={() => goTo(page + 1)}
            disabled={!ready || page >= numPages}
          >
            <span className="reader-nav__label">Next</span>
          </Button>
        </div>
        <div className="reader-nav__status" aria-live="polite">
          <SaveStatus save={save} isPreview={isPreview} onRetry={() => persist(page, { manual: true })} />
        </div>
      </footer>

      {showFinder && pdf && (
        <BookFinder
          pdf={pdf}
          page={page}
          finder={finder}
          onGoTo={(target) => {
            goTo(target);
            setShowFinder(false);
          }}
          onClose={() => setShowFinder(false)}
        />
      )}

      {showBookmarks && (
        <BookmarksDialog
          bookId={bookId}
          page={page}
          bookmarks={bookmarks.data}
          drafts={noteDrafts.current}
          onChange={bookmarks.setData}
          onGoTo={(target) => {
            goTo(target);
            setShowBookmarks(false);
          }}
          onClose={() => setShowBookmarks(false)}
        />
      )}

      <ConfirmDialog
        open={askFinished}
        title="Did you finish this book?"
        confirmLabel="Yes, mark as Read"
        cancelLabel="Not yet"
        tone="primary"
        loading={finishing}
        onConfirm={markFinished}
        onCancel={() => setAskFinished(false)}
      >
        You skipped ahead to the last page. If you have not finished “{book?.title}”, it stays on your Reading shelf.
      </ConfirmDialog>
    </div>
  );
}
