#!/bin/bash

set -euo pipefail

# Production LaylaFlow uses Supabase/Postgres. The old SQLite preview database
# is intentionally not copied into deployment artifacts. Database structure and
# RLS are versioned under supabase/migrations and applied by the deployment
# pipeline against the configured Supabase project.

echo "ℹ️  Supabase/Postgres is the production database; no SQLite database is packaged."
