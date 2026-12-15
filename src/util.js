const crypto = require('crypto');
exports.randomToken = () => crypto.randomBytes(32).toString('hex');
exports.hash = t => crypto.createHash('sha256').update(String(t)).digest('hex');
exports.strong = p => p.length >= 8 && /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p);
exports.esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const TRIP_STATUS = {
  draft: 'Nháp',
  active: 'Đang mở bán',
  departed: 'Đã khởi hành',
  completed: 'Hoàn thành',
  cancelled: 'Đã hủy',
};

const BOOKING_STATUS = {
  pending: 'Chờ thanh toán',
  paid: 'Đã thanh toán',
  'checked-in': 'Đã soát vé',
  cancelled: 'Đã hủy',
  expired: 'Hết hạn giữ ghế',
};

exports.tripStatusLabel = status => TRIP_STATUS[status] || status;
exports.bookingStatusLabel = status => BOOKING_STATUS[status] || status;
