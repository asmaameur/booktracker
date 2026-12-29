const { pipeline } = require('stream/promises');
const { withTransaction } = require('../config/db');
const HttpError = require('../utils/HttpError');
const { parseId } = require('../middleware/validate');
const bookModel = require('../models/bookModel');
const userBookModel = require('../models/userBookModel');
const bookRequestModel = require('../models/bookRequestModel');
const genreModel = require('../models/genreModel');
const notificationModel = require('../models/notificationModel');
const { localPathFor, removeUnusedUploads } = require('../utils/uploads');
const linkedPdf = require('../services/linkedPdf');
const linkedCover = require('../services/linkedCover');
const recommendationModel = require('../models/recommendationModel');
const { toPagination } = require('../views/paginationView');

// Deletes the server's copy of a link, which was a cover or a PDF.
async function removeCopy(link) {
  await Promise.all([linkedPdf.removeCopy(link), linkedCover.removeCopy(link)]);
}

// Another reader's private book answers 404, as if it did not exist.
async function findBookOr404(req) {
  const id = parseId(req.params.id, 'book id');
  return assertFound(await bookModel.findForUser(id, req.user));
}

// Admins only change catalogue books; suggestions are answered first.
async function findCatalogueBookOr404(req) {
  return assertFound(await bookModel.findInCatalogue(parseId(req.params.id, 'book id')));
}

function assertFound(book) {
  if (!book) {
    throw new HttpError(404, 'This book does not exist or has been removed.', { code: 'BOOK_NOT_FOUND' });
  }
  return book;
}

// Turns the validated genre name into its id, or rejects an unknown genre.
async function withGenreId(input) {
  const genre = await genreModel.findByName(input.genre);
  if (!genre) {
    throw new HttpError(400, 'Please correct the highlighted fields.', {
      code: 'VALIDATION_ERROR',
      errors: { genre: 'Please choose a genre from the list.' },
    });
  }
  return { ...input, genreId: genre.id };
}

// GET /api/books?search=&genre=&sort=&page=&limit=
async function listBooks(req, res) {
  const filters = req.validated;
  const { books, total } = await bookModel.list(filters);
  res.json({ books, pagination: toPagination(filters, total) });
}

// GET /api/books/:id
// Readers also get their own library entry for the book (or null); admins get
// how many readers have it, which matters before deleting it.
async function getBook(req, res) {
  const book = await findBookOr404(req);

  if (req.user.role === 'admin') {
    res.json({ book, readerCount: await userBookModel.countForBook(book.id) });
    return;
  }

  const entry = await userBookModel.findForUser(req.user.id, book.id);
  if (entry) delete entry.book;
  res.json({ book, libraryEntry: entry });
}

// GET /api/books/:id/similar (any): "Readers also liked".
// basedOnReaders is false when the list only comes from the same genre.
async function similarBooks(req, res) {
  const book = await findBookOr404(req);
  const books = await recommendationModel.alsoLiked(book.id, 6);
  res.json({ books, basedOnReaders: books.some((b) => b.similarity.sharedFans > 0) });
}

// POST /api/books (admin)
// Every reader gets a notification, and requests for this book are closed. It
// is all saved in one transaction, so a failure leaves nothing behind.
async function createBook(req, res) {
  const input = await withGenreId(req.validated);
  const { book, notified } = await withTransaction(async (client) => {
    const created = await bookModel.create(input, client);
    const requestIds = await bookRequestModel.fulfil(created, input.requestId, client);
    const count = await notificationModel.notifyReadersOfNewBook(created, { requestIds }, client);
    return { book: created, notified: count };
  });
  res.status(201).json({ book, notifiedReaders: notified, message: `"${book.title}" has been added to the catalogue.` });
}

// PUT /api/books/:id (admin)
async function updateBook(req, res) {
  const before = await findCatalogueBookOr404(req);
  const book = await bookModel.update(before.id, await withGenreId(req.validated));
  if (!book) {
    throw new HttpError(404, 'This book does not exist or has been removed.', { code: 'BOOK_NOT_FOUND' });
  }
  // A replaced uploaded cover or PDF is deleted from disk if nothing uses it.
  await removeUnusedUploads([before.coverImageUrl, before.pdfUrl], { removeCopy });
  res.json({ book, message: `"${book.title}" has been updated.` });
}

// DELETE /api/books/:id[?force=true] (admin)
// A book that readers have in their library is only deleted when the admin
// confirms with ?force=true; their entries and progress are removed with it.
async function deleteBook(req, res) {
  const book = await findCatalogueBookOr404(req);
  const readerCount = await userBookModel.countForBook(book.id);
  const force = req.query.force === 'true';

  if (readerCount > 0 && !force) {
    const readers = readerCount === 1 ? "1 reader's library" : `${readerCount} readers' libraries`;
    throw new HttpError(
      409,
      `"${book.title}" is in ${readers}. Deleting it will also remove it from there, including reading progress.`,
      { code: 'BOOK_IN_LIBRARIES', details: { readerCount } }
    );
  }

  const removedFromLibraries = await withTransaction(async (client) => {
    const removed = force ? await userBookModel.deleteForBook(book.id, client) : 0;
    await bookModel.remove(book.id, client);
    return removed;
  });
  await removeUnusedUploads([book.coverImageUrl, book.pdfUrl], { removeCopy });

  res.json({ message: `"${book.title}" has been deleted.`, removedFromLibraries });
}

function pdfError(status, message, code) {
  return new HttpError(status, message, { code });
}

function pdfHeaders(book) {
  return {
    'Content-Type': 'application/pdf',
    'Content-Disposition': `inline; filename="booktracker-${book.id}.pdf"`,
    'Cache-Control': 'private, max-age=3600',
    'Cross-Origin-Resource-Policy': 'cross-origin',
  };
}

// Sends a PDF from the server's disk, whole or the range the viewer asks for.
function sendPdfFile(res, file, headers) {
  return new Promise((resolve, reject) => {
    // `dotfiles` is about the folders the project happens to be in.
    res.sendFile(file, { cacheControl: false, dotfiles: 'allow', headers }, (err) => {
      // Once the response has started, an error means the reader left.
      if (err && !res.headersSent) reject(err);
      else resolve();
    });
  });
}

// GET /api/books/:id/pdf
// Sends the book's PDF through the API. Browsers block PDF.js from reading
// most external PDF links directly (CORS), and this also keeps the file behind
// login. The viewer can ask for parts of the file (Range), so the first page
// shows without downloading the whole book.
async function streamPdf(req, res) {
  const book = await findBookOr404(req);
  if (!book.pdfUrl) {
    throw pdfError(404, 'No PDF is available for this book yet.', 'PDF_MISSING');
  }

  // A PDF uploaded to this server, or our copy of a linked one.
  const uploaded = localPathFor(book.pdfUrl);
  const file = uploaded || (await linkedPdf.findCopy(book.pdfUrl));
  if (file) {
    try {
      await sendPdfFile(res, file, pdfHeaders(book));
    } catch (err) {
      // The answer is now an error message, not a PDF.
      Object.keys(pdfHeaders(book)).forEach((name) => res.removeHeader(name));
      if (err.status === 416) throw pdfError(416, 'This part of the PDF does not exist.', 'INVALID_RANGE');
      throw pdfError(404, 'The PDF file for this book is missing. Please tell the librarian.', 'PDF_MISSING');
    }
    return;
  }

  // Not copied yet: pass on what the source sends.
  const range = /^bytes=\d+-\d*$/.test(req.get('Range') || '') ? req.get('Range') : null;
  let source;
  try {
    source = await linkedPdf.openSource(book.pdfUrl, range);
  } catch {
    throw pdfError(502, 'The PDF could not be reached. Please try again later.', 'PDF_UNAVAILABLE');
  }

  const upstream = source.response;
  const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
  const contentRange = upstream.status === 206 ? upstream.headers.get('content-range') : null;
  // fetch() decompresses gzip bodies, so the length is only right when the
  // response was not compressed.
  const contentLength = upstream.headers.get('content-encoding') ? null : Number(upstream.headers.get('content-length')) || null;
  const totalBytes = contentRange ? Number(contentRange.split('/')[1]) || null : contentLength;
  let problem = null;
  if (upstream.status === 416) {
    problem = pdfError(416, 'This part of the PDF does not exist.', 'INVALID_RANGE');
  } else if (!upstream.ok || !upstream.body || (range && !contentRange)) {
    problem = pdfError(502, 'The PDF could not be loaded from its source.', 'PDF_UNAVAILABLE');
  } else if (contentType && !contentType.includes('pdf') && !contentType.includes('octet-stream')) {
    problem = pdfError(502, "This book's PDF link does not point to a PDF file.", 'PDF_INVALID');
  } else if (totalBytes && totalBytes > linkedPdf.MAX_BYTES) {
    problem = pdfError(502, 'This PDF is too large to open in the reader.', 'PDF_TOO_LARGE');
  }
  if (problem) {
    source.stop();
    if (upstream.body) await upstream.body.cancel().catch(() => {});
    throw problem;
  }

  linkedPdf.scheduleCopy(book.pdfUrl);
  res.set(pdfHeaders(book));
  // We always ask the source for a range, so a 206 tells whether it can send
  // parts; the viewer only uses parts when it is told so here.
  if (contentRange) res.set('Accept-Ranges', 'bytes');
  if (contentLength) res.set('Content-Length', String(contentLength));
  if (range) res.status(206).set('Content-Range', contentRange);

  try {
    await pipeline(source.body(), res);
  } catch {
    // The reader closed the page or the source dropped mid-download; the
    // response has already started, so there is nothing left to send.
    res.destroy();
  } finally {
    source.stop();
  }
}

module.exports = { listBooks, getBook, similarBooks, createBook, updateBook, deleteBook, streamPdf };
