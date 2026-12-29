const { withTransaction } = require('../config/db');
const env = require('../config/env');
const HttpError = require('../utils/HttpError');
const { parseId } = require('../middleware/validate');
const { KINDS, receivePdf, deleteUpload, removeUnusedUploads } = require('../utils/uploads');
const bookModel = require('../models/bookModel');
const bookRequestModel = require('../models/bookRequestModel');
const genreModel = require('../models/genreModel');
const notificationModel = require('../models/notificationModel');
const privateBookModel = require('../models/privateBookModel');
const userBookModel = require('../models/userBookModel');

const MB = 1024 * 1024;
const LIMITS = { maxBooks: env.privateBooksMax, maxBytes: env.privateBooksMaxMb * MB };

function bookNotFound() {
  return new HttpError(404, 'This book does not exist or has been removed.', { code: 'BOOK_NOT_FOUND' });
}

function bookExists(book) {
  return new HttpError(409, `"${book.title}" is already in the catalogue.`, {
    code: 'BOOK_EXISTS',
    details: { bookId: book.id },
  });
}

async function findGenreId(name) {
  const genre = await genreModel.findByName(name);
  if (!genre) {
    throw new HttpError(400, 'Please correct the highlighted fields.', {
      code: 'VALIDATION_ERROR',
      errors: { genre: 'Please choose a genre from the list.' },
    });
  }
  return genre.id;
}

// Throws unless one more file of `size` bytes fits in the reader's space.
async function assertRoom(ownerId, size, db) {
  const used = await privateBookModel.usage(ownerId, db);
  if (used.books >= LIMITS.maxBooks) {
    throw new HttpError(409, `You can keep up to ${LIMITS.maxBooks} private books. Delete one to make room.`, {
      code: 'PRIVATE_BOOKS_LIMIT',
    });
  }
  if (used.bytes + size > LIMITS.maxBytes) {
    const left = Math.max(0, Math.floor((LIMITS.maxBytes - used.bytes) / MB));
    throw new HttpError(409, `This file does not fit: you have ${left} MB left for private books.`, {
      code: 'PRIVATE_BOOKS_LIMIT',
    });
  }
}

// GET /api/my-books (reader)
async function listMyBooks(req, res) {
  const [books, used] = await Promise.all([
    privateBookModel.listForOwner(req.user.id),
    privateBookModel.usage(req.user.id),
  ]);
  res.json({ books, usage: { ...used, ...LIMITS } });
}

// POST /api/my-books?title=&author=&genre=&publicationYear= (reader)
// The PDF is the request body, and the details are in the address: everything
// is checked before the file is received, and no file is left without a book.
async function uploadMyBook(req, res) {
  const details = req.validated;
  const size = Number(req.get('Content-Length'));
  if (!req.is('application/pdf') || !size) {
    throw new HttpError(400, 'Please choose a PDF file.', { code: 'INVALID_FILE' });
  }
  if (size > KINDS.pdf.maxBytes) {
    throw new HttpError(413, `This file is too large. The limit is ${KINDS.pdf.maxBytes / MB} MB.`, { code: 'FILE_TOO_LARGE' });
  }
  const genreId = await findGenreId(details.genre);
  const existing = await bookModel.findByTitleAndAuthor(details.title, details.author);
  if (existing) throw bookExists(existing);
  await assertRoom(req.user.id, size);

  const relative = await receivePdf(req);
  if (!relative) throw new HttpError(400, 'This file is not a PDF file.', { code: 'INVALID_FILE' });
  const pdfUrl = `${req.protocol}://${req.get('host')}${relative}`;

  let bookId;
  try {
    bookId = await withTransaction(async (client) => {
      await privateBookModel.lockOwner(req.user.id, client);
      await assertRoom(req.user.id, size, client);
      const id = await privateBookModel.create(req.user.id, { ...details, genreId, pdfUrl, pdfSize: size }, client);
      await userBookModel.add(req.user.id, id, 'to_read', client);
      return id;
    });
  } catch (err) {
    await deleteUpload(pdfUrl);
    throw err;
  }
  res.status(201).json({
    book: await bookModel.findForUser(bookId, req.user),
    message: `"${details.title}" is in your library. Only you can see it.`,
  });
}

// Runs `work(book, client)` on the reader's own private book.
async function changeOwn(req, work) {
  const id = parseId(req.params.id, 'book id');
  return withTransaction(async (client) => {
    const book = await privateBookModel.lock(id, req.user.id, client);
    if (!book) throw bookNotFound();
    return work(book, client);
  });
}

// PUT /api/my-books/:id { title, author, genre, publicationYear? } (reader)
async function updateMyBook(req, res) {
  const details = req.validated;
  const genreId = await findGenreId(details.genre);
  const id = await changeOwn(req, async (book, client) => {
    // The admin must accept what they looked at.
    if (book.sharing === 'suggested') {
      throw new HttpError(409, 'Take back your suggestion before changing this book.', { code: 'BOOK_SUGGESTED' });
    }
    await privateBookModel.updateDetails(book.id, { ...details, genreId }, client);
    return book.id;
  });
  res.json({ book: await bookModel.findForUser(id, req.user), message: 'Your changes have been saved.' });
}

// DELETE /api/my-books/:id (reader)
async function deleteMyBook(req, res) {
  const book = await changeOwn(req, async (own, client) => {
    await privateBookModel.remove(own.id, client);
    return own;
  });
  await removeUnusedUploads([book.pdf_url]);
  res.json({ message: `"${book.title}" has been deleted.` });
}

// PUT /api/my-books/:id/suggestion { confirmRights: true } (reader)
async function suggestMyBook(req, res) {
  if (req.body?.confirmRights !== true) {
    throw new HttpError(400, 'Please confirm that this book may be shared.', {
      code: 'VALIDATION_ERROR',
      errors: { confirmRights: 'Please confirm that this book may be shared.' },
    });
  }
  const id = await changeOwn(req, async (book, client) => {
    if (book.sharing === 'suggested') return book.id;
    const existing = await bookModel.findByTitleAndAuthor(book.title, book.author, client);
    if (existing) throw bookExists(existing);
    await privateBookModel.setSharing(book.id, 'suggested', null, client);
    await notificationModel.notifyAdminsOfSuggestion({ book, readerName: req.user.name }, client);
    return book.id;
  });
  res.json({ book: await bookModel.findForUser(id, req.user), message: 'Your suggestion has been sent.' });
}

// DELETE /api/my-books/:id/suggestion (reader): admins lose access again.
async function withdrawSuggestion(req, res) {
  const id = await changeOwn(req, async (book, client) => {
    if (book.sharing === 'suggested') {
      await privateBookModel.setSharing(book.id, null, null, client);
      await notificationModel.clearSuggestion(book.id, client);
    }
    return book.id;
  });
  res.json({ book: await bookModel.findForUser(id, req.user), message: 'Your book is private again.' });
}

// GET /api/admin/suggestions (admin)
async function listSuggestions(req, res) {
  res.json({ suggestions: await privateBookModel.listSuggested() });
}

// Runs `work(book, client)` on a suggestion that is still waiting.
async function answerSuggestion(req, work) {
  const id = parseId(req.params.id, 'book id');
  return withTransaction(async (client) => {
    const book = await privateBookModel.lockSuggested(id, client);
    if (!book) {
      throw new HttpError(404, 'This suggestion was taken back or already answered.', { code: 'SUGGESTION_NOT_FOUND' });
    }
    await notificationModel.clearSuggestion(id, client);
    return work(book, client);
  });
}

// POST /api/admin/suggestions/:id/accept (admin)
// The book joins the catalogue as if an admin had added it.
async function acceptSuggestion(req, res) {
  const { id, notifiedReaders } = await answerSuggestion(req, async (book, client) => {
    const existing = await bookModel.findByTitleAndAuthor(book.title, book.author, client);
    if (existing) throw bookExists(existing);
    await privateBookModel.publish(book.id, client);
    const requestIds = await bookRequestModel.fulfil(book, null, client);
    await notificationModel.notifySuggestionAccepted(book, client);
    const count = await notificationModel.notifyReadersOfNewBook(book, { requestIds, exceptUserId: book.owner_id }, client);
    return { id: book.id, notifiedReaders: count };
  });
  const book = await bookModel.findInCatalogue(id);
  res.json({ book, notifiedReaders, message: `"${book.title}" is now in the catalogue.` });
}

// POST /api/admin/suggestions/:id/decline { reason?, deleteBook? } (admin)
// The reader keeps the book for themselves, unless the admin deletes it (for
// example because of a copyright problem).
async function declineSuggestion(req, res) {
  const { reason, deleteBook } = req.validated;
  const book = await answerSuggestion(req, async (suggested, client) => {
    if (deleteBook) await privateBookModel.remove(suggested.id, client);
    else await privateBookModel.setSharing(suggested.id, 'declined', reason, client);
    await notificationModel.notifySuggestionDeclined({ book: suggested, reason, deleted: deleteBook }, client);
    return suggested;
  });
  if (deleteBook) await removeUnusedUploads([book.pdf_url]);
  res.json({ message: `The suggestion "${book.title}" has been declined${deleteBook ? ' and the book deleted' : ''}.` });
}

module.exports = {
  listMyBooks,
  uploadMyBook,
  updateMyBook,
  deleteMyBook,
  suggestMyBook,
  withdrawSuggestion,
  listSuggestions,
  acceptSuggestion,
  declineSuggestion,
};
