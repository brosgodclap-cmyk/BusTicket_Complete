const router = require('express').Router();
const crypto = require('crypto');
const db = require('../db');
const { expireOutdatedBookings, syncTripLifecycle } = require('../booking-service');

const today = () => {
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
  const p = Object.fromEntries(parts.map(x => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
};
const validDate = value => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
};
const money = n => new Intl.NumberFormat('vi-VN').format(n) + '₫';
const tripSql = `SELECT s.id AS db_id,s.code,s.departure_at,s.arrival_at,s.price::float AS price,s.rating,s.status,
    to_char(s.departure_at AT TIME ZONE 'Asia/Ho_Chi_Minh','YYYY-MM-DD') AS local_date,
    to_char(s.departure_at AT TIME ZONE 'Asia/Ho_Chi_Minh','HH24:MI') AS depart,
    to_char(s.arrival_at AT TIME ZONE 'Asia/Ho_Chi_Minh','HH24:MI') AS arrive,
    floor(extract(epoch FROM (s.arrival_at-s.departure_at))/60)::int AS duration_minutes,
    r.id AS route_id,r.slug AS route_slug,r.name AS route_name,
    origin.city AS from_city,destination.city AS to_city,
    b.code AS bus_code,b.operator,b.bus_type AS type,b.seat_layout,
    COALESCE((SELECT array_agg(bs.seat_code ORDER BY bs.seat_code) FROM booking_seats bs
      WHERE bs.trip_id=s.id AND bs.released_at IS NULL),'{}'::text[]) AS occupied
  FROM trip_schedules s JOIN bus_routes r ON r.id=s.route_id
  JOIN terminals origin ON origin.id=r.origin_terminal_id AND origin.is_active
  JOIN terminals destination ON destination.id=r.destination_terminal_id AND destination.is_active
  JOIN buses b ON b.id=s.bus_id AND b.is_active`;

function makeTrip(row) {
  const seatLayout = Array.isArray(row.seat_layout) ? row.seat_layout : [];
  const seatCodes = seatLayout.flat().filter(Boolean).map(String);
  const occupied = (row.occupied || []).map(String).filter(code => seatCodes.includes(code));
  const minutes = Number(row.duration_minutes) || 0;
  return {
    id: row.code, dbId: row.db_id, code: row.code, routeId: row.route_id,
    routeSlug: row.route_slug, routeName: row.route_name,
    from: row.from_city, to: row.to_city, busCode: row.bus_code,
    operator: row.operator, type: row.type, seatLayout, seatCodes, occupied,
    totalSeats: seatCodes.length,
    available: Math.max(0, seatCodes.length - occupied.length),
    depart: row.depart, arrive: row.arrive, date: row.local_date, departureAt: new Date(row.departure_at), price: Number(row.price),
    rating: Number(row.rating), status: row.status,
    duration: `${Math.floor(minutes / 60)} giờ ${minutes % 60} phút`,
  };
}

async function listTrips({ includePast = false } = {}, client = db) {
  const { rows } = await client.query(`${tripSql} WHERE s.status='active' ${includePast ? '' : 'AND s.departure_at >= now()'} ORDER BY s.departure_at`);
  return rows.map(makeTrip);
}

async function getTrip(code, client = db) {
  const { rows } = await client.query(`${tripSql} WHERE s.code=$1`, [code]);
  if (!rows[0]) return null;
  const trip = makeTrip(rows[0]);
  const stops = (await client.query(
    'SELECT id,stop_name,arrival_offset_minutes,departure_offset_minutes FROM route_stops WHERE route_id=$1 ORDER BY stop_order',
    [trip.routeId],
  )).rows;
  trip.stops = stops.map(stop => ({
    id: stop.id,
    name: stop.stop_name,
    arrival: stop.arrival_offset_minutes === null ? '' : offsetTime(trip.depart, stop.arrival_offset_minutes),
    departure: stop.departure_offset_minutes === null ? '' : offsetTime(trip.depart, stop.departure_offset_minutes),
  }));
  return trip;
}

function offsetTime(start, minutes) {
  const [hours, mins] = start.split(':').map(Number);
  const total = (hours * 60 + mins + Number(minutes)) % (24 * 60);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

function seatRows(trip) {
  const occupied = new Set(trip.occupied);
  return trip.seatLayout.map(row => row.map(code => code ? { code, occupied: occupied.has(String(code)) } : null));
}

async function findActivePromotion(code, client = db) {
  if (!code) return null;
  const result = await client.query(
    `SELECT code,title,discount_type,discount_value::float AS discount_value
     FROM promotions
     WHERE upper(code)=upper($1) AND is_active
       AND starts_on<=CURRENT_DATE AND (ends_on IS NULL OR ends_on>=CURRENT_DATE)`,
    [code],
  );
  return result.rows[0] || null;
}

function computeDiscount(promo, subtotal) {
  if (!promo || subtotal <= 0) return 0;
  const raw = promo.discount_type === 'percent'
    ? Math.round(subtotal * Number(promo.discount_value) / 100)
    : Math.round(Number(promo.discount_value));
  return Math.min(Math.max(0, subtotal - 1000), Math.max(0, raw));
}

async function getHomeData() {
  await expireOutdatedBookings();
  await syncTripLifecycle();
  const [citiesResult, trips] = await Promise.all([
    db.query('SELECT DISTINCT city FROM terminals WHERE is_active ORDER BY city'),
    listTrips(),
  ]);
  const byRoute = new Map();
  for (const trip of trips) {
    const current = byRoute.get(trip.routeSlug);
    if (!current || trip.price < current.price) byRoute.set(trip.routeSlug, trip);
  }
  const popular = [...byRoute.values()].sort((a, b) => a.price - b.price).slice(0, 3).map(trip => ({
    from: trip.from, to: trip.to, note: `Từ ${money(trip.price)} · khoảng ${trip.duration}`,
  }));
  return { cities: citiesResult.rows.map(row => row.city), popular };
}

router.get('/trips', async (req, res) => {
  await expireOutdatedBookings();
  await syncTripLifecycle();
  const query = {
    from: String(req.query.from || '').trim(), to: String(req.query.to || '').trim(),
    date: validDate(String(req.query.date || '')) ? String(req.query.date) : today(),
    qty: Math.max(1, Math.min(5, Number.parseInt(req.query.qty, 10) || 1)),
    operator: String(req.query.operator || '').trim(), type: String(req.query.type || '').trim(),
    maxPrice: Number(req.query.maxPrice) > 0 ? Number(req.query.maxPrice) : '',
    sort: ['departure','price-asc','price-desc','available'].includes(req.query.sort) ? req.query.sort : 'departure',
  };
  const [cityResult, allTrips] = await Promise.all([
    db.query('SELECT DISTINCT city FROM terminals WHERE is_active ORDER BY city'),
    listTrips(),
  ]);
  const operators = [...new Set(allTrips.map(trip => trip.operator))].sort();
  const types = [...new Set(allTrips.map(trip => trip.type))].sort();
  let results = allTrips.filter(trip => trip.date === query.date && trip.available >= query.qty
    && (!query.from || trip.from === query.from) && (!query.to || trip.to === query.to)
    && (!query.operator || trip.operator === query.operator) && (!query.type || trip.type === query.type)
    && (!query.maxPrice || trip.price <= query.maxPrice));
  const sorters = {
    departure: (a, b) => a.departureAt - b.departureAt,
    'price-asc': (a, b) => a.price - b.price || a.depart.localeCompare(b.depart),
    'price-desc': (a, b) => b.price - a.price || a.depart.localeCompare(b.depart),
    available: (a, b) => b.available - a.available || a.depart.localeCompare(b.depart),
  };
  results.sort(sorters[query.sort]);
  res.render('trips/index', { cities: cityResult.rows.map(row => row.city), operators, types, query, today: today(), results, money });
});

router.get('/api/promotions/check', async (req, res) => {
  const code = String(req.query.code || '').trim().toUpperCase();
  const subtotal = Number(req.query.subtotal || 0);
  if (!code) return res.json({ ok: false, message: 'Vui lòng nhập mã khuyến mãi.' });
  const promo = await findActivePromotion(code);
  if (!promo) return res.json({ ok: false, message: 'Mã khuyến mãi không tồn tại hoặc đã hết hạn.' });
  const discount = computeDiscount(promo, subtotal);
  res.json({
    ok: true,
    code: promo.code,
    title: promo.title,
    discount_type: promo.discount_type,
    discount_value: promo.discount_value,
    discount,
  });
});

router.get('/trips/:id', async (req, res) => {
  await expireOutdatedBookings();
  await syncTripLifecycle();
  const trip = await getTrip(req.params.id);
  if (!trip) return res.status(404).render('error', { msg: 'Không tìm thấy chuyến xe.' });
  res.render('trips/detail', { trip, seatRows: seatRows(trip), date: trip.date, qty: Math.max(1, Math.min(5, Number(req.query.qty) || 1)), money, form: {} });
});

router.get('/api/trips/:id/seats-status', async (req, res) => {
  await expireOutdatedBookings();
  const trip = await db.query('SELECT id FROM trip_schedules WHERE code=$1', [req.params.id]);
  if (!trip.rowCount) return res.status(404).json({ ok: false, message: 'Không tìm thấy chuyến xe.' });
  const occupied = await db.query(
    `SELECT bs.seat_code,b.status FROM booking_seats bs
     JOIN bookings b ON b.id=bs.booking_id
     WHERE bs.trip_id=$1 AND bs.released_at IS NULL AND b.status IN ('pending','paid','checked-in')`,
    [trip.rows[0].id],
  );
  const seatMap = Object.fromEntries(occupied.rows.map(row => [row.seat_code, row.status === 'pending' ? 'held' : 'booked']));
  res.json({ ok: true, seatMap });
});

router.post('/trips/:id/book', async (req, res) => {
  const rawSeats = (Array.isArray(req.body.seats) ? req.body.seats : [req.body.seats]).filter(Boolean).map(String);
  const selected = [...new Set(rawSeats)];
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const phone = String(req.body.phone || '').trim();
  const pickupPoint = String(req.body.pickup_point || '').trim();
  const dropoffPoint = String(req.body.dropoff_point || '').trim();
  const promoCode = String(req.body.promo_code || '').trim().toUpperCase();
  const validPassenger = name.length >= 2 && name.length <= 120
    && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 255
    && /^(0|\+84)\d{9}$/.test(phone);
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query('SELECT id,status,departure_at FROM trip_schedules WHERE code=$1 FOR UPDATE', [req.params.id]);
    if (!locked.rowCount || locked.rows[0].status !== 'active' || new Date(locked.rows[0].departure_at) <= new Date()) {
      await client.query('ROLLBACK');
      return res.status(409).render('error', { msg: 'Chuyến này không còn nhận đặt vé.' });
    }
    await expireOutdatedBookings(client, locked.rows[0].id);
    const trip = await getTrip(req.params.id, client);
    if (!trip) {
      await client.query('ROLLBACK');
      return res.status(409).render('error', { msg: 'Danh mục xe hoặc tuyến của chuyến không còn hoạt động.' });
    }
    const open = new Set(trip.seatCodes.filter(code => !trip.occupied.includes(code)));
    const stops = [trip.from, ...(trip.stops || []).map(stop => stop.name), trip.to];
    const validRoutePoints = stops.includes(pickupPoint) && stops.includes(dropoffPoint)
      && stops.indexOf(pickupPoint) < stops.indexOf(dropoffPoint);
    if (!validPassenger || rawSeats.length !== selected.length || !selected.length || selected.length > 5
        || selected.some(code => !open.has(code)) || !validRoutePoints) {
      await client.query('ROLLBACK');
      return res.status(400).render('trips/detail', {
        trip, seatRows: seatRows(trip), date: trip.date, qty: 1, money,
        form: { name, email, phone, pickup_point: pickupPoint, dropoff_point: dropoffPoint, promo_code: promoCode },
        errs: ['Vui lòng nhập đúng thông tin liên hệ, chọn điểm đón/trả theo thứ tự và chọn từ 1 đến 5 ghế còn trống.'],
      });
    }
    const subtotal = selected.length * trip.price;
    let appliedPromo = '';
    let discountAmount = 0;
    if (promoCode) {
      const promo = await findActivePromotion(promoCode, client);
      if (!promo) {
        await client.query('ROLLBACK');
        return res.status(400).render('trips/detail', {
          trip, seatRows: seatRows(trip), date: trip.date, qty: 1, money,
          form: { name, email, phone, pickup_point: pickupPoint, dropoff_point: dropoffPoint, promo_code: promoCode },
          errs: ['Mã khuyến mãi không hợp lệ hoặc đã hết hạn.'],
        });
      }
      appliedPromo = promo.code;
      discountAmount = computeDiscount(promo, subtotal);
    }
    const code = `BG${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    const total = Math.max(1000, subtotal - discountAmount);
    const booking = await client.query(`INSERT INTO bookings
      (code,trip_id,user_id,passenger_name,passenger_email,passenger_phone,pickup_point,dropoff_point,promo_code,discount_amount,total_price,status,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'pending',now()+interval '10 minutes') RETURNING id`,
    [code, trip.dbId, req.user?.id || null, name, email, phone, pickupPoint, dropoffPoint, appliedPromo, discountAmount, total]);
    for (const seat of selected) {
      await client.query('INSERT INTO booking_seats(trip_id,booking_id,seat_code,price) VALUES($1,$2,$3,$4)',
        [trip.dbId, booking.rows[0].id, seat, trip.price]);
    }
    await client.query('COMMIT');
    req.session.flash = { type: 'info', msg: 'Đã giữ ghế trong 10 phút. Vui lòng hoàn tất thanh toán giả lập.' };
    return res.redirect(`/bookings/${encodeURIComponent(code)}/pay`);
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '23505') {
      const current = await getTrip(req.params.id);
      if (current) return res.status(409).render('trips/detail', { trip: current, seatRows: seatRows(current), date: current.date, qty: 1, money, form: { name, email, phone, pickup_point: pickupPoint, dropoff_point: dropoffPoint, promo_code: promoCode }, errs: ['Ghế vừa được người khác đặt. Hãy chọn ghế còn trống khác.'] });
    }
    throw error;
  } finally { client.release(); }
});

module.exports = { router, today, money, getHomeData };
