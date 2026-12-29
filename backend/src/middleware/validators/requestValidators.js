const { text, optionalText } = require('./rules');

const STATUSES = ['waiting', 'added', 'declined'];

function bookRequest(body) {
  const errors = {};
  // Single spaces, so the same title typed twice is recognised.
  const value = {
    title: text(body.title).replace(/\s+/g, ' '),
    author: text(body.author).replace(/\s+/g, ' '),
    note: optionalText(body.note),
  };
  if (!value.title) errors.title = 'Title is required.';
  else if (value.title.length > 255) errors.title = 'Title must be 255 characters or fewer.';
  if (!value.author) errors.author = 'Author is required.';
  else if (value.author.length > 255) errors.author = 'Author must be 255 characters or fewer.';
  if (value.note && value.note.length > 500) errors.note = 'Your note must be 500 characters or fewer.';
  return { errors, value };
}

function decline(body) {
  const value = { reason: optionalText(body.reason) };
  const errors = {};
  if (value.reason && value.reason.length > 500) errors.reason = 'The reason must be 500 characters or fewer.';
  return { errors, value };
}

function declineSuggestion(body) {
  const { errors, value } = decline(body);
  return { errors, value: { ...value, deleteBook: body.deleteBook === true } };
}

function listQuery(query) {
  const value = { status: text(query.status) || 'waiting' };
  const errors = {};
  if (!STATUSES.includes(value.status)) errors.status = `Status must be one of: ${STATUSES.join(', ')}.`;
  return { errors, value };
}

module.exports = { bookRequest, decline, declineSuggestion, listQuery };
