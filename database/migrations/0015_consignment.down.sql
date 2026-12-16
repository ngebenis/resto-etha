DELETE FROM role_permissions WHERE permission_code IN ('consignment.record','consignment.manage');
DELETE FROM permissions WHERE code IN ('consignment.record','consignment.manage');
DROP TABLE consignment_entries;
DROP TABLE consignment_vendors;
