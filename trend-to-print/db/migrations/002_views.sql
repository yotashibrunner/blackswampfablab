-- Profit engine views. All cost inputs come from the settings table so they can be
-- changed from the dashboard without code changes.

CREATE OR REPLACE FUNCTION setting_num(k text, dflt numeric) RETURNS numeric
LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT (value #>> '{}')::numeric FROM settings WHERE key = k), dflt)
$$;

-- $/gram for each material+color, falling back to material average, then default
CREATE OR REPLACE VIEW filament_cost_per_gram AS
SELECT lower(material) AS material, lower(color) AS color,
       avg(cost_per_kg) / 1000.0 AS cpg
FROM filament GROUP BY 1, 2;

CREATE OR REPLACE VIEW material_cost_per_gram AS
SELECT lower(material) AS material, avg(cost_per_kg) / 1000.0 AS cpg
FROM filament GROUP BY 1;

-- Per-unit cost of making each SKU
CREATE OR REPLACE VIEW sku_unit_cost AS
WITH farm AS (
  SELECT COALESCE(avg(avg_watts) FILTER (WHERE active), 150) AS watts FROM printers
)
SELECT s.id AS sku_id,
       s.sku_code, s.product_id, s.variant, s.material, s.color,
       s.print_minutes, s.grams, s.price, s.data_source,
       COALESCE(s.material_cost,
         s.grams * setting_num('waste_factor', 1.10) *
         COALESCE(fc.cpg, mc.cpg, setting_num('default_filament_cost_per_kg', 20) / 1000.0)
       )::numeric(10,4) AS filament_cost,
       (COALESCE(s.print_minutes, 0) / 60.0 * farm.watts / 1000.0
         * setting_num('electricity_rate_kwh', 0.16))::numeric(10,4) AS electricity_cost,
       s.extra_cost,
       (s.print_minutes IS NOT NULL AND s.grams IS NOT NULL) AS has_print_data
FROM skus s
CROSS JOIN farm
LEFT JOIN filament_cost_per_gram fc ON fc.material = lower(s.material) AND fc.color = lower(s.color)
LEFT JOIN material_cost_per_gram mc ON mc.material = lower(s.material);

-- Order lines inside the profit window, with packaging allocated per line
CREATE OR REPLACE VIEW order_lines_window AS
SELECT o.*,
       setting_num('packaging_cost_per_order', 0.85)
         / count(*) OVER (PARTITION BY o.channel, o.external_order_id) AS packaging_share
FROM orders o
WHERE o.status NOT IN ('cancelled','refunded')
  AND o.ordered_at >= now() - make_interval(days => setting_num('profit_window_days', 90)::int);

-- THE NORTH STAR: profit per print hour, per SKU.
-- actual_*  = from real orders in the window
-- expected_* = unit economics at list price (used until a SKU has enough sales)
CREATE OR REPLACE VIEW profit_per_print_hour AS
WITH sales AS (
  SELECT sku_id,
         sum(qty)                   AS units,
         count(DISTINCT external_order_id) AS orders,
         sum(gross + shipping_charged) AS gross_revenue,
         sum(fees)                  AS fees,
         sum(shipping)              AS shipping_cost,
         sum(net)                   AS net_revenue,
         sum(packaging_share)       AS packaging
  FROM order_lines_window WHERE sku_id IS NOT NULL GROUP BY sku_id
), calc AS (
  SELECT u.*,
         p.name AS product_name,
         COALESCE(sa.units, 0)        AS units,
         COALESCE(sa.orders, 0)       AS orders,
         COALESCE(sa.gross_revenue,0) AS gross_revenue,
         COALESCE(sa.fees, 0)         AS fees,
         COALESCE(sa.shipping_cost,0) AS shipping_cost,
         COALESCE(sa.net_revenue, 0)  AS net_revenue,
         COALESCE(sa.packaging, 0)    AS packaging,
         COALESCE(sa.units,0) * u.filament_cost    AS filament_total,
         COALESCE(sa.units,0) * u.electricity_cost AS electricity_total,
         COALESCE(sa.units,0) * u.extra_cost       AS extra_total,
         COALESCE(sa.units,0) * COALESCE(u.print_minutes,0) / 60.0 AS print_hours,
         -- expected per unit at list price (single-unit order, shipping assumed to net to setting)
         CASE WHEN u.price IS NULL THEN NULL ELSE
           u.price
           - (u.price * setting_num('etsy_transaction_rate', 0.065))
           - (u.price * setting_num('etsy_processing_rate', 0.03) + setting_num('etsy_processing_fixed', 0.25))
           - setting_num('etsy_listing_fee', 0.20)
           - setting_num('expected_offsite_ad_share', 0.0) * LEAST(u.price * setting_num('etsy_offsite_ads_rate', 0.15), 100)
           - setting_num('expected_shipping_loss', 0)
           - setting_num('packaging_cost_per_order', 0.85)
           - u.filament_cost - u.electricity_cost - u.extra_cost
         END AS expected_unit_profit
  FROM sku_unit_cost u
  JOIN skus s ON s.id = u.sku_id AND s.active
  LEFT JOIN products p ON p.id = u.product_id
  LEFT JOIN sales sa ON sa.sku_id = u.sku_id
)
SELECT sku_id, sku_code, product_id, product_name, variant, material, color,
       price, print_minutes, grams, has_print_data, data_source,
       units, orders, gross_revenue, fees, shipping_cost, net_revenue, packaging,
       round(filament_total, 2)    AS filament_total,
       round(electricity_total, 2) AS electricity_total,
       round(extra_total, 2)       AS extra_total,
       round(net_revenue - packaging - filament_total - electricity_total - extra_total, 2) AS profit,
       round(print_hours, 2) AS print_hours,
       CASE WHEN print_hours > 0
            THEN round((net_revenue - packaging - filament_total - electricity_total - extra_total) / print_hours, 2)
       END AS actual_pph,
       round(expected_unit_profit, 2) AS expected_unit_profit,
       CASE WHEN print_minutes > 0 AND expected_unit_profit IS NOT NULL
            THEN round(expected_unit_profit / (print_minutes / 60.0), 2)
       END AS expected_pph,
       CASE WHEN units >= setting_num('min_units_for_actual', 3) AND print_hours > 0 THEN 'actual' ELSE 'expected' END AS pph_basis,
       COALESCE(
         CASE WHEN units >= setting_num('min_units_for_actual', 3) AND print_hours > 0
              THEN round((net_revenue - packaging - filament_total - electricity_total - extra_total) / print_hours, 2) END,
         CASE WHEN print_minutes > 0 AND expected_unit_profit IS NOT NULL
              THEN round(expected_unit_profit / (print_minutes / 60.0), 2) END
       ) AS pph
FROM calc;

CREATE OR REPLACE VIEW product_profit_per_print_hour AS
SELECT product_id, max(product_name) AS product_name,
       sum(units) AS units, sum(net_revenue) AS net_revenue, sum(profit) AS profit,
       sum(print_hours) AS print_hours,
       CASE WHEN sum(print_hours) > 0 THEN round(sum(profit) / sum(print_hours), 2) END AS actual_pph,
       round(avg(expected_pph), 2) AS expected_pph
FROM profit_per_print_hour
GROUP BY product_id;

-- Sales velocity (units/day) for restock math
CREATE OR REPLACE VIEW sku_velocity AS
SELECT s.id AS sku_id,
       COALESCE(sum(o.qty) FILTER (WHERE o.ordered_at >= now() - interval '30 days'), 0) / 30.0 AS v30,
       COALESCE(sum(o.qty) FILTER (WHERE o.ordered_at >= now() - interval '90 days'), 0) / 90.0 AS v90,
       COALESCE(sum(o.qty) FILTER (WHERE o.ordered_at >= now() - interval '30 days'), 0) AS units_30d,
       COALESCE(sum(o.qty) FILTER (WHERE o.ordered_at >= now() - interval '90 days'), 0) AS units_90d
FROM skus s
LEFT JOIN orders o ON o.sku_id = s.id AND o.status NOT IN ('cancelled','refunded')
WHERE s.active
GROUP BY s.id;

-- Filament reserved by open jobs vs on hand
CREATE OR REPLACE VIEW filament_position AS
WITH onhand AS (
  SELECT lower(material) AS material, lower(color) AS color,
         max(material) AS material_name, max(color) AS color_name,
         sum(grams_left) AS grams_left, max(reorder_at) AS reorder_at, bool_or(on_order) AS on_order
  FROM filament GROUP BY 1, 2
), reserved AS (
  SELECT lower(material) AS material, lower(color) AS color, sum(est_grams) AS grams_reserved
  FROM print_jobs WHERE status IN ('queued','assigned','printing') GROUP BY 1, 2
)
SELECT COALESCE(o.material, r.material) AS material, COALESCE(o.color, r.color) AS color,
       COALESCE(o.material_name, r.material) AS material_name, COALESCE(o.color_name, r.color) AS color_name,
       COALESCE(o.grams_left, 0) AS grams_left,
       COALESCE(r.grams_reserved, 0) AS grams_reserved,
       COALESCE(o.grams_left, 0) - COALESCE(r.grams_reserved, 0) AS grams_free,
       COALESCE(o.reorder_at, 1000) AS reorder_at,
       COALESCE(o.on_order, false) AS on_order,
       (COALESCE(o.grams_left, 0) - COALESCE(r.grams_reserved, 0)) < COALESCE(o.reorder_at, 1000) AS needs_reorder,
       COALESCE(o.grams_left, 0) < COALESCE(r.grams_reserved, 0) AS will_stall
FROM onhand o FULL JOIN reserved r ON r.material = o.material AND r.color = o.color;
