-- ============================================================
-- Larisin Modular Monolith - Local database bootstrap
-- ============================================================

CREATE DATABASE larisin_users;
CREATE DATABASE larisin_vendors;
CREATE DATABASE larisin_products;
CREATE DATABASE larisin_orders;
CREATE DATABASE larisin_payments;
CREATE DATABASE larisin_notifications;
CREATE DATABASE larisin_blogs;
CREATE DATABASE larisin_reviews;
CREATE DATABASE larisin_chats;

CREATE USER svc_user WITH ENCRYPTED PASSWORD 'user_service_secret_pw_2026';
CREATE USER svc_vendor WITH ENCRYPTED PASSWORD 'vendor_service_secret_pw_2026';
CREATE USER svc_product WITH ENCRYPTED PASSWORD 'product_service_secret_pw_2026';
CREATE USER svc_order WITH ENCRYPTED PASSWORD 'order_service_secret_pw_2026';
CREATE USER svc_payment WITH ENCRYPTED PASSWORD 'payment_service_secret_pw_2026';
CREATE USER svc_notification WITH ENCRYPTED PASSWORD 'notification_service_secret_pw_2026';
CREATE USER svc_blog WITH ENCRYPTED PASSWORD 'blog_service_secret_pw_2026';
CREATE USER svc_review WITH ENCRYPTED PASSWORD 'review_service_secret_pw_2026';
CREATE USER svc_chat WITH ENCRYPTED PASSWORD 'chat_service_secret_pw_2026';

GRANT ALL PRIVILEGES ON DATABASE larisin_users TO svc_user;
GRANT ALL PRIVILEGES ON DATABASE larisin_vendors TO svc_vendor;
GRANT ALL PRIVILEGES ON DATABASE larisin_products TO svc_product;
GRANT ALL PRIVILEGES ON DATABASE larisin_orders TO svc_order;
GRANT ALL PRIVILEGES ON DATABASE larisin_payments TO svc_payment;
GRANT ALL PRIVILEGES ON DATABASE larisin_notifications TO svc_notification;
GRANT ALL PRIVILEGES ON DATABASE larisin_blogs TO svc_blog;
GRANT ALL PRIVILEGES ON DATABASE larisin_reviews TO svc_review;
GRANT ALL PRIVILEGES ON DATABASE larisin_chats TO svc_chat;
