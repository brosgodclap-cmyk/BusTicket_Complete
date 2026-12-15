const db = require('./db');

async function expireOutdatedBookings(client = db, tripId = null) {
  const params = [];
  let whereTrip = '';
  if (tripId !== null && tripId !== undefined) {
    params.push(Number(tripId));
    whereTrip = ` AND trip_id=$${params.length}`;
  }

  const expired = await client.query(
    `WITH expired_bookings AS (
       UPDATE bookings SET status='expired', updated_at=now()
       WHERE status='pending' AND expires_at IS NOT NULL AND expires_at<=now()${whereTrip}
       RETURNING id
     )
     UPDATE booking_seats bs SET released_at=COALESCE(bs.released_at,now())
     FROM expired_bookings expired
     WHERE bs.booking_id=expired.id AND bs.released_at IS NULL`,
    params,
  );
  return expired.rowCount;
}

async function syncTripLifecycle(client = db) {
  await client.query(
    `UPDATE trip_schedules SET status='departed', updated_at=now()
     WHERE status='active' AND departure_at<=now() AND arrival_at>now()`,
  );
  await client.query(
    `UPDATE trip_schedules SET status='completed', updated_at=now()
     WHERE status IN ('active','departed') AND arrival_at<=now()`,
  );
}

function startExpirationJob() {
  syncTripLifecycle().catch(error => console.error('Không thể đồng bộ trạng thái chuyến:', error));
  const timer = setInterval(() => {
    expireOutdatedBookings().catch(error => console.error('Không thể giải phóng booking hết hạn:', error));
    syncTripLifecycle().catch(error => console.error('Không thể đồng bộ trạng thái chuyến:', error));
  }, 60_000);
  timer.unref();
  return timer;
}

module.exports = { expireOutdatedBookings, syncTripLifecycle, startExpirationJob };
