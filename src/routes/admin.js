const router = require('express').Router();
const db = require('../db');
const ROLES = ['customer', 'staff', 'admin'];

router.get('/users', async (req, res) => {
  const q = String(req.query.q || '').trim(), role = ROLES.includes(req.query.role) ? req.query.role : '';
  const page = Math.max(1, parseInt(req.query.page) || 1), size = 15;
  const where = `($1='' OR email ILIKE '%'||$1||'%' OR full_name ILIKE '%'||$1||'%') AND ($2='' OR role=$2)`;
  const total = +(await db.query(`SELECT count(*) FROM users WHERE ${where}`, [q, role])).rows[0].count;
  const rows = (await db.query(`SELECT id,email,full_name,phone,role,is_verified,is_active FROM users WHERE ${where} ORDER BY id LIMIT ${size} OFFSET $3`, [q, role, (page - 1) * size])).rows;
  res.render('admin/users', { rows, q, role, page, pages: Math.ceil(total / size) || 1, ROLES });
});

// Hai endpoint dưới đây trả JSON cho AJAX
router.post('/users/:id/role', async (req, res) => {
  const id = +req.params.id, role = req.body.role;
  if (!ROLES.includes(role)) return res.status(400).json({ error: 'Vai trò không hợp lệ.' });
  if (id === req.user.id) return res.status(400).json({ error: 'Không thể tự đổi vai trò của mình.' });
  const r = await db.query('UPDATE users SET role=$1 WHERE id=$2', [role, id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Không tìm thấy người dùng.' });
  res.json({ ok: true });
});
router.post('/users/:id/status', async (req, res) => {
  const id = +req.params.id;
  if (id === req.user.id) return res.status(400).json({ error: 'Không thể tự khóa tài khoản của mình.' });
  const r = await db.query('UPDATE users SET is_active=NOT is_active WHERE id=$1 RETURNING is_active', [id]);
  if (!r.rowCount) return res.status(404).json({ error: 'Không tìm thấy người dùng.' });
  res.json({ is_active: r.rows[0].is_active });
});

module.exports = router;
