---
title: <Nama Endpoint atau Grup Endpoint>
module: <module-name>
doc_type: reference
status: draft
owner: "@team-name"
last_reviewed: YYYY-MM-DD
source_of_truth:
  - src/modules/<module-name>/controller/<controller-name>.controller.ts
  - src/modules/<module-name>/dto/<dto-name>.dto.ts
---

# <Nama Endpoint atau Grup Endpoint> (`/api/v1/<prefix>`)

Ringkasan singkat tujuan grup endpoint ini, siapa aktor penggunanya (Customer, Seller, Admin, atau Publik), dan tautan ke dokumen alur bisnis terkait.

---

## 1. `<HTTP_METHOD> /api/v1/<path-endpoint>`

Penjelasan ringkas fungsi endpoint dan dampak bisnisnya.

- **Autentikasi**: `Wajib (Cookie / Bearer JWT)` | `Opsional` | `Publik`
- **Guards**: `JwtAuthGuard`, `PermissionsGuard`
- **Required Permissions**: `domain:action` (`isTenantSpecific: true | false`)
- **Rate Limit Tier**: `mutation (90 req/min/IP)` | `auth_sensitive (25 req/min/IP)` | `public_read (240 req/min/IP)`
- **Idempotency & Side Effects**: Jelaskan apakah operasi idempoten, apakah memodifikasi Redis/DB, atau memancarkan event.

### Request Headers

| Header | Tipe | Wajib | Nilai / Keterangan |
|---|---|:---:|---|
| `Content-Type` | String | Ya | `application/json` |
| `x-client-app` | String | Opsional | `b2c-storefront` (default) atau `b2b-portal` |
| `x-client-type` | String | Opsional | `web` (default, pakai cookie) atau `mobile` (token di body JSON) |
| `x-shop-id` | String | Kondisional | Wajib untuk endpoint tenant (`isTenantSpecific: true`) bila `shopId` tidak di URL/body |
| `Authorization` | String | Kondisional | `Bearer <access_token>` (wajib jika tidak menggunakan HttpOnly cookie) |

### Path & Query Parameters

| Parameter | Lokasi | Tipe | Wajib | Validasi & Keterangan |
|---|---|:---:|:---:|---|
| `id` | Path | String | Ya | ID entitas (format CUID/UUID) |
| `page` | Query | Integer | Opsional | Default `1`, minimal `1` |
| `limit` | Query | Integer | Opsional | Default `20`, maksimal `100` |

### Request Body Schema (DTO)

| Field | Tipe | Wajib | Aturan Validasi (`class-validator`) | Keterangan |
|---|---|:---:|:---:|---|
| `fieldA` | String | Ya | `@IsString()`, `@MinLength(2)`, `@MaxLength(100)` | Deskripsi field A |
| `fieldB` | Number | Opsional | `@IsInt()`, `@Min(0)` | Deskripsi field B |

```json
{
  "fieldA": "contoh nilai",
  "fieldB": 100
}
```

### Contoh Permintaan (`cURL`)

```bash
curl -X POST "http://localhost:8010/api/v1/<path-endpoint>" \
  -H "Content-Type: application/json" \
  -H "x-client-app: b2c-storefront" \
  -H "Authorization: Bearer <ACCESS_TOKEN>" \
  -d '{"fieldA":"contoh nilai","fieldB":100}'
```

### Response Sukses (`200 OK` / `201 Created`)

```json
{
  "success": true,
  "statusCode": 200,
  "message": "Success",
  "data": {
    "id": "item_123",
    "fieldA": "contoh nilai"
  },
  "error": null,
  "meta": {
    "timestamp": "2026-11-23T12:00:00.000Z",
    "path": "/api/v1/<path-endpoint>",
    "requestId": "req-abc123xyz",
    "durationMs": 12
  }
}
```

### Response Kesalahan (Error Envelopes)

| HTTP Status | `error.code` (`error-codes.ts`) | Skenario Pemicu |
|---|---|---|
| `400 Bad Request` | `VALIDATION_ERROR` | Payload tidak memenuhi validasi DTO |
| `401 Unauthorized` | `UNAUTHORIZED` / `SESSION_EXPIRED` | Token hilang, tidak valid, atau kedaluwarsa |
| `403 Forbidden` | `INSUFFICIENT_PERMISSION` | Permission RBAC tidak mencukupi atau melanggar isolasi portal |
| `404 Not Found` | `NOT_FOUND` | Entitas tidak ditemukan |
| `429 Too Many Requests` | `RATE_LIMIT_EXCEEDED` | Melebihi kuota rate limit (header `Retry-After` disertakan) |

```json
{
  "success": false,
  "statusCode": 400,
  "message": "fieldA must be longer than or equal to 2 characters",
  "data": null,
  "error": {
    "code": "VALIDATION_ERROR",
    "details": null
  },
  "meta": {
    "timestamp": "2026-11-23T12:00:00.000Z",
    "path": "/api/v1/<path-endpoint>",
    "requestId": "req-abc123xyz"
  }
}
```
