# BusGo – Bus Ticket Booking System

Ứng dụng thống nhất được xây trên `bus-auth`: một Express/EJS, một PostgreSQL, một hệ thống đăng nhập/session. Chức năng thành viên 4–5 đã được đưa vào luồng hiện có: giữ ghế 10 phút, thanh toán giả lập, tra cứu/hủy vé, vé điện tử/email, check-in, báo cáo và chatbot. Các file nguồn ban đầu trong Downloads không bị sửa.

## Khởi động

1. Cài và mở Docker Desktop; chờ Docker báo đang chạy.
2. Mở PowerShell tại thư mục `BusTicket_Complete`.
3. Chạy:

   ```powershell
   docker compose up --build
   ```

4. Đợi log hiện `http://localhost:3000`, rồi mở:

   - Ứng dụng: [http://localhost:3000](http://localhost:3000)
   - Hộp thư thử nghiệm: [http://localhost:8025](http://localhost:8025)

Compose chỉ có **một dịch vụ PostgreSQL** (`db`, database `busdb`). Mailpit là hộp thư demo, không phải database. Schema cũ được nâng cấp bằng các lệnh `ALTER TABLE ... IF NOT EXISTS` khi ứng dụng khởi động.

Nếu trước đó đã chạy Compose từ thư mục nguồn `bus-auth` hoặc gói thử nghiệm cũ, hãy dừng các container cũ trước (`Ctrl+C` hoặc chạy `docker compose down` tại thư mục Compose cũ) để nhường cổng 3000/8025.

Tài khoản demo (mật khẩu `Demo@12345`):

- Admin: `admin@busgo.vn`
- Nhân viên: `staff@busgo.vn`
- Khách hàng: `khach@busgo.vn`

Dừng bằng `Ctrl+C`, hoặc chạy `docker compose down` ở cửa sổ PowerShell thứ hai tại thư mục này.

## Checklist chạy thử để làm báo cáo

### 1. Tài khoản và phân quyền

1. Đăng ký tài khoản mới, mở Mailpit, xác thực email rồi đăng nhập.
2. Đăng nhập từng tài khoản demo. Admin thấy danh mục/lịch/báo cáo; nhân viên thấy soát vé; khách hàng thấy hồ sơ và lịch sử vé.
3. Đăng xuất rồi thử mở `/staff/checkin` hoặc `/admin/dashboard` để xác nhận quyền được kiểm tra ở server.

### 2. Tìm chuyến và giữ ghế

1. Ở trang chủ chọn điểm đi, điểm đến, ngày đi và số hành khách; thử lọc/sắp xếp chuyến.
2. Mở chi tiết chuyến, chọn ghế, điểm đón/trả, điền tên, số điện thoại và email.
3. Nhấn **Xác nhận đặt vé**. Ứng dụng tạo booking `pending`, giữ ghế 10 phút và chuyển đến trang thanh toán.
4. Mở cùng chuyến ở cửa sổ ẩn danh khác: ghế đang giữ hiển thị màu vàng, ghế đã thanh toán màu xám. Trạng thái ghế được tải lại mỗi 5 giây.

### 3. Thanh toán, vé, tra cứu và hủy

1. Tại trang thanh toán chọn **Mô phỏng thất bại**; thử lại trước khi bộ đếm 10 phút về 0.
2. Chọn **Thanh toán thành công**; kiểm tra trang vé điện tử và thư trong Mailpit.
3. Mở `/bookings/lookup`, nhập mã đặt chỗ và số điện thoại để xem booking.
4. Thử hủy vé khi chuyến còn cách giờ đi ít nhất 24 giờ; ghế phải được giải phóng. Hủy/hoàn tiền chỉ là mô phỏng.
5. Để kiểm tra hết hạn, tạo booking mới rồi chờ 10 phút; trang thanh toán hết hạn và ghế có thể chọn lại.

### 4. Check-in, báo cáo và chatbot

1. Đăng nhập `staff@busgo.vn`, mở `/staff/checkin`, soát mã vé đã thanh toán. Soát lại cùng mã để kiểm tra trạng thái đã check-in.
2. Đăng nhập admin, mở `/admin/dashboard`; xem doanh thu, vé bán, tỷ lệ lấp đầy theo tuyến và thử lọc ngày.
3. Mở chatbot ở góc dưới trang. Thử hỏi chính sách, tìm chuyến hoặc gửi mã vé.
4. Hủy một chuyến ở `/admin/schedules`; booking chờ/thanh toán của chuyến bị hủy sẽ chuyển sang `cancelled` và ghế được giải phóng.

Log ứng dụng và email:

```powershell
docker compose logs -f web
```

Xóa toàn bộ dữ liệu demo để chạy lại từ đầu (lệnh này xóa database):

```powershell
docker compose down -v
docker compose up --build
```

## Kết quả chạy thử

Đã khởi động thành công bằng Docker Compose với các dịch vụ `web`, `db` và `mailpit`. Kiểm tra HTTP cho kết quả 200 tại trang chủ, tìm chuyến, chi tiết chuyến, sơ đồ ghế, tra cứu vé và Mailpit. Admin đăng nhập được, xem dashboard và gọi chatbot; khách chưa đăng nhập bị chuyển về đăng nhập khi mở trang staff/admin.

Đã chạy booking khách vãng lai theo luồng giữ ghế → thanh toán thất bại → thanh toán thành công → vé điện tử → tra cứu → hủy. Email đến Mailpit và ghế thử được giải phóng sau khi hủy. Mã booking thử `BGC803A93655ED` hiện còn trong database với trạng thái `cancelled`; nó không chiếm ghế và không tính vào doanh thu, nhưng xuất hiện trong booking gần đây. Xóa demo database bằng `docker compose down -v` nếu muốn bắt đầu lại sạch.

PostgreSQL Alpine có thể in cảnh báo thiếu locale khi khởi tạo; cảnh báo đó không chặn ứng dụng. Chưa kiểm thử chờ đủ 10 phút hoặc đặt đồng thời từ nhiều trình duyệt; có checklist tương ứng ở trên.

## Các luồng chính

- Booking: `pending` → `paid` → `checked-in`; giữ ghế hết hạn chuyển `expired`; khách hủy hoặc admin hủy chuyến chuyển `cancelled`.
- Mã đặt chỗ và ghế được lưu trong PostgreSQL, booking của khách đăng nhập gắn với `user_id`; booking khách vãng lai xác minh bằng mã và số điện thoại.
- Chọn ghế kiểm tra lại trong transaction và có unique index chống giữ trùng. Hết hạn được quét định kỳ và khi tải trang chuyến.
- Thanh toán, hoàn tiền và email chạy trong môi trường demo; không thu tiền thật.

## Nếu Docker không khởi động

- Mở Docker Desktop và chờ engine chạy trước khi gọi `docker compose up --build`.
- Kiểm tra cổng 3000 và 8025 không bị chương trình khác chiếm.
- Nếu trước đó đã có volume database, schema sẽ được nâng cấp khi app khởi động. Nếu vẫn lỗi và không cần giữ dữ liệu demo, chạy `docker compose down -v` rồi khởi động lại.

