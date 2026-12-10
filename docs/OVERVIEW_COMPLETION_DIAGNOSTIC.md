# Completion evidence diagnostic, read-only

This tool does not enable the Overview completion flag, contact Customs, write the database, or add a date fallback. It compares a capped sample of uncached saved declarations against the installed production completion parser. Transfer only the three reviewed files to the matching working checkout (relative paths unchanged), not any raw data:

- `scripts/diagnose-overview-completion.sh`
- `scripts/diagnose-overview-completion.cjs`
- `scripts/lib/overview-completion-diagnostic.cjs`

Run from the checkout with its normal dependencies and injected database environment. Do not paste or print the database connection string:

```bash
bash scripts/diagnose-overview-completion.sh --max-companies 12 --per-cohort 12
```

It reads only active, nondeleted companies with an active member. Hard caps: 20 companies, 25 uncached rows per cohort/company, 768 KiB per returned XML, 10 seconds per SQL statement. Each DB transaction begins read-only. Without an explicit override, at most 432 sampled rows are requested. The input ordering is stable and bounded, not a statistical random sample.

Counts are raw stored rows, not deduplicated results. “EE hidden/visible” reflects a company when it is the active company; a combined view uses the chosen active company's setting for all its selected companies. Type missing from the summary is its own group. `rows` and `alreadyFilled` cover only the company slice inspected; never extrapolate from a truncated slice. `sampled` includes oversized rows and parser-positive controls. Diagnostic signals describe only production-parser misses. Signals can overlap; each structural signal is counted at most once per declaration. Exact clock buckets count protocol events, not declarations.

Only fixed labels and numeric aggregates leave the process. Lossless label decoding, semantically unproven similar wording, date-only shape and alternate field presence are observations, not new parsing rules. Nothing qualifies as a replacement for completion without confirming provenance and adding independent tests.
