# Workspace reconciliation

The Worker registers workspace_reconcile alongside workspace reads for a project with a reader. The normal tool registry exposes it under workspace.read. No separate scheduler or keyword routing. The caller chooses two files and maps each reference, signed amount and currency column using the header. Use independent exports with the same sign convention, period and granularity. Provenance and completeness of the underlying records remain unverified.

Use synthetic or redacted data only in general project workspaces. Files may be exposed to other project tools and previews. This is not a private accounting archive.

Each input must be an unquoted UTF-8 table with a header, up to 24000 characters, delimited by semicolon, comma or tab. Example using semicolons:

    invoice;paid;unit
    A12;-20,50;SEK

One unique reference on each side with equal currency and amount is a candidate only. No conversion or rounding. Totals include all rows per currency in hundredths. Exceptions use 1-based physical line numbers including the header. If truncated, only the first 40 exception groups are shown. Resolve missing or ambiguous evidence before drawing conclusions. A zero difference does not establish correctness. No bank access, journal entries, tax decisions or payments.
