# Company Configuration

Use `agents` and `list` to resolve IDs. For an authorized edit, export the current configuration with `config COMPANY_ID`, edit the requested fields, and apply it with `save COMPANY_JSON_FILE`. The config includes goals and briefs, so read it only when the task needs those fields. Preserve all unrelated fields and keep the exported ID and revision. If the revision has changed, fetch the current configuration and reconcile the requested edit before saving. To create a company, omit its ID and revision and provide a UUID for each new department.

The JSON file has the following shape. Use actual repository paths and saved definition UUIDs.

```json
{
  "name": "Documentation",
  "repo": "/absolute/path/to/repo",
  "goal": "Maintain the product documentation.",
  "departments": [
    {
      "id": "12345678-1234-4234-8234-123456789012",
      "name": "API Docs",
      "goal": "Keep endpoint guides aligned with releases.",
      "leadId": "12345678-1234-4234-8234-123456789013",
      "members": [
        {
          "definitionId": "12345678-1234-4234-8234-123456789013",
          "brief": "Review the public HTTP API.",
          "stage": 1
        }
      ]
    }
  ]
}
```

Member stages are integers from 1 through 16. The lead must appear in the membership. Review the company's workflow and repository before assigning work.

Run `duplicate COMPANY_ID ABSOLUTE_REPO --name NAME` to save a new company using the source's goals, departments, and member settings at the requested repository. The copy has its own IDs, revision, jobs, channels, and sessions. Assignments are a separate operation.

Run `appearance DEFINITION_ID PNG_FILE` for an 8-bit RGBA PNG from 128 to 2048 pixels per side, up to 2 MiB. Use a 4 × 4 grid of square cells for status poses or a 4 × 6 grid to add dedicated walking and coffee poses. Use `corgi` or `robot` for a preset. Appearance is scoped to the saved definition and applies wherever the Office displays that definition.
