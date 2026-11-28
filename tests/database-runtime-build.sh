#!/bin/bash
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "$BUILD_DIR"' EXIT

PROJECT_DIR="$PROJECT_DIR" BUILD_DIR="$BUILD_DIR" bash "$PROJECT_DIR/.zscripts/database-runtime-build.sh"

test ! -e "$BUILD_DIR/db/custom.db"
test ! -d "$BUILD_DIR/db"

grep -q "Supabase/Postgres" "$PROJECT_DIR/.zscripts/database-runtime-build.sh"
test -f "$PROJECT_DIR/supabase/migrations/0001_production_schema.sql"

echo "database-runtime-build production test passed"
