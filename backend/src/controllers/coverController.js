const HttpError = require('../utils/HttpError');
const bookModel = require('../models/bookModel');
const linkedCover = require('../services/linkedCover');

// GET /api/covers/:key (public, like uploaded covers: <img> cannot log in)
// Only covers of books in the catalogue can be asked for. Until the server has
// its copy, the browser is sent to the original image.
async function sendCover(req, res) {
  const { key } = req.params;
  // The frontend runs on another origin.
  res.set('Cross-Origin-Resource-Policy', 'cross-origin');

  const file = linkedCover.findCopy(key);
  if (file) {
    const sent = await new Promise((resolve) => {
      res.sendFile(file, { dotfiles: 'allow', immutable: true, maxAge: '30d' }, (err) => resolve(!err || res.headersSent));
    });
    if (sent) return;
  }

  const link = /^[a-f0-9]{64}$/.test(key) ? await bookModel.findCoverByKey(key) : null;
  if (!link) throw new HttpError(404, 'This cover does not exist.', { code: 'COVER_NOT_FOUND' });
  // The copy was deleted by hand: make it again.
  if (file) await linkedCover.removeCopy(link);
  linkedCover.startCopy(link);
  res.set('Cache-Control', 'no-store').redirect(302, link);
}

module.exports = { sendCover };
