---
title: <Nama Alur Bisnis>
module: <module-name>
doc_type: explanation
status: draft
owner: "@team-name"
last_reviewed: YYYY-MM-DD
source_of_truth:
  - src/modules/<module-name>/service/<service-name>.service.ts
---

# <Nama Alur Bisnis>

## 1. Konteks, Aktor & Prakondisi

- **Tujuan Bisnis**: Jelaskan nilai bisnis alur ini secara lugas agar mudah dipahami oleh junior developer, QA, dan PM.
- **Aktor Terlibat**: Customer / Vendor Owner / Vendor Staff / Platform Admin / Sistem.
- **Prakondisi**: Status akun, sesi, data awal, atau feature flag yang harus terpenuhi sebelum alur ini dijalankan.

---

## 2. Diagram Alur (Sequence Diagram)

```mermaid
sequenceDiagram
    autonumber
    actor User as Pengguna / Klien
    participant Ctrl as Controller & Guards
    participant Svc as Domain Service
    participant Redis as Redis Store
    participant DB as PostgreSQL (Prisma)
    participant Event as EventEmitter2 / Contract

    User->>Ctrl: POST /api/v1/resource/action
    Ctrl->>Svc: execute(dto, actor)
    Svc->>Redis: Validasi Rate Limit / State Sementara
    Svc->>DB: Mutasi Data Relasional
    Svc->>Event: Emit Event / Panggil Kontrak Internal
    Svc-->>Ctrl: Hasil Domain
    Ctrl-->>User: 200 OK (ResponseInterceptor Envelope)
```

---

## 3. Tahapan Eksekusi & Aturan Bisnis

1. **Validasi Input & Otorisasi**: Sanitasi field DTO, cek guard autentikasi/RBAC/kepemilikan (*anti-IDOR*).
2. **Pengecekan State & Kebijakan**: Pastikan transisi status legal dan tidak melanggar kuota/aturan keamanan.
3. **Mutasi Data**: Jelaskan urutan operasi baca/tulis pada PostgreSQL dan Redis (sebutkan secara jujur apakah menggunakan `$transaction` atau operasi sekuensial).
4. **Efek Samping & Integrasi**: Pembaruan cookie/token, pencatatan audit, atau pemanggilan modul lain.

---

## 4. Matriks Edge Cases, Kegagalan & Rollback

| Skenario / Edge Case | Perilaku Sistem | HTTP Status & `error.code` | Dampak / Rollback |
|---|---|---|---|
| Input tidak valid | Ditolak oleh `ValidationPipe` sebelum masuk service | `400 VALIDATION_ERROR` | Tidak ada perubahan state |
| Sumber daya tidak ditemukan | Service menghentikan eksekusi lebih awal | `404 NOT_FOUND` | Tidak ada perubahan state |
| Gangguan Redis / Eksternal | Jelaskan mekanisme *fail-closed* atau *fallback* | `500 INTERNAL_SERVER_ERROR` | Jelaskan data yang perlu dibersihkan bila ada |

---

## 5. Concurrency & Race Conditions

Jelaskan potensi permintaan paralel (misalnya klik ganda, multi-tab browser, atau dua request mutasi bersamaan) dan bagaimana kode saat ini menanganinya (unique constraint, operasi atomik Redis seperti `GETDEL`, atau grace window).

---

## 6. Observability, Audit & Domain Events

- **Audit Log**: Aksi apa yang dicatat (jika ada) dan di mana penyimpanannya.
- **Domain Events**: Nama event yang dipancarkan via `EventEmitter2` beserta modul pendengarnya.
- **Sinyal Monitoring**: Indikator metrik/log yang perlu dipantau saat operasional produksi.

---

## 7. Referensi Silang

- Kontrak API terkait: `[Nama API](../30-api-reference/README.md)`
- Model Data & Redis Keys: `[Data Model](../10-data-model/erd-and-data-dictionary.md)`
- Keputusan Arsitektur: `[ADR Terkait](../90-decisions/README.md)`
