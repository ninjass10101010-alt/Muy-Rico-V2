-- Cookie Box Drop Week: box/pack config on weekly drop items
ALTER TABLE weekly_drop_items ADD COLUMN item_type TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE weekly_drop_items ADD COLUMN box_size INTEGER;
ALTER TABLE weekly_drop_items ADD COLUMN flavors_json TEXT;
ALTER TABLE weekly_drop_items ADD COLUMN packs_json TEXT;
