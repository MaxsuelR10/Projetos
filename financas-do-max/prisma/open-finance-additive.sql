BEGIN;

CREATE TABLE IF NOT EXISTS public.financas_max_open_finance_sync (
  workspace_id text PRIMARY KEY,
  lease_token uuid,
  lease_until timestamptz,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  synchronized_at timestamptz,
  needs_retry boolean NOT NULL DEFAULT false
);

CREATE TABLE IF NOT EXISTS public.financas_max_open_finance_event (
  workspace_id text NOT NULL,
  event_id uuid NOT NULL,
  item_id uuid NOT NULL,
  event_type text NOT NULL,
  deleted_ids uuid[] NOT NULL DEFAULT '{}',
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, event_id)
);

CREATE INDEX IF NOT EXISTS financas_max_open_finance_event_item
  ON public.financas_max_open_finance_event (workspace_id, item_id, received_at);

COMMIT;
