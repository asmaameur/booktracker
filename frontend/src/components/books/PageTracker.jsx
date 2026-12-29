import { useEffect, useState } from 'react';
import Button from '../ui/Button';
import { TextField } from '../ui/FormFields';
import { libraryApi } from '../../api';
import { useToast } from '../../context/ToastContext';

const MAX_PAGES = 99999;

const digits = (value) => value.replace(/\D/g, '').slice(0, 5);
const isPage = (value) => Number.isInteger(value) && value >= 1 && value <= MAX_PAGES;

// Lets a reader type in the page they are on, for books without a PDF (a
// paper copy, for example). `onSaved(progress)` receives the saved position.
export default function PageTracker({ entry, onSaved }) {
  const toast = useToast();
  const [page, setPage] = useState('');
  const [total, setTotal] = useState('');
  const [errors, setErrors] = useState({});
  const [saving, setSaving] = useState(false);

  // Show the saved position, also after it changes.
  useEffect(() => {
    setPage(entry.currentPage > 0 ? String(entry.currentPage) : '');
    setTotal(entry.totalPages ? String(entry.totalPages) : '');
    setErrors({});
  }, [entry.bookId, entry.currentPage, entry.totalPages]);

  const save = async (event) => {
    event.preventDefault();
    const currentPage = Number(page);
    // Left empty, the total stays as it was saved before.
    const totalPages = total ? Number(total) : entry.totalPages;

    const problems = {};
    if (!isPage(currentPage)) problems.currentPage = 'Enter the page you are on.';
    if (total && !isPage(totalPages)) problems.totalPages = 'Enter at least 1 page.';
    else if (!problems.currentPage && totalPages && currentPage > totalPages) {
      problems.currentPage = `This book has ${totalPages} pages.`;
    }
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;

    setSaving(true);
    try {
      const { progress } = await libraryApi.saveProgress(entry.bookId, { currentPage, totalPages });
      if (progress.readingStatus === 'read' && entry.readingStatus !== 'read') {
        toast.success('You reached the last page. The book is now marked as Read.', 'Finished!');
      } else {
        toast.success(`Your place is saved at page ${progress.currentPage}.`, 'Progress saved');
      }
      onSaved(progress);
    } catch (error) {
      if (error.errors?.currentPage || error.errors?.totalPages) setErrors(error.errors);
      else toast.error(error.message);
    } finally {
      setSaving(false);
    }
  };

  const change = (setter, field) => (event) => {
    setter(digits(event.target.value));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };

  return (
    <form className="page-tracker" onSubmit={save} noValidate>
      <TextField
        label="I’m on page"
        inputMode="numeric"
        autoComplete="off"
        data-autofocus
        value={page}
        onChange={change(setPage, 'currentPage')}
        error={errors.currentPage}
      />
      <TextField
        label="Total pages"
        optional
        inputMode="numeric"
        autoComplete="off"
        value={total}
        onChange={change(setTotal, 'totalPages')}
        error={errors.totalPages}
      />
      <Button type="submit" loading={saving}>
        Save page
      </Button>
    </form>
  );
}
