const router = require('express').Router();
const crypto = require('crypto');
const db = require('../db');
const mail = require('../mail');
const { esc } = require('../util');
const { syncTripLifecycle } = require('../booking-service');

const text = value => String(value || '').trim();
const validId = value => /^\d+$/.test(String(value || '')) && Number(value) > 0;
const flash = (req, type, msg) => { req.session.flash = { type, msg }; };
const go = (req, res, type, msg) => { flash(req, type, msg); res.redirect('/admin/schedules'); };
const validLocalDateTime = value => {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(value || ''));
  if (!match) return false;
  const [, y, m, d, h, min] = match.map(Number);
  const date = new Date(Date.UTC(y, m - 1, d, h, min));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d && h < 24 && min < 60;
};

async function pageData() {
  await syncTripLifecycle();
  const [schedules, routes, buses] = await Promise.all([
    db.query(`SELECT s.*, to_char(s.departure_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD"T"HH24:MI') AS departure_local,
        to_char(s.arrival_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD"T"HH24:MI') AS arrival_local,
        r.name AS route_name, origin.city AS from_city, destination.city AS to_city,
        b.code AS bus_code, b.operator, b.bus_type,
        jsonb_array_length(b.seat_layout) AS layout_rows,
        (SELECT count(*)::int FROM jsonb_array_elements(b.seat_layout) row_el, jsonb_array_elements_text(row_el) seat_el WHERE seat_el <> '') AS total_seats,
        (SELECT count(*)::int FROM booking_seats bs WHERE bs.trip_id=s.id AND bs.released_at IS NULL) AS booked_seats
      FROM trip_schedules s JOIN bus_routes r ON r.id=s.route_id
      JOIN terminals origin ON origin.id=r.origin_terminal_id
      JOIN terminals destination ON destination.id=r.destination_terminal_id
      JOIN buses b ON b.id=s.bus_id ORDER BY s.departure_at DESC LIMIT 300`),
    db.query(`SELECT r.id,r.name,origin.city AS from_city,destination.city AS to_city
      FROM bus_routes r JOIN terminals origin ON origin.id=r.origin_terminal_id
      JOIN terminals destination ON destination.id=r.destination_terminal_id
      WHERE r.is_active AND origin.is_active AND destination.is_active ORDER BY r.name`),
    db.query(`SELECT id,code,operator,bus_type,
        (SELECT count(*)::int FROM jsonb_array_elements(seat_layout) row_el, jsonb_array_elements_text(row_el) seat_el WHERE seat_el <> '') AS total_seats
      FROM buses WHERE is_active ORDER BY operator,code`),
  ]);
  return { schedules: schedules.rows, routes: routes.rows, buses: buses.rows };
}

router.get('/schedules', async (req, res) => res.render('admin/schedules', await pageData()));

router.post('/schedules', async (req, res) => {
  const id = text(req.body.id);
  const routeId = Number(req.body.route_id), busId = Number(req.body.bus_id);
  const departure = text(req.body.departure_at), arrival = text(req.body.arrival_at);
  const price = Number(req.body.price), rating = Number(req.body.rating || 4.5);
  const initialStatus = !id && text(req.body.publish_now) === 'true' ? 'active' : 'draft';
  const code = (text(req.body.code) || `TRIP-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`).toUpperCase();
  if ((id && !validId(id)) || !validId(routeId) || !validId(busId) || !validLocalDateTime(departure) || !validLocalDateTime(arrival)
      || new Date(`${arrival}:00+07:00`) <= new Date(`${departure}:00+07:00`) || !Number.isFinite(price) || price <= 0
      || !Number.isFinite(rating) || rating < 0 || rating > 5 || !/^[A-Z0-9-]{3,40}$/.test(code)) {
    return go(req, res, 'warning', 'Thông tin chuyến chưa hợp lệ; hãy kiểm tra mã, tuyến, xe, giờ đến/đi và giá vé.');
  }
  const departureIso = `${departure}:00+07:00`;
  const arrivalIso = `${arrival}:00+07:00`;
  const params = [code, routeId, busId, departureIso, arrivalIso, price, rating];
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    if (id) {
      const result = await client.query(`UPDATE trip_schedules SET code=$1,route_id=$2,bus_id=$3,
          departure_at=$4::timestamptz,arrival_at=$5::timestamptz,price=$6,rating=$7,updated_at=now()
        WHERE id=$8 AND status='draft' RETURNING id`, [...params, Number(id)]);
      if (!result.rowCount) {
        await client.query('ROLLBACK');
        return go(req, res, 'warning', 'Chỉ có thể sửa chuyến ở trạng thái nháp.');
      }
      await client.query('COMMIT');
      return go(req, res, 'success', 'Đã cập nhật lịch chuyến nháp.');
    }

    if (initialStatus === 'active') {
      if (new Date(departureIso) <= new Date()) {
        await client.query('ROLLBACK');
        return go(req, res, 'warning', 'Không thể mở bán ngay chuyến đã qua giờ khởi hành.');
      }
      const conflict = await client.query(`SELECT 1 FROM trip_schedules other
        WHERE other.bus_id=$1 AND other.status IN ('active','departed')
          AND other.departure_at < $3::timestamptz AND other.arrival_at > $2::timestamptz LIMIT 1`,
      [busId, departureIso, arrivalIso]);
      if (conflict.rowCount) {
        await client.query('ROLLBACK');
        return go(req, res, 'warning', 'Xe đang được xếp cho một chuyến khác trong khoảng thời gian này.');
      }
      const available = await client.query(`SELECT r.is_active AS route_active,origin.is_active AS origin_active,
          destination.is_active AS destination_active,b.is_active AS bus_active
        FROM bus_routes r
        JOIN terminals origin ON origin.id=r.origin_terminal_id
        JOIN terminals destination ON destination.id=r.destination_terminal_id
        JOIN buses b ON b.id=$2
        WHERE r.id=$1`, [routeId, busId]);
      const refs = available.rows[0];
      if (!refs || !refs.route_active || !refs.origin_active || !refs.destination_active || !refs.bus_active) {
        await client.query('ROLLBACK');
        return go(req, res, 'warning', 'Hãy kích hoạt tuyến, hai bến và xe trước khi mở bán chuyến.');
      }
    }

    await client.query(`INSERT INTO trip_schedules(code,route_id,bus_id,departure_at,arrival_at,price,rating,status)
      VALUES($1,$2,$3,$4::timestamptz,$5::timestamptz,$6,$7,$8)`, [...params, initialStatus]);
    await client.query('COMMIT');
    go(req, res, 'success', initialStatus === 'active' ? 'Đã tạo và mở bán chuyến xe.' : 'Đã lưu lịch chuyến ở trạng thái nháp.');
  } catch (error) {
    await client.query('ROLLBACK');
    const message = error.code === '23505' ? 'Mã chuyến hoặc lịch xe này đã tồn tại.'
      : error.code === '23503' ? 'Tuyến hoặc xe không còn tồn tại.' : 'Không lưu được chuyến. Hãy kiểm tra danh mục và dữ liệu.';
    go(req, res, 'danger', message);
  } finally {
    client.release();
  }
});

router.post('/schedules/:id/status', async (req, res) => {
  if (!validId(req.params.id)) return go(req, res, 'warning', 'Mã chuyến không hợp lệ.');
  const transitions = { draft: ['active', 'cancelled'], active: ['departed', 'cancelled'], departed: ['completed'] };
  const target = text(req.body.status);
  const client = await db.connect();
  let cancelledBookings = [];
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT code,status,bus_id,departure_at,arrival_at FROM trip_schedules WHERE id=$1 FOR UPDATE', [Number(req.params.id)]);
    if (!current.rowCount || !(transitions[current.rows[0].status] || []).includes(target)) {
      await client.query('ROLLBACK');
      return go(req, res, 'warning', 'Chuyển trạng thái chuyến không hợp lệ.');
    }
    const trip = current.rows[0];
    if (target === 'active') {
      if (new Date(trip.departure_at) <= new Date()) {
        await client.query('ROLLBACK');
        return go(req, res, 'warning', 'Không thể mở bán chuyến đã qua giờ khởi hành.');
      }
      const conflict = await client.query(`SELECT 1 FROM trip_schedules other
        WHERE other.bus_id=$1 AND other.id<>$2 AND other.status IN ('active','departed')
          AND other.departure_at < $4 AND other.arrival_at > $3 LIMIT 1`,
      [trip.bus_id, Number(req.params.id), trip.departure_at, trip.arrival_at]);
      if (conflict.rowCount) {
        await client.query('ROLLBACK');
        return go(req, res, 'warning', 'Xe đang được xếp cho một chuyến khác trong khoảng thời gian này.');
      }
      const available = await client.query(`SELECT r.is_active AS route_active,origin.is_active AS origin_active,
          destination.is_active AS destination_active,b.is_active AS bus_active
        FROM trip_schedules s JOIN bus_routes r ON r.id=s.route_id
        JOIN terminals origin ON origin.id=r.origin_terminal_id
        JOIN terminals destination ON destination.id=r.destination_terminal_id
        JOIN buses b ON b.id=s.bus_id WHERE s.id=$1`, [Number(req.params.id)]);
      const refs = available.rows[0];
      if (!refs || !refs.route_active || !refs.origin_active || !refs.destination_active || !refs.bus_active) {
        await client.query('ROLLBACK');
        return go(req, res, 'warning', 'Hãy kích hoạt tuyến, hai bến và xe trước khi mở bán chuyến.');
      }
    }
    await client.query('UPDATE trip_schedules SET status=$1,updated_at=now() WHERE id=$2', [target, Number(req.params.id)]);
    if (target === 'cancelled') {
      const updated = await client.query(`UPDATE bookings SET status='cancelled',cancelled_at=now(),updated_at=now()
        WHERE trip_id=$1 AND status IN ('pending','paid','checked-in')
        RETURNING code,passenger_name,passenger_email,status`, [Number(req.params.id)]);
      cancelledBookings = updated.rows;
      await client.query(`UPDATE booking_seats bs SET released_at=COALESCE(bs.released_at,now())
        FROM bookings b WHERE b.id=bs.booking_id AND b.trip_id=$1 AND b.status='cancelled' AND bs.released_at IS NULL`,
      [Number(req.params.id)]);
    }
    await client.query('COMMIT');

    if (cancelledBookings.length) {
      for (const b of cancelledBookings) {
        try {
          await mail.send(
            b.passenger_email,
            `Thông báo hủy chuyến ${trip.code} – BusGo`,
            `<p>Xin chào ${esc(b.passenger_name)},</p><p>Chuyến xe <strong>${esc(trip.code)}</strong> đã bị hủy. Mã đặt chỗ <strong>${esc(b.code)}</strong> của bạn đã được hủy và hoàn tiền 100% (mô phỏng).</p>`,
          );
        } catch (mailErr) {
          console.error('Không gửi được email thông báo hủy chuyến:', mailErr.message);
        }
      }
    }
    go(req, res, 'success', 'Đã cập nhật trạng thái chuyến.');
  } catch (error) {
    await client.query('ROLLBACK');
    go(req, res, 'danger', 'Không cập nhật được trạng thái chuyến.');
  } finally { client.release(); }
});

module.exports = router;
