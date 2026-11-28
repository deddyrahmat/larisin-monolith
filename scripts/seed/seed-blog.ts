import { PrismaClient, ArticleStatus } from '@prisma/client-blog';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';

const connectionString =
  process.env.BLOG_DATABASE_URL ||
  'postgresql://postgres:postgres@localhost:5433/larisin_blogs?schema=public';
const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

export const DEV_BLOG_CATEGORIES = [
  {
    id: 'bcat_gadget_tech',
    name: 'Review Gadget & Teknologi',
    slug: 'review-gadget-teknologi',
    description: 'Ulasan mendalam, benchmark performa, dan komparasi smartphone, laptop, dan audio flagship.',
  },
  {
    id: 'bcat_panduan_belanja',
    name: 'Panduan & Tips Belanja Pintar',
    slug: 'panduan-tips-belanja',
    description: 'Tips memilih produk terbaik, trik berhemat, dan panduan membeli barang original.',
  },
  {
    id: 'bcat_tren_fashion',
    name: 'Tren Fashion & Gaya Hidup',
    slug: 'tren-fashion-gaya-hidup',
    description: 'Inspirasi outfit harian, padu padan batik nusantara, streetwear, dan busana muslimah kekinian.',
  },
  {
    id: 'bcat_kuliner_kopi',
    name: 'Eksplorasi Kuliner & Kopi Nusantara',
    slug: 'kuliner-kopi-nusantara',
    description: 'Kisah dibalik cita rasa rempah Indonesia, teknik seduh manual kopi specialty, dan resep masakan.',
  },
  {
    id: 'bcat_kisah_umkm',
    name: 'Kisah Inspirasi & Cerita UMKM',
    slug: 'kisah-inspirasi-umkm',
    description: 'Kisah sukses pengusaha lokal, pengrajin mebel Jepara, pengrajin batik Solo, dan inovator muda.',
  },
  {
    id: 'bcat_smarthome_setup',
    name: 'Workspace Minimalis & Smart Home',
    slug: 'workspace-smart-home',
    description: 'Ide penataan meja kerja WFH produktif, setup IoT rumah pintar, dan dekorasi scandinavian.',
  },
];

export const DEV_BLOG_TAGS = [
  { id: 'btag_smartphone', name: 'Smartphone', slug: 'smartphone' },
  { id: 'btag_gadget', name: 'Gadget', slug: 'gadget' },
  { id: 'btag_apple', name: 'Apple Ecosystem', slug: 'apple-ecosystem' },
  { id: 'btag_gaming', name: 'Gaming Rig', slug: 'gaming-rig' },
  { id: 'btag_audiophile', name: 'Audiophile', slug: 'audiophile' },
  { id: 'btag_batik', name: 'Batik Solo', slug: 'batik-solo' },
  { id: 'btag_streetwear', name: 'Streetwear', slug: 'streetwear' },
  { id: 'btag_hijab', name: 'Hijab Style', slug: 'hijab-style' },
  { id: 'btag_kopi', name: 'Kopi Specialty', slug: 'kopi-specialty' },
  { id: 'btag_kuliner', name: 'Kuliner Pedas', slug: 'kuliner-pedas' },
  { id: 'btag_skincare', name: 'Skincare Routine', slug: 'skincare-routine' },
  { id: 'btag_cleanbeauty', name: 'Clean Beauty', slug: 'clean-beauty' },
  { id: 'btag_mebel', name: 'Mebel Jati', slug: 'mebel-jati' },
  { id: 'btag_dekorasi', name: 'Dekorasi Kamar', slug: 'dekorasi-kamar' },
  { id: 'btag_smarthome', name: 'Smart Home', slug: 'smart-home' },
  { id: 'btag_umkm', name: 'UMKM Indonesia', slug: 'umkm-indonesia' },
  { id: 'btag_tips', name: 'Tips Belanja', slug: 'tips-belanja' },
  { id: 'btag_wfh', name: 'Setup WFH', slug: 'setup-wfh' },
];

export const DEV_ARTICLES = [
  {
    id: 'art_001',
    title: 'Review Flagship 2026: Mengapa Gadgeton UltraPhone 15 Pro Masih Menjadi Pilihan Terbaik Content Creator',
    slug: 'review-gadgeton-ultraphone-15-pro-content-creator',
    categoryId: 'bcat_gadget_tech',
    authorId: 'usr_admin_005',
    authorName: 'Arif Hidayat (Editor)',
    readingTime: 6,
    isFeatured: true,
    viewCount: 14850,
    thumbnailUrl: 'https://images.unsplash.com/photo-1592750475338-74b7b21085ab?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Review Gadgeton UltraPhone 15 Pro 5G - Larisin Blog',
    metaDesc: 'Ulasan performa kamera 48MP, layar ProMotion 120Hz, dan efisiensi baterai chipset 3nm pada UltraPhone 15 Pro.',
    excerpt: 'Dengan frame titanium ringan, sensor kamera 48MP generasi terbaru, dan kemampuan rekam video ProRes Log, UltraPhone 15 Pro menetapkan standar baru bagi pembuat konten mobile di Indonesia.',
    content: `## Evolusi Flagship Masa Depan
Bagi para kreator konten digital, smartphone bukan sekadar alat komunikasi, melainkan kamera utama, studio editing portabel, sekaligus pusat kendali bisnis kreatif. Dalam pengujian intensif selama 30 hari, **Gadgeton UltraPhone 15 Pro** membuktikan keunggulannya di berbagai skenario ekstrem.

### 1. Kemampuan Fotografi & Log Video
Sensor utama 48MP dengan stabilisasi sensor-shift generasi kedua mampu menangkap dynamic range yang luar biasa luas bahkan dalam kondisi *low light*. Fitur perekaman warna 10-bit Log memungkinkan color grading sinematik yang setara dengan kamera cinema profesional.

### 2. Ergonomi Titanium & Daya Tahan Baterai
Material *Aerospace-Grade Titanium* membuat ponsel ini terasa 19 gram lebih ringan dibandingkan pendahulunya, memberikan kenyamanan maksimal saat merekam video handheld dalam durasi lama. Didukung efisiensi prosesor 3nm, baterai mampu bertahan hingga 18 jam penggunaan aktif.

> **Kesimpulan:** Jika Anda mencari ponsel serba bisa untuk produktivitas tanpa kompromi, UltraPhone 15 Pro adalah investasi terbaik tahun ini.`,
    tagIds: ['btag_smartphone', 'btag_gadget', 'btag_review'],
    productEmbedIds: ['prd_v1_001', 'prd_v1_006'],
  },
  {
    id: 'art_002',
    title: 'Panduan Lengkap Memilih Biji Kopi Arabika Single Origin untuk Pemula Seduh Manual',
    slug: 'panduan-memilih-biji-kopi-arabika-single-origin',
    categoryId: 'bcat_kuliner_kopi',
    authorId: 'usr_vendor_009',
    authorName: 'Teuku Iskandar Muda (Roaster)',
    readingTime: 5,
    isFeatured: true,
    viewCount: 11200,
    thumbnailUrl: 'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Panduan Seduh Kopi Arabika Gayo Single Origin - Larisin Blog',
    metaDesc: 'Mengenal profil rasa kopi Arabika Gayo Aceh, proses pasca-panen Natural vs Washed, dan rasio seduh V60 ideal.',
    excerpt: 'Dunia kopi specialty menawarkan petualangan rasa yang kaya. Pelajari perbedaan proses Natural, Washed, Wine, serta rasio seduh manual drip yang menghasilkan secangkir kopi sempurna.',
    content: `## Menikmati Cita Rasa Asli Kopi Indonesia
Kopi Nusantara memiliki karakteristik rasa yang sangat unik tergantung pada ketinggian tanah, varietas pohon, serta metode pasca-panen yang diterapkan oleh petani lokal.

### Memahami Proses Pasca-Panen
1. **Full Washed (Basah):** Menghasilkan rasa kopi yang sangat bersih (*clean cup*), keasaman cerah (*bright acidity*), dan aroma floral yang elegan.
2. **Natural (Kering):** Biji kopi dijemur bersama buah ceri utuh, menghasilkan rasa manis buah matang (*fruity sweetness*) yang tebal dan aroma beri.
3. **Wine Process:** Fermentasi terkontrol menghasilkan aroma fermented wine yang eksotis dan body yang pekat.

### Resep Seduh V60 Standar Emas
- **Rasio Kopi ke Air:** 1:15 (15 gram kopi untuk 225 ml air)
- **Suhu Air:** 90°C - 93°C
- **Ukuran Gilingan:** Medium-Fine (seperti garam meja)
- **Total Waktu Seduh:** 2 menit 30 detik`,
    tagIds: ['btag_kopi', 'btag_kuliner', 'btag_tips'],
    productEmbedIds: ['prd_v9_001', 'prd_v9_002'],
  },
  {
    id: 'art_003',
    title: '5 Tips Menata Workspace Minimalis & Ergonomis untuk Meningkatkan Fokus WFH',
    slug: '5-tips-menata-workspace-minimalis-ergonomis-wfh',
    categoryId: 'bcat_smarthome_setup',
    authorId: 'usr_vendor_014',
    authorName: 'Fiona Anggraini (Interior Stylist)',
    readingTime: 4,
    isFeatured: false,
    viewCount: 8900,
    thumbnailUrl: 'https://images.unsplash.com/photo-1527443224154-c4a3942d3acf?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Tips Setup Meja Kerja Minimalis WFH - Larisin Blog',
    metaDesc: 'Cara menata meja kerja aesthetic scandinavian dengan pencahayaan cerdas, manajemen kabel rapi, dan meja kayu jati.',
    excerpt: 'Meja kerja yang tertata rapi terbukti menurunkan tingkat stres dan meningkatkan fokus hingga 40%. Simak panduan praktis menata meja kerja idaman Anda.',
    content: `## Kunci Produktivitas dari Rumah
Workspace bukan hanya tempat meletakkan laptop, melainkan ruang kreatif yang mempengaruhi suasana hati setiap hari. Berikut 5 langkah mudah menciptakan ruang kerja impian:

1. **Gunakan Meja Kayu Solid:** Meja berbahan kayu jati memberikan kehangatan alami dan kestabilan tanpa goyang saat mengetik cepat.
2. **Manajemen Kabel Tersembunyi:** Gunakan cable tray di bawah meja untuk menyembunyikan adaptor dan colokan listrik.
3. **Pencahayaan Adaptif (Smart Lighting):** Pasang lampu LED dengan temperatur warna 4000K (Cool White) saat bekerja dan 2700K (Warm White) saat beristirahat.
4. **Alas Meja Kulit & Wool Felt (Deskpad):** Melindungi permukaan meja sekaligus memberikan peredaman suara dan kenyamanan tangan saat menggunakan mouse.
5. **Tanaman Mini Pembersih Udara:** Sukulen atau lidah mertua mini menambahkan kesegaran visual di sudut meja.`,
    tagIds: ['btag_wfh', 'btag_dekorasi', 'btag_smarthome'],
    productEmbedIds: ['prd_v13_004', 'prd_v14_001'],
  },
  {
    id: 'art_004',
    title: 'Mengenal Filosofi Motif Batik Solo: Mengapa Parang dan Truntum Tidak Pernah Usang',
    slug: 'filosofi-motif-batik-solo-parang-truntum',
    categoryId: 'bcat_tren_fashion',
    authorId: 'usr_vendor_005',
    authorName: 'Raden Ayu Sekar Langit',
    readingTime: 5,
    isFeatured: true,
    viewCount: 9400,
    thumbnailUrl: 'https://images.unsplash.com/photo-1607604276583-eef5d076aa5f?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Makna & Filosofi Motif Batik Keraton Solo - Larisin Blog',
    metaDesc: 'Eksplorasi makna luhur di balik motif Batik Parang Barong, Kawung, dan Truntum warisan budaya Keraton Surakarta.',
    excerpt: 'Setiap goresan canting pada sehelai kain batik tulis menyimpan doa dan filosofi hidup luhur. Pahami makna di balik motif klasik yang kini tampil anggun dalam balutan busana modern.',
    content: `## Warisan Luhur di Setiap Goresan Lilin
Batik bukan sekadar busana tradisional, melainkan naskah doa dan harapan yang diguratkan oleh pembatik dengan penuh ketenangan jiwa.

### 1. Motif Parang Barong: Keteguhan Hati & Kepemimpinan
Bentuk ombak laut miring melambangkan semangat pantang menyerah dalam menghadapi cobaan hidup. Dahulu motif ini hanya boleh dikenakan oleh raja dan bangsawan keraton.

### 2. Motif Truntum: Cinta Kasih Abadi yang Tumbuh Kembali
Diciptakan oleh Kanjeng Ratu Kencana saat menatap taburan bintang di langit malam, melambangkan cinta tulus yang senantiasa bersemi dan menyejukkan pasangan hidup.

### 3. Merawat Batik Tulis Asli
- Hindari mencuci dengan deterjen keras; gunakan sari lerak alami atau sabun khusus batik.
- Jangan dijemur di bawah sinar matahari langsung untuk menjaga keawetan warna alami indigofera dan soga.`,
    tagIds: ['btag_batik', 'btag_streetwear', 'btag_umkm'],
    productEmbedIds: ['prd_v5_001', 'prd_v5_002'],
  },
  {
    id: 'art_005',
    title: 'Urutan Skincare Pagi dan Malam yang Benar untuk Memperkuat Skin Barrier Wajah',
    slug: 'urutan-skincare-pagi-malam-perkuat-skin-barrier',
    categoryId: 'bcat_panduan_belanja',
    authorId: 'usr_vendor_011',
    authorName: 'Clarissa Valerie (Formulator)',
    readingTime: 6,
    isFeatured: false,
    viewCount: 13400,
    thumbnailUrl: 'https://images.unsplash.com/photo-1556228720-195a672e8a03?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Panduan Urutan Skincare Memperbaiki Skin Barrier - Larisin Blog',
    metaDesc: 'Langkah tepat pemakaian cleanser, toner, serum niacinamide, moisturizer ceramide, dan sunscreen untuk kulit sehat glowing.',
    excerpt: 'Kulit sensitif, kemerahan, atau mudah beruntusan sering kali menandakan skin barrier yang rusak. Ketahui tahapan skincare dasar yang terbukti efektif mengembalikan kesehatan kulit.',
    content: `## Pondasi Kulit Sehat: Skin Barrier Kuat
Skin barrier adalah lapisan pelindung terluar yang menjaga kelembapan alami dan melindungi kulit dari serangan polusi serta bakteri penyebab jerawat.

### Rutinitas Pagi (Protect & Hydrate)
1. **Gentle Cleanser:** Pembersih dengan pH rendah (5.5) tanpa busa berlebih.
2. **Hydrating Toner:** Mengembalikan kadar air kulit setelah mencuci muka.
3. **Serum Niacinamide + HA:** Mencerahkan noda hitam dan mengunci hidrasi.
4. **Barrier Cream:** Moisturizer dengan kandungan 5x Ceramide.
5. **Sunscreen SPF 50+ PA++++:** Perlindungan wajib dari radiasi UVA & UVB.

### Rutinitas Malam (Repair & Renew)
1. **First Cleanser:** Micellar water atau cleansing balm untuk melarutkan makeup dan sunscreen.
2. **Facial Wash:** Menghilangkan sisa residu kotoran.
3. **Centella / Retinol Serum:** Serum regenerasi sel kulit mati.
4. **Night Gel Moisturizer:** Nutrisi mendalam saat regenerasi tidur.`,
    tagIds: ['btag_skincare', 'btag_cleanbeauty', 'btag_tips'],
    productEmbedIds: ['prd_v11_001', 'prd_v11_004'],
  },
  {
    id: 'art_006',
    title: 'Kisah Sukses Rendang Minang Payakumbuh: Dari Dapur Kayu Bakar Menembus Pasar E-Commerce Nasional',
    slug: 'kisah-sukses-rendang-minang-payakumbuh-ecommerce',
    categoryId: 'bcat_kisah_umkm',
    authorId: 'usr_admin_005',
    authorName: 'Arif Hidayat (Editor)',
    readingTime: 5,
    isFeatured: true,
    viewCount: 10800,
    thumbnailUrl: 'https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Kisah Inspirasi Rendang Payakumbuh di Larisin - Larisin Blog',
    metaDesc: 'Bagaimana teknologi retort vacuum seal membantu pengusaha kuliner tradisional Payakumbuh menjual rendang tahan 6 bulan tanpa pengawet.',
    excerpt: 'Melestarikan resep nenek moyang memasak rendang 8 jam dengan kayu bakar, Uni Dewi berhasil membawa rendang Payakumbuh ke meja makan ribuan keluarga di seluruh Indonesia melalui Larisin.',
    content: `## Menghubungkan Tradisi Kuliner dengan Teknologi Modern
Rendang dinobatkan sebagai salah satu makanan terlezat di dunia. Namun, tantangan terbesar bagi pengrajin rendang tradisional di Sumatera Barat adalah daya simpan dan jangkauan pengiriman jarak jauh.

### Inovasi Teknologi Pengemasan Retort Pouch
Dengan mengadopsi teknologi sterilisasi suhu tinggi dalam kantong *aluminium foil multi-layer*, rendang dapat bertahan hingga 6 bulan pada suhu ruang tanpa mengurangi cita rasa gurih rempah kelapa asli.

> *"Kami ingin siapa pun yang rindu masakan kampung halaman bisa menikmati rendang otentik seperti baru matang dari kuali kayu bakar,"* tutur Uni Dewi.

### Dukungan Ekosistem Logistik Terintegrasi
Melalui integrasi kurir express dan jaminan garansi pesanan aman di Larisin, pesanan dari pulau Jawa, Bali, hingga Papua kini sampai dalam kondisi prima dan siap santap.`,
    tagIds: ['btag_umkm', 'btag_kuliner', 'btag_tips'],
    productEmbedIds: ['prd_v23_001', 'prd_v23_002'],
  },
  {
    id: 'art_007',
    title: 'Panduan Memilih Helm Motor Full Face SNI & DOT: Utamakan Keselamatan Tanpa Mengorbankan Gaya',
    slug: 'panduan-memilih-helm-motor-full-face-sni-dot',
    categoryId: 'bcat_panduan_belanja',
    authorId: 'usr_vendor_015',
    authorName: 'Agus Salim Speed (MotoSpeed)',
    readingTime: 4,
    isFeatured: false,
    viewCount: 7600,
    thumbnailUrl: 'https://images.unsplash.com/photo-1558981403-c5f9899a28bc?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Tips Memilih Ukuran Helm Motor yang Tepat - Larisin Blog',
    metaDesc: 'Cara mengukur lingkar kepala, perbedaan sertifikasi helm SNI vs DOT vs ECE, dan fitur flat visor anti gores.',
    excerpt: 'Helm adalah perlengkapan terpenting bagi setiap pengendara motor. Pelajari cara memilih ukuran helm yang presisi serta fitur keselamatan mutlak yang wajib ada.',
    content: `## Lindungi Aset Paling Berharga Saat Berkendara
Memilih helm tidak boleh asal terlihat keren. Ukuran yang longgar dapat lepas saat terjadi benturan, sementara ukuran yang terlalu sempit akan memicu sakit kepala saat berkendara jauh.

### Cara Mengukur Lingkar Kepala yang Akurat
1. Gunakan pita meteran kain fleksibel.
2. Lingkarkan tepat 1 cm di atas alis dan daun telinga.
3. Cocokkan hasilnya:
   - **M:** 57 - 58 cm
   - **L:** 59 - 60 cm
   - **XL:** 61 - 62 cm

### Fitur Wajib Helm Modern
- **Flat Visor Ready Pinlock:** Mencegah kaca helm berembun saat hujan deras atau malam hari.
- **Busa Removable:** Memudahkan pencucian rutin agar helm tidak berbau apek.
- **Tali Pengikat Double D-Ring:** Standar keamanan tertinggi balap internasional.`,
    tagIds: ['btag_tips', 'btag_streetwear'],
    productEmbedIds: ['prd_v15_001', 'prd_v15_002'],
  },
  {
    id: 'art_008',
    title: 'Mengenal Konsentrasi Parfum: Perbedaan Extrait de Parfum, EDP, EDT, dan Tips Semprot Tahan 12 Jam',
    slug: 'perbedaan-konsentrasi-parfum-extrait-edp-edt',
    categoryId: 'bcat_tren_fashion',
    authorId: 'usr_vendor_029',
    authorName: 'Aldo Febrian (Perfumer)',
    readingTime: 5,
    isFeatured: false,
    viewCount: 12100,
    thumbnailUrl: 'https://images.unsplash.com/photo-1592945403244-b3fbafd7f539?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Tips Semprot Parfum Tahan Seharian - Larisin Blog',
    metaDesc: 'Mengenal tingkatan konsentrasi minyak wangi Extrait de Parfum 30%, piramida aroma top-middle-base notes.',
    excerpt: 'Sering merasa aroma parfum cepat pudar setelah 2 jam? Pahami tingkat konsentrasi wewangian dan titik semprot strategis agar aroma parfum memikat bertahan sepanjang hari.',
    content: `## Seni di Balik Wangi yang Memikat
Daya tahan parfum ditentukan oleh persentase minyak wewangian murni (*fragrance oil concentrate*) yang dilarutkan dalam alkohol kosmetik.

### Tingkatan Konsentrasi Wewangian
- **Eau de Cologne (EDC):** 2% - 4% minyak wangi (tahan 1 - 2 jam)
- **Eau de Toilette (EDT):** 5% - 15% minyak wangi (tahan 3 - 5 jam)
- **Eau de Parfum (EDP):** 15% - 20% minyak wangi (tahan 6 - 8 jam)
- **Extrait de Parfum:** 25% - 35% minyak wangi murni (tahan 10 - 14 jam)

### 4 Titik Semprot Utama (Pulse Points)
1. Pergelangan tangan bagian dalam (jangan digosok agar molekul aroma tidak pecah).
2. Sisi kiri dan kanan leher di dekat urat nadi.
3. Belakang daun telinga.
4. Bagian dalam lekukan siku tangan.`,
    tagIds: ['btag_cleanbeauty', 'btag_streetwear', 'btag_tips'],
    productEmbedIds: ['prd_v29_001', 'prd_v29_002'],
  },
  {
    id: 'art_009',
    title: 'Cara Membangun Smart Home Otomatis dengan Budget Terjangkau untuk Rumah dan Apartemen',
    slug: 'cara-membangun-smart-home-otomatis-budget-terjangkau',
    categoryId: 'bcat_smarthome_setup',
    authorId: 'usr_vendor_030',
    authorName: 'Victor Wibisono (IoT Specialist)',
    readingTime: 6,
    isFeatured: false,
    viewCount: 9700,
    thumbnailUrl: 'https://images.unsplash.com/photo-1507499739999-097706ad8914?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Panduan Memulai Smart Home Murah & Mudah - Larisin Blog',
    metaDesc: 'Otomasi lampu LED pintar, smart socket penghemat listrik, dan sensor gerak WiFi tanpa perlu renovasi kabel rumit.',
    excerpt: 'Mengubah rumah menjadi hunian pintar tidak lagi membutuhkan biaya puluhan juta. Cukup mulai dengan perangkat WiFi mandiri yang dapat dikendalikan langsung dari smartphone Anda.',
    content: `## Rumah Pintar yang Memudahkan Keseharian
Bayangkan lampu rumah menyala otomatis saat Anda membuka pintu malam hari, atau pendingin ruangan (AC) menyala 15 menit sebelum Anda tiba di rumah. Semuanya dapat diwujudkan secara modular.

### 3 Perangkat Smart Home Pemula
1. **Smart LED Bulb WiFi:** Ganti lampu kamar tidur dengan lampu yang dapat diatur kecerahan dan warnanya melalui perintah suara Google Assistant atau Siri.
2. **Smart IR Remote Universal:** Menggantikan semua remote fisik (AC, TV, Soundbar) ke dalam satu aplikasi di ponsel.
3. **Smart Plug Pengukur Daya:** Mematikan charger laptop secara otomatis saat baterai penuh dan memantau pemakaian listrik bulanan.`,
    tagIds: ['btag_smarthome', 'btag_gadget', 'btag_wfh'],
    productEmbedIds: ['prd_v30_001', 'prd_v30_004'],
  },
  {
    id: 'art_010',
    title: 'Mengapa Mebel Kayu Jati Jepara Merupakan Investasi Jangka Panjang Terbaik untuk Rumah Anda',
    slug: 'mebel-kayu-jati-jepara-investasi-jangka-panjang',
    categoryId: 'bcat_kisah_umkm',
    authorId: 'usr_vendor_013',
    authorName: 'Haji Sutrisno Jepara',
    readingTime: 5,
    isFeatured: false,
    viewCount: 8100,
    thumbnailUrl: 'https://images.unsplash.com/photo-1538688525198-9b88f6f53126?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Keunggulan Kayu Jati Perhutani Asli Jepara - Larisin Blog',
    metaDesc: 'Mengenal ketahanan kayu jati terhadap rayap, keindahan serat kayu alami, dan nilai jual furnitur jati yang meningkat seiring waktu.',
    excerpt: 'Berbeda dengan perabot partikel press yang mudah lapuk dan rapuh terkena air, furnitur kayu jati solid Jepara mampu bertahan melintasi generasi dan memiliki nilai sejarah tersendiri.',
    content: `## Kekuatan Abadi Kayu Emas Nusantara
Kayu jati (*Tectona grandis*) dari hutan Perhutani Jawa Tengah telah diakui dunia sebagai material mebel nomor satu karena kandungan minyak alaminya yang tinggi.

### Keunggulan Alami Jati Solid
- **Anti Rayap & Jamur Alami:** Minyak alami di dalam serat kayu jati tidak disukai oleh serangga perusak kayu.
- **Kestabilan Struktur:** Tahan terhadap perubahan kelembapan cuaca tropis tanpa mudah memuai atau melengkung.
- **Nilai Estetika dan Investasi:** Furnitur jati antik dengan ukiran halus sering kali memiliki harga jual kembali yang justru melambung tinggi.`,
    tagIds: ['btag_mebel', 'btag_umkm', 'btag_dekorasi'],
    productEmbedIds: ['prd_v13_001', 'prd_v13_002'],
  },
  {
    id: 'art_011',
    title: 'Eksplorasi Dunia Gunpla: Panduan Memilih Grade Real Grade (RG) vs Master Grade (MG) bagi Pemula',
    slug: 'panduan-memilih-gunpla-rg-vs-mg-pemula',
    categoryId: 'bcat_gadget_tech',
    authorId: 'usr_vendor_016',
    authorName: 'Rio Handoko (HobbyJapan)',
    readingTime: 5,
    isFeatured: false,
    viewCount: 10400,
    thumbnailUrl: 'https://images.unsplash.com/photo-1563089145-599997674d42?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Panduan Tingkatan Skala Gunpla Bandai Original - Larisin Blog',
    metaDesc: 'Perbedaan tingkat kesulitan merakit Gunpla High Grade (HG), Real Grade (RG), dan Master Grade (MG) untuk kolektor.',
    excerpt: 'Merakit model kit robot Gundam adalah hobi yang mengasah ketelitian dan memberikan kepuasan tak tertandingi. Pahami perbedaan tiap grade sebelum memulai koleksi perdana Anda.',
    content: `## Menemukan Mahakarya Robot Impian
Bandai membagi model kit Gunpla ke dalam beberapa tingkatan berdasarkan skala, detail kerangka dalam (*inner frame*), dan kompleksitas part perakitan.

### 1. High Grade (HG) - Skala 1/144
Pilihan terbaik bagi pemula. Waktu rakit sekitar 2 - 3 jam tanpa membutuhkan alat khusus yang rumit.

### 2. Real Grade (RG) - Skala 1/144
Ukuran kompak setinggi 13 cm namun memiliki detail mekanikal dan artikulasi kerangka gerak layaknya robot sungguhan.

### 3. Master Grade (MG) - Skala 1/100
Tinggi sekitar 18 cm dengan proporsi gagah, cockpit pilot yang dapat dibuka, dan detail part presisi tinggi.`,
    tagIds: ['btag_gaming', 'btag_tips'],
    productEmbedIds: ['prd_v16_001', 'prd_v16_002'],
  },
  {
    id: 'art_012',
    title: 'Tren Hijab Voal Silk Shimmer: Tampil Anggun & Mewah untuk Acara Formal dan Hari Raya',
    slug: 'tren-hijab-voal-silk-shimmer-elegan-hari-raya',
    categoryId: 'bcat_tren_fashion',
    authorId: 'usr_vendor_024',
    authorName: 'Nabila Syakieb (Desainer)',
    readingTime: 4,
    isFeatured: false,
    viewCount: 11500,
    thumbnailUrl: 'https://images.unsplash.com/photo-1609357605129-26f69add5d6e?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Inspirasi Gaya Hijab Voal Silk Shimmer - Larisin Blog',
    metaDesc: 'Padu padan jilbab segi empat voal silk glowing dengan dress gamis kondangan dan outfit formal elegan.',
    excerpt: 'Bahan voal silk memadukan kenyamanan serat katun voal yang tegak di dahi dengan kilau lembut sutra yang mewah tanpa terkesan berlebihan.',
    content: `## Kilau Elegan Busana Muslimah Modern
Koleksi hijab berbahan *Ultrafine Voal Silk* kini menjadi primadona di kalangan fashion enthusiast karena menawarkan tekstur *breathable* yang tidak licin saat dikenakan.

### Tips Styling Hijab Voal Silk
- Gunakan ciput ninja berbahan katun rayon adem agar hijab tetap rapi seharian.
- Gunakan bros magnet premium untuk menghindari kerusakan serat benang kain halus.
- Padukan hijab bernuansa champagne atau rose gold dengan gamis polos berpotongan flowy.`,
    tagIds: ['btag_hijab', 'btag_streetwear'],
    productEmbedIds: ['prd_v24_001', 'prd_v24_002'],
  },
  {
    id: 'art_013',
    title: 'Manfaat Teh Herbal Bunga Chamomile dan Telang untuk Kualitas Tidur yang Lebih Pulas',
    slug: 'manfaat-teh-chamomile-telang-kualitas-tidur',
    categoryId: 'bcat_kuliner_kopi',
    authorId: 'usr_vendor_026',
    authorName: 'Indah Permatasari (Sommelier Teh)',
    readingTime: 4,
    isFeatured: false,
    viewCount: 6800,
    thumbnailUrl: 'https://images.unsplash.com/photo-1576092768241-dec231879fc3?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Teh Herbal Alami Mengatasi Insomnia - Larisin Blog',
    metaDesc: 'Kandungan apigenin dalam bunga chamomile kering dan antioksidan antosianin bunga telang untuk relaksasi alami.',
    excerpt: 'Kualitas tidur yang buruk memicu penurunan imunitas dan stres harian. Secangkir seduhan bunga chamomile hangat bebas kafein sebelum tidur dapat menjadi solusi relaksasi alami terbaik.',
    content: `## Ritual Menenangkan di Malam Hari
Teh herbal (*tisane*) yang diracik dari kelopak bunga kering tidak mengandung kafein, menjadikannya minuman sempurna 30 menit sebelum beristirahat di malam hari.

### Manfaat Utama Chamomile & Telang
1. **Apigenin Penenang Saraf:** Senyawa flavonoid alami chamomile yang mengikat reseptor tertentu di otak untuk memicu kantuk yang rileks.
2. **Antosianin Bunga Telang:** Antioksidan kuat penangkal radikal bebas dan pereda ketegangan mata lelah setelah seharian menatap layar gadget.`,
    tagIds: ['btag_kuliner', 'btag_cleanbeauty'],
    productEmbedIds: ['prd_v26_001', 'prd_v26_002'],
  },
  {
    id: 'art_014',
    title: 'Rahasia Sambal Udang Legendaris Bu Rudy: Kunci Kelezatan Pedas Gurih Khas Surabaya',
    slug: 'rahasia-sambal-udang-legendaris-bu-rudy-surabaya',
    categoryId: 'bcat_kuliner_kopi',
    authorId: 'usr_vendor_010',
    authorName: 'Lanny Siswadi (Bu Rudy)',
    readingTime: 4,
    isFeatured: false,
    viewCount: 15400,
    thumbnailUrl: 'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Kisah Sambal Udang Bu Rudy Surabaya - Larisin Blog',
    metaDesc: 'Perpaduan cabai rawit segar pilihan dengan udang rebon kering gurih yang menjadi ikon kuliner Jawa Timur.',
    excerpt: 'Bagi penikmat kuliner pedas, Sambal Bu Rudy adalah nama yang sudah tidak asing lagi. Simak kisah dedikasi di balik racikan sambal legendaris yang selalu bikin ketagihan.',
    content: `## Cita Rasa Autentik Jawa Timur
Bermula dari kecintaan keluarga terhadap hidangan laut segar di Surabaya, Sambal Bu Rudy lahir dari perpaduan cabai rawit merah segar yang ditumis dengan minyak kelapa dan udang kering gurih renyah.

Cocok disantap bersama nasi putih hangat, empal daging, ayam goreng, atau sebagai cocolan kerupuk ikan saat bersantai.`,
    tagIds: ['btag_kuliner', 'btag_umkm'],
    productEmbedIds: ['prd_v10_001', 'prd_v10_002'],
  },
  {
    id: 'art_015',
    title: 'Tips Merawat Tas dan Jaket Kulit Asli Garut agar Tetap Lembut dan Berkilau Puluhan Tahun',
    slug: 'tips-merawat-tas-jaket-kulit-asli-garut',
    categoryId: 'bcat_panduan_belanja',
    authorId: 'usr_vendor_027',
    authorName: 'Yudi Pratomo (Atelier Kulit)',
    readingTime: 4,
    isFeatured: false,
    viewCount: 6200,
    thumbnailUrl: 'https://images.unsplash.com/photo-1553062407-98eeb64c6a62?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Cara Merawat Produk Kulit Sapi Asli - Larisin Blog',
    metaDesc: 'Penggunaan leather balm organik, cara membersihkan jamur, dan tips penyimpanan tas kulit di lemari berventilasi.',
    excerpt: 'Produk kulit asli memiliki karakteristik unik yang akan semakin indah seiring bertambahnya usia (*patina effect*). Ikuti panduan perawatan sederhana ini.',
    content: `## Mempertahankan Karakter Kulit Asli
Kulit hewan asli membutuhkan nutrisi pelembap berkala agar serat alaminya tidak mengering dan pecah-pecah (*cracking*).

### 3 Langkah Perawatan Rutin
1. Oleskan *leather balm* atau *mink oil* tipis-tipis setiap 3 bulan sekali.
2. Jangan pernah mencuci produk kulit dengan deterjen atau merendamnya dalam air.
3. Simpan di tempat yang kering dengan sirkulasi udara baik dan gunakan kantong pembungkus debu (*dustbag*).`,
    tagIds: ['btag_streetwear', 'btag_umkm', 'btag_tips'],
    productEmbedIds: ['prd_v27_001', 'prd_v27_003'],
  },
  {
    id: 'art_016',
    title: '5 Rekomendasi Buku Pengembangan Diri Terbaik untuk Mengubah Pola Pikir dan Kebiasaan Hidup',
    slug: 'rekomendasi-buku-pengembangan-diri-terbaik',
    categoryId: 'bcat_panduan_belanja',
    authorId: 'usr_vendor_022',
    authorName: 'Bagus Setyawan (Pustaka Literasi)',
    readingTime: 5,
    isFeatured: false,
    viewCount: 8800,
    thumbnailUrl: 'https://images.unsplash.com/photo-1512820790803-83ca734da794?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Buku Best Seller Self-Improvement - Larisin Blog',
    metaDesc: 'Ulasan buku Atomic Habits, Filosofi Teras, Psychology of Money, dan Berani Tidak Disukai.',
    excerpt: 'Membaca buku pengembangan diri yang tepat dapat menjadi titik balik dalam karier dan ketenangan batin Anda. Simak kurasi buku pilihan pembaca setia Larisin.',
    content: `## Investasi Terbaik untuk Diri Sendiri
Membaca buku berkualitas adalah cara tercepat menyerap puluhan tahun pengalaman dan riset para ahli ke dalam kehidupan sehari-hari kita.

1. **Atomic Habits (James Clear):** Kekuatan perubahan kecil 1% setiap hari yang berdampak luar biasa.
2. **Filosofi Teras (Henry Manampiring):** Panduan stoisisme kuno untuk menghadapi kecemasan era modern.
3. **The Psychology of Money (Morgan Housel):** Pelajaran abadi tentang cara mengelola uang dengan bijak.`,
    tagIds: ['btag_tips'],
    productEmbedIds: ['prd_v22_001', 'prd_v22_002'],
  },
  {
    id: 'art_017',
    title: 'Kiat Memilih Smartwatch Olahraga: Menghitung Detak Jantung, GPS Akurat, dan Fitur Pelacak Tidur',
    slug: 'kiat-memilih-smartwatch-olahraga-gps-akurat',
    categoryId: 'bcat_gadget_tech',
    authorId: 'usr_vendor_025',
    authorName: 'Edward Tanur (Smartwatch Specialist)',
    readingTime: 5,
    isFeatured: false,
    viewCount: 9200,
    thumbnailUrl: 'https://images.unsplash.com/photo-1508685096489-7aacd43bd3b1?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Panduan Memilih Smartwatch Fitness & Running - Larisin Blog',
    metaDesc: 'Komparasi sensor optik detak jantung PPG, akurasi GPS multi-band, dan daya tahan baterai smartwatch olahraga.',
    excerpt: 'Smartwatch olahraga modern bukan hanya pencatat langkah kaki, melainkan pelatih kebugaran pribadi di pergelangan tangan Anda.',
    content: `## Pendamping Latihan Kebugaran Akurat
Dalam memilih jam tangan pintar untuk lari atau bersepeda, akurasi pelacakan satelit GPS dan analisis pemulihan tubuh (*recovery time*) adalah faktor paling krusial.

Pilihlah smartwatch dengan layar AMOLED terang di bawah sinar matahari langsung dan ketahanan air minimal 5 ATM agar aman digunakan saat berenang.`,
    tagIds: ['btag_gadget', 'btag_smartphone'],
    productEmbedIds: ['prd_v25_001', 'prd_v25_002'],
  },
  {
    id: 'art_018',
    title: 'Nutrisi Penting Kucing Kesayangan: Mengapa Makanan Grain-Free Baik untuk Pencernaan Anabul',
    slug: 'nutrisi-penting-kucing-makanan-grain-free',
    categoryId: 'bcat_panduan_belanja',
    authorId: 'usr_vendor_028',
    authorName: 'drh. Cindy Claudia (Veterinarian)',
    readingTime: 4,
    isFeatured: false,
    viewCount: 7100,
    thumbnailUrl: 'https://images.unsplash.com/photo-1583511655857-d19b40a7a54e?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Kesehatan Pencernaan Kucing Makanan Grain Free - Larisin Blog',
    metaDesc: 'Mengenal kebutuhan nutrisi karnivora obligat pada kucing dan bahaya filler biji-bijian berlebih.',
    excerpt: 'Sebagai hewan karnivora sejati, kucing membutuhkan asupan protein hewani tinggi dan asam amino taurin untuk menjaga ketajaman penglihatan dan kesehatan jantung.',
    content: `## Menjaga Kebugaran dan Keindahan Bulu Anabul
Pencernaan kucing tidak dirancang untuk mengolah karbohidrat kompleks dalam jumlah besar. Pakan *grain-free* membantu mengurangi risiko alergi kulit, kerontokan bulu parah, dan gangguan ginjal pada kucing kesayangan Anda.`,
    tagIds: ['btag_tips'],
    productEmbedIds: ['prd_v28_001', 'prd_v28_002'],
  },
  {
    id: 'art_019',
    title: 'Perlengkapan Wajib Bayi Baru Lahir (Newborn Checklist) yang Praktis dan Bermanfaat Nyata',
    slug: 'perlengkapan-wajib-bayi-baru-lahir-newborn-checklist',
    categoryId: 'bcat_panduan_belanja',
    authorId: 'usr_vendor_021',
    authorName: 'dr. Sarah Amanda Sp.A',
    readingTime: 5,
    isFeatured: false,
    viewCount: 11900,
    thumbnailUrl: 'https://images.unsplash.com/photo-1515488042361-ee00e0ddd4e4?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Checklist Perlengkapan Bayi Newborn - Larisin Blog',
    metaDesc: 'Daftar belanja cerdas perlengkapan bayi baru lahir bahan katun bambu organik, botol susu anti-kolik, dan stroller lipat.',
    excerpt: 'Menyambut kelahiran sang buah hati adalah momen membahagiakan. Hindari membeli perlengkapan yang tidak terpakai dengan mengikuti panduan checklist cerdas ini.',
    content: `## Belanja Cerdas Menyambut Buah Hati
Pilihlah pakaian bayi berbahan serat bambu (*bamboo cotton*) yang memiliki sifat antibakteri alami, sangat lembut di kulit sensitif bayi baru lahir, dan memiliki sertifikasi Oeko-Tex Standard 100.`,
    tagIds: ['btag_tips'],
    productEmbedIds: ['prd_v21_001', 'prd_v21_002'],
  },
  {
    id: 'art_020',
    title: 'Eksplorasi Keaslian Seni Ukir Bali: Kerajinan Anyaman Ata Ketak dan Minyak Atsiri Ubud',
    slug: 'keaslian-seni-ukir-anyaman-bali-ubud',
    categoryId: 'bcat_kisah_umkm',
    authorId: 'usr_vendor_018',
    authorName: 'I Wayan Sudira (Artisan Bali)',
    readingTime: 5,
    isFeatured: false,
    viewCount: 7800,
    thumbnailUrl: 'https://images.unsplash.com/photo-1579783902614-a3fb3927b675?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Kerajinan Tangan Autentik Ubud Bali - Larisin Blog',
    metaDesc: 'Keunikan proses anyam tanaman ata ketak Karangasem dan dupa aromaterapi tradisional Pulau Dewata.',
    excerpt: 'Keindahan karya seni pengrajin Bali terletak pada proses pembuatan tangan yang penuh kesabaran dan ketelitian spiritual warisan leluhur.',
    content: `## Harmoni Alam dan Keterampilan Tangan
Tas anyaman ata khas Bali dibuat dari sulur tanaman liar yang dianyam rapat kemudian diasapi dengan sabut kelapa untuk menghasilkan warna coklat keemasan alami dan aroma khas yang tahan puluhan tahun.`,
    tagIds: ['btag_umkm', 'btag_dekorasi'],
    productEmbedIds: ['prd_v18_001', 'prd_v18_002'],
  },
  {
    id: 'art_021',
    title: 'Tips Memilih Kamera Mirrorless untuk Pemula yang Ingin Serius Menekuni Fotografi & Videografi',
    slug: 'tips-memilih-kamera-mirrorless-pemula',
    categoryId: 'bcat_gadget_tech',
    authorId: 'usr_vendor_019',
    authorName: 'Denny Setiawan (CameraPro)',
    readingTime: 5,
    isFeatured: false,
    viewCount: 10300,
    thumbnailUrl: 'https://images.unsplash.com/photo-1516035069371-29a1b244cc32?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Panduan Membeli Kamera Mirrorless Pertama - Larisin Blog',
    metaDesc: 'Memahami perbedaan sensor Full Frame vs APS-C, fitur autofocus deteksi mata AI, dan pilihan lensa kit serbaguna.',
    excerpt: 'Ingin meningkatkan kualitas foto dan video di atas kemampuan smartphone? Kamera mirrorless memberikan kendali kreatif penuh dan ketajaman optik superior.',
    content: `## Langkah Awal Menjadi Visual Storyteller
Kamera mirrorless modern menawarkan sistem autofokus pintar berbasis kecerdasan buatan (AI Eye AF) yang mengunci fokus pada mata subjek secara presisi bahkan saat bergerak lincah.`,
    tagIds: ['btag_gadget', 'btag_tips'],
    productEmbedIds: ['prd_v19_001', 'prd_v19_003'],
  },
  {
    id: 'art_022',
    title: 'Gaya Hidup Organik: Manfaat Mengganti Gula Rafinasi dengan Gula Kelapa Semut dan Madu Murni',
    slug: 'manfaat-gula-kelapa-organik-dan-madu-murni',
    categoryId: 'bcat_panduan_belanja',
    authorId: 'usr_vendor_020',
    authorName: 'Maya Puspitasari (Nutritionist)',
    readingTime: 4,
    isFeatured: false,
    viewCount: 6500,
    thumbnailUrl: 'https://images.unsplash.com/photo-1610832958506-aa56368176cf?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Pemanis Alami Rendah Glikemik - Larisin Blog',
    metaDesc: 'Kelebihan gula semut kelapa organik low GI dan madu hutan liar murni bagi kestabilan kadar gula darah.',
    excerpt: 'Menjaga kesehatan tubuh dapat dimulai dari mengganti konsumsi pemanis sehari-hari dengan alternatif alami kaya mineral.',
    content: `## Pilihan Manis yang Lebih Sehat
Gula kelapa organik memiliki indeks glikemik (GI) hanya 35—jauh lebih rendah dibanding gula pasir (GI 65)—sehingga tidak memicu lonjakan gula darah secara mendadak.`,
    tagIds: ['btag_kuliner', 'btag_cleanbeauty'],
    productEmbedIds: ['prd_v20_001', 'prd_v20_002'],
  },
  {
    id: 'art_023',
    title: 'Perjalanan Brand Streetwear Lokal Indonesia Bersaing di Panggung Fashion Global',
    slug: 'perjalanan-brand-streetwear-lokal-indonesia-global',
    categoryId: 'bcat_tren_fashion',
    authorId: 'usr_vendor_006',
    authorName: 'Dimas Wicaksono (Erigo)',
    readingTime: 5,
    isFeatured: false,
    viewCount: 13900,
    thumbnailUrl: 'https://images.unsplash.com/photo-1521572267360-ee0c2909d518?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Kebangkitan Brand Lokal Streetwear Indonesia - Larisin Blog',
    metaDesc: 'Bagaimana kreativitas desainer muda dan kualitas garment lokal membuktikan bahwa produk Indonesia layak di pentas dunia.',
    excerpt: 'Dari workshop garasi sederhana hingga tampil di panggung fashion week mancanegara, brand lokal Indonesia membuktikan kualitas produk tanah air tidak kalah bersaing.',
    content: `## Bangga Buatan Indonesia
Kunci keberhasilan brand pakaian lokal terletak pada perpaduan material berkualitas tinggi, pemotongan pola yang presisi, dan harga yang terjangkau bagi seluruh lapisan masyarakat.`,
    tagIds: ['btag_streetwear', 'btag_umkm'],
    productEmbedIds: ['prd_v6_001', 'prd_v6_002'],
  },
  {
    id: 'art_024',
    title: 'Panduan Memilih Sneakers Lokal yang Nyaman untuk Jalan Kaki dan Aktivitas Harian Seharian',
    slug: 'panduan-memilih-sneakers-lokal-nyaman-seharian',
    categoryId: 'bcat_panduan_belanja',
    authorId: 'usr_vendor_008',
    authorName: 'Galih Pratama (Footwear ID)',
    readingTime: 4,
    isFeatured: false,
    viewCount: 9600,
    thumbnailUrl: 'https://images.unsplash.com/photo-1549298916-b41d501d3772?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Review Insole & Outsole Sneakers Nyaman - Larisin Blog',
    metaDesc: 'Fitur insole memory foam peredam hentakan dan sol karet vulkanisir anti-selip untuk sepatu jalan harian.',
    excerpt: 'Kenyamanan sepatu ditentukan oleh fleksibilitas sol dan bantalan insole yang empuk menopang lekukan telapak kaki.',
    content: `## Kaki Sehat Tanpa Rasa Pegal
Sneakers dengan konstruksi *vulcanized canvas* dan *insole memory foam* tebal memberikan sirkulasi udara yang baik dan meredam benturan saat melangkah ribuan langkah setiap hari.`,
    tagIds: ['btag_streetwear', 'btag_tips'],
    productEmbedIds: ['prd_v8_001', 'prd_v8_002'],
  },
  {
    id: 'art_025',
    title: 'Mengenal Kualitas Suara Hi-Res Audio dan DAC Portabel untuk Penikmat Musik Sejati',
    slug: 'mengenal-hi-res-audio-dac-portabel-audiophile',
    categoryId: 'bcat_gadget_tech',
    authorId: 'usr_vendor_004',
    authorName: 'Farhan Maulana (AudioPro)',
    readingTime: 5,
    isFeatured: false,
    viewCount: 11100,
    thumbnailUrl: 'https://images.unsplash.com/photo-1546435770-a3e426bf472b?auto=format&fit=crop&w=1200&q=80',
    metaTitle: 'Panduan Audiophile Pemula Mengenal DAC & IEM - Larisin Blog',
    metaDesc: 'Memahami format audio lossless FLAC, fungsi Digital-to-Analog Converter (DAC), dan driver headphone open-back.',
    excerpt: 'Mendengarkan musik dalam format lossless resolusi tinggi membuka detail instrumen musik yang selama ini tersembunyi pada kompresi audio biasa.',
    content: `## Mendengar Musik Sebagaimana Seniman Menciptakannya
DAC (Digital-to-Analog Converter) eksternal mengubah sinyal digital dari smartphone menjadi gelombang suara analog yang jernih dengan distorsi harmonik mendekati nol.`,
    tagIds: ['btag_audiophile', 'btag_gadget'],
    productEmbedIds: ['prd_v4_001', 'prd_v4_002'],
  },
];

async function main() {
  console.log('🚀 Starting DEV & DEMO Seeding for Blog Service...');

  // 1. Seed Blog Categories
  console.log('📚 Seeding Blog Categories...');
  for (const cat of DEV_BLOG_CATEGORIES) {
    await prisma.blogCategory.upsert({
      where: { id: cat.id },
      update: {
        name: cat.name,
        slug: cat.slug,
        description: cat.description,
      },
      create: {
        id: cat.id,
        name: cat.name,
        slug: cat.slug,
        description: cat.description,
      },
    });
  }
  console.log('✅ Blog Categories seeded.');

  // 2. Seed Blog Tags
  console.log('🏷️ Seeding Blog Tags...');
  for (const tag of DEV_BLOG_TAGS) {
    await prisma.tag.upsert({
      where: { id: tag.id },
      update: {
        name: tag.name,
        slug: tag.slug,
      },
      create: {
        id: tag.id,
        name: tag.name,
        slug: tag.slug,
      },
    });
  }
  console.log('✅ Blog Tags seeded.');

  // 3. Seed Articles, Article Tags, and Article Product Embeds
  console.log(`📝 Seeding ${DEV_ARTICLES.length} Rich Blog Articles...`);
  let articleCount = 0;

  for (const art of DEV_ARTICLES) {
    const article = await prisma.article.upsert({
      where: { id: art.id },
      update: {
        title: art.title,
        slug: art.slug,
        excerpt: art.excerpt,
        content: art.content,
        thumbnailUrl: art.thumbnailUrl,
        readingTime: art.readingTime,
        isFeatured: art.isFeatured,
        status: ArticleStatus.PUBLISHED,
        publishedAt: new Date('2026-08-01'),
        metaTitle: art.metaTitle,
        metaDesc: art.metaDesc,
        authorId: art.authorId,
        authorName: art.authorName,
        categoryId: art.categoryId,
        viewCount: art.viewCount,
      },
      create: {
        id: art.id,
        title: art.title,
        slug: art.slug,
        excerpt: art.excerpt,
        content: art.content,
        thumbnailUrl: art.thumbnailUrl,
        readingTime: art.readingTime,
        isFeatured: art.isFeatured,
        status: ArticleStatus.PUBLISHED,
        publishedAt: new Date('2026-08-01'),
        metaTitle: art.metaTitle,
        metaDesc: art.metaDesc,
        authorId: art.authorId,
        authorName: art.authorName,
        categoryId: art.categoryId,
        viewCount: art.viewCount,
      },
    });

    // Seed Article Tags
    for (const tagId of art.tagIds) {
      const existingTag = await prisma.tag.findUnique({ where: { id: tagId } });
      if (existingTag) {
        await prisma.articleTag.upsert({
          where: {
            articleId_tagId: {
              articleId: article.id,
              tagId: existingTag.id,
            },
          },
          update: {},
          create: {
            articleId: article.id,
            tagId: existingTag.id,
          },
        });
      }
    }

    // Seed Article Product Embeds
    for (const prodId of art.productEmbedIds) {
      await prisma.articleProduct.upsert({
        where: {
          articleId_productId: {
            articleId: article.id,
            productId: prodId,
          },
        },
        update: {},
        create: {
          articleId: article.id,
          productId: prodId,
        },
      });
    }

    articleCount++;
  }

  console.log(`✅ Finished seeding Blog Service: ${articleCount} high-quality articles with product embeds!`);
}

main()
  .catch((e) => {
    console.error('❌ Error during blog dev database seed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
