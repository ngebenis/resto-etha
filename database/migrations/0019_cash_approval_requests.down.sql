DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM cash_approval_requests) THEN
    RAISE EXCEPTION 'Tidak bisa rollback 0019: sudah ada permintaan persetujuan kas';
  END IF;
END $$;
DROP TABLE cash_approval_requests;
