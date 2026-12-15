const fs = require('fs');
const path = require('path');
const db = require('./db');

const samples = [
  ['BG101', 'hcm-da-lat', 'BUS-101', '07:30', '14:00', 320000, 4.8],
  ['BG102', 'hcm-da-lat', 'BUS-102', '09:00', '15:45', 280000, 4.7],
  ['BG201', 'hcm-can-tho', 'BUS-201', '08:15', '12:00', 180000, 4.6],
  ['BG301', 'ha-noi-sa-pa', 'BUS-301', '07:00', '12:30', 350000, 4.9],
  ['BG302', 'ha-noi-sa-pa', 'BUS-302', '08:30', '14:00', 390000, 4.8],
  ['BG401', 'da-nang-hue', 'BUS-401', '09:00', '11:30', 150000, 4.7],
];

async function initializeTrips() {
  const ddl = fs.readFileSync(path.join(__dirname, '../db/trips.sql'), 'utf8');
  await db.query(ddl);
  for (let offset = 0; offset < 7; offset += 1) {
    const { rows: [dateRow] } = await db.query(
      "SELECT to_char((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + $1::int,'YYYYMMDD') AS suffix",
      [offset],
    );
    for (const [baseCode, routeSlug, busCode, departure, arrival, price, rating] of samples) {
      await db.query(
        `INSERT INTO trip_schedules(code,route_id,bus_id,departure_at,arrival_at,price,rating,status)
         SELECT $1,r.id,b.id,
           ((((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + $2::int) + $4::time) AT TIME ZONE 'Asia/Ho_Chi_Minh'),
           ((((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date + $2::int) + $5::time) AT TIME ZONE 'Asia/Ho_Chi_Minh'),
           $6,$7,'active'
         FROM bus_routes r JOIN buses b ON b.code=$3
         WHERE r.slug=$8 AND r.is_active AND b.is_active
         ON CONFLICT DO NOTHING`,
        [`${baseCode}-${dateRow.suffix}`, offset, busCode, departure, arrival, price, rating, routeSlug],
      );
    }
  }
}

module.exports = { initializeTrips };
