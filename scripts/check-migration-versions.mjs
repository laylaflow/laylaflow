import { readdir } from "node:fs/promises";
import { join } from "node:path";

const directory = join(process.cwd(), "supabase", "migrations");
const files = (await readdir(directory)).filter((file) => file.endsWith(".sql"));
const versions = new Map();
const invalid = [];

for (const file of files) {
  const match = /^(\d+)_([a-z0-9][a-z0-9_-]*)\.sql$/i.exec(file);
  if (!match) {
    invalid.push(file);
    continue;
  }
  const version = match[1];
  const existing = versions.get(version) ?? [];
  existing.push(file);
  versions.set(version, existing);
}

const duplicates = [...versions.entries()].filter(([, names]) => names.length > 1);
if (invalid.length || duplicates.length) {
  if (invalid.length) {
    console.error("Invalid Supabase migration filenames:", invalid.join(", "));
  }
  for (const [version, names] of duplicates) {
    console.error(`Duplicate migration version ${version}: ${names.join(", ")}`);
  }
  process.exitCode = 1;
} else {
  console.log(`Validated ${files.length} Supabase migration files: version prefixes are unique.`);
}
