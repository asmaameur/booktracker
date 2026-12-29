import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { FileText, Lock, Save, Upload } from 'lucide-react';
import Button from '../../components/ui/Button';
import { SelectField, TextField } from '../../components/ui/FormFields';
import { BackLink, PageHeader } from '../../components/ui/Display';
import { Alert, ErrorState, LoadingState } from '../../components/ui/States';
import { booksApi, genresApi, ownBooksApi } from '../../api';
import { useToast } from '../../context/ToastContext';
import { useApi } from '../../hooks/useApi';
import { useDocumentTitle } from '../../hooks/misc';

const MB = 1024 * 1024;
const FILE_MAX = 100 * MB;
const EMPTY = { title: '', author: '', genre: '', publicationYear: '' };

// Mirrors the backend rules (backend/src/middleware/validators/bookValidators.js).
function validate(values, file, isEdit) {
  const errors = {};
  const maxYear = new Date().getFullYear() + 1;
  if (!isEdit && !file) errors.file = 'Please choose a PDF file.';
  if (!values.title.trim()) errors.title = 'Title is required.';
  if (!values.author.trim()) errors.author = 'Author is required.';
  if (!values.genre) errors.genre = 'Please choose a genre.';
  const year = Number(values.publicationYear);
  if (values.publicationYear !== '' && (year < 1 || year > maxYear)) {
    errors.publicationYear = `Enter a year between 1 and ${maxYear}.`;
  }
  return errors;
}

// "the_lost-world.pdf" -> "the lost world"
const titleFrom = (fileName) => fileName.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim().slice(0, 255);

// A reader's own book: add one (with its PDF) or change its details.
export default function OwnBookPage() {
  const { id } = useParams();
  const isEdit = Boolean(id);
  useDocumentTitle(isEdit ? 'Edit my book' : 'Add my own book');
  const navigate = useNavigate();
  const toast = useToast();
  const fileRef = useRef(null);

  const existing = useApi((signal) => (isEdit ? booksApi.get(id, signal) : Promise.resolve(null)), [id]);
  const mine = useApi((signal) => ownBooksApi.list(signal), []);
  const genres = useApi((signal) => genresApi.list(signal), []);
  const [values, setValues] = useState(EMPTY);
  const [file, setFile] = useState(null);
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const book = existing.data?.book;
    if (!book) return;
    setValues({
      title: book.title,
      author: book.author,
      genre: book.genre,
      publicationYear: book.publicationYear ? String(book.publicationYear) : '',
    });
  }, [existing.data]);

  const usage = mine.data?.usage;
  const left = usage ? usage.maxBytes - usage.bytes : null;
  const full = !isEdit && usage && (usage.books >= usage.maxBooks || left <= 0);

  const update = (field, value) => {
    setValues((v) => ({ ...v, [field]: value }));
    setErrors((e) => ({ ...e, [field]: undefined }));
    setFailure(null);
  };

  const chooseFile = (event) => {
    const chosen = event.target.files?.[0];
    event.target.value = '';
    if (!chosen) return;
    let error;
    if (chosen.type !== 'application/pdf') error = 'Please choose a PDF file.';
    else if (chosen.size > FILE_MAX) error = 'This file is too large. The limit is 100 MB.';
    else if (left !== null && chosen.size > left) {
      error = `This file does not fit: you have ${Math.floor(left / MB)} MB left for private books.`;
    }
    setErrors((e) => ({ ...e, file: error }));
    setFailure(null);
    if (error) return;
    setFile(chosen);
    if (!values.title.trim()) update('title', titleFrom(chosen.name));
  };

  const submit = async (event) => {
    event.preventDefault();
    const nextErrors = validate(values, file, isEdit);
    setErrors(nextErrors);
    setFailure(null);
    const first = Object.keys(nextErrors)[0];
    if (first) {
      document.getElementById(`own-${first}`)?.focus();
      return;
    }
    setSaving(true);
    try {
      const { book, message } = isEdit ? await ownBooksApi.update(id, values) : await ownBooksApi.upload(values, file);
      toast.success(message, isEdit ? 'Changes saved' : 'Book added');
      navigate(`/app/books/${book.id}`);
    } catch (error) {
      setSaving(false);
      if (Object.keys(error.errors).length) setErrors(error.errors);
      else setFailure(error);
    }
  };

  const backTo = isEdit ? `/app/books/${id}` : '/app/library';
  const back = <BackLink to={backTo}>{isEdit ? 'Back to the book' : 'Back to my library'}</BackLink>;

  if (isEdit && existing.loading && !existing.data) return <LoadingState label="Loading the book…" />;
  if (isEdit && (existing.error || !existing.data?.book.isPrivate)) {
    return (
      <>
        {back}
        <ErrorState
          title="This book cannot be edited"
          message={existing.error?.message || 'You can only change your own private books.'}
        />
      </>
    );
  }

  return (
    <>
      {back}
      <PageHeader
        eyebrow="My Library"
        title={isEdit ? 'Edit my book' : 'Add my own book'}
        description={
          isEdit
            ? 'Only you can see this book.'
            : 'Upload a PDF to read it here, with your page, bookmarks and notes saved. Only you can see it, unless you suggest it for everyone later.'
        }
      />

      <form className="form own-book panel panel__body" onSubmit={submit} noValidate>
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
        {full && (
          <Alert type="warning" title="Your space for private books is full">
            Delete one of your own books to make room.
          </Alert>
        )}

        {!isEdit && (
          <div className="field">
            <span className="field__label" id="own-file-label">
              PDF file
            </span>
            <input
              ref={fileRef}
              type="file"
              accept="application/pdf"
              onChange={chooseFile}
              className="visually-hidden"
              tabIndex={-1}
              aria-hidden="true"
            />
            <div className="own-book__file">
              <Button
                id="own-file"
                variant="secondary"
                icon={file ? FileText : Upload}
                disabled={saving || full}
                onClick={() => fileRef.current?.click()}
                aria-describedby="own-file-label own-file-note"
              >
                {file ? 'Choose another file' : 'Choose a PDF'}
              </Button>
              <span id="own-file-note" className="muted" aria-live="polite">
                {file ? `${file.name} (${Math.max(0.1, file.size / MB).toFixed(1)} MB)` : 'Up to 100 MB'}
              </span>
            </div>
            {errors.file && <p className="field__error">{errors.file}</p>}
            {usage && (
              <p className="field__hint">
                You use {usage.books} of {usage.maxBooks} private books and {Math.ceil(usage.bytes / MB)} of{' '}
                {Math.round(usage.maxBytes / MB)} MB.
              </p>
            )}
          </div>
        )}

        <div className="form-row">
          <TextField
            id="own-title"
            label="Title"
            value={values.title}
            onChange={(event) => update('title', event.target.value)}
            error={errors.title}
            maxLength={255}
          />
          <TextField
            id="own-author"
            label="Author"
            value={values.author}
            onChange={(event) => update('author', event.target.value)}
            error={errors.author}
            maxLength={255}
          />
        </div>
        <div className="form-row">
          <SelectField
            id="own-genre"
            label="Genre"
            value={values.genre}
            onChange={(event) => update('genre', event.target.value)}
            error={errors.genre}
            hint={genres.error ? 'Genres could not be loaded. Refresh the page to try again.' : undefined}
            options={[
              { value: '', label: genres.data ? 'Choose a genre' : 'Loading genres…' },
              ...(genres.data?.genres ?? []).map((g) => ({ value: g.name, label: g.name })),
            ]}
          />
          <TextField
            id="own-publicationYear"
            label="Publication year"
            optional
            inputMode="numeric"
            value={values.publicationYear}
            onChange={(event) => update('publicationYear', event.target.value.replace(/\D/g, '').slice(0, 4))}
            error={errors.publicationYear}
          />
        </div>

        {!isEdit && (
          <p className="own-book__note">
            <Lock aria-hidden="true" /> Only upload files you are allowed to have. The file is stored on this
            website&apos;s server.
          </p>
        )}
        <div className="form-actions">
          <Button type="submit" icon={isEdit ? Save : Upload} loading={saving} disabled={full}>
            {isEdit ? 'Save changes' : saving ? 'Uploading…' : 'Add to my library'}
          </Button>
          <Button variant="ghost" onClick={() => navigate(backTo)} disabled={saving}>
            Cancel
          </Button>
        </div>
      </form>
    </>
  );
}
