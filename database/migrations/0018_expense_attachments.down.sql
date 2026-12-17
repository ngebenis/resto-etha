DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM expense_attachments) THEN
    RAISE EXCEPTION 'Tidak bisa rollback 0018: sudah ada lampiran bukti pengeluaran';
  END IF;
END $$;
DROP TABLE expense_attachments;
