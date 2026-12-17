# AVH SourceQC

Hệ thống lọc source và kiểm định chất lượng video tự động cho đội ngũ sản xuất **AVH**.

Dán link thư mục Google Drive (hoặc kéo thả file trực tiếp trên máy) để tự động phát hiện và lọc ra các clip lỗi:
- **File hỏng / lỗi decode** (không đọc được, mất stream hình ảnh)
- **Clip quá ngắn** (bấm nhầm 1s–2s, không đủ nội dung dựng)
- **Màn hình đen / tối bất thường** (`blackdetect` + đo độ sáng khung hình)
- **Video đứng hình / tĩnh** (`freezedetect`)
- **Video mờ / out-of-focus** (đo độ sắc nét Laplacian Variance toàn khung & vùng trung tâm)
- **Video giật lag / rớt frame / lặp frame** (phân tích nhảy timestamp PTS + sai khác khung hình)
- **Chất lượng kỹ thuật thấp** (độ phân giải, FPS, bitrate, thiếu audio)

## Tính năng chính
- **Đọc trực tiếp link Google Drive**: Hỗ trợ quét đệ quy cả thư mục con; tự động chạy được với thư mục công khai ("Bất kỳ ai có đường liên kết") và hỗ trợ thêm `GOOGLE_DRIVE_API_KEY` / OAuth Token cho thư mục lớn hoặc riêng tư.
- **Chế độ Local (Trình duyệt)**: Kéo thả trực tiếp video/thư mục từ máy tính hoặc thẻ nhớ để lọc tức thì không cần upload.
- **Preset & tinh chỉnh linh hoạt**: Chuẩn AVH (Full HD), Source 4K/Master, Reels/TikTok, Phỏng vấn; đổi ngưỡng là chấm lại kết quả ngay lập tức.
- **Xuất báo cáo nhanh**: Copy danh sách clip lỗi kèm link Drive hoặc tải file CSV.

## Chạy Local

```bash
npm install
npm run dev
```

Mở `http://localhost:3000`.

## Biến môi trường (Tùy chọn)

Xem `.env.example`:
- `GOOGLE_DRIVE_API_KEY`: Bật chế độ Google Drive API v3 để quét nhanh hơn và không bị giới hạn 50 file/thư mục con ở chế độ công khai.
