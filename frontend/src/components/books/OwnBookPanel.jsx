import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Lock, Pencil, Send, Trash2, Undo2 } from 'lucide-react';
import Button from '../ui/Button';
import Modal, { ConfirmDialog } from '../ui/Modal';
import { Alert } from '../ui/States';
import { ownBooksApi } from '../../api';
import { useToast } from '../../context/ToastContext';

// Readers confirm they may share the book: accepting it publishes the file.
function SuggestDialog({ book, onChange, onClose }) {
  const toast = useToast();
  const [confirmed, setConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState(null);

  const send = async (event) => {
    event.preventDefault();
    setSending(true);
    try {
      const { book: updated, message } = await ownBooksApi.suggest(book.id);
      toast.success(`${message} We'll tell you when there is an answer.`);
      onChange(updated);
      onClose();
    } catch (error) {
      setSending(false);
      setFailure(error);
    }
  };

  return (
    <Modal open title="Suggest for everyone" onClose={sending ? () => {} : onClose}>
      <form className="form" onSubmit={send}>
        {failure && (
          <Alert type={failure.code === 'BOOK_EXISTS' ? 'info' : 'error'}>
            {failure.message}{' '}
            {failure.data?.bookId && (
              <Link className="text-link" to={`/app/books/${failure.data.bookId}`}>
                Open the book
              </Link>
            )}
          </Alert>
        )}
        <p>
          The librarian will be able to open “{book.title}” and see your name. If they accept it, every reader can read
          it and it is no longer yours to change or delete.
        </p>
        <label className="own-book__confirm">
          <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
          <span>This book may be shared freely: it is in the public domain, or I have permission to share it.</span>
        </label>
        <div className="form-actions">
          <Button type="submit" icon={Send} loading={sending} disabled={!confirmed}>
            Send suggestion
          </Button>
          <Button variant="ghost" onClick={onClose} disabled={sending}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export function DeleteOwnBookDialog({ book, onClose, onDeleted }) {
  const toast = useToast();
  const [deleting, setDeleting] = useState(false);
  const remove = async () => {
    setDeleting(true);
    try {
      const { message } = await ownBooksApi.remove(book.id);
      toast.success(message);
      onDeleted();
    } catch (error) {
      toast.error(error.message);
      onClose();
    } finally {
      setDeleting(false);
    }
  };
  return (
    <ConfirmDialog
      open={Boolean(book)}
      title="Delete your book?"
      confirmLabel="Delete book"
      loading={deleting}
      onConfirm={remove}
      onCancel={onClose}
    >
      The file of “{book?.title}” will be deleted, with your page, bookmarks and notes. This cannot be undone.
    </ConfirmDialog>
  );
}

// On the page of a reader's own book: who can see it, and what they can do.
export default function OwnBookPanel({ book, onChange, onReload }) {
  const toast = useToast();
  const navigate = useNavigate();
  const [suggesting, setSuggesting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const suggested = book.sharing === 'suggested';

  const withdraw = async () => {
    setBusy(true);
    try {
      const { book: updated, message } = await ownBooksApi.withdraw(book.id);
      toast.success(message);
      onChange(updated);
    } catch (error) {
      toast.error(error.message);
      onReload(); // It may have been answered in the meantime.
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="library-panel panel" aria-labelledby="own-book-title">
      <h2 id="own-book-title" className="library-panel__title own-book__title">
        <Lock aria-hidden="true" /> Your private book
      </h2>
      {suggested ? (
        <p className="muted">You suggested this book for everyone. Until the librarian answers, only you and they can open it.</p>
      ) : (
        <p className="muted">Only you can see it.</p>
      )}
      {book.sharing === 'declined' && (
        <Alert type="info" title="Your suggestion was declined">
          {book.sharingReason ? `Reason: ${book.sharingReason}` : 'The book stays in your library, just for you.'}
        </Alert>
      )}
      <div className="library-panel__actions">
        {suggested ? (
          <Button variant="secondary" icon={Undo2} loading={busy} onClick={withdraw}>
            Take back suggestion
          </Button>
        ) : (
          <>
            <Button variant="secondary" icon={Send} onClick={() => setSuggesting(true)}>
              {book.sharing === 'declined' ? 'Suggest again' : 'Suggest for everyone'}
            </Button>
            <Button as={Link} to={`/app/books/${book.id}/edit`} variant="ghost" icon={Pencil}>
              Edit
            </Button>
          </>
        )}
        <Button variant="danger-ghost" icon={Trash2} onClick={() => setDeleting(true)}>
          Delete
        </Button>
      </div>
      {suggesting && <SuggestDialog book={book} onChange={onChange} onClose={() => setSuggesting(false)} />}
      <DeleteOwnBookDialog
        book={deleting ? book : null}
        onClose={() => setDeleting(false)}
        onDeleted={() => navigate('/app/library', { replace: true })}
      />
    </section>
  );
}
