-- Seed Cookie Box Drop Week menu into pre-staged draft drop_xmas_week2_2026
-- Leaves status = 'draft' so Jeff can review, set open/close window & batch caps, and publish.

UPDATE weekly_drops
SET title_en = 'Build Your Cookie Box',
    title_es = 'Arma Tu Caja de Galletas',
    subtitle_en = 'You pick the flavors — repeats welcome. All-chip if you want.',
    subtitle_es = 'Tú eliges los sabores — ¡repetir está permitido!',
    updated_at = datetime('now')
WHERE id = 'drop_xmas_week2_2026';

DELETE FROM weekly_drop_items WHERE drop_id = 'drop_xmas_week2_2026';

INSERT INTO weekly_drop_items
  (id, drop_id, product_id, name_en, name_es, description_en, description_es,
   price_cents, unit_label_en, unit_label_es, image_url, max_qty, max_per_order, sort_order,
   material_cost_cents, packaging_cost_cents, label_cost_cents, overhead_cost_cents,
   labor_minutes, batch_yield, item_type, box_size, flavors_json, packs_json)
VALUES
  (
    'drop_xmas_week2_2026_cookies_4',
    'drop_xmas_week2_2026',
    NULL,
    'Cookie Set of 4',
    'Set de 4 Galletas',
    'Any 4 cookies from our 6 holiday flavors — mix, match, and repeat.',
    '4 galletas de nuestros 6 sabores — mezcla, combina y repite.',
    1600,
    'Pick any 4 — mix, match & repeat',
    'Elige 4 — mezcla, combina y repite',
    NULL,
    24,
    3,
    0,
    0, 0, 0, 0, 0, 1,
    'cookie_box',
    4,
    '[{"id":"s_mores","name_en":"S''mores","name_es":"S''mores","color":"#C98F5E","monogram":"SM","image_url":null,"cost_cents":0},{"id":"chocolate_chip","name_en":"Chocolate Chip","name_es":"Galleta de Chispas","color":"#B5793B","monogram":"CC","image_url":null,"cost_cents":0},{"id":"oreo_style","name_en":"Oreo-style","name_es":"Estilo Oreo","color":"#2B2B35","monogram":"OR","image_url":null,"cost_cents":0},{"id":"cookies_and_cream","name_en":"Cookies and Cream","name_es":"Galletas y Crema","color":"#D9CDB8","monogram":"C&C","image_url":null,"cost_cents":0},{"id":"death_by_chocolate","name_en":"Death by Chocolate","name_es":"Muerte de Chocolate","color":"#4A2C1A","monogram":"DBC","image_url":null,"cost_cents":0},{"id":"peanut_butter_cup","name_en":"Peanut Butter Cup","name_es":"Taza de Mantequilla de Maní","color":"#C88A2E","monogram":"PBC","image_url":null,"cost_cents":0}]',
    NULL
  ),
  (
    'drop_xmas_week2_2026_cookies_6',
    'drop_xmas_week2_2026',
    NULL,
    'Cookie Set of 6',
    'Set de 6 Galletas',
    'Any 6 cookies from our 6 holiday flavors — best for gifting!',
    '6 galletas de nuestros 6 sabores — ¡ideal para regalar!',
    2400,
    'Pick any 6 — mix, match & repeat',
    'Elige 6 — mezcla, combina y repite',
    NULL,
    24,
    3,
    1,
    0, 0, 0, 0, 0, 1,
    'cookie_box',
    6,
    '[{"id":"s_mores","name_en":"S''mores","name_es":"S''mores","color":"#C98F5E","monogram":"SM","image_url":null,"cost_cents":0},{"id":"chocolate_chip","name_en":"Chocolate Chip","name_es":"Galleta de Chispas","color":"#B5793B","monogram":"CC","image_url":null,"cost_cents":0},{"id":"oreo_style","name_en":"Oreo-style","name_es":"Estilo Oreo","color":"#2B2B35","monogram":"OR","image_url":null,"cost_cents":0},{"id":"cookies_and_cream","name_en":"Cookies and Cream","name_es":"Galletas y Crema","color":"#D9CDB8","monogram":"C&C","image_url":null,"cost_cents":0},{"id":"death_by_chocolate","name_en":"Death by Chocolate","name_es":"Muerte de Chocolate","color":"#4A2C1A","monogram":"DBC","image_url":null,"cost_cents":0},{"id":"peanut_butter_cup","name_en":"Peanut Butter Cup","name_es":"Taza de Mantequilla de Maní","color":"#C88A2E","monogram":"PBC","image_url":null,"cost_cents":0}]',
    NULL
  ),
  (
    'drop_xmas_week2_2026_cinnamon',
    'drop_xmas_week2_2026',
    'prod_mrwvp8n0',
    'Cinnamon Rolls',
    'Rollos de Canela',
    'Soft, fluffy & swirled — $4.00 each',
    'Suaves, esponjosos con canela — $4.00 cada uno',
    400,
    '$4.00 each',
    '$4.00 cada uno',
    NULL,
    24,
    3,
    2,
    0, 0, 0, 0, 0, 1,
    'standard',
    NULL,
    NULL,
    '[{"id":"p4","label_en":"Pack of 4","label_es":"Paquete de 4","qty":4,"price_cents":1600},{"id":"p6","label_en":"6","label_es":"6","qty":6,"price_cents":2200},{"id":"dozen","label_en":"Dozen","label_es":"Docena","qty":12,"price_cents":4000}]'
  );
