import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Eye, Inbox, X } from 'lucide-react';
import Button from '../ui/Button';
import Modal, { ConfirmDialog } from '../ui/Modal';
import { TextAreaField } from '../ui/FormFields';
import { EmptyState, ErrorState, LoadingState } from '../ui/States';
import { adminApi } from '../../api';
import { useToast } from '../../context/ToastContext';
import { useApi } from '../../hooks/useApi';
import { formatShortDate, plural } from '../../utils/format';

function DeclineDialog({ book, busy, onDecline, onClose }) {
  const [reason, setReason] = useState('');
  const [deleteBook, setDeleteBook] = useState(false);
  return (
    <Modal open title={`Decline “${book.title}”?`} onClose={busy ? () => {} : onClose}>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          onDecline({ reason, deleteBook });
        }}
      >
        <TextAreaField
          id="suggestion-reason"
          label={`Reason sent to ${book.readerName}`}
          optional
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          data-autofocus=""
        />
        <label className="own-book__confirm">
          <input type="checkbox" checked={deleteBook} onChange={(event) => setDeleteBook(event.target.checked)} />
          <span>
            Also delete the book from the server, for example because of copyright. Otherwise {book.readerName} keeps it
            in their own library.
          </span>
        </label>
        <div className="form-actions">
          <Button type="submit" variant="danger" loading={busy}>
            {deleteBook ? 'Decline and delete' : 'Decline'}
          </Button>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}

// Admins: books that readers uploaded and would like to share with everyone.
export default function SuggestionList({ onAnswered }) {
  const toast = useToast();
  const list = useApi((signal) => adminApi.suggestions(signal), []);
  const [toAccept, setToAccept] = useState(null);
  const [toDecline, setToDecline] = useState(null);
  const [busy, setBusy] = useState(false);

  const answer = async (action) => {
    setBusy(true);
    try {
      const { message, notifiedReaders } = await action();
      toast.success(message + (notifiedReaders ? ` ${plural(notifiedReaders, 'reader')} notified.` : ''));
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
      setToAccept(null);
      setToDecline(null);
      list.reload();
      onAnswered();
    }
  };

  if (list.error && !list.data) {
    return <ErrorState title="The suggestions could not be loaded" error={list.error} onRetry={list.reload} />;
  }
  if (!list.data) return <LoadingState label="Fetching suggestions…" />;
  const { suggestions } = list.data;
  if (suggestions.length === 0) {
    return <EmptyState icon={Inbox} title="Nothing here" text="Books that readers want to share with everyone will appear here." />;
  }

  return (
    <div className="panel">
      <ul className="request-list panel__body">
        {suggestions.map((book) => (
          <li key={book.id} className="request">
            <div className="request__text">
              <p className="request__title">{book.title}</p>
              <p className="muted">{book.author}</p>
              <p className="request__meta">
                {[
                  book.genre,
                  book.publicationYear,
                  `${Math.max(0.1, book.pdfSize / 1024 / 1024).toFixed(1)} MB`,
                  `Suggested by ${book.readerName} ${formatShortDate(book.suggestedAt)}`,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            </div>
            <div className="request__actions">
              <Button as={Link} to={`/admin/books/${book.id}/read`} variant="secondary" size="sm" icon={Eye} aria-label={`Open ${book.title}`}>
                Open the PDF
              </Button>
              <Button size="sm" icon={Check} onClick={() => setToAccept(book)} aria-label={`Accept ${book.title}`}>
                Accept
              </Button>
              <Button variant="danger-ghost" size="sm" icon={X} onClick={() => setToDecline(book)} aria-label={`Decline ${book.title}`}>
                Decline
              </Button>
            </div>
          </li>
        ))}
      </ul>

      <ConfirmDialog
        open={Boolean(toAccept)}
        title="Add this book for everyone?"
        confirmLabel="Add to catalogue"
        tone="primary"
        loading={busy}
        onConfirm={() => answer(() => adminApi.acceptSuggestion(toAccept.id))}
        onCancel={() => setToAccept(null)}
      >
        “{toAccept?.title}” will be in the catalogue and every reader will be told. Only accept books that may be shared
        freely. {toAccept?.readerName} confirmed that this one may be. You can add a cover and a description afterwards.
      </ConfirmDialog>
      {toDecline && (
        <DeclineDialog
          book={toDecline}
          busy={busy}
          onClose={() => setToDecline(null)}
          onDecline={(body) => answer(() => adminApi.declineSuggestion(toDecline.id, body))}
        />
      )}
    </div>
  );
}
