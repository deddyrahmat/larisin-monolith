import { PrismaClient, BannerStatus } from '@prisma/client-product-catalog';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';

const connectionString =
  process.env.PRODUCT_DATABASE_URL ||
  'postgresql://postgres:postgres@localhost:5433/larisin_products?schema=public';
const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

// ============================================================================
// 1. MASTER CATEGORIES & SUBCATEGORIES
// ============================================================================
export const CATEGORIES_DATA = [
  {
    id: 'cat_electronics',
    name: 'Elektronik & Gadget',
    slug: 'elektronik-gadget',
    description: 'Smartphone, laptop, audio, dan perangkat elektronik pintar terkini.',
    subcategories: [
      { id: 'cat_sub_smartphones', name: 'Smartphone & Tablet', slug: 'smartphone-tablet' },
      { id: 'cat_sub_laptops', name: 'Laptop & Komputer', slug: 'laptop-komputer' },
      { id: 'cat_sub_audio', name: 'Audio & Earphone', slug: 'audio-earphone' },
      { id: 'cat_sub_smartwatch', name: 'Smartwatch & Wearables', slug: 'smartwatch-wearables' },
      { id: 'cat_sub_smarthome', name: 'Smart Home & IoT', slug: 'smart-home-iot' },
    ],
  },
  {
    id: 'cat_fashion_pria',
    name: 'Fashion Pria',
    slug: 'fashion-pria',
    description: 'Koleksi pakaian pria, streetwear, batik, sepatu, dan aksesoris kulit.',
    subcategories: [
      { id: 'cat_sub_streetwear', name: 'Streetwear & Kaos', slug: 'streetwear-kaos' },
      { id: 'cat_sub_batik_pria', name: 'Batik Pria Modern', slug: 'batik-pria-modern' },
      { id: 'cat_sub_jaket_pria', name: 'Jaket & Outerwear', slug: 'jaket-outerwear' },
      { id: 'cat_sub_sepatu_pria', name: 'Sneakers & Sepatu Pria', slug: 'sneakers-sepatu-pria' },
      { id: 'cat_sub_kulit_pria', name: 'Kerajinan Kulit & Dompet', slug: 'kerajinan-kulit-dompet' },
    ],
  },
  {
    id: 'cat_fashion_wanita',
    name: 'Fashion Wanita & Muslimah',
    slug: 'fashion-wanita-muslimah',
    description: 'Busana muslimah, hijab, gamis, batik wanita, dan aksesoris modis.',
    subcategories: [
      { id: 'cat_sub_hijab_voal', name: 'Hijab & Scarf Voal', slug: 'hijab-scarf-voal' },
      { id: 'cat_sub_gamis_tunik', name: 'Gamis & Tunik Modern', slug: 'gamis-tunik-modern' },
      { id: 'cat_sub_batik_wanita', name: 'Batik Wanita Elegan', slug: 'batik-wanita-elegan' },
      { id: 'cat_sub_sepatu_wanita', name: 'Sepatu & Sandal Wanita', slug: 'sepatu-sandal-wanita' },
    ],
  },
  {
    id: 'cat_kuliner',
    name: 'Makanan & Minuman Nusantara',
    slug: 'makanan-minuman-nusantara',
    description: 'Kopi specialty, sambal khas daerah, rendang asli, dan teh artisan.',
    subcategories: [
      { id: 'cat_sub_kopi', name: 'Kopi Specialty Nusantara', slug: 'kopi-specialty-nusantara' },
      { id: 'cat_sub_sambal_camilan', name: 'Sambal & Oleh-Oleh', slug: 'sambal-oleh-oleh' },
      { id: 'cat_sub_lauk_siapsaji', name: 'Lauk Nusantara Siap Saji', slug: 'lauk-siap-saji' },
      { id: 'cat_sub_teh_herbal', name: 'Teh Artisan & Herbal', slug: 'teh-artisan-herbal' },
      { id: 'cat_sub_organik', name: 'Bahan Pangan Organik', slug: 'bahan-pangan-organik' },
    ],
  },
  {
    id: 'cat_kecantikan',
    name: 'Kecantikan & Perawatan Diri',
    slug: 'kecantikan-perawatan-diri',
    description: 'Serum wajah, sunscreen, kosmetik lokal, parfum extrait, dan bodycare.',
    subcategories: [
      { id: 'cat_sub_skincare_serum', name: 'Serum & Skincare Wajah', slug: 'serum-skincare-wajah' },
      { id: 'cat_sub_makeup_cushion', name: 'Makeup & Cushion', slug: 'makeup-cushion' },
      { id: 'cat_sub_parfum_artisan', name: 'Parfum & Extrait de Parfum', slug: 'parfum-extrait-de-parfum' },
      { id: 'cat_sub_bodycare', name: 'Perawatan Tubuh & Rambut', slug: 'perawatan-tubuh-rambut' },
    ],
  },
  {
    id: 'cat_rumah_tangga',
    name: 'Rumah Tangga & Furnitur',
    slug: 'rumah-tangga-furnitur',
    description: 'Mebel kayu jati Jepara, dekorasi scandinavian minimalis, dan perlengkapan rumah.',
    subcategories: [
      { id: 'cat_sub_mebel_jati', name: 'Mebel & Furnitur Jati', slug: 'mebel-furnitur-jati' },
      { id: 'cat_sub_dekorasi_kamar', name: 'Dekorasi & Lampu Aesthetic', slug: 'dekorasi-lampu-aesthetic' },
      { id: 'cat_sub_kerajinan_etnik', name: 'Kerajinan Tangan & Anyaman', slug: 'kerajinan-tangan-anyaman' },
    ],
  },
  {
    id: 'cat_hobi_olahraga',
    name: 'Olahraga, Hobi & Kamera',
    slug: 'olahraga-hobi-kamera',
    description: 'Jersey olahraga, Gunpla & action figure, kamera mirrorless, drone, dan helm motor.',
    subcategories: [
      { id: 'cat_sub_gaming_gear', name: 'Gaming Gear & PC', slug: 'gaming-gear-pc' },
      { id: 'cat_sub_kamera_drone', name: 'Kamera Mirrorless & Drone', slug: 'kamera-mirrorless-drone' },
      { id: 'cat_sub_mainan_koleksi', name: 'Gunpla, Diecast & Figure', slug: 'gunpla-diecast-figure' },
      { id: 'cat_sub_olahraga_fitness', name: 'Peralatan Olahraga & Gym', slug: 'peralatan-olahraga-gym' },
      { id: 'cat_sub_otomotif_helm', name: 'Aksesoris Motor & Helm', slug: 'aksesoris-motor-helm' },
    ],
  },
  {
    id: 'cat_ibu_bayi',
    name: 'Ibu & Bayi',
    slug: 'ibu-bayi',
    description: 'Perlengkapan bayi katun organik, stroller, botol susu, dan mainan edukatif.',
    subcategories: [
      { id: 'cat_sub_baju_bayi', name: 'Pakaian & Perlengkapan Bayi', slug: 'pakaian-perlengkapan-bayi' },
      { id: 'cat_sub_stroller_nursery', name: 'Stroller & Nursery Care', slug: 'stroller-nursery-care' },
    ],
  },
  {
    id: 'cat_buku_pet',
    name: 'Buku, Literasi & Hewan Peliharaan',
    slug: 'buku-pet-care',
    description: 'Buku best seller, novel, pet food kucing/anjing, dan aksesoris hewan.',
    subcategories: [
      { id: 'cat_sub_buku_bestseller', name: 'Buku & Pengembangan Diri', slug: 'buku-pengembangan-diri' },
      { id: 'cat_sub_makanan_hewan', name: 'Pet Food & Vitamin Hewan', slug: 'pet-food-vitamin-hewan' },
    ],
  },
];

// ============================================================================
// 2. VENDOR NICHE CATALOG TEMPLATES
// ============================================================================
interface ProductTemplate {
  title: string;
  slugPrefix: string;
  categorySubId: string;
  basePrice: number;
  discountPercent: number;
  weightGrams: number;
  stock: number;
  sold: number;
  rating: number;
  reviews: number;
  description: string;
  images: string[];
  variants: { color?: string; size?: string; sku: string; priceOffset: number; stock: number }[];
}

const VENDOR_TEMPLATES: Record<string, { shopName: string; products: ProductTemplate[] }> = {
  shp_vendor_001: {
    shopName: 'Gadgeton Flagship Store',
    products: [
      {
        title: 'Gadgeton UltraPhone 15 Pro 5G 256GB Titanium Edition',
        slugPrefix: 'gadgeton-ultraphone-15-pro-256gb',
        categorySubId: 'cat_sub_smartphones',
        basePrice: 19499000,
        discountPercent: 5,
        weightGrams: 450,
        stock: 45,
        sold: 840,
        rating: 4.9,
        reviews: 215,
        description: '### Flagship Smartphone Generasi Masa Depan\n\n**Spesifikasi Utama:**\n- **Layar:** 6.7 inch LTPO Super Retina OLED 120Hz ProMotion\n- **Chipset:** Flagship Bionic Core 3nm AI Processing Engine\n- **Kamera Utama:** 48MP Triple Sensor dengan 5x Optical Telephoto Zoom\n- **Material:** Aerospace-Grade Titanium Frame dengan Ceramic Shield\n- **Baterai:** 4.422 mAh dengan 30W Fast Charging & Qi2 MagCharge\n- **Garansi:** 1 Tahun Resmi Garansi Nasional Gadgeton Indonesia',
        images: [
          'https://images.unsplash.com/photo-1592750475338-74b7b21085ab?auto=format&fit=crop&w=800&q=80',
          'https://images.unsplash.com/photo-1511707171634-5f897ff02aa9?auto=format&fit=crop&w=800&q=80',
          'https://images.unsplash.com/photo-1580910051074-3eb694886505?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Natural Titanium', size: '256GB', sku: 'GDT-UP15-NT-256', priceOffset: 0, stock: 20 },
          { color: 'Black Titanium', size: '256GB', sku: 'GDT-UP15-BT-256', priceOffset: 0, stock: 15 },
          { color: 'Natural Titanium', size: '512GB', sku: 'GDT-UP15-NT-512', priceOffset: 2500000, stock: 10 },
        ],
      },
      {
        title: 'Gadgeton ProTab Ultra 13.3 Inch OLED Pen & Keyboard Bundle',
        slugPrefix: 'gadgeton-protab-ultra-13-bundle',
        categorySubId: 'cat_sub_smartphones',
        basePrice: 14999000,
        discountPercent: 8,
        weightGrams: 850,
        stock: 30,
        sold: 320,
        rating: 4.8,
        reviews: 94,
        description: 'Tablet produktivitas profesional tertipis dengan layar Tandem OLED 3K, stylus magnetik tanpa jeda 2.8ms, dan magnetic keyboard case.',
        images: [
          'https://images.unsplash.com/photo-1544244015-0df4b3ffc6b0?auto=format&fit=crop&w=800&q=80',
          'https://images.unsplash.com/photo-1561154464-82e9adf32764?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Space Grey', size: '256GB WiFi', sku: 'GDT-PT13-SG-256', priceOffset: 0, stock: 18 },
          { color: 'Silver Mist', size: '512GB 5G', sku: 'GDT-PT13-SM-512', priceOffset: 3000000, stock: 12 },
        ],
      },
      {
        title: 'Gadgeton NoiseShield Pro Wireless ANC Headphones',
        slugPrefix: 'gadgeton-noiseshield-pro-anc',
        categorySubId: 'cat_sub_audio',
        basePrice: 3299000,
        discountPercent: 12,
        weightGrams: 600,
        stock: 65,
        sold: 1250,
        rating: 4.9,
        reviews: 412,
        description: 'Headphone nirkabel Active Noise Cancellation tercanggih dengan driver 40mm berlapisan beryllium, LDAC Hi-Res Audio, dan baterai tahan hingga 45 jam non-stop.',
        images: [
          'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=800&q=80',
          'https://images.unsplash.com/photo-1484704849700-f032a568e944?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Matte Black', size: 'Standard', sku: 'GDT-NS-BLK', priceOffset: 0, stock: 35 },
          { color: 'Silver White', size: 'Standard', sku: 'GDT-NS-SLV', priceOffset: 0, stock: 30 },
        ],
      },
      {
        title: 'Gadgeton TrueAir 3 TWS Earbuds Dual Mic ENC',
        slugPrefix: 'gadgeton-trueair-3-tws',
        categorySubId: 'cat_sub_audio',
        basePrice: 899000,
        discountPercent: 15,
        weightGrams: 180,
        stock: 120,
        sold: 2300,
        rating: 4.8,
        reviews: 620,
        description: 'Earbuds TWS ergonomis dengan latensi rendah 40ms khusus gaming, mikrofon ganda Environmental Noise Cancellation jernih untuk panggilan telepon.',
        images: [
          'https://images.unsplash.com/photo-1590658268037-6bf12165a8df?auto=format&fit=crop&w=800&q=80',
          'https://images.unsplash.com/photo-1572536147248-ac59a8abfa4b?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Phantom Black', size: 'Standard', sku: 'GDT-TA3-BLK', priceOffset: 0, stock: 70 },
          { color: 'Glossy White', size: 'Standard', sku: 'GDT-TA3-WHT', priceOffset: 0, stock: 50 },
        ],
      },
      {
        title: 'Gadgeton Pulse Ultra Smartwatch Amoled Titanium 49mm',
        slugPrefix: 'gadgeton-pulse-ultra-smartwatch',
        categorySubId: 'cat_sub_smartwatch',
        basePrice: 4299000,
        discountPercent: 10,
        weightGrams: 350,
        stock: 50,
        sold: 580,
        rating: 4.9,
        reviews: 185,
        description: 'Smartwatch petualang bodi titanium anti-benturan dengan GPS dual-band, sensor detak jantung ECG, SpO2, dan ketahanan air menyelam 100 meter.',
        images: [
          'https://images.unsplash.com/photo-1523275335684-37898b6baf30?auto=format&fit=crop&w=800&q=80',
          'https://images.unsplash.com/photo-1508685096489-7aacd43bd3b1?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Orange Alpine Strap', size: '49mm', sku: 'GDT-PU-ORG', priceOffset: 0, stock: 25 },
          { color: 'Midnight Ocean Strap', size: '49mm', sku: 'GDT-PU-MID', priceOffset: 0, stock: 25 },
        ],
      },
      {
        title: 'Gadgeton GaN 100W Fast Charger 4-Port USB-C PPS',
        slugPrefix: 'gadgeton-gan-100w-fast-charger',
        categorySubId: 'cat_sub_smartphones',
        basePrice: 499000,
        discountPercent: 20,
        weightGrams: 280,
        stock: 200,
        sold: 3400,
        rating: 4.9,
        reviews: 890,
        description: 'Kepala charger teknologi Gallium Nitride (GaN III) berukuran kompak dengan 3 port USB-C Power Delivery 100W dan 1 port USB-A Quick Charge 3.0.',
        images: [
          'https://images.unsplash.com/photo-1583863788434-e58a36330cf0?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Deep Black', size: '100W', sku: 'GDT-GAN100-BLK', priceOffset: 0, stock: 120 },
          { color: 'Pure White', size: '100W', sku: 'GDT-GAN100-WHT', priceOffset: 0, stock: 80 },
        ],
      },
      {
        title: 'Gadgeton PowerBank MagSafe 10.000mAh Wireless 15W Stand',
        slugPrefix: 'gadgeton-powerbank-magsafe-10000',
        categorySubId: 'cat_sub_smartphones',
        basePrice: 459000,
        discountPercent: 15,
        weightGrams: 320,
        stock: 150,
        sold: 1800,
        rating: 4.8,
        reviews: 430,
        description: 'Powerbank magnetik MagSafe kuat dengan kaki penyangga terintegrasi untuk menonton film sambil mengisi daya cepat nirkabel 15W.',
        images: [
          'https://images.unsplash.com/photo-1609091839311-d5365f9ff1c5?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Titanium Grey', size: '10000mAh', sku: 'GDT-PB-TGR', priceOffset: 0, stock: 80 },
          { color: 'Mint Green', size: '10000mAh', sku: 'GDT-PB-MNT', priceOffset: 0, stock: 70 },
        ],
      },
      {
        title: 'Gadgeton ArmorShield Full Cover Tempered Glass 9H HD',
        slugPrefix: 'gadgeton-armorshield-tempered-glass',
        categorySubId: 'cat_sub_smartphones',
        basePrice: 129000,
        discountPercent: 25,
        weightGrams: 90,
        stock: 350,
        sold: 5200,
        rating: 4.9,
        reviews: 1420,
        description: 'Pelindung layar kaca tempered 9H anti-gores dengan lapisan oleofobik anti-sidik jari dan frame auto-align pemasangan instan tanpa gelembung.',
        images: [
          'https://images.unsplash.com/photo-1584438784894-089d6a62b8fa?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Clear HD', size: 'iPhone 15 Series', sku: 'GDT-TG-IP15', priceOffset: 0, stock: 200 },
          { color: 'Anti-Spy Privacy', size: 'iPhone 15 Series', sku: 'GDT-TG-IP15P', priceOffset: 30000, stock: 150 },
        ],
      },
      {
        title: 'Gadgeton MagLeather Phone Case with Action Button Support',
        slugPrefix: 'gadgeton-magleather-phone-case',
        categorySubId: 'cat_sub_smartphones',
        basePrice: 289000,
        discountPercent: 10,
        weightGrams: 120,
        stock: 180,
        sold: 950,
        rating: 4.7,
        reviews: 210,
        description: 'Casing kulit vegan ramah lingkungan dengan magnet Neodymium N52 tertanam kuat, tombol logam aluminium responsif, dan lapisan microfiber interior lembut.',
        images: [
          'https://images.unsplash.com/photo-1601593346740-925612772716?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Caramel Brown', size: 'Pro Max', sku: 'GDT-CASE-BRN', priceOffset: 0, stock: 60 },
          { color: 'Midnight Black', size: 'Pro Max', sku: 'GDT-CASE-BLK', priceOffset: 0, stock: 60 },
          { color: 'Forest Green', size: 'Pro Max', sku: 'GDT-CASE-GRN', priceOffset: 0, stock: 60 },
        ],
      },
      {
        title: 'Gadgeton 3-in-1 Foldable MagSafe Wireless Charging Station',
        slugPrefix: 'gadgeton-3in1-foldable-magsafe-station',
        categorySubId: 'cat_sub_smartphones',
        basePrice: 699000,
        discountPercent: 15,
        weightGrams: 420,
        stock: 90,
        sold: 720,
        rating: 4.9,
        reviews: 195,
        description: 'Stasiun pengisi daya lipat ringkas untuk Smartphone, Smartwatch, dan TWS sekaligus. Ideal untuk meja kerja rapi dan teman bepergian.',
        images: [
          'https://images.unsplash.com/photo-1583863788434-e58a36330cf0?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Space Grey Aluminium', size: 'Standard', sku: 'GDT-3IN1-GRY', priceOffset: 0, stock: 50 },
          { color: 'Silver Aluminium', size: 'Standard', sku: 'GDT-3IN1-SLV', priceOffset: 0, stock: 40 },
        ],
      },
      {
        title: 'Gadgeton USB4 Thunderbolt 4 Cable 40Gbps 8K 240W 1.2M',
        slugPrefix: 'gadgeton-usb4-thunderbolt-cable-40gbps',
        categorySubId: 'cat_sub_laptops',
        basePrice: 349000,
        discountPercent: 10,
        weightGrams: 110,
        stock: 140,
        sold: 890,
        rating: 4.9,
        reviews: 260,
        description: 'Kabel data kecepatan tinggi bersertifikasi Intel Thunderbolt 4 transfer data 40Gbps, resolusi display hingga 8K 60Hz, dan charging daya 240W EPR.',
        images: [
          'https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Braided Black', size: '1.2 Meter', sku: 'GDT-TB4-12', priceOffset: 0, stock: 80 },
          { color: 'Braided Black', size: '2.0 Meter', sku: 'GDT-TB4-20', priceOffset: 100000, stock: 60 },
        ],
      },
      {
        title: 'Gadgeton SoundPill Portable Bluetooth 5.3 Speaker 30W IP67',
        slugPrefix: 'gadgeton-soundpill-bluetooth-speaker',
        categorySubId: 'cat_sub_audio',
        basePrice: 799000,
        discountPercent: 18,
        weightGrams: 650,
        stock: 80,
        sold: 640,
        rating: 4.8,
        reviews: 170,
        description: 'Speaker nirkabel outdoor anti-air dan debu IP67 dengan bass radiator ganda bertenaga 30W RMS dan lampu RGB dinamis sinkronisasi musik.',
        images: [
          'https://images.unsplash.com/photo-1545454675-3531b543be5d?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Army Camo', size: '30W', sku: 'GDT-SP30-CAM', priceOffset: 0, stock: 40 },
          { color: 'Obsidian Black', size: '30W', sku: 'GDT-SP30-BLK', priceOffset: 0, stock: 40 },
        ],
      },
      {
        title: 'Gadgeton DeskPad Extended Felt & Leather Minimalist 90x40cm',
        slugPrefix: 'gadgeton-deskpad-extended-felt-leather',
        categorySubId: 'cat_sub_laptops',
        basePrice: 199000,
        discountPercent: 20,
        weightGrams: 380,
        stock: 220,
        sold: 1450,
        rating: 4.9,
        reviews: 380,
        description: 'Alas meja kerja aesthetic dua sisi (sisi wool felt hangat & sisi kulit PU halus tahan tumpahan air) berdimensi luas 90 x 40 cm.',
        images: [
          'https://images.unsplash.com/photo-1527443224154-c4a3942d3acf?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Dark Charcoal Grey', size: '90x40cm', sku: 'GDT-DP-DGRY', priceOffset: 0, stock: 120 },
          { color: 'Camel Brown Leather', size: '90x40cm', sku: 'GDT-DP-CML', priceOffset: 0, stock: 100 },
        ],
      },
      {
        title: 'Gadgeton MagRing Magnetic Phone Grip & Kickstand 360',
        slugPrefix: 'gadgeton-magring-magnetic-grip-360',
        categorySubId: 'cat_sub_smartphones',
        basePrice: 149000,
        discountPercent: 15,
        weightGrams: 60,
        stock: 300,
        sold: 2100,
        rating: 4.8,
        reviews: 510,
        description: 'Cincin pegangan smartphone magnetik MagSafe yang dapat berputar 360 derajat dan berfungsi ganda sebagai penyangga ponsel vertikal maupun horizontal.',
        images: [
          'https://images.unsplash.com/photo-1584438784894-089d6a62b8fa?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Titanium Silver', size: 'Universal', sku: 'GDT-MR-SLV', priceOffset: 0, stock: 150 },
          { color: 'Matte Black', size: 'Universal', sku: 'GDT-MR-BLK', priceOffset: 0, stock: 150 },
        ],
      },
      {
        title: 'Gadgeton AirTag Leather Keychain & Pet Collar Holder',
        slugPrefix: 'gadgeton-airtag-leather-keychain-holder',
        categorySubId: 'cat_sub_smartphones',
        basePrice: 89000,
        discountPercent: 10,
        weightGrams: 40,
        stock: 250,
        sold: 1600,
        rating: 4.7,
        reviews: 320,
        description: 'Gantungan pelindung GPS tracker berbahan kulit sintetis premium dengan cincin pengait carabiner kokoh anti-lepas untuk kunci, tas, atau hewan peliharaan.',
        images: [
          'https://images.unsplash.com/photo-1601593346740-925612772716?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Saddle Brown', size: 'AirTag Fit', sku: 'GDT-AT-BRN', priceOffset: 0, stock: 130 },
          { color: 'Ocean Blue', size: 'AirTag Fit', sku: 'GDT-AT-BLU', priceOffset: 0, stock: 120 },
        ],
      },
      {
        title: 'Gadgeton ScreenClean Antimicrobial Spray & Microfiber Kit',
        slugPrefix: 'gadgeton-screenclean-spray-kit',
        categorySubId: 'cat_sub_smartphones',
        basePrice: 69000,
        discountPercent: 15,
        weightGrams: 150,
        stock: 400,
        sold: 3800,
        rating: 4.9,
        reviews: 980,
        description: 'Cairan pembersih layar gadget bebas alkohol dan amonia yang efektif membunuh 99.9% bakteri tanpa merusak lapisan coating layar ponsel dan laptop.',
        images: [
          'https://images.unsplash.com/photo-1583863788434-e58a36330cf0?auto=format&fit=crop&w=800&q=80',
        ],
        variants: [
          { color: 'Standard Kit', size: '100ml + Cloth', sku: 'GDT-SC-100', priceOffset: 0, stock: 400 },
        ],
      },
    ],
  },
};

// Generic product template generator for the remaining 29 vendors to ensure 15-20 products each
function generateCatalogForVendors(): Record<string, { shopName: string; products: ProductTemplate[] }> {
  const result: Record<string, { shopName: string; products: ProductTemplate[] }> = {
    ...VENDOR_TEMPLATES,
  };

  const genericShopConfigs: Record<
    string,
    {
      shopName: string;
      categorySubId: string;
      itemKeywords: string[];
      priceRange: [number, number];
      unsplashImages: string[];
      colorOptions: string[];
      sizeOptions: string[];
    }
  > = {
    shp_vendor_002: {
      shopName: 'iStore Jakarta Official',
      categorySubId: 'cat_sub_smartphones',
      itemKeywords: [
        'Apple iPhone 15 Pro Max 256GB Garansi Resmi iBox',
        'Apple MacBook Air M3 13 Inch 16GB 512GB SSD',
        'Apple iPad Air 11 Inch M2 Chip Liquid Retina',
        'Apple Watch Series 9 GPS 45mm Midnight Aluminium',
        'Apple AirPods Pro 2nd Gen USB-C MagSafe Case',
        'Apple MagSafe Battery Pack Magnetic Wireless',
        'Apple Magic Keyboard with Touch ID & Numeric Keypad',
        'Apple Magic Mouse Multi-Touch Surface Wireless',
        'Apple Pencil USB-C Pixel Perfect Precision',
        'Apple 20W USB-C Power Adapter Original iBox',
        'Apple Polishing Cloth Microfiber Non-Abrasive',
        'Belkin BoostCharge Pro 3-in-1 Wireless MagSafe Charger',
        'Spigen Ultra Hybrid MagSafe Case Crystal Clear',
        'UAG Monarch Kevlar Rugged Shockproof iPhone Case',
        'Anker 737 PowerBank 24.000mAh 140W PowerCore 24K',
        'Satechi Aluminium USB-C Multiport Pro Hub 8K',
      ],
      priceRange: [450000, 24999000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1510557880182-3d4d3cba35a5?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1517336714731-489689fd1ca8?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1544244015-0df4b3ffc6b0?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Space Grey', 'Silver', 'Midnight', 'Starlight'],
      sizeOptions: ['128GB', '256GB', '512GB'],
    },
    shp_vendor_003: {
      shopName: 'ROG Republic Indonesia',
      categorySubId: 'cat_sub_gaming_gear',
      itemKeywords: [
        'ASUS ROG Zephyrus G16 OLED Intel Core Ultra 9 RTX 4080',
        'ASUS ROG Strix SCAR 18 Core i9 14900HX RTX 4090 Gaming Beast',
        'ROG Swift OLED PG27AQDM 240Hz 0.03ms QHD Gaming Monitor',
        'ROG Azoth 75% Wireless Custom Mechanical Gaming Keyboard',
        'ROG Harpe Ace Aim Lab Edition 54g Ultralight Wireless Mouse',
        'ROG Delta S Animate Hi-Res ESS 9281 Quad-DAC Gaming Headset',
        'ROG Chakram X Origin Wireless Optical RGB Gaming Mouse',
        'ROG Raikiri Pro Wireless Controller OLED Display PC Xbox',
        'ROG Throne Qi Headphone Stand with 7.1 DAC & Wireless Charging',
        'ROG Sheath BLK LTD Extra-Large Gaming Mousepad 900x440mm',
        'ASUS TUF Gaming A15 AMD Ryzen 7 7735HS RTX 4060 16GB',
        'ROG Thor 1000W Platinum II Fully Modular ARGB Power Supply',
        'ROG Ryujin III 360 ARGB Liquid CPU Cooler 3.5 LCD Screen',
        'ROG Hyperion GR701 E-ATX Full Tower Flagship Gaming Case',
        'ROG Cetra True Wireless ANC Low-Latency Gaming Earbuds',
        'ROG Ally X Handheld Gaming PC AMD Z1 Extreme 24GB RAM 1TB',
      ],
      priceRange: [650000, 48999000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1542751371-adc38448a05e?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1526738549149-8e07eca6c147?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1587202372775-e229f172b9d7?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Eclipse Gray', 'Off Black', 'Moonlight White'],
      sizeOptions: ['Standard', '512GB SSD', '1TB NVMe', '2TB NVMe'],
    },
    shp_vendor_004: {
      shopName: 'AudioPro Specialist',
      categorySubId: 'cat_sub_audio',
      itemKeywords: [
        'Sennheiser HD660S2 Open-Back Dynamic Audiophile Headphones',
        'Sony WH-1000XM5 Wireless Noise Cancelling Over-Ear Headphones',
        'Audio-Technica ATH-M50x Professional Studio Monitor Headphones',
        'Moondrop Blessing 3 Hybrid 2DD+4BA In-Ear Monitor (IEM)',
        'FiiO K7 Full Balanced Desktop DAC & Headphone Amplifier',
        'Sony WF-1000XM5 True Wireless Noise Canceling Earbuds',
        'Shure SM7B Cardioid Dynamic Vocal Studio Broadcast Microphone',
        'Yamaha HS5 5-inch Powered Studio Monitor Pair Bi-Amped',
        'iFi Zen DAC V2 MQA Hi-Res USB DAC and Headphone Amp',
        'Sennheiser Momentum 4 Wireless 60-Hour Battery ANC Headphones',
        'Audioengine A2+ Wireless Powered Desktop Speaker Pair with DAC',
        'Beyerdynamic DT 990 PRO 250 Ohm Open Studio Mixing Headphones',
        'Focusrite Scarlett 2i2 4th Gen USB Audio Interface 2-In 2-Out',
        'Rode Wireless PRO Dual Channel Compact Wireless Mic Kit 32-bit',
        'Comply Foam T-500 Memory Foam Isolation Earphone Tips 3 Pairs',
        'AudioQuest Cinnamon 4K HDMI & Audiophile Interconnect Cable 1.5m',
      ],
      priceRange: [220000, 12500000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1546435770-a3e426bf472b?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1505740420928-5e560c06d30e?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1484704849700-f032a568e944?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Matte Black', 'Silver Gunmetal', 'Classic Wood'],
      sizeOptions: ['32 Ohm', '80 Ohm', '250 Ohm', 'Universal Fit'],
    },
    shp_vendor_005: {
      shopName: 'Batik Keraton Solo',
      categorySubId: 'cat_sub_batik_pria',
      itemKeywords: [
        'Kemeja Batik Tulis Sutra ATBM Solo Motif Parang Barong',
        'Kemeja Batik Pria Lengan Panjang Katun Primis Motif Kawung Galih',
        'Dress Batik Wanita Kombinasi Brokat Modern Motif Truntum Ratu',
        'Kain Jarik Batik Tulis Asli Solo Pewarna Alami Indigofera 2.5m',
        'Outer Batik Kimono Modern Silk Touch Katun Halus Solo',
        'Blouse Batik Wanita Kerah Shanghai Motif Sekar Jagad Solo',
        'Kemeja Batik Slimfit Pria Katun Dobbi Premium Motif Sidomukti',
        'Rok Lilit Batik Solo All Size Katun Sanforized Halus',
        'Masker Kain Batik 3 Ply Katun Sutra Breathable Washable',
        'Kemeja Batik Anak Laki-laki Motif Parang Kencana Usia 4-10 Thn',
        'Dress Batik Anak Perempuan Motif Floral Solo Lucu Katun Adem',
        'Syal Batik Sutra Crepe Silk Motif Mega Mendung Cantik 180cm',
        'Kain Batik Cap Halus Motif Gurda Solo Bahan Katun Prima 2m',
        'Kemeja Batik Casual Pendek Katun Motif Kontemporer Anak Muda',
        'Bawahan Kulot Batik Wanita Motif Daun Latar Hitam Elegan',
        'Pouch & Clutch Bag Batik Tulis Solo Handmade Handle Kulit Sapi',
      ],
      priceRange: [125000, 2850000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1607604276583-eef5d076aa5f?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1601924994987-69e26d50dc26?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Coklat Sogetan', 'Hitam Emas', 'Navy Indigo', 'Maroon Terakota'],
      sizeOptions: ['S', 'M', 'L', 'XL', 'XXL'],
    },
    shp_vendor_006: {
      shopName: 'Erigo Urban Apparel',
      categorySubId: 'cat_sub_streetwear',
      itemKeywords: [
        'Erigo Oversized T-Shirt Cotton Heavyweight 24s Tokyo Graphic',
        'Erigo Coach Jacket Windbreaker Water-Repellent Sakura Edition',
        'Erigo Pullover Hoodie Fleece 330gsm Minimalist Logo Embroidery',
        'Erigo Cargo Pants Multi-Pocket Relaxed Fit Ripstop Fabric',
        'Erigo Workshirt Drill Cotton Long Sleeve Casual Outer',
        'Erigo Polo Shirt Pique Cotton Classic Fit Ribbed Collar',
        'Erigo Chino Short Pants Twill Stretch Casual Dailywear',
        'Erigo Denim Jacket Vintage Wash 14oz Trucker Fit',
        'Erigo Flannel Shirt Tartan Plaid Pattern Soft Brushed Cotton',
        'Erigo Varsity Jacket Faux Leather Sleeve Chenille Patchwork',
        'Erigo Sweatpants Jogger Combed Cotton Drawstring Waistband',
        'Erigo Slingbag Waterproof Cordura Compact Daily Essentials',
        'Erigo Bucket Hat Reversible Two-Tone Canvas Street Style',
        'Erigo Crewneck Sweatshirt Ribbed Hem Typography Aesthetic',
        'Erigo Canvas Belt Metal Buckle Military Style Webbing',
        'Erigo Socks 3-Pack Cushion Athletic Crew Cotton Socks',
      ],
      priceRange: [49000, 689000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1521572267360-ee0c2909d518?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1441986300917-64674bd600d8?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Washed Black', 'Off White', 'Forest Green', 'Navy Blue', 'Mustard Yellow'],
      sizeOptions: ['S', 'M', 'L', 'XL', 'XXL'],
    },
    shp_vendor_007: {
      shopName: 'Hijab Chic Bandung',
      categorySubId: 'cat_sub_gamis_tunik',
      itemKeywords: [
        'Gamis Syari Plisket Premium Silk Ceruty Babydoll Inner Katun',
        'Tunik Flowy Linen Katun Rami A-Line Busui Friendly Bandung',
        'One Set Homewear Rayon Twill Motif Pastel Adem Sehari-hari',
        'Abaya Turki Modern Bordir Renda Mewah Lebaran Edition',
        'Pashmina Silk Cradenza Shimmering Mewah Mudah Dibentuk',
        'Outer Cardigan Knit Premium Rajut Halus Tebal Gaya Korea',
        'Kemeja Tunik Kerah Ruffle Katun Poplin Kantor Elegan',
        'Gamis Brukat Tile Mutiara Kondangan Pesta Wisuda Mewah',
        'Celana Kulot Loose Pants Highwaist Linen Katun Kantong Kanan Kiri',
        'Mukena Dewasa Silk Sutra Velvet Bordir Manual Renda Giper',
        'Ciput Ninja Anti Pusing Bahan Kaos Rayon Spandex Adem',
        'Khimar Syari Soft Pad Antem Ceruti Double Layer Panjang Dada',
        'Blouse Wanita Lengan Balon Motif Bunga Vintage Dago Bandung',
        'Rok Plisket Panjang Mayung Tebal Tidak Menerawang All Size',
        'Manset Baju Kaos Spandek Rayon Premium Inner Baju Adem',
        'Scarf Segi Empat Satin Silk Glowing Lasercut 115x115cm',
      ],
      priceRange: [35000, 649000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1583743814966-8936f5b7be1a?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1490481651871-ab68de25d43d?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Dusty Pink', 'Sage Green', 'Mocca Latte', 'Broken White', 'Lilac Soft'],
      sizeOptions: ['All Size Fit to L', 'XL', 'XXL'],
    },
    shp_vendor_008: {
      shopName: 'Footwear ID Official',
      categorySubId: 'cat_sub_sepatu_pria',
      itemKeywords: [
        'Sneakers Low Vulcanized Canvas 12oz Insole Memory Foam Hitam Putih',
        'Sneakers High Top Vintage Suede Leather Gum Sole Retro Bandung',
        'Sepatu Slip-On Canvas Waffle Outsole Anti-Slip Nyaman Kuliah',
        'Sepatu Boots Kulit Asli Sapi Pull Up Sol Microtech Ringan Tangguh',
        'Sepatu Loafers Pria Kulit Formal Penny Loafer Kantor Pesta',
        'Sneakers Running Sport Mesh Breathable Ultra Light Eva Phylon Sole',
        'Sandal Slide Pria Eva Phylon Empuk Tahan Air Kasual Santai',
        'Sandal Gunung Outdoor Webbing Kuat Sol Karet Grip Anti Selip',
        'Sepatu Derby Pria Formal Kulit Sintetis Kilap Acara Resmi',
        'Insole Sepatu Orthotic Arch Support Memory Foam Meredakan Lelah',
        'Shoe Cleaner Pembersih Sepatu All Material 250ml Sikat Bulu Kuda',
        'Shoe Deodorant Spray Anti Bakteri Bau Sepatu Aroma Kopi 100ml',
        'Tali Sepatu Pipih Katun Premium Lebar 8mm Panjang 120cm',
        'Shoe Tree Catokan Sepatu Kayu Pinus Alami Penyerap Lembab',
        'Socks Quarter Athletic Ribbed Terry Sole 3 Pasang Tebal',
        'Waterproof Repellent Spray Pelindung Sepatu Efek Daun Talas 200ml',
      ],
      priceRange: [29000, 789000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1549298916-b41d501d3772?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1460353581641-37baddab0fa2?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Black White', 'All Black', 'Off White Cream', 'Olive Army', 'Navy Gum'],
      sizeOptions: ['39', '40', '41', '42', '43', '44'],
    },
    shp_vendor_009: {
      shopName: 'Kopi Gayo Single Origin',
      categorySubId: 'cat_sub_kopi',
      itemKeywords: [
        'Kopi Arabika Gayo Aceh Specialty 250g Roasted Beans Medium Roast',
        'Kopi Arabika Gayo Natural Process 200g Biji/Bubuk Fruity Notes',
        'Kopi Gayo Wine Process Fermented 250g Rasa Anggur Eksotis Mewah',
        'Kopi Arabika Gayo Full Washed Clean Cup 500g Fresh Roasting',
        'Kopi Gayo Honey Process Sweet Aroma Karamel 250g Specialty Grade 1',
        'Drip Bag Coffee Gayo Arabika Praktis Isi 10 Sachet Tanpa Ampas',
        'Kopi Cold Brew Bag Gayo Blend Siap Seduh Botol 1 Liter',
        'Kopi Robusta Aceh Gayo Highland 500g Body Tebal Cocok Kopi Susu',
        'Espresso Blend Arabika Gayo 70% Robusta 30% Crema Tebal 1kg',
        'Kopi Luwak Liar Gayo Organik Sertifikasi 100g Box Eksklusif Hadiah',
        'Green Beans Kopi Arabika Gayo Mentah Pilihan Petani 1kg',
        'Manual Coffee Grinder Stainless Steel Burr Keramik Presisi',
        'V60 Coffee Dripper Akrilik Size 02 + Kertas Filter 40 Lembar',
        'French Press Kaca Borosilikat 600ml Plunger Stainless Anti Karat',
        'Digital Scale Kopi Timer Sensor Presisi 0.1g Akurasi Tinggi',
        'Gooseneck Kettle Teko Leher Angsa Stainless Steel 600ml Barista',
      ],
      priceRange: [45000, 850000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1447933601403-0c6688de566e?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Biji Kopi Utuh (Whole Beans)', 'Bubuk Halus (Fine)', 'Bubuk Sedang (Medium)', 'Bubuk Kasar (Coarse)'],
      sizeOptions: ['100g', '250g', '500g', '1000g (1kg)'],
    },
    shp_vendor_010: {
      shopName: 'Sambal Bu Rudy Surabaya',
      categorySubId: 'cat_sub_sambal_camilan',
      itemKeywords: [
        'Sambal Bawang Bu Rudy Surabaya Botol Segel Original Pedas Nampol',
        'Sambal Udang Khas Bu Rudy Surabaya Gurih Renyah Legendaris 135g',
        'Sambal Ijo Teri Bu Rudy Surabaya Pedas Segar Mantap',
        'Paket 3 Botol Sambal Bu Rudy (Bawang + Udang + Ijo) Hemat Oleh-Oleh',
        'Udang Kering Crispy Renyah Bu Rudy Surabaya Gurih Gurih Enak',
        'Kering Tempe Teri Kacang Bu Rudy Manis Gurih Renyah Tahan Lama',
        'Kerupuk Kulit Ikan Patin Crispy Gurih Renyah Bebas Amis Bu Rudy',
        'Almond Crispy Cheese Surabaya Khas Wisata Kuliner Kemasan Box',
        'Spikoe Resep Kuno Lapis Surabaya Butter Asli Lembut 3 Lapis',
        'Petis Udang Asli Surabaya Kualitas Super Kental Cocok Rujak Tahu',
        'Brem Madiun Asli Manis Dingin di Lidah Kemasan Tradisional',
        'Keripik Usus Ayam Crispy Gurih Renyah Bumbu Rempah Alami 250g',
        'Abon Sapi Asli Surabaya Manis Gurih Serat Daging Tebal 200g',
        'Bawang Goreng Brebes Asli Renyah Gurih Non Tepung 250g Toples',
        'Sambal Roa Khas Manado Asap Asli Ikan Roa Pedas Gurih Mantap',
        'Emping Melinjo Manis Pedas Balado Renyah Gurih Oleh-Oleh Jawa',
      ],
      priceRange: [28000, 185000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1555396273-367ea4eb4db5?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Kemasan Reguler (135g)', 'Kemasan Jumbo (250g)', 'Paket Bundling 3 Pcs'],
      sizeOptions: ['Level Pedas Sedang', 'Level Pedas Ekstra'],
    },
    shp_vendor_011: {
      shopName: 'Glow & Co Skincare',
      categorySubId: 'cat_sub_skincare_serum',
      itemKeywords: [
        'Glow & Co Niacinamide 10% + Zinc 1% Brightening Booster Serum 30ml',
        'Glow & Co Hyaluronic Acid Multi-Complex Hydrating Plump Serum',
        'Glow & Co Centella Asiatica Calming Soothing Gel Moisturizer 50g',
        'Glow & Co Watery UV Sunscreen Gel SPF 50+ PA++++ Non-Greasy No Whitecast',
        'Glow & Co Gentle Low pH Amino Acid Facial Cleanser Foaming Wash',
        'Glow & Co Retinol Encapsulated 1% Anti-Aging Night Renewal Serum',
        'Glow & Co AHA BHA PHA Peeling Solution Exfoliating Toner 100ml',
        'Glow & Co Ceramide Barrier Repair Cream 5x Moisture Lock Formula',
        'Glow & Co Vitamin C 15% Ethyl Ascorbic Acid Dark Spot Corrector',
        'Glow & Co Tea Tree Salicylic Acid Acne Spot Gel Treatment 15ml',
        'Glow & Co Lip Sleep Mask Berry Extract Hydrating Lip Treatment',
        'Glow & Co Sheet Mask Biodegradable Tencel 5-Pack Hydration Brightening',
        'Glow & Co Micellar Cleansing Water Calming Rose Extract 300ml',
        'Glow & Co Under-Eye Cream Caffeine + Peptide Dark Circle Eraser',
        'Glow & Co Body Lotion Niacinamide Glowing Skin UV Filter 250ml',
        'Glow & Co Scalp Purifying Scrub Salicylic Acid Anti-Dandruff 150g',
      ],
      priceRange: [55000, 249000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1556228720-195a672e8a03?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1522337360788-8b13dee7a37e?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Botol Pipet 20ml', 'Botol Pipet 30ml', 'Pump 50ml'],
      sizeOptions: ['All Skin Types', 'Sensitive Skin Safe', 'Acne Prone Safe'],
    },
    shp_vendor_012: {
      shopName: 'Somethinc Beauty Corner',
      categorySubId: 'cat_sub_makeup_cushion',
      itemKeywords: [
        'Somethinc Hooman Breathable UV Cushion SPF 35 PA++++ Matte Finish',
        'Somethinc Copy Paste Breathable Mesh Cushion SPF 33 Glowing Finish',
        'Somethinc 5% Niacinamide + Moisture Sabi Beet Brightening Serum',
        'Somethinc Holyshield! UV Watery Sunscreen Gel SPF 50+ PA++++',
        'Somethinc Calm Down! Skinpair Barrier Moisturizer 30ml Calming',
        'Somethinc Forever Stay Waterproof Liquid Eyeliner Intense Black',
        'Somethinc Tipsy Lip Plumper Tint Glossy Stain Pigmented Formula',
        'Somethinc Brow Wiz Micro Eyebrow Pencil Natural Precision',
        'Somethinc Under Control HD Blur Loose Powder Oil Control 16 Jam',
        'Somethinc Checkmatte Transferproof Lipstick Velvet Matte Finish',
        'Somethinc Game Changer Tripeptide Eye Concentrate Gel',
        'Somethinc Ceramic Skin Saviour Moisturizer Gel Anti-Aging 50ml',
        'Somethinc Level 1% Encapsulated Retinol Serum Gentle Renewal',
        'Somethinc Diamond Phyto Stem Cell Illuminating Glowing Serum',
        'Somethinc Setting Spray Makeup Lock 24 Jam Anti Luntur 100ml',
        'Somethinc Cleansing Balm Omega Butter Makeup Melting Cleanser',
      ],
      priceRange: [69000, 289000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1522335789203-aabd1fc54bc9?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1596462502278-27bfdc403348?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Shade 01 Bijoux', 'Shade 02 Butter', 'Shade 03 Coco', 'Shade 04 Sand'],
      sizeOptions: ['Full Size Case + Isi', 'Refill Only'],
    },
    shp_vendor_013: {
      shopName: 'Kayu Jati Jepara Living',
      categorySubId: 'cat_sub_mebel_jati',
      itemKeywords: [
        'Meja Makan Kayu Jati Solid 6 Kursi Scandinavian Minimalis Jepara',
        'Tempat Tidur Dipan Minimalis Jati Perhutani King Size 180x200cm',
        'Lemari Pakaian 3 Pintu Sliding Kayu Jati Finishing Melamine Natural',
        'Meja Kerja Laptop Scandinavian Jati Solid 2 Laci Aesthetic WFH',
        'Kursi Santai Armchair Retro Kayu Jati Busa Tebal Kain Linen',
        'Rak Buku Display 4 Susun Kayu Jati Minimalis Modern Kokoh',
        'Meja TV Credenza Minimalis Jati Pintu Anyaman Rotan Alami 160cm',
        'Nakas Meja Samping Tempat Tidur Kayu Jati 2 Laci Minimalis',
        'Set Meja Tamu Coffee Table Bundar Jati Solid Kaki Besi Industrial',
        'Kursi Bar Stool Kayu Jati Putar Dudukan Jok Kulit Asli Tinggi 75cm',
        'Gantungan Baju Standing Coat Rack Kayu Jati Solid 8 Hook Cabang',
        'Cermin Berdiri Standing Mirror Frame Kayu Jati Ukuran 160x50cm',
        'Papan Talenan Kayu Jati Solid Cutting Board Food Grade Organik',
        'Nampan Baki Kayu Jati Handle Logam Tempat Saji Minuman Teh Kopi',
        'Asbak & Kotak Tissue Kayu Jati Ukir Halus Finishing Doff Alami',
        'Kursi Teras Minimalis Kayu Jati Set 2 Kursi + 1 Meja Bundar Taman',
      ],
      priceRange: [150000, 14500000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1538688525198-9b88f6f53126?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Natural Teak Doff', 'Walnut Brown Gloss', 'Bleached Teak Vintage', 'Dark Teak Matte'],
      sizeOptions: ['120x60cm', '160x80cm', '180x200cm (King)', 'Custom Fit'],
    },
    shp_vendor_014: {
      shopName: 'DecoHome Living Minimalist',
      categorySubId: 'cat_sub_dekorasi_kamar',
      itemKeywords: [
        'Lampu Meja Aesthetic Sunset Lamp RGB 16 Warna Remote Control',
        'Cermin Bulat Gantung Tali Kulit Sintetis Frame Logam Gold 50cm',
        'Sprei Katun Jepang Jacquard 180x200cm Bantal Guling Rumbai Elegan',
        'Diffuser Humidifier Aromaterapi Api Mini USB LED Ultrasonik 200ml',
        'Vas Bunga Keramik Nordic Minimalis Bentuk Donat Aesthetic Meja',
        'Karpet Lantai Bulu Rasfur Lembut Tebal Anti-Slip Ukuran 150x200cm',
        'Jam Dinding Minimalis Kayu Scandinavian Silent Movement 30cm',
        'Rak Dinding Tempel Melayang Set 3 Pcs Ambalan Kayu Serbaguna',
        'Lilin Aromaterapi Scented Candle Natural Soy Wax Wangi Relaksasi',
        'Gorden Jendela Blackout Polos Emboss Smokering 12 Lubang 140x220cm',
        'Bantal Sofa Aesthetic Motif Geometris Boho Sarung Bantal 45x45cm',
        'Lampu Tidur Akrilik Custom Kalender & Jam LED Hangat Minimalis',
        'Organizer Makeup Acrylic Putar 360 Derajat Rak Kosmetik Meja Rias',
        'Keranjang Laundry Anyaman Bambu Katun Lipat Tempat Pakaian Kotor',
        'Kotak Penyimpanan Sepatu Transparan Stackable Box Tebal Magnetik',
        'Taplak Meja Makan Linen Katun Motif Kotak Kotak Tassel Rumbai',
      ],
      priceRange: [38000, 489000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1513694203232-719a280e022f?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1513519245088-0e12902e5a38?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Warm White', 'Nordic Cream', 'Rose Gold', 'Matte Black', 'Olive Pastel'],
      sizeOptions: ['Small (30cm)', 'Medium (50cm)', 'Large (150x200cm)'],
    },
    shp_vendor_015: {
      shopName: 'MotoSpeed Racing Parts',
      categorySubId: 'cat_sub_otomotif_helm',
      itemKeywords: [
        'Helm Full Face KYT TT Course Grand Prix SNI DOT Flat Visor Pinlock',
        'Helm Half Face NJS Kairoz Solid Pastel Anti Gores Double Visor',
        'Knalpot Racing Stainless Steel Slip On Header Blue Carbon Look',
        'Oli Mesin Motul 7100 4T 10W-40 100% Synthetic Ester 1 Liter',
        'Shockbreaker Tabung Belakang RCB Racing Boy Adjustable Click 330mm',
        'Master Rem Kiri Kanan RCB Radial Pompa Rem Tabung Pisah Presisi',
        'Intercom Helm Bluetooth FreedConn T-Rex V3 Group Talk 8 Rider 1500m',
        'Sarung Tangan Motor Kulit Touchscreen Protector Knuckle Carbon',
        'Jaket Motor Touring Windproof Waterproof Protector Bahu Siku Punggung',
        'Spion Jalu Stang Bar End CNC Universal Kaca Biru Anti Silau',
        'Busi Iridium Racing Denso Power IU27 Tarikan Enteng Api Fokus',
        'Cover Motor Waterproof Selimut Jas Mantel Pelindung Debu & Hujan',
        'Lampu Tembak LED Laser Gun Mini D2 Dua Warna Kuning Putih Super Terang',
        'Paddock Motor Universal Belakang Standar Tengah Balap Roda Karet',
        'Brake Pad Kampas Rem Keramik Elig Gold Efektif Pakem Tahan Panas',
        'Phone Holder Motor Aluminium CNC Stang Kokoh Anti Guncang Spion',
      ],
      priceRange: [45000, 2450000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1558981403-c5f9899a28bc?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1568772585407-9361f9bf3a87?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Glossy Black', 'Matte Carbon', 'Red Racing', 'Titanium Blue', 'Titanium Grey'],
      sizeOptions: ['M (57-58cm)', 'L (59-60cm)', 'XL (61-62cm)', 'Universal Plug & Play'],
    },
    shp_vendor_016: {
      shopName: 'HobbyJapan ID Store',
      categorySubId: 'cat_sub_mainan_koleksi',
      itemKeywords: [
        'Bandai RG 1/144 Hi-Nu Gundam Real Grade Original Gunpla Japan',
        'Bandai MG 1/100 Barbatos Gundam Iron-Blooded Orphans Master Grade',
        'Bandai PG 1/60 Unleashed RX-78-2 Gundam Perfect Grade Flagship',
        'Tamiya Mini 4WD Aero Avante AR Chassis Starter Pack Full Tune Up',
        'Tamiya Dinamo Plasma Dash Motor Putaran Tinggi 25.000 RPM Balap',
        'Good Smile Company Nendoroid Anya Forger Spy x Family Original',
        'Action Figure Luffy Gear 5 Sun God Nika One Piece Battle Pose 22cm',
        'Tomica Limited Vintage Neo Diecast Mobil Nissan Skyline GT-R R34',
        'Hot Wheels Premium Boulevard Series Porsche 911 GT3 RS Metal Real Riders',
        'Nipper Tang Pemotong Gunpla Single Blade Ultra Thin GodHand Style',
        'Gundam Marker Pouring Panel Line Pen Hitam Abu Coklat Bandai Asli',
        'Display Box Akrilik LED Transparan Action Figure Dustproof Bertingkat',
        'Tamiya Kikir Diamond File Set 3 Pcs Alat Rakit Model Kit Presisi',
        'Tamiya Masking Tape Kertas Presisi 6mm 10mm 18mm Cat Model Kit',
        'Action Base 5 Clear Stand Penyangga Gunpla Skala 1/144 Bandai',
        'Kotak Penyimpanan Tamiya Pit Box 2 Tingkat Tempat Part & Perkakas',
      ],
      priceRange: [35000, 3950000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1563089145-599997674d42?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1607604276583-eef5d076aa5f?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Original Box Kit', 'Special Coating Edition', 'Clear Color Limited'],
      sizeOptions: ['Skala 1/144 (RG/HG)', 'Skala 1/100 (MG)', 'Skala 1/60 (PG)'],
    },
    shp_vendor_017: {
      shopName: 'ProSports Activewear',
      categorySubId: 'cat_sub_olahraga_fitness',
      itemKeywords: [
        'Running Jersey Dry-Fit Quick Dry Breathable Reflective Night Run',
        'Celana Lari Pria 2-in-1 Compression Liner Kantong HP Anti Guncang',
        'Matras Yoga TPE Eco-Friendly Tebal 8mm Garis Posisi Anti Slip',
        'Resistance Band Set 5 Level Karet Latihan Otot Gym Pull Up Fitness',
        'Dumbbell Neoprene Set 2 Pcs Barbel Latihan Tangan 3kg Anti Karat',
        'Botol Minum Shaker Gym 700ml Blender Ball Stainless BPA Free',
        'Smart Jump Rope Tali Skipping Digital Counter Pengukur Kalori Terbakar',
        'Foam Roller Grid Trigger Point Alat Pijat Terapi Otot Kaku Pegal',
        'Wrist Wraps Gym Pelindung Pergelangan Tangan Angkat Beban Powerlifting',
        'Tas Gym Duffle Bag Travel Waterproof Kompartemen Sepatu Khusus',
        'Sport Bra High Support Wanita Running Fitness Push Up Shockproof',
        'Legging Sport Wanita Highwaist Seamless Bahan Spandex Elastis Tebal',
        'Handuk Olahraga Microfiber Cepat Kering Antibakteri 40x80cm Compact',
        'Kacamata Olahraga Polarized UV400 Sepeda Lari Anti Silau Angin',
        'Grip Strength Trainer Handgrip Penguat Otot Jari Tangan Adjustable 10-60kg',
        'Armband Kantong HP Lari Touchscreen Tahan Keringat Universal 6.8 Inch',
      ],
      priceRange: [39000, 589000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1517838277536-f5f99be501cd?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1517836357463-d25dfeac3438?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Neon Lime', 'Shadow Black', 'Cobalt Blue', 'Coral Pink', 'Charcoal Heather'],
      sizeOptions: ['S', 'M', 'L', 'XL', 'XXL'],
    },
    shp_vendor_018: {
      shopName: 'Bali Harmony Art & Craft',
      categorySubId: 'cat_sub_kerajinan_etnik',
      itemKeywords: [
        'Dupa Aromaterapi Bali Asli Wangi Cendana Melati Relaksasi 100 Stick',
        'Minyak Atsiri Essential Oil Pure 100% Lemongrass Sereh Wangi Diffuser',
        'Tas Rotan Bali Bulat Anyaman Ata Ketak Motif Bintang Handle Kulit Asli',
        'Patung Kucing Kayu Suar Pahat Tangan Khas Ubud Bali Set 3 Pcs',
        'Lukisan Kanvas Ubud Pemandangan Terasering Sawah Tepi Danau 80x60cm',
        'Kipas Tangan Cendana Wangi Asli Ukir Renda Tradisional Tari Bali',
        'Tempat Lilin Mangkuk Batok Kelapa Ukir Kayu Motif Etnik Lilin Kedelai',
        'Kain Pantai Sarung Bali Motif Bunga Kamboja Frangipani Halus 170x115cm',
        'Garam Mandi Bath Salt Herbal Bali Laut Kusamba Spa Aromaterapi 250g',
        'Lulur Tradisional Bali Scrub Kopi Coklat Organik Pencerah Kulit 200g',
        'Mangkok Kayu Jati Set Sendok Garpu Kerajinan Handmade Food Grade',
        'Papan Selancar Mini Kayu Dekorasi Hiasan Dinding Tulisan Bali Sunset',
        'Gelang Tali Tridatu Khas Bali Asli 3 Benang Pemberkatan Simbol Suci',
        'Lonceng Angin Bambu Tabung Nada Merdu Suara Alam Halaman Teras',
        'Topeng Kayu Barong Bali Ukir Cat Emas Hiasan Dinding Ruang Tamu',
        'Piring Anyaman Rotan Piring Saji Buah dan Makanan Etnik Tradisional',
      ],
      priceRange: [15000, 650000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1579783902614-a3fb3927b675?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1537996194471-e657df975ab4?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Natural Bamboo', 'Sandalwood Golden', 'Rustic Terracotta', 'Handpainted Vibrant'],
      sizeOptions: ['Small', 'Medium (Diameter 20cm)', 'Large (80x60cm)'],
    },
    shp_vendor_019: {
      shopName: 'CameraPro & Drone Center',
      categorySubId: 'cat_sub_kamera_drone',
      itemKeywords: [
        'Sony Alpha 7 IV Full-Frame Mirrorless Camera Body Only 33MP 4K60p',
        'Sony FE 24-70mm f/2.8 GM II Lensa Zoom Flagship G Master',
        'DJI Mini 4 Pro Drone Fly More Combo Plus 4K HDR Omni Obstacle Sensing',
        'DJI Osmo Pocket 3 Gimbal Camera 1-inch CMOS Sensor 4K 120fps Vlog',
        'Fujifilm X-T5 Mirrorless Camera Body 40.2MP X-Trans Sensor 5-Axis IBIS',
        'Canon EOS R6 Mark II Mirrorless Camera Kit RF 24-105mm IS STM',
        'Zhiyun Crane 4 Gimbal Stabilizer 3-Axis Kamera DSLR Mirrorless',
        'SanDisk Extreme Pro SDXC UHS-II V90 128GB Memory Card 300MB/s 8K',
        'Godox V1 Flash Speedlite TTL Round Head Li-ion Battery Kamera Sony/Canon',
        'SmallRig Universal Cage Rig Kamera dengan Wooden Handle & Cold Shoe',
        'Rode VideoMic NTG On-Camera Shotgun Microphone High Directional',
        'Peak Design Everyday Backpack 20L V2 Tas Kamera Laptop Waterproof',
        'K&F Concept Variable ND2-ND400 Filter Lensa Kamera 67mm 72mm 77mm 82mm',
        'Baterai Kamera Sony NP-FZ100 Original Rechargeable Battery 2280mAh',
        'Cleaning Kit Kamera Sensor Swab Blower Lens Pen Lengkap 12-in-1',
        'Tripod Kamera Serat Karbon Carbon Fiber Ringan Kuat Ball Head Arca-Swiss',
      ],
      priceRange: [180000, 36999000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1516035069371-29a1b244cc32?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1471341971476-ae15ff5dd4ea?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Matte Black Body', 'Vintage Silver Black', 'Space Grey Titanium'],
      sizeOptions: ['Body Only', 'Kit Lens 24-70mm', 'Fly More Combo Plus'],
    },
    shp_vendor_020: {
      shopName: 'Organic Farm Kitchen',
      categorySubId: 'cat_sub_organik',
      itemKeywords: [
        'Madu Hutan Liar Murni Asli Organik Sumbawa 500ml Tanpa Campuran Gula',
        'Beras Merah Organik Pulen Bebas Pestisida Bersertifikasi Kemasan 2kg',
        'Chia Seeds Organik Mexico Grade A Superfood Kemasan Jar Kaca 250g',
        'Rolled Oats Organik Australia Whole Grain Sarapan Sehat Serat Tinggi 500g',
        'Extra Virgin Olive Oil Minyak Zaitun Murni Cold Pressed First Harvest 500ml',
        'Granola Artisan Roasted Almond Coklat Kismis Madu Sehat 300g Crunchy',
        'Minyak Kelapa Murni Virgin Coconut Oil (VCO) Cold Pressed Herbal 500ml',
        'Gula Kelapa Semut Organik Low GI Pemanis Alami Pengganti Gula Pasir 500g',
        'Himalayan Pink Salt Garam Kristal Himalaya Murni Alami 500g Jar',
        'Kacang Almond Panggang Roasted Almond Kupas Renyah Gurih Unsalted 250g',
        'Cuka Apel Organik Raw Apple Cider Vinegar with Mother Probiotik 500ml',
        'Matcha Bubuk Murni Uji Kyoto Ceremonial Grade Bebas Gula 100g Jar',
        'Quinoa Putih Organik Peru Protein Nabati Lengkap Bebas Gluten 500g',
        'Selai Kacang Tanah Alami Peanut Butter 100% Roasted Peanuts Tanpa Gula 350g',
        'Teh Bunga Telang Kering Organik Butterfly Pea Tea Pewarna Alami 50g',
        'Cacao Nibs Organik Biji Kakao Murni Fermentasi Antioksidan Tinggi 200g',
      ],
      priceRange: [32000, 245000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1610832958506-aa56368176cf?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1542838132-92c53300491e?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Kemasan Pouch 250g', 'Kemasan Jar Kaca 500g', 'Kemasan Ekonomis 1kg'],
      sizeOptions: ['Raw Unprocessed', 'Organic Certified', 'Gluten Free'],
    },
    shp_vendor_021: {
      shopName: 'LittleJoy Baby & Kids',
      categorySubId: 'cat_sub_baju_bayi',
      itemKeywords: [
        'Jumper Bayi Katun Bambu Organic Bamboo Cotton Lembut Adem Newborn',
        'Baju Tidur Bayi Sleepsuit Tutup Kaki Two-Way Zipper Praktis Anti Jepit',
        'Stroller Bayi Lipat Otomatis Auto Fold Cabin Size Ringan Kuat 5.8kg',
        'Botol Susu Bayi Anti-Kolik PPSU Leher Lebar Dot Lembut Seperti ASI 240ml',
        'Gendongan Bayi Hipseat Ergonomis M-Shape 3-in-1 Bahan Breathable Mesh',
        'Perlak Bayi Waterproof Alas Ompol Katun Organik Lembut Cuci Ulang',
        'Baby Bouncer Ayunan Kursi Goyang Bayi Otomatis Musik & Timer Getar',
        'Handuk Bayi Microfiber Bulu Lembut Ekstra Serap Ukuran Besar 70x140cm',
        'Bedong Bayi Instan Katun Resleting Swaddle Wrap Mencegah Kaget Tidur',
        'Baby Walker 2-in-1 Alat Belajar Jalan Bayi dengan Mainan Edukasi Musik',
        'Pompa ASI Elektrik Double Pump Wireless Handsfree 9 Level Pijat & Hisap',
        'Sterilizer Botol Susu Bayi UV LED Pengering & Penyimpan Bebas Bakteri',
        'Teether Bayi Silikon BPA Free Gigitan Bayi Buah Mudah Digenggam',
        'Piring Mangkok Silikon Bayi Suction Nempel Meja Sendok Garpu Sensor Panas',
        'Baby Bath Tub Bak Mandi Bayi Lipat dengan Bantal Dudukan Sensor Suhu',
        'Tas Diaper Bag Ransel Perlengkapan Bayi Kompartemen Botol Susu Foil Panas',
      ],
      priceRange: [38000, 1850000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1515488042361-ee00e0ddd4e4?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1522771739844-6a9f6d5f14af?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Cloud Blue', 'Soft Peach', 'Sage Green', 'Warm Grey', 'Cream Beige'],
      sizeOptions: ['0-3 Bulan', '3-6 Bulan', '6-12 Bulan', '1-3 Tahun'],
    },
    shp_vendor_022: {
      shopName: 'Pustaka Literasi Bookstore',
      categorySubId: 'cat_sub_buku_bestseller',
      itemKeywords: [
        'Buku Atomic Habits - James Clear Terjemahan Bahasa Indonesia Resmi',
        'Buku Filosofi Teras - Henry Manampiring Best Seller Stoisisme',
        'Buku Psychology of Money - Morgan Housel Pelajaran Abadi Kekayaan',
        'Novel Laut Bercerita - Leila S. Chudori Hardcover Edisi Khusus Kolektor',
        'Novel Cantik Itu Luka - Eka Kurniawan Edisi 20 Tahun Klasik Sastra',
        'Buku Berani Tidak Disukai - Ichiro Kishimi & Fumitake Koga Psikologi Adler',
        'Buku Clean Code: A Handbook of Agile Software Craftsmanship - Robert Martin',
        'Buku System Design Interview: An Insider Guide - Alex Xu Programming',
        'Buku Designing Data-Intensive Applications - Martin Kleppmann OReilly',
        'Novel Bumi Manusia - Pramoedya Ananta Toer Tetralogi Buru Buku 1',
        'Buku Sapiens: Riwayat Singkat Umat Manusia - Yuval Noah Harari Grafis',
        'Buku Deep Work: Rules for Focused Success - Cal Newport Produktivitas',
        'Buku Show Your Work! - Austin Kleon 10 Cara Memamerkan Karya Kreatifmu',
        'Journal Diary Hardcover Notebook Grid Dotted Kertas Tebal 100gsm Ribbon',
        'Pembatas Buku Logam Kuningan Ukir Klasik Antik Vintage Bookmark',
        'Book Stand Penyangga Buku Kayu Adjustable 5 Sudut Membaca Ergonomis',
      ],
      priceRange: [45000, 480000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1512820790803-83ca734da794?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1457369804613-52c61a468e7d?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Softcover Original', 'Hardcover Collector Edition', 'Bundle Edisi Lengkap'],
      sizeOptions: ['Bahasa Indonesia', 'Original English Import'],
    },
    shp_vendor_023: {
      shopName: 'Rendang Minang Asli Payakumbuh',
      categorySubId: 'cat_sub_lauk_siapsaji',
      itemKeywords: [
        'Rendang Daging Sapi Payakumbuh Asli 500g Masak Kayu Bakar Vacuum Retort',
        'Rendang Paru Sapi Gurih Renyah Khas Minang 250g Siap Saji Tahan Lama',
        'Rendang Ayam Kampung Empuk Bumbu Rempah Pekat Tradisional 500g',
        'Rendang Telur Kering Crispy Gurih Khas Payakumbuh Cemilan Lauk 200g',
        'Rendang Jengkol Gurih Empuk Tidak Bau Rempah Minangkabau Asli 300g',
        'Dendeng Batokok Daging Sapi Sambal Lado Mudo Ijo Pedas Gurih 350g',
        'Dendeng Balado Kering Crispy Sambal Merah Asli Padang Renyah 250g',
        'Gulai Tunjang Kikil Sapi Minang Bumbu Kuning Santan Kental 400g',
        'Bumbu Rendang Pasta Siap Pakai Rempah Segar Khas Padang 250g',
        'Bumbu Gulai Cincang Daging Padang Asli Rempah Komplit Praktis 200g',
        'Sambal Ijo Padang Asli Minyak Kelapa Gurih Pedas Pas Botol 200g',
        'Sambal Balado Merah Minang Tradisional Tomat Merah Gurih 200g',
        'Kerupuk Kulit Jangek Sapi Padang Asli Renyah Gurih Kemasan 100g',
        'Karak Kaliang Kerupuk Angka 8 Kuning Renyah Khas Bukittinggi 250g',
        'Dakak-Dakak Ubi Kayu Renyah Bumbu Kuning Khas Minangkabau 250g',
        'Kopi Bubuk Tradisional Bukittinggi Robusta Minang Sangrai Kuali 250g',
      ],
      priceRange: [25000, 265000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1544025162-d76694265947?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1504674900247-0877df9cc836?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Kemasan Retort Pouch 250g', 'Kemasan Retort Pouch 500g', 'Box Hadiah Besek Bambu'],
      sizeOptions: ['Pedas Tradisional Asli', 'Pedas Sedang (Kids Friendly)'],
    },
    shp_vendor_024: {
      shopName: 'Nabila Voal Scarf Premium',
      categorySubId: 'cat_sub_hijab_voal',
      itemKeywords: [
        'Nabila Hijab Voal Ultrafine Motif Heritage Monogram Lasercut 115x115cm',
        'Nabila Hijab Voal Silk Shimmer Glowing Exclusive Lebaran Series',
        'Nabila Scarf Motif Flora Nusantara Watercolor Painting Soft Voal',
        'Nabila Hijab Polos Paris Premium Tegak di Dahi Ironless Bahan Adem',
        'Nabila Pashmina Ceruty Babydoll Armani Silk Flowy Mudah Dibentuk',
        'Nabila Hijab Instan Jersey Premium Meleyot Simple Sehari-hari',
        'Nabila Brooch Bros Magnet Hijab Mutiara Korea Mewah Tanpa Merusak Kain',
        'Nabila Jarum Pentul Anti Karat Tajam Premium Box Isi 80 Pcs',
        'Nabila Inner Hijab Bandana Silang Anti Budeg Rajut Lembut Elastis',
        'Nabila Scarf Ring Cincin Ring Jilbab Logam Gold Silver Elegan',
        'Nabila Scrunchie Ikat Rambut Kain Silk Lembut Bikin Cepol Bervolume',
        'Nabila Hijab Sport Bergo Olahraga Spandex Dry Fit Menutup Dada',
        'Nabila Gift Box Hampers Hijab Exclusive Kartu Ucapan Pita Satin',
        'Nabila Semprotan Hijab Pelicin & Pewangi Anti Kusut Tahan Lama 250ml',
        'Nabila Manset Tangan Cincin Jempol Sambung Renda Katun Rayon Adem',
        'Nabila Masker Kain 3 Lapis Motif Senada Hijab Tali Headloop Nyaman',
      ],
      priceRange: [25000, 249000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1609357605129-26f69add5d6e?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1483985988355-763728e1935b?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Emerald Green', 'Blush Mauve', 'Champagne Nude', 'Navy Royale', 'Terracotta Brown'],
      sizeOptions: ['115 x 115 cm', '120 x 120 cm (Syar’i)', '180 x 75 cm (Pashmina)'],
    },
    shp_vendor_025: {
      shopName: 'Smartwatch Universe',
      categorySubId: 'cat_sub_smartwatch',
      itemKeywords: [
        'Garmin Forerunner 265 GPS Running Smartwatch AMOLED Touchscreen',
        'Amazfit GTR 4 Smartwatch Classic Business 14-Day Battery Dual GPS',
        'Xiaomi Smart Band 8 Pro AMOLED 1.74 Inch GPS Fitness Tracker 5ATM',
        'Huawei Watch GT 4 46mm Smartwatch TruSeen 5.5+ PPG Sensor Detak Jantung',
        'Strap Tali Jam Tangan Apple Watch Ultra Titanium Mesh Band 49mm',
        'Strap Jam Kulit Sapi Asli Quick Release 20mm 22mm Jahit Tangan Klasik',
        'Strap Silikon Sport Breathable Berpori Jam Garmin Amazfit Huawei 22mm',
        'Tempered Glass Smartwatch 3D Curved Screen Protector 42mm 46mm 49mm',
        'Kabel Charger Magnetik USB Smartwatch Garmin Fenix Forerunner 1 Meter',
        'Docking Charger Stand Nirkabel Smartwatch Aluminium Meja Kerja',
        'Case Bumper Pelindung Smartwatch PC Hard Case + Kaca Tempered Glass',
        'Strap Nylon Trail Loop Ringan Nyaman Tidur Velcro Kuat 20mm 22mm',
        'Sensor Detak Jantung Dada Heart Rate Monitor Chest Strap Bluetooth ANT+',
        'Pelindung Bezel Ring Tachymeter Logam Jam Smartwatch Klasik Gaya Mewah',
        'Kotak Penyimpanan Jam Tangan Organizer Box Kulit 6 Slot Kaca Transparan',
        'Alat Pembuka Pengecil Rantai Jam Tangan Pin Remover Watchmaker Tool',
      ],
      priceRange: [35000, 7499000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1508685096489-7aacd43bd3b1?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1523275335684-37898b6baf30?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Black Titanium', 'Silver Steel', 'Midnight Blue', 'Orange Sport'],
      sizeOptions: ['20mm Universal', '22mm Universal', '45mm/49mm Apple Watch'],
    },
    shp_vendor_026: {
      shopName: 'TeaNature Artisan Blends',
      categorySubId: 'cat_sub_teh_herbal',
      itemKeywords: [
        'Teh Putih Silver Needle Jawa Barat Organik Pucuk Jarum Antioksidan 50g',
        'Chamomile Loose Flower Tea Bunga Chamomile Murni Kering Relaksasi 50g',
        'Teh Bunga Telang Kering Organik Lavender Mint Biru Alami 60g Jar',
        'Earl Grey Artisan Tea Teh Hitam Minyak Bergamot Asli Harum Mewah 100g',
        'Jasmine Blossom Green Tea Teh Hijau Melati Alami Wangi Tradisional 100g',
        'Peppermint Leaf Pure Herbal Tea Daun Pepermin Kering Dingin Segar 50g',
        'Rose Buds Tea Kuntum Bunga Mawar Merah Kering Pencerah Kulit 50g',
        'Sleeping Beauty Artisan Blend (Chamomile, Lavender, Valerian, Stevia) 70g',
        'Detox & Slimming Herbal Blend (Senna, Green Tea, Lemongrass, Ginger) 80g',
        'Teko Seduh Teh Kaca Borosilikat 600ml dengan Infuser Stainless Tahan Panas',
        'Cangkir Teh Kaca Double Wall 250ml Isolasi Panas Dingin Aesthetic',
        'Saringan Teh Stainless Steel Mesh Bola Rantai Pengait Cangkir Mug',
        'Kantong Teh Celup Kosong Food Grade Drawstring Filter Bag Isi 100 Pcs',
        'Sendok Takar Teh Kayu Jati Alami Pahat Sendok Daun Teh Estetik',
        'Madu Randu Asli Pure Raw Honey Teman Seduh Teh Hangat Botol 250ml',
        'Gula Batu Kristal Alami Pemanis Teh Tradisional Khas Solo 500g',
      ],
      priceRange: [25000, 320000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1576092768241-dec231879fc3?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1544787219-7f47ccb76574?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Kemasan Pouch 50g', 'Kemasan Tin Can Kaleng 100g', 'Gift Box Set 4 Varian'],
      sizeOptions: ['Loose Leaf (Daun Utuh)', 'Tea Bag Isi 20 Pyramid Sachet'],
    },
    shp_vendor_027: {
      shopName: 'Garut Leather Atelier',
      categorySubId: 'cat_sub_kulit_pria',
      itemKeywords: [
        'Jaket Kulit Domba Asli Garut Model Bomber Aviator Kerah Bulu Lembut',
        'Jaket Kulit Pria Rider Biker Style Kulit Sapi Tebal Resleting YKK',
        'Dompet Pria Kulit Sapi Asli Nabati (Vegtan Leather) Bifold Handmade Garut',
        'Dompet Kartu Card Holder Slim Minimalis Kulit Asli Slot Uang Kertas',
        'Tas Ransel Laptop Kulit Asli Sapi Pull Up Vintage Kapasitas 15.6 Inch',
        'Tas Selempang Pria Kulit Asli Messenger Bag Kantor Elegan Awet',
        'Ikat Pinggang Sabuk Kulit Sapi Selapis Tebal 4mm Kepala Gesper Stainless',
        'Sarung Tangan Motor Kulit Asli Garut Lembut Nyaman Tidak Panas',
        'Gantungan Kunci Mobil Kulit Asli Dompet STNK Remote Keyless Anti Hilang',
        'Pouch Clutch Bag Tangan Pria Kulit Sapi Asli Handle Grip Resleting Ganda',
        'Sepatu Loafer Kulit Asli Sapi Nabati Sol Kulit Handmade Pria Elegan',
        'Leather Balm Krim Perawatan Pelembab Pembersih Kulit Asli 100g Organik',
        'Mousepad Kulit Asli Meja Kerja Leather Deskmat 25x20cm Anti Gores',
        'Strap Kamera DSLR Mirrorless Kulit Sapi Asli Kuat Nyaman di Leher',
        'Gelang Kulit Pria Anyaman Handmade Hook Magnetik Stainless Steel',
        'Cover Buku Binder Kulit Asli A5 Refillable Planner Diary Organizer',
      ],
      priceRange: [45000, 1850000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1553062407-98eeb64c6a62?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1548036328-c9fa89d128fa?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Crazy Horse Brown', 'Havana Tan', 'Classic Black', 'Vintage Mahogany'],
      sizeOptions: ['S', 'M', 'L', 'XL', 'Standard All Size'],
    },
    shp_vendor_028: {
      shopName: 'PawPals Pet Care Store',
      categorySubId: 'cat_sub_makanan_hewan',
      itemKeywords: [
        'Royal Canin Kitten Makanan Kering Kucing Anak Formula Nutrisi 2kg',
        'Pro Plan Adult Dog Makanan Anjing Dewasa Sensitive Skin Salmon 2.5kg',
        'Whiskas Pouch Makanan Basah Kucing Wet Food Aneka Rasa 85g 12 Pcs',
        'Pasir Kucing Tofu Clumping Cat Litter Wangi Kopi Green Tea Gumpal 7L',
        'Vitamin Kucing & Anjing Nutri-Plus Gel Suplemen Energi & Nafsu Makan 120g',
        'Shampoo Kucing & Anjing Anti Kutu Jamur Medicated Herbal 250ml Wangi',
        'Tempat Tidur Kucing Bantal Bulu Donat Empuk Hangat Diameter 50cm',
        'Tempat Makan Kucing Otomatis Auto Feeder Timer & Kamera WiFi 4L',
        'Dispenser Minum Kucing Water Fountain Filter Karbon Aktif Hening 2.5L',
        'Mainan Kucing Tiang Cakaran Cat Scratching Tree Sisal Bertingkat',
        'Sisir Bulu Kucing Grooming Slicker Brush Otomatis Bersihkan Bulu Mati',
        'Pet Carrier Tas Astronot Kucing Ransel Transparan Ventilasi Udara',
        'Gunting Kuku Kucing & Anjing dengan Lampu LED Presisi Anti Berdarah',
        'Kandang Kucing Lipat 2 Tingkat Besi Tebal Roda Portable 60x45x90cm',
        'Snack Creamy Treats Kucing Ciao Churu Camilan Cair Lezat Isi 20 Pcs',
        'Tali Tuntun Anjing & Kucing Harness Rompi Dada Reflektif Anti Tercekik',
      ],
      priceRange: [18000, 689000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1583511655857-d19b40a7a54e?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1548767797-d8c844163c4c?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Baby Blue', 'Pastel Pink', 'Grey Charcoal', 'Warm Yellow'],
      sizeOptions: ['Kemasan 1kg', 'Kemasan 2.5kg', 'Kemasan 7 Liter (Pasir)'],
    },
    shp_vendor_029: {
      shopName: 'Atelier Parfum Indonesia',
      categorySubId: 'cat_sub_parfum_artisan',
      itemKeywords: [
        'Atelier Extrait de Parfum - Smoky Vanilla & Bourbon Woods 50ml Long Lasting',
        'Atelier Extrait de Parfum - Bergamot & Sea Salt Breeze Fresh Summer 50ml',
        'Atelier Extrait de Parfum - Oud Rose & Amber Saffron Royale Unisex 50ml',
        'Atelier Extrait de Parfum - Roasted Coffee & Warm Caramel Gourmand 50ml',
        'Atelier Extrait de Parfum - Santal 33 Style Sandalwood & Cardamom 50ml',
        'Atelier Extrait de Parfum - White Jasmine & Peach Nectar Sweet Floral 50ml',
        'Atelier Discovery Set 5 Varian Travel Size 5ml x 5 Box Eksklusif',
        'Atelier Solid Perfume Parfum Padat Saku Alami Beeswax Travel Friendly 15g',
        'Atelier Reed Diffuser Aromaterapi Stik Rotan Ruangan Mewah Hotel 150ml',
        'Atelier Linen & Room Spray Semprotan Pengharum Kamar Tidur & Bantal 250ml',
        'Atelier Body Wash Perfumed Wangi Tahan Lama Niacinamide Glowing 300ml',
        'Atelier Hand Cream Shea Butter Wangi Mewah Lembutkan Kulit Kering 50ml',
        'Atelier Hair Mist Parfume Rambut Keratin Shine UV Protection 60ml',
        'Atelier Car Fragrance Parfum Mobil Jepit AC Desain Logam Minimalis Mewah',
        'Atelier Scented Soy Candle Lilin Aromaterapi Wadah Keramik Aesthetic 200g',
        'Atelier Botol Atomizer Parfum Portabel Travel Isi Ulang Mini 5ml Logam',
      ],
      priceRange: [45000, 489000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1592945403244-b3fbafd7f539?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1547887537-6158d64c35b3?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['Botol Kaca Hitam Matte 50ml', 'Botol Kaca Bening Gold 50ml', 'Discovery Set 5x5ml'],
      sizeOptions: ['50ml Extrait (30% Konsentrasi)', '100ml Eau de Parfum'],
    },
    shp_vendor_030: {
      shopName: 'Lumina Smart Home & Lighting',
      categorySubId: 'cat_sub_smarthome',
      itemKeywords: [
        'Lumina Smart LED Bulb 12W RGB 16 Juta Warna WiFi Voice Control Alexa Google',
        'Lumina Smart Light Strip LED 5 Meter Musik Sync RGBIC Tempel Dinding Meja',
        'Lumina Smart Wall Switch Saklar Sentuh Pintar 1/2/3 Gang WiFi Kaca Tempered',
        'Lumina Smart Plug Socket Colokan Listrik Pintar Pengukur Daya Energi Watt',
        'Lumina Smart IR Remote Universal Pengendali AC TV Kipas dari Smartphone',
        'Lumina Smart Motion Sensor Sensor Gerak PIR Nirkabel Otomatis Nyala Lampu',
        'Lumina Smart Door Window Sensor Sensor Pintu Jendela Keamanan Rumah',
        'Lumina Smart CCTV IP Camera 2K 360 Derajat Night Vision Audio 2 Arah AI',
        'Lumina Smart Door Lock Kunci Pintu Digital Sidik Jari Password Kartu RFID',
        'Lumina Smart Ceiling Light Lampu Plafon Bundar Dimmable 24W Warm to Cold',
        'Lumina Smart Star Projector Lampu Proyektor Bintang Galaksi Nebula Kamar',
        'Lumina Smart Extension Power Strip 4 Colokan + 4 USB Fast Charge Timer',
        'Lumina Smart Curtain Motor Pembuka Gorden Otomatis Sensor Sinar Matahari',
        'Lumina Smart Smoke Detector Sensor Pendeteksi Asap Kebakaran Alarm Keras',
        'Lumina Smart Aroma Diffuser WiFi Tuya Kontrol Kabut Wangi dari HP 300ml',
        'Lumina Smart Desk Lamp Lampu Belajar LED Mata Nyaman Stepless Dimming',
      ],
      priceRange: [65000, 1850000],
      unsplashImages: [
        'https://images.unsplash.com/photo-1507499739999-097706ad8914?auto=format&fit=crop&w=800&q=80',
        'https://images.unsplash.com/photo-1550751827-4bd374c3f58b?auto=format&fit=crop&w=800&q=80',
      ],
      colorOptions: ['White Minimalist', 'Space Grey Case', 'RGB Dynamic Colors'],
      sizeOptions: ['WiFi 2.4GHz Version', 'Zigbee Gateway Version', 'Matter Ready'],
    },
  };

  for (const [shopId, config] of Object.entries(genericShopConfigs)) {
    if (!result[shopId]) {
      const products: ProductTemplate[] = config.itemKeywords.map((title, index) => {
        const slugPrefix = title
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, '-')
          .replace(/(^-|-$)+/g, '')
          .slice(0, 45);

        const priceBase =
          config.priceRange[0] +
          Math.floor((config.priceRange[1] - config.priceRange[0]) * ((index + 1) / config.itemKeywords.length));
        const roundedPrice = Math.round(priceBase / 1000) * 1000;
        const discountPercent = index % 3 === 0 ? (index % 5) * 5 + 5 : 0;
        const stock = 20 + ((index * 13) % 150);
        const sold = 50 + ((index * 89) % 1800);
        const rating = Number((4.6 + ((index * 7) % 5) * 0.08).toFixed(1));
        const reviews = 15 + ((index * 37) % 350);

        return {
          title,
          slugPrefix: `${slugPrefix}-${shopId.replace('shp_', '')}`,
          categorySubId: config.categorySubId,
          basePrice: roundedPrice,
          discountPercent,
          weightGrams: 150 + ((index * 120) % 1200),
          stock,
          sold,
          rating,
          reviews,
          description: `### ${title}\n\n**Keunggulan & Fitur Utama:**\n- 100% Produk Original dan Berkualitas Tinggi dari **${config.shopName}**.\n- Desain ergonomis, material pilihan tahan lama, dan lolos standar uji mutu ketat.\n- Pengemasan aman berlapis bubble wrap tebal dan kardus pelindung gratis.\n- Garansi resmi dan dukungan layanan purna jual responsif.\n\n*Silakan hubungi admin toko via chat bila memiliki pertanyaan lebih lanjut!*`,
          images: config.unsplashImages,
          variants: config.colorOptions.slice(0, 3).map((col, cIdx) => ({
            color: col,
            size: config.sizeOptions[cIdx % config.sizeOptions.length],
            sku: `${shopId.toUpperCase().slice(4, 10)}-${index + 1}-V${cIdx + 1}`,
            priceOffset: cIdx === 1 ? Math.round(roundedPrice * 0.1) : 0,
            stock: Math.floor(stock / 3),
          })),
        };
      });

      result[shopId] = {
        shopName: config.shopName,
        products,
      };
    }
  }

  return result;
}

// ============================================================================
// 3. HOMEPAGE PROMOTIONAL BANNERS
// ============================================================================
export const DEV_BANNERS = [
  {
    id: 'bnr_mega_gadget_fair',
    title: 'Mega Gadget Fair 2026 - Diskon Hingga 50% Brand Ternama',
    imageUrl: 'https://images.unsplash.com/photo-1550745165-9bc0b252726f?auto=format&fit=crop&w=1600&q=80',
    mobileImageUrl: 'https://images.unsplash.com/photo-1550745165-9bc0b252726f?auto=format&fit=crop&w=800&q=80',
    clickUrl: '/shop?category=elektronik-gadget',
    status: BannerStatus.ACTIVE,
    sequence: 1,
    clickCount: 14200,
  },
  {
    id: 'bnr_festival_kopi_nusantara',
    title: 'Festival Kopi Nusantara - Cita Rasa Autentik Petani Lokal Gayo & Toraja',
    imageUrl: 'https://images.unsplash.com/photo-1447933601403-0c6688de566e?auto=format&fit=crop&w=1600&q=80',
    mobileImageUrl: 'https://images.unsplash.com/photo-1447933601403-0c6688de566e?auto=format&fit=crop&w=800&q=80',
    clickUrl: '/shop?category=makanan-minuman-nusantara',
    status: BannerStatus.ACTIVE,
    sequence: 2,
    clickCount: 9850,
  },
  {
    id: 'bnr_fashion_streetwear_fest',
    title: 'Indonesian Streetwear & Local Brands Fest - Tampil Keren Produk Lokal',
    imageUrl: 'https://images.unsplash.com/photo-1441986300917-64674bd600d8?auto=format&fit=crop&w=1600&q=80',
    mobileImageUrl: 'https://images.unsplash.com/photo-1441986300917-64674bd600d8?auto=format&fit=crop&w=800&q=80',
    clickUrl: '/shop?category=fashion-pria',
    status: BannerStatus.ACTIVE,
    sequence: 3,
    clickCount: 8430,
  },
  {
    id: 'bnr_super_skincare_day',
    title: 'Super Beauty & Skincare Day - Halal & BPOM Certified Glowing Series',
    imageUrl: 'https://images.unsplash.com/photo-1522337360788-8b13dee7a37e?auto=format&fit=crop&w=1600&q=80',
    mobileImageUrl: 'https://images.unsplash.com/photo-1522337360788-8b13dee7a37e?auto=format&fit=crop&w=800&q=80',
    clickUrl: '/shop?category=kecantikan-perawatan-diri',
    status: BannerStatus.ACTIVE,
    sequence: 4,
    clickCount: 11200,
  },
  {
    id: 'bnr_scandinavian_home_living',
    title: 'Scandinavian Living & Mebel Jati Jepara - Wujudkan Rumah Impian',
    imageUrl: 'https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=1600&q=80',
    mobileImageUrl: 'https://images.unsplash.com/photo-1618221195710-dd6b41faaea6?auto=format&fit=crop&w=800&q=80',
    clickUrl: '/shop?category=rumah-tangga-furnitur',
    status: BannerStatus.ACTIVE,
    sequence: 5,
    clickCount: 6540,
  },
];

async function main() {
  console.log('🚀 Starting DEV & DEMO Seeding for Product Catalog Service...');

  // 1. Seed Categories & Subcategories
  console.log('📦 Seeding Categories and Subcategories...');
  for (const mainCat of CATEGORIES_DATA) {
    const parent = await prisma.category.upsert({
      where: { id: mainCat.id },
      update: {
        name: mainCat.name,
        slug: mainCat.slug,
        description: mainCat.description,
      },
      create: {
        id: mainCat.id,
        name: mainCat.name,
        slug: mainCat.slug,
        description: mainCat.description,
      },
    });

    for (const subCat of mainCat.subcategories) {
      await prisma.category.upsert({
        where: { id: subCat.id },
        update: {
          name: subCat.name,
          slug: subCat.slug,
          parentId: parent.id,
        },
        create: {
          id: subCat.id,
          name: subCat.name,
          slug: subCat.slug,
          parentId: parent.id,
        },
      });
    }
  }
  console.log('✅ Categories successfully seeded.');

  // 2. Seed Promotional Banners
  console.log('🖼️ Seeding Promotional Carousel Banners...');
  for (const b of DEV_BANNERS) {
    await prisma.banner.upsert({
      where: { id: b.id },
      update: {
        title: b.title,
        imageUrl: b.imageUrl,
        mobileImageUrl: b.mobileImageUrl,
        clickUrl: b.clickUrl,
        status: b.status,
        sequence: b.sequence,
        clickCount: b.clickCount,
      },
      create: {
        id: b.id,
        title: b.title,
        imageUrl: b.imageUrl,
        mobileImageUrl: b.mobileImageUrl,
        clickUrl: b.clickUrl,
        status: b.status,
        sequence: b.sequence,
        clickCount: b.clickCount,
      },
    });
  }
  console.log('✅ Banners successfully seeded.');

  // 3. Seed Products, Product Images, and Product Variants
  const vendorCatalogs = generateCatalogForVendors();
  let totalProductCount = 0;

  console.log('🛍️ Seeding 15-20 realistic products per vendor for all 30 vendors (~500-600 total products)...');

  for (const [shopId, catalog] of Object.entries(vendorCatalogs)) {
    let pIdx = 1;
    for (const prod of catalog.products) {
      const productId = `prd_${shopId.replace('shp_vendor_', 'v')}_${String(pIdx).padStart(3, '0')}`;
      const productSlug = `${prod.slugPrefix}-${productId}`;

      // Build dynamic variant types & Bayesian rating score (2026 Enterprise Standard)
      const colors = [...new Set(prod.variants.map((v) => v.color).filter(Boolean))] as string[];
      const sizes = [...new Set(prod.variants.map((v) => v.size).filter(Boolean))] as string[];
      const isTech = prod.categorySubId?.includes('smartphones') || prod.categorySubId?.includes('laptops') || prod.categorySubId?.includes('audio');
      const variantTypesList: Array<{ name: string; options: string[] }> = [];
      if (colors.length > 0) {
        variantTypesList.push({ name: 'Warna', options: colors });
      }
      if (sizes.length > 0) {
        variantTypesList.push({ name: isTech ? 'Kapasitas' : 'Ukuran', options: sizes });
      }
      const ratingScore = Number((prod.rating * 0.8 + Math.min(prod.reviews / 100, 1.0)).toFixed(2));

      const createdProduct = await prisma.product.upsert({
        where: { slug: productSlug },
        update: {
          name: prod.title,
          description: prod.description,
          price: prod.basePrice,
          stock: prod.stock,
          discountPercent: prod.discountPercent,
          totalSold: prod.sold,
          rating: prod.rating,
          ratingScore,
          reviewCount: prod.reviews,
          categoryId: prod.categorySubId,
          shopId,
          shopName: catalog.shopName,
          weight: prod.weightGrams,
          length: 20,
          width: 15,
          height: 10,
          isActive: true,
          variantTypes: variantTypesList.length > 0 ? (variantTypesList as any) : undefined,
          createdByUserId: shopId === 'shp_vendor_001' ? 'usr_staff_001' : 'usr_vendor_001',
          createdByName: shopId === 'shp_vendor_001' ? 'Fikri Pratama Admin' : 'Vendor Owner',
        },
        create: {
          id: productId,
          name: prod.title,
          slug: productSlug,
          description: prod.description,
          price: prod.basePrice,
          stock: prod.stock,
          discountPercent: prod.discountPercent,
          totalSold: prod.sold,
          rating: prod.rating,
          ratingScore,
          reviewCount: prod.reviews,
          categoryId: prod.categorySubId,
          shopId,
          shopName: catalog.shopName,
          weight: prod.weightGrams,
          length: 20,
          width: 15,
          height: 10,
          isActive: true,
          createdByUserId: shopId === 'shp_vendor_001' ? 'usr_staff_001' : 'usr_vendor_001',
          createdByName: shopId === 'shp_vendor_001' ? 'Fikri Pratama Admin' : 'Vendor Owner',
          variantTypes: variantTypesList.length > 0 ? (variantTypesList as any) : undefined,
        },
      });

      // Images
      let imgIdx = 1;
      for (const imgUrl of prod.images) {
        const imageId = `img_${createdProduct.id}_${imgIdx}`;
        await prisma.productImage.upsert({
          where: { id: imageId },
          update: {
            url: imgUrl,
            publicId: `larisin_products/${createdProduct.id}/img_${imgIdx}`,
          },
          create: {
            id: imageId,
            productId: createdProduct.id,
            url: imgUrl,
            publicId: `larisin_products/${createdProduct.id}/img_${imgIdx}`,
          },
        });
        imgIdx++;
      }

      // Dynamic Variants with JSON attributes (2026 E-Commerce Standard)
      for (const variant of prod.variants) {
        const variantParts = [variant.color, variant.size].filter(Boolean);
        const variantName = variantParts.length > 0 ? variantParts.join(' / ') : 'Default';
        const attributes: Record<string, string> = {};
        if (variant.color) attributes['Warna'] = variant.color;
        if (variant.size) attributes[isTech ? 'Kapasitas' : 'Ukuran'] = variant.size;

        const variantId = `var_${createdProduct.id}_${variant.sku}`;
        await prisma.productVariant.upsert({
          where: { id: variantId },
          update: {
            name: variantName,
            color: variant.color,
            size: variant.size,
            attributes,
            priceOffset: variant.priceOffset,
            stock: variant.stock,
            sku: variant.sku,
          },
          create: {
            id: variantId,
            productId: createdProduct.id,
            name: variantName,
            color: variant.color,
            size: variant.size,
            attributes,
            priceOffset: variant.priceOffset,
            stock: variant.stock,
            sku: variant.sku,
          },
        });
      }

      totalProductCount++;
      pIdx++;
    }
  }

  console.log(`✅ Finished seeding Product Catalog Service: ${totalProductCount} products with variants and images seeded across 30 vendors!`);
}

main()
  .catch((e) => {
    console.error('❌ Error during product catalog dev database seed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
