CREATE TABLE IF NOT EXISTS trip_schedules (
  id SERIAL PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  route_id INT NOT NULL REFERENCES bus_routes(id) ON DELETE RESTRICT,
  bus_id INT NOT NULL REFERENCES buses(id) ON DELETE RESTRICT,
  departure_at TIMESTAMPTZ NOT NULL,
  arrival_at TIMESTAMPTZ NOT NULL,
  price NUMERIC(12,2) NOT NULL CHECK (price > 0),
  rating NUMERIC(2,1) NOT NULL DEFAULT 4.5 CHECK (rating >= 0 AND rating <= 5),
  status VARCHAR(12) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','departed','completed','cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (arrival_at > departure_at),
  UNIQUE (route_id,bus_id,departure_at)
);

CREATE INDEX IF NOT EXISTS idx_trip_schedules_departure_status ON trip_schedules(departure_at,status);
CREATE INDEX IF NOT EXISTS idx_trip_schedules_route ON trip_schedules(route_id,departure_at);

CREATE TABLE IF NOT EXISTS bookings (
  id SERIAL PRIMARY KEY,
  code VARCHAR(32) NOT NULL UNIQUE,
  trip_id INT NOT NULL REFERENCES trip_schedules(id) ON DELETE RESTRICT,
  user_id INT REFERENCES users(id) ON DELETE SET NULL,
  passenger_name VARCHAR(120) NOT NULL,
  passenger_email VARCHAR(255) NOT NULL,
  total_price NUMERIC(12,2) NOT NULL CHECK (total_price > 0),
  status VARCHAR(12) NOT NULL DEFAULT 'paid' CHECK (status IN ('pending','paid','cancelled','expired','checked-in')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_bookings_user_created ON bookings(user_id,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_trip_status ON bookings(trip_id,status);

CREATE TABLE IF NOT EXISTS booking_seats (
  id SERIAL PRIMARY KEY,
  trip_id INT NOT NULL REFERENCES trip_schedules(id) ON DELETE RESTRICT,
  booking_id INT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  seat_code VARCHAR(8) NOT NULL,
  reserved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  released_at TIMESTAMPTZ
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_booking_seats_active_unique
  ON booking_seats(trip_id,seat_code) WHERE released_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_booking_seats_trip ON booking_seats(trip_id,released_at);

-- TV4/TV5 booking lifecycle additions. ALTERs also upgrade databases created
-- by earlier bus-auth versions without replacing their data.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS passenger_phone VARCHAR(20) NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS pickup_point VARCHAR(160) NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS dropoff_point VARCHAR(160) NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS checked_in_at TIMESTAMPTZ;
ALTER TABLE booking_seats ADD COLUMN IF NOT EXISTS price NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE bookings ALTER COLUMN status SET DEFAULT 'pending';

CREATE INDEX IF NOT EXISTS idx_bookings_pending_expiration
  ON bookings(expires_at) WHERE status='pending';
CREATE INDEX IF NOT EXISTS idx_bookings_lookup_code_phone
  ON bookings(code,passenger_phone);

-- Recover seats left attached to cancelled/expired records by older code.
UPDATE booking_seats bs
SET released_at = COALESCE(b.updated_at, now())
FROM bookings b
WHERE b.id=bs.booking_id AND b.status IN ('cancelled','expired') AND bs.released_at IS NULL;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS promo_code VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(12,2) NOT NULL DEFAULT 0;
