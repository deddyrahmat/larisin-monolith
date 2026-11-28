---
title: Privasi Data (UU PDP), SLI/SLO & Runbook Operasional Chat Module
module: chat-module
doc_type: reference
status: stable
owner: "@team-chat"
last_reviewed: 2026-11-27
source_of_truth:
  - src/prisma/chat/schema.prisma
  - src/modules/chat/service/message.service.ts
  - src/modules/chat/controller/message.controller.ts
  - src/modules/chat/controller/sse.controller.ts
  - src/modules/chat/gateway/chat.gateway.ts
  - src/core/adapters/socket-io.adapter.ts
  - src/modules/notification/service/redis.service.ts
  - src/modules/chat/repository/chat-prisma.service.ts
---

# Privasi Data (UU PDP), SLI/SLO & Runbook Operasional Chat Module

Dokumen ini mendokumentasikan klasifikasi data pribadi (*Personal Identifiable Information / PII*) sesuai **UU No. 27 Tahun 2022 tentang Pelindungan Data Pribadi (UU PDP)**, target keandalan operasional (*SLI/SLO*), serta **4 Production Runbook** untuk penanganan insiden pada `ChatModule`.

## 1. Matriks Klasifikasi PII (UU PDP)

Seluruh data percakapan disimpan pada database PostgreSQL terpisah `larisin_chats` (`CHAT_DATABASE_URL`), cache sementara di Redis, dan lampiran biner di layanan **File Gateway**.

| Aset / Field | Lokasi Penyimpanan | Klasifikasi UU PDP | Enkripsi & Kontrol Saat Ini | Retensi & Penghapusan Aktual |
| --- | --- | --- | --- | --- |
| `rooms.buyer_id`, `rooms.vendor_id`, `rooms.shop_id`, `rooms.order_id` | PostgreSQL `larisin_chats` | Data Pribadi Umum (Pseudonymous ID terkait transaksi) | Terisolasi DB-per-Module; **berisiko bocor via P0-1 IDOR** | **Tidak ada TTL/retensi** — tersimpan permanen |
| `room_participants.user_id`, `last_read_at` | PostgreSQL `larisin_chats` | Data Pribadi Umum (metadata aktivitas) | Akses via `validateRoomAccess` | **Tidak ada pembersihan** saat staf toko dicabut |
| `messages.content` | PostgreSQL `larisin_chats` (`TEXT`) | **Data Pribadi Sensitif/Bebas** (pembeli kerap mengirim alamat, no. HP, foto KTP/resi, rekening refund) | **Plaintext di DB** (tidak ada *application-level encryption*) | Kolom `is_deleted` & `deleted_at` ada di schema tetapi **belum pernah dipakai** (0 endpoint hapus) |
| `messages.metadata` | PostgreSQL `larisin_chats` (`JSONB`) | Metadata lampiran (`filename`, `size`, `mimeType`, `fileId`) | Plaintext JSON | Tersimpan permanen |
| Lampiran Chat (`chats/{roomId}/attachments/*`, `chats/{roomId}/videos/*`) | File Gateway (Object Storage) | **Potensial PII Tinggi** (foto bukti kerusakan, resi dengan alamat/HP, video unboxing) | **Public URL tanpa signed-URL expiry** (`uploadResult.public_url`) | **Tidak ada lifecycle TTL** maupun penghapusan saat room ditutup |
| `user_cache:{userId}:{shopId}` | Redis Hash | Nama lengkap user/toko & URL avatar | TTL otomatis **300 detik** | Auto-expire 5 menit |
| `online:{userId}`, `online_map` | Redis String / Hash | Status kehadiran *real-time* & `socketId` | `online:{userId}` TTL **30 detik**; **`online_map` tanpa TTL** (P2-3) | `online_map` tumbuh tanpa batas saat *unclean disconnect* |
| `chat_video_session:{sessionId}` | Redis String (JSON) | `userId`, `roomId`, `fileName`, `filePath` | TTL otomatis **86.400 detik (24 jam)** | Auto-expire 24 jam atau dihapus saat `complete`/`abort` |

> [!WARNING] Implementation Note — Kesenjangan Kepatuhan UU PDP (P2-9)
> 1. **Nol Listener Penghapusan Akun (`user.deleted`)**: Saat pengguna mengajukan *Right to Erasure* di `UserModule`, `ChatModule` tidak mendengarkan event penghapusan user sehingga `buyer_id`, `messages.content`, dan lampiran di File Gateway tetap tertinggal.
> 2. **Public URL Tanpa Signed Expiry**: URL yang dikembalikan File Gateway bersifat publik; siapa saja yang memiliki URL dapat mengunduh lampiran percakapan tanpa sesi login. Untuk produksi, pertimbangkan migrasi ke *short-lived signed URLs* atau proxy terautentikasi.
> 3. **Kebijakan Retensi**: Rekomendasi kebijakan standar e-commerce adalah mengarsipkan pesan transaksi setelah **365 hari** pasca `CLOSED` dan menghapus media lampiran tidak terpakai setelah **180 hari** (kecuali yang terkait sengketa aktif).

## 2. Target SLI / SLO Operasional

| Metrik (SLI) | Target (SLO) | Sumber Observabilitas | Threshold Alert |
| --- | --- | --- | --- |
| Ketersediaan REST Chat (`2xx`/`4xx` non-`5xx`) | ≥ 99.9% bulanan | Log HTTP Fastify + `x-trace-id` | Error rate `5xx` > 1% selama 5 menit |
| Latensi `GET /chat/rooms` (p95) | < 300 ms (pasca fix N+1 P1-9) | `ResponseInterceptor` `[SLOW REQUEST]` (≥ 1000ms) | p95 > 800 ms selama 5 menit |
| Latensi ACK `send_message` WS (p95) | < 150 ms | Logger `ChatGateway` + `attachQueryPerformanceLogger` (slow query ≥ 150ms) | p95 > 500 ms atau ACK fail > 2% |
| Rasio Sukses Handshake WS (`ChatGateway`) | ≥ 99.5% (non-expired token) | Log `[WS] Handshake rejected` | Lonjakan > 50/menit (indikasi token drift / CORS error) |
| Pool PostgreSQL `larisin_chats` (`DB_POOL_MAX_CHAT=2`) | Utilisasi < 80%, antrean 0 | `ChatPrismaService` + pg `pg_stat_activity` | Wait time > 500 ms atau pool exhausted |
| Upload Media ke File Gateway (`POST /upload`) | ≥ 99.0% sukses (< 5s untuk gambar) | Log `FileGatewayAdapter` (timeout 60s/120s) | Timeout/5xx File Gateway > 3% selama 3 menit |

## 3. Production Runbooks (4 Skenario Insiden)

### Runbook 1 — Socket.IO Disconnect / Reconnect Storm Triage

**Gejala**: Lonjakan log `[WS] Connected` dan `[WS] Handshake rejected`, UI chat berulang kali menampilkan banner *"Menghubungkan ulang..."*, atau latensi `send_message` meningkat tajam.

**Langkah Triage**:

1. **Cek Pola Error Handshake**: Periksa log aplikasi untuk kode `TOKEN_EXPIRED`, `SESSION_AUDIENCE_MISMATCH`, atau `INVALID_TOKEN`.
   - Jika `INVALID_TOKEN` massal pasca deployment → verifikasi variabel `JWT_SECRET` sama di seluruh instance (ingat P1-7 fallback hardcoded!).
   - Jika `SESSION_AUDIENCE_MISMATCH` → pastikan frontend B2B mengirim `auth: { clientApp: 'b2b-portal' }`.
2. **Cek Proxy / Load Balancer Upgrade Headers**: Pastikan Nginx/Ingress meneruskan `Upgrade: websocket`, `Connection: Upgrade`, dan timeout *read/send* ≥ 60 detik pada path `/socket.io/`.
3. **Cek Koneksi Redis**: Jalankan pemeriksaan Redis (`PING` & `INFO clients`). Karena `handleConnection` memanggil `redisService.setOnlineStatus()`, kegagalan Redis memblokir koneksi WS baru.
4. **Cek Saturasi DB Pool**: Karena `DB_POOL_MAX_CHAT=2` dan `DB_POOL_MAX_ORDER=3` sangat kecil di default `.env`, reconnect storm yang memicu ribuan `join_room` (`updateLastRead`) + `GET /chat/rooms` (N+1 ke `larisin_orders`) akan mengantrekan koneksi. Naikkan sementara `DB_POOL_MAX_CHAT=10` dan `DB_POOL_MAX_ORDER=10` di environment produksi.

```bash
# Verifikasi koneksi aktif ke larisin_chats di PostgreSQL
psql "$CHAT_DATABASE_URL" -c "SELECT state, count(*) FROM pg_stat_activity WHERE datname = 'larisin_chats' GROUP BY state;"
```

### Runbook 2 — CORS / CSWSH Production Hardening (`ChatGateway` + `PaymentGateway` + `SocketIoAdapter`)

**Gejala**: Audit keamanan menandai bahwa koneksi Socket.IO dari origin asing (mis. `https://evil.example`) diterima dengan `Access-Control-Allow-Origin: https://evil.example` dan `Access-Control-Allow-Credentials: true` (temuan **P0-3**).

**Langkah Mitigasi & Verifikasi**:

1. **Patch 3 File Secara Bersamaan**:
   - Hapus `cors: { origin: true, credentials: true }` dari `@WebSocketGateway(...)` di `src/modules/chat/gateway/chat.gateway.ts:26` **dan** `src/modules/payment/controller/payment.gateway.ts:22` (keduanya berbagi server cache `httpServer:/socket.io/`!).
   - Pada `src/core/adapters/socket-io.adapter.ts`, hapus kondisi `(options?.cors as any)?.origin === true` (baris 94) dan hapus spread `...(options.cors)` (baris 105–107).
2. **Set Environment Produksi**: Pastikan `NODE_ENV=production` dan `CORS_ORIGINS` berisi daftar domain resmi saja (tanpa `*` dan tanpa `localhost` bila tidak diperlukan).
3. **Verifikasi dengan `curl` Pasca Deploy**:

```bash
# Harus DITOLAK (tidak mengembalikan Access-Control-Allow-Origin: https://evil.example)
curl -i -H "Origin: https://evil.example" \
  "https://api.larisin.com/socket.io/?EIO=4&transport=polling"
```

### Runbook 3 — File Gateway Upload Outage & Stuck `chat_video_session:*` Recovery

**Gejala**: `POST /api/v1/chat/rooms/:roomId/upload` mengembalikan `500 Gagal mengunggah file ke File Gateway` atau timeout setelah 60–120 detik, atau pengguna melaporkan sesi *chunked video* macet.

**Langkah Triage & Recovery**:

1. **Verifikasi Health & Token File Gateway**:
   - Pastikan `FILE_GATEWAY_BASE_URL` dapat dijangkau dari container monolith.
   - Pastikan `CHAT_FILE_GATEWAY_TOKEN` valid dan belum di-rotasi/kedaluwarsa di sisi File Gateway.
2. **Inspeksi Sesi Video Macet di Redis** (JANGAN gunakan `KEYS *` di produksi — gunakan `SCAN`):

```bash
# Hitung dan inspeksi sesi video aktif tanpa memblokir Redis
redis-cli --scan --pattern "chat_video_session:*" | head -n 20
```

3. **Pemulihan Sesi Tertinggal**: Key `chat_video_session:{sessionId}` akan kedaluwarsa otomatis setelah 24 jam (`86400s`). Jika *orphan multipart upload* menumpuk di storage File Gateway, jalankan cleanup multipart di sisi File Gateway atau panggil `POST /api/v1/chat/rooms/:roomId/upload/video/abort` dengan `sessionId` terkait.

### Runbook 4 — Single-Instance Bottleneck, `MaxListenersExceededWarning` (SSE) & Unbounded `online_map` Growth

**Gejala**:

- Pengguna di pod A tidak menerima pesan WS atau pembaruan SSE dari pod B saat monolith di-scale > 1 replica (P2-2).
- Muncul warning Node.js: `MaxListenersExceededWarning: Possible EventEmitter memory leak detected. 11 chat.unread.<userId> listeners added`.
- Memori Redis terus meningkat pada key `online_map` (P2-3).

**Langkah Mitigasi Jangka Pendek (Operasional)**:

1. **Sticky Sessions & Single-Replica Constraint (Sementara)**: Sebelum `@socket.io/redis-adapter` dan Redis Pub/Sub SSE terpasang, jalankan endpoint WS/SSE pada **1 replica** (atau arahkan `/socket.io/` & `/api/v1/chat/sse/` ke dedicated single chat pod) dengan sticky session di Load Balancer.
2. **Audit & Cleanup `online_map` di Redis**: Bandingkan jumlah field di `online_map` terhadap key `online:*` yang masih hidup:

```bash
redis-cli HLEN online_map
# Jika jauh lebih besar dari jumlah user online aktual, bersihkan entry stale di off-peak window:
# (Pastikan script hanya menghapus field yang key `online:<userId>`-nya sudah tidak ada!)
```

3. **Mitigasi Jangka Panjang (Engineering)**: Ikuti blueprint pada [Refactoring OrderPrisma & Scaling WS](../50-guides/refactoring-order-prisma-and-scaling-ws.md) untuk mengaktifkan `@socket.io/redis-adapter`, migrasi SSE ke Redis Pub/Sub, dan mengganti `online_map` menjadi TTL-bounded Redis Set per user.

## Dokumen Terkait

- [Kontrol Keamanan & Backlog 24 Temuan](./security-controls.md)
- [Redis Keys & Presence](../10-data-model/redis-keys-and-presence.md)
- [Refactoring OrderPrisma & Scaling WS](../50-guides/refactoring-order-prisma-and-scaling-ws.md)
