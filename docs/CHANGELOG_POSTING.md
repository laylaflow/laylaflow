# Posting to the public changelog

Entries live in `content/changelog.json`. Edit the file on GitHub, commit to `main`, and the next deploy publishes it. Git keeps the full history.

Each entry has an `id` (unique), a `date` (`YYYY-MM-DD`), a `title`, a `category` and a `summary` written in plain language for customers.

Categories: `new`, `improved`, `fixed`, `security`.

Newest entries show first. An entry dated in the future stays hidden until that day (UTC), so you can prepare a launch note in advance.

```json
{
  "entries": [
    {
      "id": "2026-12-01-example",
      "date": "2026-12-01",
      "title": "Short title of the change",
      "category": "new",
      "summary": "One or two sentences on what changed and why it matters to the customer."
    }
  ]
}
```

Entries with a missing field, an unknown category, a duplicate id or an impossible date are skipped so a typo cannot break the page. The test suite checks the file, so run it before committing if you can.

Write only what has shipped. Do not describe plans, and do not name competitors.
