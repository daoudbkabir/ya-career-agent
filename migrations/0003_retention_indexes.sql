CREATE INDEX IF NOT EXISTS idx_requests_retention ON service_requests(status, delete_after);
CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback(created_at);
CREATE INDEX IF NOT EXISTS idx_sync_runs_started ON sync_runs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_audit_created ON admin_audit(created_at);
