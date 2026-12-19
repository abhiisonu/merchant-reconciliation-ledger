-- An authenticator counter becomes unusable as soon as its transaction commits.
-- Existing enrollments have no prior counter recorded.
ALTER TABLE public.member_mfa
  ADD COLUMN last_accepted_step bigint CHECK (last_accepted_step >= 0);
