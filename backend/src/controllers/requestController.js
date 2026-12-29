const { withTransaction } = require('../config/db');
const HttpError = require('../utils/HttpError');
const { parseId } = require('../middleware/validate');
const bookModel = require('../models/bookModel');
const bookRequestModel = require('../models/bookRequestModel');
const privateBookModel = require('../models/privateBookModel');
const notificationModel = require('../models/notificationModel');

function requestNotFound() {
  return new HttpError(404, 'This request does not exist any more.', { code: 'REQUEST_NOT_FOUND' });
}

// Locks a request that must still be waiting for an answer.
async function lockOpenRequest(id, client) {
  const request = await bookRequestModel.lock(id, client);
  if (!request) throw requestNotFound();
  if (request.status !== 'waiting') {
    throw new HttpError(409, 'This request has already been answered.', { code: 'REQUEST_CLOSED' });
  }
}

// GET /api/requests (reader)
// Readers see how many people want a book, never who.
async function listForReader(req, res) {
  const [mine, others] = await Promise.all([
    bookRequestModel.listMine(req.user.id),
    bookRequestModel.listOthers(req.user.id),
  ]);
  res.json({ mine, others });
}

// POST /api/requests { title, author, note? } (reader)
// Asking for a book that another reader is already waiting for joins that request.
async function createRequest(req, res) {
  const { title, author, note } = req.validated;
  const existing = await bookModel.findByTitleAndAuthor(title, author);
  if (existing) {
    throw new HttpError(409, `"${existing.title}" is already in the catalogue.`, {
      code: 'BOOK_EXISTS',
      details: { bookId: existing.id },
    });
  }

  const { id, created } = await withTransaction(async (client) => {
    const opened = await bookRequestModel.open({ title, author }, client);
    await bookRequestModel.addSupporter(opened.id, req.user.id, note, client);
    if (opened.created) {
      await notificationModel.notifyAdminsOfRequest({ title, author, readerName: req.user.name }, client);
    }
    return opened;
  });

  const request = await bookRequestModel.findById(id);
  res.status(created ? 201 : 200).json({
    request,
    joined: !created,
    message: created
      ? `Your request for "${title}" has been sent.`
      : `This book was already requested, so your request has been added to it.`,
  });
}

// PUT /api/requests/:id/support (reader)
async function supportRequest(req, res) {
  const id = parseId(req.params.id, 'request id');
  await withTransaction(async (client) => {
    await lockOpenRequest(id, client);
    await bookRequestModel.addSupporter(id, req.user.id, null, client);
  });
  res.json({ request: await bookRequestModel.findById(id), message: "We'll tell you when there is an answer." });
}

// DELETE /api/requests/:id/support (reader)
// Withdraws the reader's own request or support.
async function withdrawSupport(req, res) {
  const id = parseId(req.params.id, 'request id');
  await withTransaction(async (client) => {
    await lockOpenRequest(id, client);
    if (!(await bookRequestModel.removeSupporter(id, req.user.id, client))) throw requestNotFound();
  });
  res.json({ message: 'Your request has been withdrawn.' });
}

// GET /api/admin/requests?status= (admin)
async function listForAdmin(req, res) {
  const [requests, counts, suggestions] = await Promise.all([
    bookRequestModel.listByStatus(req.validated.status),
    bookRequestModel.countByStatus(),
    privateBookModel.countSuggested(),
  ]);
  res.json({ requests, counts: { ...counts, suggestions } });
}

// GET /api/admin/requests/:id (admin): fills in the "Add a book" form.
async function getRequest(req, res) {
  const request = await bookRequestModel.findById(parseId(req.params.id, 'request id'));
  if (!request) throw requestNotFound();
  res.json({ request });
}

// POST /api/admin/requests/:id/decline { reason? } (admin)
async function declineRequest(req, res) {
  const id = parseId(req.params.id, 'request id');
  const { reason } = req.validated;
  const notifiedReaders = await withTransaction(async (client) => {
    await lockOpenRequest(id, client);
    await bookRequestModel.decline(id, reason, client);
    return notificationModel.notifyRequestDeclined(id, client);
  });
  const request = await bookRequestModel.findById(id);
  res.json({ request, notifiedReaders, message: `The request for "${request.title}" has been declined.` });
}

module.exports = {
  listForReader,
  createRequest,
  supportRequest,
  withdrawSupport,
  listForAdmin,
  getRequest,
  declineRequest,
};
