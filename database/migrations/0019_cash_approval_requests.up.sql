-- Antrean persetujuan cash-in / uang keluar laci di atas batas nominal (stores.cash_approval_limit).
-- Permintaan belum memengaruhi kas laci maupun rekening sampai disetujui.
CREATE TABLE cash_approval_requests (
  id uuid PRIMARY KEY, -- sama dengan id catatan yang akan dibuat (idempotensi)
  store_id uuid NOT NULL REFERENCES stores(id),
  kind text NOT NULL CHECK (kind IN ('MOVEMENT','OUT')),
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'PENDING_APPROVAL' CHECK (status IN ('PENDING_APPROVAL','APPROVED','REJECTED')),
  requested_by uuid NOT NULL REFERENCES users(id),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES users(id),
  decided_at timestamptz,
  reject_reason text,
  CONSTRAINT cash_requests_decision CHECK ((status = 'PENDING_APPROVAL') = (decided_by IS NULL)),
  CONSTRAINT cash_requests_reject_reason CHECK (status <> 'REJECTED' OR reject_reason IS NOT NULL)
);
CREATE INDEX cash_approval_requests_status_idx ON cash_approval_requests(store_id, status, requested_at);
