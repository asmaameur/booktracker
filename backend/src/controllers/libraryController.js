const { withTransaction } = require('../config/db');
const HttpError = require('../utils/HttpError');
const { parseId } = require('../middleware/validate');
const bookModel = require('../models/bookModel');
const userBookModel = require('../models/userBookModel');
const bookmarkModel = require('../models/bookmarkModel');
const statsModel = require('../models/statsModel');
const { toProgress } = require('../views/libraryView');

// Every handler uses req.user.id from the verified login token, never an id
// sent by the client, so readers can only reach their own library.

// Another reader's private book counts as missing.
async function assertBookExists(bookId, user) {
  if (!(await bookModel.findForUser(bookId, user))) {
    throw new HttpError(404, 'This book does not exist or has been removed.', { code: 'BOOK_NOT_FOUND' });
  }
}

// A longer jump than this in one save is someone skipping ahead, not reading.
const MAX_PAGES_PER_SAVE = 500;

function notInLibrary() {
  return new HttpError(404, 'This book is not in your library.', { code: 'NOT_IN_LIBRARY' });
}

// GET /api/library?status=
async function listLibrary(req, res) {
  const [items, counts] = await Promise.all([
    userBookModel.listForUser(req.user.id, req.validated),
    userBookModel.countForUser(req.user.id),
  ]);
  res.json({ items, counts });
}

// POST /api/library
async function addToLibrary(req, res) {
  const { bookId, readingStatus } = req.validated;
  await assertBookExists(bookId, req.user);

  let entry;
  try {
    entry = await userBookModel.add(req.user.id, bookId, readingStatus);
  } catch (err) {
    if (err.code === '23505') {
      throw new HttpError(409, 'This book is already in your library.', { code: 'ALREADY_IN_LIBRARY' });
    }
    throw err;
  }
  res.status(201).json({ entry, message: 'Book added to your library.' });
}

// PATCH /api/library/:bookId
async function updateStatus(req, res) {
  const bookId = parseId(req.params.bookId, 'book id');
  const entry = await userBookModel.updateStatus(req.user.id, bookId, req.validated.readingStatus);
  if (!entry) throw notInLibrary();
  res.json({ entry, message: 'Reading status updated.' });
}

// DELETE /api/library/:bookId
async function removeFromLibrary(req, res) {
  const bookId = parseId(req.params.bookId, 'book id');
  // A private book only exists in its owner's library: it is deleted instead.
  if ((await bookModel.findForUser(bookId, req.user))?.isPrivate) {
    throw new HttpError(409, 'This is your own book. Delete it to remove it from your library.', { code: 'PRIVATE_BOOK' });
  }
  if (!(await userBookModel.remove(req.user.id, bookId))) throw notInLibrary();
  res.json({ message: 'Book removed from your library.' });
}

// GET /api/library/:bookId/progress
// Works for any catalogue book: one the reader never opened returns page 0.
async function getProgress(req, res) {
  const bookId = parseId(req.params.bookId, 'book id');
  await assertBookExists(bookId, req.user);
  const entry = await userBookModel.findForUser(req.user.id, bookId);
  res.json({ progress: toProgress(bookId, entry) });
}

// PUT /api/library/:bookId/progress
// Adds the book to the reader's library if it is not there yet.
async function saveProgress(req, res) {
  const bookId = parseId(req.params.bookId, 'book id');
  await assertBookExists(bookId, req.user);

  let entry;
  try {
    entry = await withTransaction(async (client) => {
      const before = await userBookModel.lockPosition(req.user.id, bookId, client);
      const saved = await userBookModel.saveProgress(req.user.id, bookId, req.validated, client);

      // Only pages the reader had not reached before count towards today's
      // reading (for "pages this week"): going back and rereading adds nothing.
      const advanced = saved.currentPage - before.currentPage;
      const newPages = saved.currentPage - Math.max(before.currentPage, before.furthestPage);
      const counted = newPages > 0 && advanced <= MAX_PAGES_PER_SAVE;
      if (counted) await userBookModel.setFurthestPage(req.user.id, bookId, saved.currentPage, client);
      // Any move is a day of reading for the streak, even without new pages.
      if (advanced !== 0) await statsModel.recordPages(req.user.id, counted ? newPages : 0, client);
      return saved;
    });
  } catch (err) {
    if (err.code === '23514') {
      throw new HttpError(400, 'Current page cannot be greater than the total number of pages.', {
        code: 'VALIDATION_ERROR',
        errors: { currentPage: 'Current page cannot be greater than the total number of pages.' },
      });
    }
    throw err;
  }
  res.json({ progress: toProgress(bookId, entry), message: 'Progress saved.' });
}

// GET /api/library/:bookId/bookmarks
async function listBookmarks(req, res) {
  const bookId = parseId(req.params.bookId, 'book id');
  await assertBookExists(bookId, req.user);
  res.json({ bookmarks: await bookmarkModel.listForBook(req.user.id, bookId) });
}

// PUT /api/library/:bookId/bookmarks/:page { note? }
// Creates the bookmark, or replaces the note of the one already on that page.
async function saveBookmark(req, res) {
  const bookId = parseId(req.params.bookId, 'book id');
  const page = parseId(req.params.page, 'page number');
  await assertBookExists(bookId, req.user);
  const bookmark = await bookmarkModel.save(req.user.id, bookId, page, req.validated.note);
  res.json({ bookmark, message: `Page ${page} is bookmarked.` });
}

// DELETE /api/library/:bookId/bookmarks/:page
async function deleteBookmark(req, res) {
  const bookId = parseId(req.params.bookId, 'book id');
  const page = parseId(req.params.page, 'page number');
  if (!(await bookmarkModel.remove(req.user.id, bookId, page))) {
    throw new HttpError(404, 'This page is not bookmarked.', { code: 'BOOKMARK_NOT_FOUND' });
  }
  res.json({ message: 'Bookmark removed.' });
}

module.exports = {
  listLibrary,
  addToLibrary,
  updateStatus,
  removeFromLibrary,
  getProgress,
  saveProgress,
  listBookmarks,
  saveBookmark,
  deleteBookmark,
};
