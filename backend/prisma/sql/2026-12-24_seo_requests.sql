-- SEO Services (dealer portal): a third kind of request next to Add Pages and Build Your Own Theme.
-- Run 2026-12-24_design_request_threads.sql first. Safe to run more than once. Run it with psql -f (NOT inside BEGIN ... COMMIT).
ALTER TYPE "DesignRequestCategory" ADD VALUE IF NOT EXISTS 'SEO';
