import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Send } from 'lucide-react';
import Button from '../ui/Button';
import Modal from '../ui/Modal';
import { Alert } from '../ui/States';
import { TextAreaField, TextField } from '../ui/FormFields';
import { requestsApi } from '../../api';
import { useToast } from '../../context/ToastContext';

const NOTE_MAX = 500;

// A reader asks for a book that is not in the catalogue. Render it only while
// it is open, so it starts empty (or with `initialTitle`) each time.
export default function RequestBookDialog({ initialTitle = '', onSent, onClose }) {
  const toast = useToast();
  const [values, setValues] = useState({ title: initialTitle, author: '', note: '' });
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [sending, setSending] = useState(false);

  const update = (field) => (event) => {
    setValues((v) => ({ ...v, [field]: event.target.value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
    setFailure(null);
  };

  const submit = async (event) => {
    event.preventDefault();
    const missing = {};
    if (!values.title.trim()) missing.title = 'Title is required.';
    if (!values.author.trim()) missing.author = 'Author is required.';
    setErrors(missing);
    setFailure(null);
    if (Object.keys(missing).length) {
      document.getElementById(`request-${Object.keys(missing)[0]}`)?.focus();
      return;
    }
    setSending(true);
    try {
      const { message } = await requestsApi.create(values);
      toast.success(`${message} We'll tell you when there is an answer.`, 'Request sent');
      onSent?.();
      onClose();
    } catch (error) {
      setSending(false);
      if (Object.keys(error.errors).length) setErrors(error.errors);
      else setFailure(error);
    }
  };

  return (
    <Modal open title="Request a book" onClose={sending ? () => {} : onClose}>
      <form className="form" onSubmit={submit} noValidate>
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
        <TextField
          id="request-title"
          label="Title"
          value={values.title}
          onChange={update('title')}
          error={errors.title}
          maxLength={255}
          data-autofocus={initialTitle ? undefined : ''}
        />
        <TextField
          id="request-author"
          label="Author"
          value={values.author}
          onChange={update('author')}
          error={errors.author}
          maxLength={255}
          data-autofocus={initialTitle ? '' : undefined}
        />
        <TextAreaField
          id="request-note"
          label="Note for the librarian"
          optional
          rows={3}
          maxLength={NOTE_MAX}
          value={values.note}
          onChange={update('note')}
          error={errors.note}
          hint="For example an edition or a language. Other readers do not see it."
        />
        <div className="form-actions">
          <Button type="submit" icon={Send} loading={sending}>
            Send request
          </Button>
          <Button variant="ghost" onClick={onClose} disabled={sending}>
            Cancel
          </Button>
        </div>
      </form>
    </Modal>
  );
}
