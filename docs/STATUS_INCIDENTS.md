# Posting incidents and maintenance on /status

Notices live in `content/incidents.json`. Edit the file on GitHub, commit to `main`, and the next deploy publishes it. Git keeps the full history.

Each notice has an `id` (unique), a `title`, an `impact` (`minor`, `major` or `maintenance`) and a list of `updates`. Every update has `at` (ISO 8601 time, for example `2026-11-21T14:30:00Z`), a `status` and a plain-language `message`.

Statuses for incidents: `investigating`, `identified`, `monitoring`, `resolved`. Statuses for maintenance: `scheduled`, `in_progress`, `completed`.

Add a new update to the same notice as things change; do not create a new notice per update. A notice is shown as active until its latest update is `resolved` or `completed`, and stays under "Past incidents" for 90 days.

```json
{
  "incidents": [
    {
      "id": "2026-11-21-delayed-runs",
      "title": "Scheduled runs are delayed",
      "impact": "minor",
      "updates": [
        { "at": "2026-11-21T14:05:00Z", "status": "investigating", "message": "Some scheduled runs start several minutes late. We are looking into it." },
        { "at": "2026-11-21T14:40:00Z", "status": "resolved", "message": "Runs are on time again. No runs were lost." }
      ]
    }
  ]
}
```

Entries with a missing field, an unknown status or a bad date are skipped so a typo cannot break the page. The test suite checks the file, so run it before committing if you can.

A posted incident overrides a green health check in the banner, because the automatic checks cannot see every kind of problem. Customers report problems from the link at the bottom of /status, which opens an email to the support address.
