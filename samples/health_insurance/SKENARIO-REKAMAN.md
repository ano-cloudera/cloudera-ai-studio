# Skenario rekaman: fraud berjaringan, asuransi kesehatan

Video sekitar 7-8 menit setelah diedit, untuk event Ingram. Sudut pandang: tim investigasi fraud (SIU) sebuah asuransi kesehatan.
Data sintetis dan semua nama fiktif; model skoring adalah model contoh, jadi jangan menyebut akurasinya.

## Sebelum merekam

| # | Langkah |
|---|---|
| 1 | Judge lulus di CAI (`judge_demo.json`, tiga kali) |
| 2 | NiFi **mati**, lalu kosongkan klaim baru: `python samples/health_insurance/nifi/reset_stream.py --yes` (uji coba tanpa `--yes` dulu). Tunggu sekitar 1 menit |
| 3 | Coba sekali secara manual: pertanyaan SOP (no. 8) dan adegan Desember |
| 4 | Buka sesi Ask Data **baru**, library SOP dipilih |
| 5 | Pemanasan: satu pertanyaan di sesi lain, supaya model tidak lambat di awal |
| 6 | Siapkan tab: Anywhere AI Studio, kanvas NiFi, satu slide arsitektur |
| 7 | Sembunyikan address bar (URL backend memuat kunci rahasia). Jangan buka konfigurasi `Score Claim` di NiFi: kunci API skoring terlihat di sana |

## Urutan rekam dan urutan video

| Urutan rekam | Urutan di video |
|---|---|
| 1. NiFi menyala, klaim mengalir (sekitar 30 detik) | Pembuka: klaim masuk dan dinilai |
| 2. Matikan NiFi, `reset_stream.py --yes`, tunggu 1 menit | (tidak tampil) |
| 3. Pertanyaan 1-10 dalam satu sesi | Inti: tanya jawab |
| 4. Adegan Desember: tanya, nyalakan NiFi, tanya lagi | Penutup: angka bergerak |

Data historis (Jan-Nov 2026) sudah ada di Iceberg dan tidak direkam. Bagian membuat data hanya NiFi.

## Pertanyaan

| # | Pertanyaan | Jawaban yang diharapkan |
|---|---|---|
| 1 | Berapa nilai klaim yang ditandai alert fraud pada Oktober 2026? | Rp 4,41 M |
| 2 | Penyedia mana yang paling banyak klaim ber-alert? | RS Demo Kenanga Surabaya |
| 3 | Bandingkan rata-rata tagihan rawat inap antar rumah sakit kelas B | Cendana Bekasi Rp 29,9 jt (indikasi upcoding) |
| 4 | Dokter mana yang rata-rata klaim per hari praktiknya paling tinggi? | DR-00025, sekitar 20,9 klaim per hari |
| 5 | Berapa total klaim dibayar ke rekening yang dipakai bersama? | Rp 916 jt |
| 6 | Klaim dengan rekening dipakai bersama terjadi di penyedia mana? | Klinik Demo Melati Jakarta Timur |
| 7 | Kenapa klaim di Klinik Demo Melati Jakarta Timur mencurigakan? | Agen: rekening bersama, malam dan akhir pekan, satu dokter |
| 8 | Apa yang harus dilakukan menurut SOP bila ada rekening dipakai banyak peserta? | Dari SOP: tanda bahaya 3.1 (3 peserta atau lebih), langkah 4.3, tindak lanjut |
| 9 | Berapa kerugian dari fraud yang sudah terbukti? | Rp 22,53 M |
| 10 | Lonjakan klaim DBD di awal 2026 itu wabah atau fraud? | Agen: wabah, tersebar di banyak penyedia |

Pertanyaan 5 dan 6 harus datang **sebelum** pertanyaan tentang daftar nomor rekening, supaya "rekening yang dipakai bersama" tidak dibaca
sebagai nomor yang baru disebut. Pertanyaan 8 tidak diuji judge (judge tidak memilih library dokumen): coba manual.

## Adegan

| # | Adegan | Tampil dan dilakukan | Narasi (contoh) | Durasi |
|---|---|---|---|---|
| 0 | Pembuka | NiFi: klaim masuk dan dinilai. Teks di layar: "Data sintetis, semua nama fiktif" | "Kerugian asuransi kesehatan jarang datang dari satu klaim besar. Kerugian itu datang dari jaringan klaim kecil yang masing-masing tampak wajar." | 30 dtk |
| 1 | Besarnya masalah | Pertanyaan 1 dan 2. Buka rincian perhitungan (metrik, filter, SQL) di jawaban pertama | "Angkanya tidak dikarang AI. Setiap jawaban dihitung dari definisi metrik yang disepakati, dan SQL-nya bisa diperiksa." | 50 dtk |
| 2 | Menelusuri jejak | Pertanyaan 3 dan 4 | "Satu rumah sakit selalu menagih lebih mahal dari yang sekelas. Satu dokter mencatat sekitar 21 klaim per hari praktik." | 60 dtk |
| 3 | Ke mana uangnya | Pertanyaan 5 dan 6 | "Rp 916 juta dibayar ke rekening yang dipakai banyak peserta, semuanya lewat satu klinik." | 45 dtk |
| 4 | Kenapa, dan apa yang harus dilakukan | Pertanyaan 7 (tampilkan langkah agen, potong bagian menunggu), lalu pertanyaan 8 (kutipan halaman SOP) | "AI menyusun buktinya sendiri, lalu merujuk ke SOP perusahaan: apa yang harus dilakukan, di halaman berapa." | 90 dtk |
| 5 | Dampak dan keadilan | Pertanyaan 9, lalu 10 | "AI juga harus bisa bilang ini bukan fraud. Lonjakan DBD tersebar di banyak penyedia: itu wabah. Klaim nasabah yang jujur jangan ikut tertahan." | 60 dtk |
| 6 | Data bergerak | Tanya "Berapa jumlah klaim di Desember 2026?" (belum ada data). Ke NiFi, Start kedua generator. Tunggu sekitar 1 menit, tanya lagi: muncul angka | "Klaim baru masuk lewat Cloudera DataFlow, dinilai model, ditulis ke Iceberg. Beberapa detik kemudian ikut dihitung dalam jawaban." | 60 dtk |
| 7 | Penutup | Slide arsitektur: NiFi, Iceberg, Trino, semantic model, LLM di Cloudera AI | "Semuanya berjalan di platform Cloudera, termasuk model AI-nya. Data nasabah tidak keluar dari lingkungan perusahaan." | 30 dtk |

Klaim dari NiFi bertanggal hari ini. Bila hari rekaman bukan Desember 2026, ganti bulan di adegan 6 dengan bulan hari itu, dan
pastikan rentang datanya sudah ikut (jawaban kedua baru benar sesudah rentang data dibaca ulang, paling cepat 30 detik).

## Saat merekam

- Pertanyaan 1-10 dalam **satu sesi**, tanpa berhenti. Potong bagian menunggu saat mengedit (jawaban agen 90-150 detik).
- Bila ada jawaban salah, jangan diulang di sesi yang sama: buka sesi baru dan ulangi dari pertanyaan 1. Pertanyaan data hanya beberapa detik.
- Tanyakan lewat **Ask Data**, bukan kartu di Home (kartu Home disimpan per versi model, jadi tidak bergerak).
- Rekam adegan 6 **terakhir**: begitu NiFi menyala, angka pertanyaan 1-10 bergeser.
- Sesudahnya: matikan NiFi, lalu `reset_stream.py --yes` lagi.

## Jangan diucapkan

- Akurasi model skoring: itu model contoh dari data sintetis, bukan kemampuan mendeteksi fraud sungguhan.
- Nama asuransi atau rumah sakit sungguhan.
