-- Checkout/Order Service ICD v1.2 §5.2 (order_shipping_addresses.source_address_id):
-- the saved address (auth.addresses.id) a registered user chose at CHK-EXT-01
-- (FR-4.4) is kept on the checkout session until confirmation, where it is
-- copied into order_shipping_addresses.source_address_id. Information only:
-- a logical reference with no foreign key (SDD §3.3). NULL for an address
-- entered at checkout. Supporting element (ICD §1.6).
ALTER TABLE checkout_sessions ADD COLUMN source_address_id UUID;
