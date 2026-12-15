const router = require('express').Router();
const bcrypt = require('bcryptjs');
const db = require('../db');
const { strong } = require('../util');
const { dropSessions } = require('./auth');

router.get('/', (req, res) => res.render('profile/index'));

router.post('/', async (req, res) => {
  const name = String(req.body.full_name || '').trim(), phone = String(req.body.phone || '').trim();
  const errs = [];
  if (name.length < 2) errs.push('Họ tên quá ngắn.');
  if (phone && !/^(0|\+84)\d{9}$/.test(phone)) errs.push('Số điện thoại không hợp lệ.');
  if (errs.length) return res.status(400).render('profile/index', { errs });
  await db.query('UPDATE users SET full_name=$1, phone=$2 WHERE id=$3', [name, phone || null, req.user.id]);
  req.session.flash = { type: 'success', msg: 'Đã lưu hồ sơ.' };
  res.redirect('/profile');
});

router.post('/password', async (req, res) => {
  const { current = '', password = '', confirm } = req.body;
  const { rows: [u] } = await db.query('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
  const errs = [];
  if (!(await bcrypt.compare(String(current), u.password_hash))) errs.push('Mật khẩu hiện tại không đúng.');
  if (!strong(String(password))) errs.push('Mật khẩu mới cần tối thiểu 8 ký tự, gồm chữ hoa, chữ thường và số.');
  if (password !== confirm) errs.push('Mật khẩu xác nhận không khớp.');
  if (errs.length) return res.status(400).render('profile/index', { errs });
  await db.query('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash(password, 12), req.user.id]);
  await dropSessions(req.user.id, req.sessionID);   // đăng xuất các thiết bị khác
  req.session.flash = { type: 'success', msg: 'Đã đổi mật khẩu.' };
  res.redirect('/profile');
});

// Lịch sử vé lấy từ bookings; bảng này được khởi tạo cùng lịch chuyến.
router.get('/bookings', async (req, res) => {
  const rows = (await db.query(`SELECT b.code,b.status,b.total_price,b.created_at,b.passenger_phone,
      r.name AS route_name,s.departure_at,
      (SELECT string_agg(bs.seat_code,', ' ORDER BY bs.seat_code) FROM booking_seats bs WHERE bs.booking_id=b.id) AS seats
    FROM bookings b JOIN trip_schedules s ON s.id=b.trip_id JOIN bus_routes r ON r.id=s.route_id
    WHERE b.user_id=$1 ORDER BY b.created_at DESC LIMIT 50`, [req.user.id])).rows;
  res.render('profile/bookings', { rows });
});

module.exports = router;
