function requireAdmin(req, res, next) {
  if (!isAdminToken(req.headers.authorization)) return res.status(403).json({ error: 'Admins only' });
  next();
}

function isAdminToken(header) {
  return header === 'Bearer admin';
}

module.exports = { requireAdmin };
