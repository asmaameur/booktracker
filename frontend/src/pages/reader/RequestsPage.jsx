import { useState } from 'react';
import { Link } from 'react-router-dom';
import { BookOpen, HandHeart, MessageSquarePlus, Undo2 } from 'lucide-react';
import Button from '../../components/ui/Button';
import RequestBookDialog from '../../components/books/RequestBookDialog';
import { ConfirmDialog } from '../../components/ui/Modal';
import { PageHeader } from '../../components/ui/Display';
import { EmptyState, ErrorState, LoadingState } from '../../components/ui/States';
import { requestsApi } from '../../api';
import { useToast } from '../../context/ToastContext';
import { useApi } from '../../hooks/useApi';
import { useDocumentTitle } from '../../hooks/misc';
import { REQUEST_STATUSES, formatShortDate, plural } from '../../utils/format';

function MyRequest({ request, onWithdraw }) {
  const status = REQUEST_STATUSES[request.status];
  const alsoWaiting = request.supporterCount - 1;
  return (
    <li className="request">
      <div className="request__text">
        <p className="request__title">
          {request.title} <span className={`badge ${status.badge}`}>{status.label}</span>
        </p>
        <p className="muted">{request.author}</p>
        {request.reason && <p className="request__detail">Reason: {request.reason}</p>}
        <p className="request__meta">
          Requested {formatShortDate(request.createdAt)}
          {request.status === 'waiting' && alsoWaiting > 0 && ` · ${plural(alsoWaiting, 'other reader')} waiting too`}
        </p>
      </div>
      <div className="request__actions">
        {request.status === 'waiting' && (
          <Button
            variant="ghost"
            size="sm"
            icon={Undo2}
            onClick={onWithdraw}
            aria-label={`Withdraw my request for ${request.title}`}
          >
            Withdraw
          </Button>
        )}
        {request.bookId && (
          <Button as={Link} to={`/app/books/${request.bookId}`} variant="secondary" size="sm" icon={BookOpen}>
            Open the book
          </Button>
        )}
      </div>
    </li>
  );
}

export default function RequestsPage() {
  useDocumentTitle('Book requests');
  const toast = useToast();
  const requests = useApi((signal) => requestsApi.list(signal), []);
  const [asking, setAsking] = useState(false);
  const [toWithdraw, setToWithdraw] = useState(null);
  const [busy, setBusy] = useState(null);

  // If someone else changed the request in the meantime, the list is refreshed too.
  const run = async (key, action, title) => {
    setBusy(key);
    try {
      const { message } = await action();
      toast.success(message, title);
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(null);
      setToWithdraw(null);
      requests.reload();
    }
  };

  const { mine = [], others = [] } = requests.data ?? {};

  return (
    <>
      <PageHeader
        eyebrow="Reading room"
        title="Book requests"
        description="Ask for a book that is missing from the catalogue, or support what other readers asked for. The most wanted books come first for the librarian."
        actions={
          <Button icon={MessageSquarePlus} onClick={() => setAsking(true)}>
            Request a book
          </Button>
        }
      />

      {requests.loading && !requests.data ? (
        <LoadingState label="Fetching requests…" />
      ) : requests.error && !requests.data ? (
        <ErrorState title="The requests could not be loaded" error={requests.error} onRetry={requests.reload} />
      ) : (
        <div className="request-sections">
          <section className="panel" aria-labelledby="my-requests">
            <div className="panel__header">
              <h2 id="my-requests" className="panel__title">
                Your requests
              </h2>
            </div>
            <div className="panel__body">
              {mine.length === 0 ? (
                <EmptyState
                  compact
                  icon={MessageSquarePlus}
                  title="No requests yet"
                  text="Books you ask for appear here, with the librarian's answer."
                />
              ) : (
                <ul className="request-list">
                  {mine.map((request) => (
                    <MyRequest key={request.id} request={request} onWithdraw={() => setToWithdraw(request)} />
                  ))}
                </ul>
              )}
            </div>
          </section>

          {others.length > 0 && (
            <section className="panel" aria-labelledby="other-requests">
              <div className="panel__header">
                <h2 id="other-requests" className="panel__title">
                  Wanted by other readers
                </h2>
              </div>
              <div className="panel__body">
                <ul className="request-list">
                  {others.map((request) => (
                    <li key={request.id} className="request">
                      <div className="request__text">
                        <p className="request__title">{request.title}</p>
                        <p className="muted">{request.author}</p>
                        <p className="request__meta">{plural(request.supporterCount, 'reader')} waiting</p>
                      </div>
                      <div className="request__actions">
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={HandHeart}
                          loading={busy === request.id}
                          onClick={() => run(request.id, () => requestsApi.support(request.id), request.title)}
                          aria-label={`I want ${request.title} too`}
                        >
                          I want this too
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          )}
        </div>
      )}

      {asking && <RequestBookDialog onClose={() => setAsking(false)} onSent={requests.reload} />}
      <ConfirmDialog
        open={Boolean(toWithdraw)}
        title="Withdraw your request?"
        confirmLabel="Withdraw"
        cancelLabel="Keep it"
        loading={busy === 'withdraw'}
        onConfirm={() => run('withdraw', () => requestsApi.withdraw(toWithdraw.id))}
        onCancel={() => setToWithdraw(null)}
      >
        <p>You will not be told if “{toWithdraw?.title}” is added or declined.</p>
      </ConfirmDialog>
    </>
  );
}
