import {
  PrismaClient,
  EligibilityStatus,
  ReviewStatus,
  MediaType,
  UserRole,
} from '@prisma/client-review';
import { Pool } from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';

const connectionString =
  process.env.REVIEW_DATABASE_URL ||
  'postgresql://postgres:postgres@localhost:5433/larisin_reviews?schema=public';
const pool = new Pool({ connectionString });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

export const SAMPLE_REVIEWS = [
  {
    userId: 'usr_buyer_001',
    buyerName: 'Budi Santoso',
    productId: 'prd_v1_001',
    shopId: 'shp_vendor_001',
    rating: 5,
    content:
      'Barang sampai dengan sangat cepat dan aman! Gadgeton UltraPhone 15 Pro beneran original garansi resmi. Layarnya mulus 120Hz dan kameranya luar biasa jernih. Dapat bonus case premium lagi. Recommended seller!',
    mediaUrl:
      'https://images.unsplash.com/photo-1592750475338-74b7b21085ab?auto=format&fit=crop&w=600&q=80',
    sellerReply:
      'Terima kasih banyak Kak Budi sudah berbelanja di Gadgeton Flagship Store! Semoga ponsel barunya awet dan berkah selalu.',
  },
  {
    userId: 'usr_buyer_002',
    buyerName: 'Siti Rahmawati',
    productId: 'prd_v5_001',
    shopId: 'shp_vendor_005',
    rating: 5,
    content:
      'Batik tulis sutra Solo-nya luar biasa cantik dan halus! Motif Parang Barong-nya sangat rapi dan warnanya hidup. Packaging menggunakan besek bambu mewah, cocok banget untuk kado istimewa.',
    mediaUrl:
      'https://images.unsplash.com/photo-1607604276583-eef5d076aa5f?auto=format&fit=crop&w=600&q=80',
    sellerReply:
      'Matur nuwun sanget Ibu Siti Rahmawati. Senang sekali Ibu menyukai mahakarya batik tulis kami. Salam lestari budaya!',
  },
  {
    userId: 'usr_buyer_003',
    buyerName: 'Rizky Pratama',
    productId: 'prd_v4_001',
    shopId: 'shp_vendor_004',
    rating: 5,
    content:
      'Headphone Sennheiser HD660S2 dari AudioPro beneran level audiophile sejati! Soundstage luas, vokal bening, bass punchy tapi tidak mendem. Pengiriman 1 hari sampai Jakarta-Bandung.',
    mediaUrl:
      'https://images.unsplash.com/photo-1546435770-a3e426bf472b?auto=format&fit=crop&w=600&q=80',
    sellerReply:
      'Terima kasih Kak Rizky! Selamat menikmati audio lossless resolusi tinggi. Bila butuh saran DAC/Amp, silakan hubungi kami via chat.',
  },
  {
    userId: 'usr_buyer_004',
    buyerName: 'Anisa Fitriani',
    productId: 'prd_v10_001',
    shopId: 'shp_vendor_010',
    rating: 5,
    content:
      'Sambal Bu Rudy langganan keluarga sejak dulu. Pedasnya nampol, udangnya gurih garing. Segel botol sangat rapi dan bubble wrap tebal anti tumpah. Mantap!',
    mediaUrl:
      'https://images.unsplash.com/photo-1546069901-ba9599a7e63c?auto=format&fit=crop&w=600&q=80',
    sellerReply:
      'Terima kasih Bu Anisa! Kami selalu menjaga kualitas rasa khas Surabaya. Selamat menikmati bersama keluarga tercinta.',
  },
  {
    userId: 'usr_buyer_005',
    buyerName: 'Hendra Wijaya',
    productId: 'prd_v15_001',
    shopId: 'shp_vendor_015',
    rating: 5,
    content:
      'Helm KYT TT Course pas banget di kepala ukuran L. Flat visor bening tanpa distorsi, busa empuk, dan motif racing-nya keren abis. Pelayanan MotoSpeed sangat ramah dan responsif!',
    mediaUrl:
      'https://images.unsplash.com/photo-1558981403-c5f9899a28bc?auto=format&fit=crop&w=600&q=80',
    sellerReply:
      'Mantap Bro Hendra! Terima kasih atas kepercayaannya. Selalu utamakan keselamatan saat riding ya Bro!',
  },
  {
    userId: 'usr_buyer_006',
    buyerName: 'Dian Paramita',
    productId: 'prd_v13_001',
    shopId: 'shp_vendor_013',
    rating: 5,
    content:
      'Meja makan kayu jati Jepara-nya luar biasa solid dan kokoh! Serat kayunya natural aesthetic banget, finishing halus tidak berbau menyengat. Pengiriman ekspedisi truk sampai tepat waktu.',
    mediaUrl:
      'https://images.unsplash.com/photo-1538688525198-9b88f6f53126?auto=format&fit=crop&w=600&q=80',
    sellerReply:
      'Alhamdulillah, terima kasih Ibu Dian. Semoga set meja makan jati ini menambah kehangatan santap bersama keluarga di rumah.',
  },
  {
    userId: 'usr_buyer_007',
    buyerName: 'Agus Setiawan',
    productId: 'prd_v9_001',
    shopId: 'shp_vendor_009',
    rating: 5,
    content:
      'Kopi Arabika Gayo Specialty fresh roasting! Begitu kemasan dibuka aroma karamel dan buahnya langsung semerbak. Diseduh pakai V60 rasanya balance manis dan bersih.',
    mediaUrl:
      'https://images.unsplash.com/photo-1501339847302-ac426a4a7cbb?auto=format&fit=crop&w=600&q=80',
    sellerReply:
      'Terima kasih Pak Agus! Salam hangat dari dataran tinggi Gayo Aceh untuk penikmat kopi Nusantara.',
  },
  {
    userId: 'usr_buyer_008',
    buyerName: 'Maya Indriyani',
    productId: 'prd_v11_001',
    shopId: 'shp_vendor_011',
    rating: 5,
    content:
      'Serum Niacinamide 10% Glow & Co penyelamat kulit kusamku! Teksturnya ringan meresap cepat tanpa rasa lengket. Dipakai seminggu bekas jerawat memudar signifikan. Pasti repurchase!',
    mediaUrl:
      'https://images.unsplash.com/photo-1556228720-195a672e8a03?auto=format&fit=crop&w=600&q=80',
    sellerReply:
      'Terima kasih Kak Maya! Senang sekali bisa membantu perjalanan glowing sehat kulit Kakak. Jangan lupa gunakan sunscreen setiap pagi ya!',
  },
];

async function main() {
  console.log('🚀 Starting DEV & DEMO Seeding for Review Service...');

  // 1. Seed detailed curated reviews
  console.log('⭐ Seeding verified buyer reviews and seller replies...');
  let count = 0;

  for (let i = 0; i < SAMPLE_REVIEWS.length; i++) {
    const rev = SAMPLE_REVIEWS[i];
    const subOrderId = `subord_demo_${rev.shopId.replace('shp_', '')}_00${i + 1}`;
    const eligibilityId = `elg_demo_${i + 1}`;
    const reviewId = `rev_demo_${i + 1}`;

    // Upsert Eligibility
    await prisma.reviewEligibility.upsert({
      where: { id: eligibilityId },
      update: {
        userId: rev.userId,
        shopId: rev.shopId,
        productId: rev.productId,
        status: EligibilityStatus.REVIEWED,
        expiresAt: new Date('2026-12-31'),
      },
      create: {
        id: eligibilityId,
        userId: rev.userId,
        subOrderId,
        shopId: rev.shopId,
        productId: rev.productId,
        status: EligibilityStatus.REVIEWED,
        expiresAt: new Date('2026-12-31'),
      },
    });

    // Upsert Review
    const createdReview = await prisma.review.upsert({
      where: { eligibilityId },
      update: {
        userId: rev.userId,
        productId: rev.productId,
        shopId: rev.shopId,
        rating: rev.rating,
        content: rev.content,
        helpfulVotes: 12 + i * 3,
        status: ReviewStatus.PUBLISHED,
      },
      create: {
        id: reviewId,
        eligibilityId,
        userId: rev.userId,
        productId: rev.productId,
        shopId: rev.shopId,
        rating: rev.rating,
        content: rev.content,
        helpfulVotes: 12 + i * 3,
        status: ReviewStatus.PUBLISHED,
      },
    });

    // Review Media
    const mediaId = `rm_${createdReview.id}_1`;
    const existingMedia = await prisma.reviewMedia.findFirst({
      where: { id: mediaId },
    });
    if (!existingMedia) {
      await prisma.reviewMedia.create({
        data: {
          id: mediaId,
          reviewId: createdReview.id,
          type: MediaType.IMAGE,
          url: rev.mediaUrl,
          fileId: rev.mediaUrl,
        },
      });
    }

    // Seller Reply
    const commentId = `rc_${createdReview.id}_reply`;
    const existingComment = await prisma.reviewComment.findFirst({
      where: { id: commentId },
    });
    if (!existingComment) {
      await prisma.reviewComment.create({
        data: {
          id: commentId,
          reviewId: createdReview.id,
          userId: rev.shopId,
          role: UserRole.SELLER,
          content: rev.sellerReply,
        },
      });
    }

    count++;
  }

  // 2. Seed Product Rating Aggregates across all 30 vendor shops (Clean baseline display)
  console.log('⭐ Seeding Product Rating Aggregates across all 30 vendor shops...');
  for (let v = 1; v <= 30; v++) {
    const productId = `prd_v${v}_001`;

    await prisma.productRatingAggregate.upsert({
      where: { productId },
      update: {
        averageRating: 4.9,
        totalReviews: 45,
        totalSold: 320,
        rating5Count: 42,
        rating4Count: 3,
        rating3Count: 0,
        rating2Count: 0,
        rating1Count: 0,
      },
      create: {
        productId,
        averageRating: 4.9,
        totalReviews: 45,
        totalSold: 320,
        rating5Count: 42,
        rating4Count: 3,
        rating3Count: 0,
        rating2Count: 0,
        rating1Count: 0,
      },
    });
  }

  console.log(`✅ Finished seeding Review Service: ${count} verified reviews with ratings & aggregates!`);
}

main()
  .catch((e) => {
    console.error('❌ Error during review dev database seed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
    await pool.end();
  });
