const crypto = require('crypto');

// CSRF: token lưu trong session, gửi qua trường _csrf (form) hoặc header x-csrf-token (AJAX)
exports.csrf = (req, res, next) => {
  req.session.csrf ||= crypto.randomBytes(24).toString('hex');
  res.locals.csrf = req.session.csrf;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const t = String(req.body?._csrf || req.get('x-csrf-token') || '');
    const s = req.session.csrf;
    if (t.length !== s.length || !crypto.timingSafeEqual(Buffer.from(t), Buffer.from(s)))
      return res.status(403).render('error', { msg: 'Phiên làm việc không hợp lệ. Hãy tải lại trang và thử lại.' });
  }
  next();
};

// Phân quyền (dùng chung cho các nhóm chức năng khác): requireLogin, requireRole('admin'), requireRole('staff','admin')
exports.requireLogin = (req, res, next) => {
  if (req.user) return next();
  if (req.method === 'GET') req.session.returnTo = req.originalUrl;
  res.redirect('/login');
};
exports.requireRole = (...roles) => (req, res, next) => {
  if (!req.user) return exports.requireLogin(req, res, next);
  if (roles.includes(req.user.role)) return next();
  res.status(403).render('error', { msg: 'Bạn không có quyền truy cập trang này.' });
};
