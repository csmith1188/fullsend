-- Full Send crated chassis items for the Formbar database (item_registry).
-- 36 items: 4 chassis x 9 livery colors. Run once against the Formbar SQLite DB.
--
-- ORDER MATTERS: Full Send maps item IDs as
--   FORMBAR_CRATE_ITEM_START_ID + chassisIndex * 9 + colorIndex
-- (chassis order: CARS, 2-DOOR COMPACT, 4-DOOR SUV, FULL-SIZE TRUCK;
--  color order matches LIVERY_COLORS in public/src/parts-data.js).
-- The server checks every ID against its expected name before it uses it.
--
-- After running, copy the first id printed by the SELECT into Full Send .env:
--   FORMBAR_CRATE_ITEM_START_ID=<first id>
--
-- Names must match CRATE_CHASSIS_LABELS + LIVERY_COLORS (public/src/crated.js), e.g. 'SUV - COBALT'.
-- stack_size 0 = unlimited stacking.

BEGIN TRANSACTION;

INSERT INTO item_registry (name, description, stack_size, image_url) VALUES
('CAR - COBALT', 'A bare CAR chassis (COBALT) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('CAR - CRIMSON', 'A bare CAR chassis (CRIMSON) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('CAR - SUNBURST', 'A bare CAR chassis (SUNBURST) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('CAR - TOXIC', 'A bare CAR chassis (TOXIC) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('CAR - AMETHYST', 'A bare CAR chassis (AMETHYST) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('CAR - TANGERINE', 'A bare CAR chassis (TANGERINE) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('CAR - BAJA TEAL', 'A bare CAR chassis (BAJA TEAL) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('CAR - RALLY MAGENTA', 'A bare CAR chassis (RALLY MAGENTA) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('CAR - ARCTIC SILVER', 'A bare CAR chassis (ARCTIC SILVER) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('COMPACT - COBALT', 'A bare COMPACT chassis (COBALT) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('COMPACT - CRIMSON', 'A bare COMPACT chassis (CRIMSON) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('COMPACT - SUNBURST', 'A bare COMPACT chassis (SUNBURST) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('COMPACT - TOXIC', 'A bare COMPACT chassis (TOXIC) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('COMPACT - AMETHYST', 'A bare COMPACT chassis (AMETHYST) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('COMPACT - TANGERINE', 'A bare COMPACT chassis (TANGERINE) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('COMPACT - BAJA TEAL', 'A bare COMPACT chassis (BAJA TEAL) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('COMPACT - RALLY MAGENTA', 'A bare COMPACT chassis (RALLY MAGENTA) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('COMPACT - ARCTIC SILVER', 'A bare COMPACT chassis (ARCTIC SILVER) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('SUV - COBALT', 'A bare SUV chassis (COBALT) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('SUV - CRIMSON', 'A bare SUV chassis (CRIMSON) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('SUV - SUNBURST', 'A bare SUV chassis (SUNBURST) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('SUV - TOXIC', 'A bare SUV chassis (TOXIC) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('SUV - AMETHYST', 'A bare SUV chassis (AMETHYST) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('SUV - TANGERINE', 'A bare SUV chassis (TANGERINE) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('SUV - BAJA TEAL', 'A bare SUV chassis (BAJA TEAL) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('SUV - RALLY MAGENTA', 'A bare SUV chassis (RALLY MAGENTA) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('SUV - ARCTIC SILVER', 'A bare SUV chassis (ARCTIC SILVER) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('TRUCK - COBALT', 'A bare TRUCK chassis (COBALT) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('TRUCK - CRIMSON', 'A bare TRUCK chassis (CRIMSON) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('TRUCK - SUNBURST', 'A bare TRUCK chassis (SUNBURST) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('TRUCK - TOXIC', 'A bare TRUCK chassis (TOXIC) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('TRUCK - AMETHYST', 'A bare TRUCK chassis (AMETHYST) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('TRUCK - TANGERINE', 'A bare TRUCK chassis (TANGERINE) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('TRUCK - BAJA TEAL', 'A bare TRUCK chassis (BAJA TEAL) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('TRUCK - RALLY MAGENTA', 'A bare TRUCK chassis (RALLY MAGENTA) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL),
('TRUCK - ARCTIC SILVER', 'A bare TRUCK chassis (ARCTIC SILVER) in a shipping crate. Unload it at the Full Send Dock.', 0, NULL);

COMMIT;

SELECT id, name FROM item_registry WHERE name GLOB '[A-Z]* - [A-Z]*' AND description LIKE '%Full Send Dock%' ORDER BY id;
