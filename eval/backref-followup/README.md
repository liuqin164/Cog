# Back-reference follow-up evaluation (#535 5.1)

One command from the repository root:

```bash
TMPDIR="$PWD/.cogmem/tmp" bun eval/backref-followup/run.ts
```

It seeds a throwaway in-memory kernel per probe and checks the deterministic recall result; no model
and no network. The five probes are the 5.1 family: a follow-up with prior context, one without,
a cross-midnight anchor, two candidate topics (menu), and a life-sensitive topic (must not leak).

`results.md` / `results.json` are written next to this file.
