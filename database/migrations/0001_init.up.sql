-- Resto Etha POS — skema awal (Fase 1–5 slice).
-- Uang: numeric(14,2) IDR. Waktu server: timestamptz. ID yang dibuat client: uuid tanpa default.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE stores (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  timezone text NOT NULL DEFAULT 'Asia/Jakarta',
  currency char(3) NOT NULL DEFAULT 'IDR',
  layout_revision integer NOT NULL DEFAULT 1 CHECK (layout_revision >= 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE units_of_measure (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ===== Auth =====
CREATE TABLE permissions (
  code text PRIMARY KEY,
  description text NOT NULL DEFAULT ''
);

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  code text NOT NULL,
  name text NOT NULL,
  is_system boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, code)
);

CREATE TABLE role_permissions (
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_code text NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_code)
);

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  username text NOT NULL,
  full_name text NOT NULL,
  password_hash text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  failed_login_count integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_username_lower CHECK (username = lower(username)),
  UNIQUE (store_id, username)
);

CREATE TABLE user_roles (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, role_id)
);

CREATE TABLE devices (
  id uuid PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('POS','KDS','ADMIN')),
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id uuid REFERENCES devices(id),
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_user_idx ON refresh_tokens(user_id);

CREATE TABLE audit_logs (
  id bigserial PRIMARY KEY,
  store_id uuid NOT NULL REFERENCES stores(id),
  actor_user_id uuid REFERENCES users(id),
  device_id uuid,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  request_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_logs_entity_idx ON audit_logs(entity_type, entity_id);
CREATE INDEX audit_logs_created_idx ON audit_logs(store_id, created_at DESC);

-- ===== Meja =====
CREATE TABLE dining_areas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  name text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, name)
);

CREATE TABLE dining_tables (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  area_id uuid NOT NULL REFERENCES dining_areas(id),
  table_number integer NOT NULL CHECK (table_number > 0),
  name text,
  capacity integer CHECK (capacity IS NULL OR capacity > 0),
  shape text NOT NULL DEFAULT 'SQUARE' CHECK (shape IN ('ROUND','SQUARE','RECT')),
  position_x integer NOT NULL DEFAULT 0 CHECK (position_x >= 0),
  position_y integer NOT NULL DEFAULT 0 CHECK (position_y >= 0),
  width integer NOT NULL DEFAULT 90 CHECK (width BETWEEN 40 AND 400),
  height integer NOT NULL DEFAULT 90 CHECK (height BETWEEN 40 AND 400),
  status text NOT NULL DEFAULT 'EMPTY' CHECK (status IN ('EMPTY','OCCUPIED','WAITING_PAYMENT','DISABLED')),
  layout_version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, table_number)
);
CREATE INDEX dining_tables_area_idx ON dining_tables(area_id);

-- ===== Menu =====
CREATE TABLE kitchen_stations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (store_id, name)
);

CREATE TABLE product_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  name text NOT NULL,
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, name)
);

CREATE TABLE products (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  category_id uuid NOT NULL REFERENCES product_categories(id),
  station_id uuid REFERENCES kitchen_stations(id),
  sku text,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  price numeric(14,2) NOT NULL CHECK (price >= 0),
  is_available boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  is_sample boolean NOT NULL DEFAULT false,
  photo_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, name)
);
CREATE UNIQUE INDEX products_sku_uidx ON products(store_id, sku) WHERE sku IS NOT NULL;
CREATE INDEX products_category_idx ON products(category_id);

CREATE TABLE product_price_history (
  id bigserial PRIMARY KEY,
  product_id uuid NOT NULL REFERENCES products(id),
  old_price numeric(14,2),
  new_price numeric(14,2) NOT NULL,
  changed_by uuid REFERENCES users(id),
  changed_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE modifier_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  name text NOT NULL,
  min_select integer NOT NULL DEFAULT 0 CHECK (min_select >= 0),
  max_select integer NOT NULL DEFAULT 1 CHECK (max_select >= min_select),
  UNIQUE (store_id, name)
);
CREATE TABLE modifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
  name text NOT NULL,
  price_delta numeric(14,2) NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  UNIQUE (group_id, name)
);
CREATE TABLE product_modifier_groups (
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES modifier_groups(id) ON DELETE CASCADE,
  PRIMARY KEY (product_id, group_id)
);

-- Pajak / service charge. Persentase dalam basis points; nilai default seed = nonaktif sampai owner menetapkan.
CREATE TABLE charge_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  code text NOT NULL,
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('SERVICE','TAX')),
  rate_bps integer NOT NULL DEFAULT 0 CHECK (rate_bps BETWEEN 0 AND 10000),
  basis text NOT NULL DEFAULT 'SUBTOTAL' CHECK (basis IN ('SUBTOTAL','SUBTOTAL_PLUS_SERVICE')),
  is_active boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, code)
);

-- ===== Order =====
CREATE TABLE order_counters (
  store_id uuid NOT NULL REFERENCES stores(id),
  day date NOT NULL,
  last_value integer NOT NULL DEFAULT 0,
  PRIMARY KEY (store_id, day)
);

CREATE TABLE orders (
  id uuid PRIMARY KEY,                       -- dibuat client (UUID) agar idempotent/offline-ready
  store_id uuid NOT NULL REFERENCES stores(id),
  order_no text NOT NULL,
  table_id uuid REFERENCES dining_tables(id),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','WAITING_PAYMENT','PAID','CANCELLED')),
  guest_count integer CHECK (guest_count IS NULL OR guest_count > 0),
  note text,
  subtotal numeric(14,2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount numeric(14,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  service_amount numeric(14,2) NOT NULL DEFAULT 0,
  tax_amount numeric(14,2) NOT NULL DEFAULT 0,
  total numeric(14,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  charge_snapshot jsonb NOT NULL DEFAULT '[]'::jsonb,
  currency char(3) NOT NULL DEFAULT 'IDR',
  version integer NOT NULL DEFAULT 1,
  created_by uuid NOT NULL REFERENCES users(id),
  device_id uuid,
  created_at_device timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CONSTRAINT orders_discount_le_subtotal CHECK (discount <= subtotal),
  UNIQUE (store_id, order_no)
);
CREATE INDEX orders_table_idx ON orders(table_id);
CREATE INDEX orders_status_idx ON orders(store_id, status);
CREATE INDEX orders_created_idx ON orders(store_id, created_at DESC);
-- Satu order aktif per meja.
CREATE UNIQUE INDEX orders_one_active_per_table ON orders(table_id) WHERE status IN ('OPEN','WAITING_PAYMENT');

CREATE TABLE order_items (
  id uuid PRIMARY KEY,                       -- dibuat client
  order_id uuid NOT NULL REFERENCES orders(id),
  product_id uuid NOT NULL REFERENCES products(id),
  product_name text NOT NULL,                -- snapshot
  unit_price numeric(14,2) NOT NULL CHECK (unit_price >= 0),  -- snapshot
  quantity integer NOT NULL CHECK (quantity > 0),
  note text,
  status text NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','SENT','CANCELLED')),
  line_total numeric(14,2) NOT NULL CHECK (line_total >= 0),
  cancel_reason text,
  cancelled_by uuid REFERENCES users(id),
  cancelled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT order_items_cancel_reason CHECK (status <> 'CANCELLED' OR cancel_reason IS NOT NULL)
);
CREATE INDEX order_items_order_idx ON order_items(order_id);

CREATE TABLE order_item_modifiers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_item_id uuid NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  modifier_id uuid REFERENCES modifiers(id),
  name text NOT NULL,
  price_delta numeric(14,2) NOT NULL DEFAULT 0
);

CREATE TABLE order_events (
  id bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  event_type text NOT NULL,
  actor_user_id uuid REFERENCES users(id),
  device_id uuid,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order_idx ON order_events(order_id);

CREATE TABLE order_table_history (
  id bigserial PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES orders(id),
  from_table_id uuid REFERENCES dining_tables(id),
  to_table_id uuid NOT NULL REFERENCES dining_tables(id),
  moved_by uuid REFERENCES users(id),
  moved_at timestamptz NOT NULL DEFAULT now()
);

-- ===== Dapur =====
CREATE TABLE kitchen_tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  station_id uuid NOT NULL REFERENCES kitchen_stations(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  batch_no integer NOT NULL CHECK (batch_no >= 1),   -- 1 = tiket awal, >1 = tiket tambahan (delta)
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (order_id, station_id, batch_no)
);
CREATE INDEX kitchen_tickets_station_idx ON kitchen_tickets(station_id, created_at);

CREATE TABLE kitchen_ticket_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id uuid NOT NULL REFERENCES kitchen_tickets(id),
  order_item_id uuid NOT NULL UNIQUE REFERENCES order_items(id),
  status text NOT NULL DEFAULT 'NEW' CHECK (status IN ('NEW','PREPARING','READY','SERVED','CANCELLED')),
  status_changed_by uuid REFERENCES users(id),
  status_changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX kitchen_ticket_items_ticket_idx ON kitchen_ticket_items(ticket_id);

-- ===== Kas & Pembayaran =====
CREATE TABLE cash_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id uuid NOT NULL REFERENCES stores(id),
  device_id uuid,
  opened_by uuid NOT NULL REFERENCES users(id),
  opened_at timestamptz NOT NULL DEFAULT now(),
  opening_cash numeric(14,2) NOT NULL CHECK (opening_cash >= 0),
  status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','CLOSED')),
  closed_by uuid REFERENCES users(id),
  closed_at timestamptz,
  expected_cash numeric(14,2),
  counted_cash numeric(14,2) CHECK (counted_cash IS NULL OR counted_cash >= 0),
  difference numeric(14,2),
  difference_reason text,
  CONSTRAINT cash_sessions_closed_fields CHECK (status = 'OPEN' OR (counted_cash IS NOT NULL AND closed_at IS NOT NULL))
);
CREATE UNIQUE INDEX cash_sessions_one_open_per_user ON cash_sessions(store_id, opened_by) WHERE status = 'OPEN';

CREATE TABLE payments (
  id uuid PRIMARY KEY,                        -- dibuat client
  store_id uuid NOT NULL REFERENCES stores(id),
  order_id uuid NOT NULL REFERENCES orders(id),
  cash_session_id uuid REFERENCES cash_sessions(id),
  method text NOT NULL CHECK (method IN ('CASH','QRIS_STATIC')),
  status text NOT NULL CHECK (status IN ('PENDING_VERIFICATION','VERIFIED','REJECTED')),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),         -- jumlah tagihan yang dilunasi
  tendered_amount numeric(14,2) CHECK (tendered_amount IS NULL OR tendered_amount >= 0),
  change_amount numeric(14,2) CHECK (change_amount IS NULL OR change_amount >= 0),
  reference text,
  reject_reason text,
  created_by uuid NOT NULL REFERENCES users(id),
  verified_by uuid REFERENCES users(id),
  verified_at timestamptz,
  device_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_cash_fields CHECK (
    method <> 'CASH' OR (tendered_amount IS NOT NULL AND change_amount IS NOT NULL AND tendered_amount = amount + change_amount)),
  CONSTRAINT payments_verified_fields CHECK (status <> 'VERIFIED' OR (verified_by IS NOT NULL AND verified_at IS NOT NULL)),
  CONSTRAINT payments_reject_reason CHECK (status <> 'REJECTED' OR reject_reason IS NOT NULL)
);
CREATE INDEX payments_order_idx ON payments(order_id);
-- Satu pembayaran terverifikasi per order (split payment belum didukung) dan satu QRIS pending per order.
CREATE UNIQUE INDEX payments_one_verified_per_order ON payments(order_id) WHERE status = 'VERIFIED';
CREATE UNIQUE INDEX payments_one_pending_per_order ON payments(order_id) WHERE status = 'PENDING_VERIFICATION';
