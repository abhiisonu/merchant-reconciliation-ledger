-- Prevent pre-upgrade proposals from bypassing the narrower matching policy.
UPDATE match_proposals SET status='stale', updated_at=now()
WHERE status='pending' AND (key LIKE 'allocate-flow/%' OR rule_id='RX-SETTLE-TOLERANCE');
