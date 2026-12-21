Explaining the quadratic case — pulling the pattern to ground it.A long run of `SP`/`HTAB` inside a single value that also contains `CRLF` — for example thousands of spaces followed by `x\r\n `, or thousands of spaces ending in a bare `\r\n` with no trailing whitespace.

With a naive `[ \t]*\r\n[ \t]+` the engine tries that optional leading run at every offset inside the run, then backtracks length-by-length looking for `CRLF`. That is `O(n²)` in the length of the run. The shipped guard `(?<![ \t])` forces the optional run to match only at the start of a run, so each whitespace run is entered once [[diff:src-urllib3-connection.py:80-88]].

The fast path `if "\r\n" not in value` means pure spaces alone never reach the pattern — the trigger must smuggle a `CRLF` elsewhere in the same value to pass that check [[diff:src-urllib3-connection.py:80-88]]. That still matters for the contract: `unfolding` runs on every response at `getresponse` time, so a slow pattern would turn cleaning into a CPU blowup while trying to guarantee no raw `CRLF` from `obs-fold` remains in `HTTPMessage` or `HTTPHeaderDict`.

Yes, it is attacker-controlled. Header values arrive as bytes from the origin and are held verbatim in `HTTPMessage` before `unfolding`, so a malicious or compromised server can send a long whitespace run plus a fold in e.g. `Set-Cookie` and force every client through that path.

### Follow-ups

- What length of leading spaces makes timing of the guarded versus naive pattern diverge on `"<spaces>\r\n"` with no trailing whitespace?
- Does a value like `" "*5000 + "x\r\n y"` stay linear under the shipped pattern while still producing one space for the final `obs-fold`?

```json
{
  "anchor": {
    "quote": "avoids quadratic backtracking",
    "block": "card:decisions#b6"
  }
}
```