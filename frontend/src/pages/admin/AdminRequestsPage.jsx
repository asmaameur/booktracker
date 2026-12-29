import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { BookPlus, Eye, Inbox, X } from 'lucide-react';
import Button from '../../components/ui/Button';
import SuggestionList from '../../components/books/SuggestionList';
import Modal from '../../components/ui/Modal';
import { TextAreaField } from '../../components/ui/FormFields';
import { PageHeader } from '../../components/ui/Display';
import { EmptyState, ErrorState, LoadingState } from '../../components/ui/States';
import { adminApi } from '../../api';
import { useToast } from '../../context/ToastContext';
import { useApi } from '../../hooks/useApi';
import { useDocumentTitle } from '../../hooks/misc';
import { REQUEST_STATUSES, formatShortDate, plural } from '../../utils/format';

const SUGGESTIONS = 'suggestions';
const TABS = [...Object.entries(REQUEST_STATUSES).map(([value, { label }]) => [value, label]), [SUGGESTIONS, 'Shared by readers']];

const EMPTY_TEXT = {
  waiting: 'Books that readers ask for will appear here, the most wanted first.',
  added: 'Requests you answer by adding the book will appear here.',
  declined: 'Requests you decline will appear here.',
};

function DeclineDialog({ request, onDone, onClose }) {
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    setSaving(true);
    try {
      const { message, notifiedReaders } = await adminApi.declineRequest(request.id, reason);
      toast.success(`${message} ${plural(notifiedReaders, 'reader')} notified.`);
      onDone();
    } catch (err) {
      if (err.code === 'REQUEST_CLOSED' || err.code === 'REQUEST_NOT_FOUND') {
        toast.error(err.message);
        onDone();
        return;
      }
      setSaving(false);
      setError(err.errors?.reason || err.message);
    }
  };

  return (
    <Modal open title={`Decline “${request.title}”?`} onClose={saving ? () => {} : onClose}>
      <form className="form" onSubmit={submit} noValidate>
        <TextAreaField
          id="decline-reason"
          label="Reason sent to the readers"
          optional
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setError(null);
          }}
          error={error}
          hint="For example: this book is still in copyright."
          data-autofocus=""
        />
        <div className="form-actions">
          <Button type="submit" variant="danger" loading={saving}>
            Decline request
          </Button>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}

export default function AdminRequestsPage() {
  useDocumentTitle('Book requests');
  const [params, setParams] = useSearchParams();
  const tab = TABS.some(([value]) => value === params.get('status')) ? params.get('status') : 'waiting';
  // The suggestions load by themselves; the counts come with the requests.
  const status = tab === SUGGESTIONS ? 'waiting' : tab;
  const [toDecline, setToDecline] = useState(null);
  const list = useApi((signal) => adminApi.requests(status, signal).then((data) => ({ ...data, status })), [status]);
  // While another tab loads, the previous tab's rows are not shown under it.
  const data = list.data?.status === status ? list.data : null;
  const counts = list.data?.counts;

  return (
    <>
      <PageHeader
        eyebrow="Administration"
        title="Book requests"
        description="Books that readers would like to find in the catalogue, and their own books they want to share. They are told when you answer."
      />

      <div className="tabs" role="tablist" aria-label="Filter by answer">
        {TABS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            className="tab"
            aria-selected={tab === value}
            onClick={() => setParams(value === 'waiting' ? {} : { status: value }, { replace: true })}
          >
            {label}
            {counts && <span className="tab__count">{counts[value]}</span>}
          </button>
        ))}
      </div>

      {tab === SUGGESTIONS ? (
        <SuggestionList onAnswered={list.reload} />
      ) : list.error && !data ? (
        <ErrorState title="The requests could not be loaded" error={list.error} onRetry={list.reload} />
      ) : !data ? (
        <LoadingState label="Fetching requests…" />
      ) : data.requests.length === 0 ? (
        <EmptyState icon={Inbox} title="Nothing here" text={EMPTY_TEXT[status]} />
      ) : (
        <div className="panel">
          <ul className="request-list panel__body">
            {data.requests.map((request) => (
              <li key={request.id} className="request">
                <div className="request__text">
                  <p className="request__title">
                    {request.title}{' '}
                    <span className="badge badge--gold">{plural(request.supporterCount, 'reader')}</span>
                  </p>
                  <p className="muted">{request.author}</p>
                  {request.notes.map((note, index) => (
                    <p key={index} className="request__detail">
                      <strong>{note.name}:</strong> {note.note}
                    </p>
                  ))}
                  {request.reason && <p className="request__detail">Reason given: {request.reason}</p>}
                  <p className="request__meta">
                    Requested {formatShortDate(request.createdAt)}
                    {request.closedAt &&
                      ` · ${REQUEST_STATUSES[request.status].label} ${formatShortDate(request.closedAt)}`}
                  </p>
                </div>
                <div className="request__actions">
                  {status === 'waiting' && (
                    <>
                      <Button
                        as={Link}
                        to={`/admin/books/new?request=${request.id}`}
                        size="sm"
                        icon={BookPlus}
                        aria-label={`Add ${request.title} to the catalogue`}
                      >
                        Add this book
                      </Button>
                      <Button
                        variant="danger-ghost"
                        size="sm"
                        icon={X}
                        onClick={() => setToDecline(request)}
                        aria-label={`Decline the request for ${request.title}`}
                      >
                        Decline
                      </Button>
                    </>
                  )}
                  {request.bookId && (
                    <Button as={Link} to={`/admin/books/${request.bookId}`} variant="secondary" size="sm" icon={Eye}>
                      View the book
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {toDecline && (
        <DeclineDialog
          request={toDecline}
          onClose={() => setToDecline(null)}
          onDone={() => {
            setToDecline(null);
            list.reload();
          }}
        />
      )}
    </>
  );
}
