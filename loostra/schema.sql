PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS loostra_orders (
  id TEXT PRIMARY KEY,
  external_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK(status IN ('review','submitted','payment_failed','in_production','shipped','partially_shipped','delivered','partially_delivered','cancelled')),
  customer_name TEXT NOT NULL,
  customer_email TEXT NOT NULL,
  recipient_json TEXT NOT NULL,
  items_json TEXT NOT NULL,
  loostra_response_json TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS loostra_deliveries (
  delivery_id TEXT PRIMARY KEY,
  event_name TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (datetime('now')),
  payload_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS loostra_variant_map (
  local_product_key TEXT PRIMARY KEY,
  loostra_sku TEXT,
  loostra_product_id TEXT,
  loostra_variant_id TEXT,
  print_area_id TEXT NOT NULL,
  design_url TEXT NOT NULL,
  retail_price TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  CHECK ((loostra_sku IS NOT NULL) OR (loostra_product_id IS NOT NULL AND loostra_variant_id IS NOT NULL))
);
