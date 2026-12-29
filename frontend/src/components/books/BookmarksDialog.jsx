import { useState } from 'react';
import { Bookmark, Trash2 } from 'lucide-react';
import Button from '../ui/Button';
import Modal from '../ui/Modal';
import { TextAreaField } from '../ui/FormFields';
import { libraryApi } from '../../api';
import { useToast } from '../../context/ToastContext';

// The reader's bookmarks in one book: a form for the page they are on, then
// every bookmarked page. `drafts` (a Map) keeps text that was typed but not
// saved, so closing the dialog by accident loses nothing.
export default function BookmarksDialog({ bookId, page, bookmarks, drafts, onChange, onGoTo, onClose }) {
  const toast = useToast();
  const current = bookmarks.find((b) => b.page === page);
  const savedNote = current?.note ?? '';
  const [note, setNote] = useState(drafts.get(page) ?? savedNote);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);

  const changeNote = (event) => {
    setNote(event.target.value);
    drafts.set(page, event.target.value);
    setError(null);
  };

  const save = async (event) => {
    event.preventDefault();
    setBusy('save');
    try {
      const { bookmark } = await libraryApi.saveBookmark(bookId, page, note);
      drafts.delete(page);
      setNote(bookmark.note ?? '');
      onChange((list) => [...list.filter((b) => b.page !== page), bookmark].sort((a, b) => a.page - b.page));
      toast.success(current ? 'Your note is saved.' : `Page ${page} is bookmarked.`);
    } catch (err) {
      setError(err.errors?.note || err.message);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (target) => {
    setBusy(target);
    try {
      await libraryApi.deleteBookmark(bookId, target);
      drafts.delete(target);
      if (target === page) setNote('');
      onChange((list) => list.filter((b) => b.page !== target));
      toast.success(`Bookmark on page ${target} removed.`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal open title="Bookmarks and notes" onClose={onClose}>
      <form className="bookmark-form" onSubmit={save} noValidate>
        <TextAreaField
          label={`Note for page ${page}`}
          optional
          rows={3}
          maxLength={2000}
          value={note}
          onChange={changeNote}
          error={error}
        />
        <Button type="submit" size="sm" icon={Bookmark} loading={busy === 'save'} disabled={Boolean(current) && note.trim() === savedNote}>
          {current ? 'Save note' : 'Bookmark this page'}
        </Button>
      </form>

      {bookmarks.length === 0 ? (
        <p className="muted">No bookmarks in this book yet.</p>
      ) : (
        <ul className="bookmark-list" aria-label="Bookmarked pages">
          {bookmarks.map((bookmark) => (
            <li key={bookmark.id} className="bookmark-list__item">
              <button
                type="button"
                className="bookmark-list__go"
                aria-current={bookmark.page === page ? 'page' : undefined}
                onClick={() => onGoTo(bookmark.page)}
              >
                <strong>Page {bookmark.page}</strong>
                {bookmark.note && <span>{bookmark.note}</span>}
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => remove(bookmark.page)}
                disabled={Boolean(busy)}
                aria-label={`Remove the bookmark on page ${bookmark.page}`}
              >
                <Trash2 aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
