const router = require('express').Router();
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const mail = require('../mail');
const { hash, randomToken, strong, esc } = require('../util');

const limiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true });
const loose = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60 });
const guest = (req, res, next) => (req.user ? res.redirect('/') : next());
const norm = s => String(s || '').trim().toLowerCase();

async function issueToken(userId, type, hours) {
  const raw = randomToken();
  await db.query('DELETE FROM user_tokens WHERE user_id=$1 AND type=$2', [userId, type]);
  await db.query(`INSERT INTO user_tokens(user_id,token_hash,type,expires_at) VALUES($1,$2,$3,now()+$4*interval '1 hour')`, [userId, hash(raw), type, hours]);
  return raw;
}
async function useToken(raw, type) {   // dùng một lần, có hạn
  const r = await db.query('UPDATE user_tokens SET used=true WHERE token_hash=$1 AND type=$2 AND NOT used AND expires_at>now() RETURNING user_id', [hash(raw), type]);
  return r.rows[0]?.user_id;
}
async function sendVerify(id, email, name) {
  const t = await issueToken(id, 'verify', 24);
  await mail.send(email, 'Xác thực tài khoản BusGo', `<p>Chào ${esc(name)},</p><p><a href="${process.env.BASE_URL || 'http://localhost:3000'}/verify?token=${t}">Nhấn vào đây để xác thực email</a> (hết hạn sau 24 giờ).</p>`);
}
const dropSessions = (uid, keep = '') => db.query(`DELETE FROM session WHERE (sess->>'uid')::int=$1 AND sid<>$2`, [uid, keep]);
router.dropSessions = dropSessions;

// ---- Đăng ký + xác thực email ----
router.get('/register', guest, (req, res) => res.render('auth/register'));
router.get('/check-email', loose, async (req, res) => {   // AJAX: kiểm tra email khi đang nhập
  const r = await db.query('SELECT 1 FROM users WHERE email=$1', [norm(req.query.email)]);
  res.json({ available: !r.rowCount });
});
router.post('/register', limiter, async (req, res) => {
  const email = norm(req.body.email), full_name = String(req.body.full_name || '').trim(), phone = String(req.body.phone || '').trim(), password = String(req.body.password || '');
  const errs = [];
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errs.push('Email không hợp lệ.');
  if (full_name.length < 2) errs.push('Họ tên quá ngắn.');
  if (phone && !/^(0|\+84)\d{9}$/.test(phone)) errs.push('Số điện thoại không hợp lệ.');
  if (!strong(password)) errs.push('Mật khẩu cần tối thiểu 8 ký tự, gồm chữ hoa, chữ thường và số.');
  if (password !== req.body.confirm) errs.push('Mật khẩu xác nhận không khớp.');
  if (!errs.length && (await db.query('SELECT 1 FROM users WHERE email=$1', [email])).rowCount) errs.push('Email này đã được đăng ký.');
  if (errs.length) return res.status(400).render('auth/register', { errs, form: { email, full_name, phone } });
  let u;
  try {
    u = (await db.query('INSERT INTO users(email,password_hash,full_name,phone) VALUES($1,$2,$3,$4) RETURNING id', [email, await bcrypt.hash(password, 12), full_name, phone || null])).rows[0];
  } catch (e) {
    // Hai yêu cầu đăng ký đồng thời có thể cùng vượt qua bước kiểm tra email.
    // UNIQUE ở PostgreSQL là lớp bảo vệ cuối cùng; trả lỗi thân thiện thay vì 500.
    if (e.code !== '23505') throw e;
    return res.status(400).render('auth/register', { errs: ['Email này đã được đăng ký.'], form: { email, full_name, phone } });
  }
  await sendVerify(u.id, email, full_name);
  req.session.flash = { type: 'success', msg: 'Đăng ký thành công. Hãy mở email để xác thực tài khoản trước khi đăng nhập.' };
  res.redirect('/login');
});
router.get('/verify', async (req, res) => {
  const id = await useToken(req.query.token, 'verify');
  if (!id) return res.status(400).render('error', { msg: 'Liên kết xác thực không hợp lệ hoặc đã hết hạn.' });
  await db.query('UPDATE users SET is_verified=true WHERE id=$1', [id]);
  req.session.flash = { type: 'success', msg: 'Đã xác thực email. Bạn có thể đăng nhập.' };
  res.redirect('/login');
});
router.post('/resend-verification', limiter, async (req, res) => {
  const email = norm(req.body.email);
  const u = (await db.query('SELECT id,full_name FROM users WHERE email=$1 AND NOT is_verified', [email])).rows[0];
  if (u) await sendVerify(u.id, email, u.full_name);
  req.session.flash = { type: 'info', msg: 'Nếu email chưa được xác thực, liên kết mới đã được gửi.' };
  res.redirect('/login');
});

// ---- Đăng nhập / đăng xuất (khóa 15 phút sau 5 lần sai) ----
router.get('/login', guest, (req, res) => res.render('auth/login'));
router.post('/login', limiter, async (req, res) => {
  const email = norm(req.body.email);
  const u = (await db.query('SELECT * FROM users WHERE email=$1', [email])).rows[0];
  const fail = (msg, extra = {}) => res.status(401).render('auth/login', { errs: [msg], email, ...extra });
  if (u?.locked_until && u.locked_until > new Date()) return fail('Tài khoản tạm khóa do nhập sai nhiều lần. Hãy thử lại sau 15 phút.');
  if (!u || !(await bcrypt.compare(String(req.body.password || ''), u.password_hash))) {
    if (u) await db.query(`UPDATE users SET locked_until=CASE WHEN failed_attempts+1>=5 THEN now()+interval '15 minutes' ELSE locked_until END, failed_attempts=CASE WHEN failed_attempts+1>=5 THEN 0 ELSE failed_attempts+1 END WHERE id=$1`, [u.id]);
    return fail('Email hoặc mật khẩu không đúng.');
  }
  if (!u.is_active) return fail('Tài khoản đã bị khóa. Vui lòng liên hệ quản trị viên.');
  if (!u.is_verified) return fail('Email chưa được xác thực.', { unverified: true });
  await db.query('UPDATE users SET failed_attempts=0, locked_until=NULL WHERE id=$1', [u.id]);
  const back = req.session.returnTo;
  req.session.regenerate(err => {   // chống session fixation
    if (err) throw err;
    req.session.uid = u.id;
    res.redirect(back && back[0] === '/' && back[1] !== '/' ? back : '/');
  });
});
router.post('/logout', (req, res) => req.session.destroy(() => { res.clearCookie('sid'); res.redirect('/login'); }));

// ---- Quên / đặt lại mật khẩu ----
router.get('/forgot', guest, (req, res) => res.render('auth/forgot'));
router.post('/forgot', limiter, async (req, res) => {
  const email = norm(req.body.email);
  const u = (await db.query('SELECT id FROM users WHERE email=$1 AND is_active', [email])).rows[0];
  if (u) {
    const t = await issueToken(u.id, 'reset', 1);
    await mail.send(email, 'Đặt lại mật khẩu BusGo', `<p><a href="${process.env.BASE_URL || 'http://localhost:3000'}/reset?token=${t}">Nhấn vào đây để đặt mật khẩu mới</a> (hiệu lực 1 giờ). Nếu không phải bạn yêu cầu, hãy bỏ qua email này.</p>`);
  }
  req.session.flash = { type: 'info', msg: 'Nếu email tồn tại, chúng tôi đã gửi hướng dẫn đặt lại mật khẩu.' };
  res.redirect('/login');
});
router.get('/reset', (req, res) => res.render('auth/reset', { token: String(req.query.token || '') }));
router.post('/reset', limiter, async (req, res) => {
  const { password = '', confirm, token } = req.body;
  if (!strong(String(password)) || password !== confirm)
    return res.status(400).render('auth/reset', { token, errs: ['Mật khẩu cần tối thiểu 8 ký tự, gồm chữ hoa, chữ thường, số và phải khớp với phần xác nhận.'] });
  const id = await useToken(token, 'reset');
  if (!id) return res.status(400).render('error', { msg: 'Liên kết đặt lại không hợp lệ hoặc đã hết hạn.' });
  await db.query('UPDATE users SET password_hash=$1, failed_attempts=0, locked_until=NULL WHERE id=$2', [await bcrypt.hash(password, 12), id]);
  await dropSessions(id);   // đăng xuất mọi thiết bị
  req.session.flash = { type: 'success', msg: 'Đã đặt lại mật khẩu. Hãy đăng nhập bằng mật khẩu mới.' };
  res.redirect('/login');
});

module.exports = router;
