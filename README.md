# Stockfish 19 Full NNUE Chess (Offline Android APK)

Ứng dụng cờ vua offline đóng gói bằng **Vite + TypeScript + Tailwind CSS + chess.js + Capacitor Android**, nhúng trực tiếp **Stockfish 19 WASM FULL NNUE** (~94.5 MB mạng nơ-ron đầy đủ, không dùng bản Lite).

## Tính năng chính

- **Stockfish 19 Full NNUE Offline (Web Worker)**:
  - Nhúng trực tiếp cả 2 bản Full NNUE trong `public/stockfish/`:
    - `stockfish-19.js` + `stockfish-19.wasm` (Multi-thread Full NNUE khi có `SharedArrayBuffer`).
    - `stockfish-19-single.js` + `stockfish-19-single.wasm` (Single-thread Full NNUE tự động fallback trên Android WebView/Capacitor, ổn định không crash).
  - Tùy chỉnh linh hoạt từ Tập sự (~1320 Elo, Skill Level 0–20) đến **MAX STRENGTH (Full NNUE 3600+)** cho phép chỉnh **Thời gian suy nghĩ/nước**, **Depth tối đa**, **Hash MB (16–256 MB)** và **Threads**.
- **Giao diện chuẩn phong cách Chess.com**:
  - Bàn cờ `#eeeed2` / `#769656`, highlight nước đi `#f7f769` / `#bbcc44`, chấm tròn nước hợp lệ & vòng tròn ăn quân, tọa độ `a-h` / `1-8` trong góc ô.
  - Quân cờ vector SVG sắc nét lưu local trong `public/pieces/`.
  - Hỗ trợ mượt cả **Kéo-thả (Drag & Drop)** và **Chạm-chọn-chạm (Tap-Select-Tap)** trên màn hình cảm ứng.
  - Dark Mode chuẩn `#302e2b` / `#262421` (có nút chuyển Light Mode) + **Thanh đánh giá thế trận (Eval Bar)** realtime.
- **Board Editor ("Sắp xếp bàn cờ") & 2 Người Chơi Offline**:
  - Bật/tắt chế độ **Sắp xếp bàn cờ** tách biệt: đặt/xóa/kéo quân tự do, chọn bên Trắng/Đen đi trước, quyền nhập thành, nạp/xuất FEN, kiểm tra thế cờ hợp lệ trước khi đấu với Bot hoặc đấu 2 người.
  - Hỗ trợ chế độ **2 Người Chơi (Offline)** trên cùng thiết bị (kèm tùy chọn tự xoay bàn cờ theo lượt và bật/tắt Eval Bar).

## Chạy thử trên máy (Web / Dev)

```bash
npm install
npm run dev
```

## Tự động build file `.apk` trên GitHub Actions (Không cần cài Android Studio)

Dự án đã cấu hình sẵn `.github/workflows/build-apk.yml`. Chỉ cần đẩy code lên GitHub:

```bash
git init
git add .
git commit -m "Initial commit: Stockfish 19 Full NNUE Chess APK"
git branch -M main
git remote add origin https://github.com/<TEN_USER>/<TEN_REPO>.git
git push -u origin main
```

> Lưu ý: Hai file `stockfish-19.wasm` (94.49 MB) và `stockfish-19-single.wasm` (94.57 MB) trong `public/stockfish/` đều nhỏ hơn ngưỡng giới hạn 100 MB của GitHub nên có thể `git push` trực tiếp. Ngoài ra script `scripts/ensure-stockfish.mjs` cũng tự động xác minh và khôi phục bản Full NNUE từ gói `stockfish` trong bước `npm run build` trên CI.

Sau khi push:
1. Vào tab **Actions** trên GitHub repository của bạn.
2. Chọn workflow **Build Android APK (Stockfish 19 Full NNUE)** vừa chạy xong.
3. Kéo xuống mục **Artifacts** và tải `Stockfish-19-Full-NNUE-Chess-APK` (bên trong là file `Stockfish-19-Full-NNUE-Chess.apk` đã ký sẵn chữ ký cài đặt, chép vào điện thoại Android cài dùng offline ngay).
4. Nếu bạn push tag dạng `v1.0.0` (`git tag v1.0.0 && git push origin v1.0.0`), workflow sẽ tự động tạo **GitHub Release** và đính kèm sẵn file `.apk`.
