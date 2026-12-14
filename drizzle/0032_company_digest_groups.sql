CREATE TABLE company_group_snapshots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  daily_date date NOT NULL,
  stage2_run_id uuid,
  input_hash text NOT NULL,
  grouping_status text NOT NULL CHECK (grouping_status IN ('success', 'failed')),
  publication_status text NOT NULL DEFAULT 'draft' CHECK (publication_status IN ('draft', 'published', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX company_group_snapshots_daily_created_idx ON company_group_snapshots (daily_date, created_at);
--> statement-breakpoint
CREATE UNIQUE INDEX company_group_snapshots_daily_published_unique ON company_group_snapshots (daily_date) WHERE publication_status = 'published';
--> statement-breakpoint
CREATE TABLE company_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_id uuid NOT NULL REFERENCES company_group_snapshots(id) ON DELETE CASCADE,
  company text NOT NULL,
  hint text NOT NULL,
  ranking_summary text NOT NULL,
  representative_content_id uuid REFERENCES processed_contents(id),
  ai_rank integer,
  display_rank integer,
  title text,
  title_zh text,
  summary text,
  summary_zh text,
  content_input_hash text,
  prompt_version_id uuid,
  publication_status text NOT NULL DEFAULT 'candidate' CHECK (publication_status IN ('candidate', 'published', 'fallback')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX company_groups_snapshot_id_idx ON company_groups (snapshot_id);
--> statement-breakpoint
CREATE TABLE company_group_items (
  company_group_id uuid NOT NULL REFERENCES company_groups(id) ON DELETE CASCADE,
  processed_content_id uuid NOT NULL REFERENCES processed_contents(id),
  active boolean NOT NULL DEFAULT true,
  CONSTRAINT company_group_items_group_content_unique UNIQUE (company_group_id, processed_content_id)
);
--> statement-breakpoint
CREATE INDEX company_group_items_content_idx ON company_group_items (processed_content_id);
