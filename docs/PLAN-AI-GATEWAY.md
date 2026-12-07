# Rencana: AI Gateway (LiteLLM) dan urutan kerja berikutnya

Status: rencana, belum dikerjakan. Dibuat 2026-12-04.

## 1. Urutan kerja yang disarankan

| Urutan | Jalur | Isi | Alasan urutannya |
|---|---|---|---|
| 1 | A. Demo asuransi | Laporan judge menyimpan hasil bacaan model; perbaiki nomor 3 dan 10; judge 3 kali berturut-turut | Demo terhambat di sini, dan gateway mengubah jalur panggilan model, jadi angka dasar harus ada dulu |
| 2 | B. AI Gateway | Fase G0 sampai G3 di bawah | Setelah angka dasar ada, gateway bisa dibuktikan tidak menurunkan mutu jawaban |
| 3 | A. Demo asuransi | Bandingkan Qwen, Nemotron, dan Gemini dengan judge yang sama (Gemini hanya data sintetis), lalu skrip demo (fase 7) | Gateway membuat perbandingan dan cadangan model (fallback) lebih mudah |
| 4 | C. AMP bersih | Import dari nol di workspace CAI bersih, lalu pindah ke repo `amp-anywhere-ai-studio` | Terakhir, karena gateway menambah langkah instalasi yang juga harus ikut diuji dari nol |

## 2. AI Gateway: keputusan desain

### Perlu Application baru? Tidak, untuk tahap awal

LiteLLM Proxy dijalankan sebagai **proses pendamping (sidecar) di dalam Application Backend**, mendengarkan di `127.0.0.1:4000`.

| | Sidecar di Backend (disarankan) | Application ke-5 |
|---|---|---|
| Hanya untuk Backend | Ya: tidak punya alamat publik | Butuh `bypass_authentication` agar Backend bisa memanggil, jadi alamatnya publik dan hanya dilindungi master key (seperti Qdrant dan vLLM sekarang) |
| Kuota CAI | Tidak menambah | Menambah satu Application (CPU dan memori) |
| Restart | Ikut Backend; Backend bisa me-restart sidecar sendiri dalam hitungan detik | Terpisah, lewat API CAI |
| Kapan pindah | Bila ada pemakai lain selain Backend (misalnya NiFi atau notebook) | |

Disiapkan saklar `AI_GATEWAY_MODE=sidecar|application` supaya pindah ke Application nanti tidak perlu menulis ulang.

LiteLLM dipasang di venv sendiri (`/home/cdsw/.venvs/studio-litellm`), seperti vLLM, supaya dependensinya tidak bentrok dengan Backend. Job "Install tools and dependencies" membangunnya hanya bila `ENABLE_AI_GATEWAY=true`.

### Sumber kebenaran tetap AI Models milik kita

Tanpa Postgres, LiteLLM tidak bisa menyimpan model lewat API (`/model/new` butuh `store_model_in_db`). Jadi:

- Daftar provider, model, dan penugasan tetap di Settings -> AI Models (SQLite kita).
- Backend menulis `config.yaml` LiteLLM dari registry itu, lalu me-reload sidecar setiap ada perubahan.
- Kunci provider di config hanya berupa rujukan `os.environ/NAMA`, dari `env://NAMA` milik kita. Tidak ada kunci tertulis di file. File config disimpan dengan izin 600.
- Master key diturunkan dari rahasia project seperti kunci lain (`derive(secret, "litellm")`), kecuali project menetapkan `LITELLM_MASTER_KEY`.

### Yang didapat tanpa Postgres

| Kemampuan | Bentuk |
|---|---|
| Cadangan model (fallback) | Misalnya Qwen gagal atau penuh, lalu pindah ke Nemotron |
| Retry, timeout, dan cooldown per model | `router_settings` dan `litellm_settings` di config |
| Batas rpm/tpm per model | Melindungi GPU Qwen dari beban berlebih |
| Biaya per panggilan | Header `x-litellm-response-cost`, dicatat ke halaman Usage milik kita |
| Jejak panggilan | Header `x-litellm-call-id`, `x-litellm-attempted-fallbacks`, `x-litellm-response-duration-ms` |
| Provider lebih banyak | Bedrock, Azure, dan lainnya tanpa menulis adapter baru |

Model yang dilayani sendiri (Qwen di vLLM) biayanya 0, kecuali kita isi `input_cost_per_token` dan `output_cost_per_token` sebagai biaya internal GPU.

### Yang butuh Postgres (fase G4, opsional)

Virtual key per tim atau project, budget, spend log, model yang disimpan lewat API, dan Admin UI LiteLLM. AMP ini tidak membawa Postgres, jadi fase ini hanya bila pelanggan menyediakan Postgres dan meminta chargeback per tim. SSO, audit log, dan admin organisasi di LiteLLM butuh lisensi Enterprise mereka.

## 3. REST API untuk UI

Browser **tidak pernah** memanggil LiteLLM langsung, karena master key tidak boleh sampai ke browser. UI memanggil endpoint Backend baru di `/api/v1/ai/gateway/...`, lalu Backend meneruskannya ke LiteLLM di `127.0.0.1`. Tempatnya tab baru **Gateway** di Settings -> AI Models.

### Tanpa Postgres (G2)

| Bagian UI | Endpoint Backend (baru) | Diteruskan ke LiteLLM |
|---|---|---|
| Status gateway | `GET /api/v1/ai/gateway/status` | `GET /health/readiness`, `GET /health/liveliness` |
| Uji semua model | `POST /api/v1/ai/gateway/health-check` | `GET /health` (memanggil tiap model, jadi berbiaya; hanya lewat tombol) |
| Daftar rute model | `GET /api/v1/ai/gateway/models` | `GET /v1/model/info` (kunci tersamarkan) |
| Atur fallback, retry, timeout, rpm/tpm | `PUT /api/v1/ai/gateway/routing` | Bukan API LiteLLM: disimpan di DB kita, config ditulis ulang, sidecar di-reload |
| Coba prompt | `POST /api/v1/ai/gateway/test` | `POST /v1/chat/completions`, ditampilkan beserta biaya, latensi, dan fallback dari header |
| Pemakaian dan biaya | Sumber data halaman Usage yang sudah ada, ditambah kolom biaya dan fallback (endpoint-nya dicek di G2) | Tidak langsung: dari header yang dicatat tiap panggilan |

### Dengan Postgres (G4)

| Bagian UI | LiteLLM |
|---|---|
| Kunci per tim atau project | `POST /key/generate`, `GET /key/info`, `GET /key/list`, `POST /key/update`, `POST /key/delete` |
| Tim dan budget | `POST /team/new`, `GET /team/info`, endpoint `/budget/...` |
| Laporan biaya | `GET /spend/logs`, `GET /global/spend/report` |

Admin UI LiteLLM (`/ui`) **tidak** di-embed lewat iframe. Alasannya: login sendiri, butuh master key dan Postgres, dan tampilannya tidak satu sistem dengan aplikasi kita.

Nama endpoint di atas mengikuti dokumentasi LiteLLM saat ini. Pastikan lagi terhadap versi yang dipin di G0.

## 4. Fase

| Fase | Isi | Selesai bila |
|---|---|---|
| G0 Uji coba | Pasang LiteLLM di laptop, sidecar ke Gemini (data sintetis) dan ke server tiruan yang berbahasa OpenAI; pin versinya | Judge asuransi lewat gateway sama hasilnya dengan panggilan langsung |
| G1 Jalur panggilan | Saklar `ENABLE_AI_GATEWAY`; semua panggilan CHAT lewat sidecar; config dibuat dari registry; Backend mengawasi dan me-restart sidecar | Tes lulus; judge tiga domain (asuransi, BBM, kredit) tidak turun |
| G2 UI dan API | Tab Gateway dengan endpoint di bagian 3; biaya dan fallback di Usage | Tampil benar di light dan dark, dan saat gateway mati |
| G3 CAI | Venv di job setup, sidecar di launcher Backend, panduan di POC-GUIDE | Jalan di project CAI kita; judge di CAI sama dengan sebelum gateway |
| G4 Opsional | Postgres milik pelanggan: virtual key, budget, spend log | Hanya bila diminta |

Embedding dan reranker tetap dipanggil langsung di G1 sampai G3. Keduanya baru dipindah bila ada alasan.

## 5. Risiko

| Risiko | Penanganan |
|---|---|
| Mutu jawaban berubah. Adapter kita punya perlakuan khusus: `guided_json` dan `disable_thinking` untuk vLLM, ruang berpikir dan tanya ulang untuk Gemini. Lewat LiteLLM, parameter itu harus diteruskan dengan benar | G0 dan G1 dinilai dengan judge, bukan hanya tes |
| Sidecar mati dan semua jawaban gagal | Backend me-restart sidecar. Saklar `AI_GATEWAY_DIRECT_FALLBACK` (default aktif): bila sidecar tidak menjawab, panggilan langsung ke provider, tercatat di log dan di status Gateway |
| Setup butuh internet (pip) | Sama dengan langkah setup lain sekarang |
| Memori tambahan di Application Backend | Ukur di G3, naikkan `AMP_BACKEND_MEMORY_GB` bila perlu (belum diukur) |
| Dua tempat konfigurasi | Satu-satunya tempat mengubah adalah UI kita; config LiteLLM selalu hasil tulisan Backend |
