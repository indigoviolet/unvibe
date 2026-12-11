## The problem
An old server can split one header value across lines by putting a line break followed by spaces or a tab inside the value. The current standard calls that sequence an obsolete fold, and the parser preserves it verbatim inside the value, so the stored string still contains a raw carriage-return line-feed. [urllib3/urllib3#5020](https://github.com/urllib3/urllib3/pull/5020) starts from that behaviour: its description shows a folded `Set-Cookie` line staying folded in both urllib3's view and the parser's mapping.

That raw line break then leaked into visible behaviour. A cookie consumer such as Requests could re-emit the raw line break on a later request instead of seeing one unfolded value, and header validation written for single-line values never saw the folded form. The companion client had the mirror problem: [example-org/example-client#41](https://github.com/example-org/example-client/pull/41) documents a legacy server that still folds, which the client accepted without unfolding.

## The proposed solution
Unfold every obsolete fold into a single space at the point where response headers are normalised, in `src/urllib3/connection.py`, and keep both header holders — the parser's mapping and urllib3's view — in sync through one shared rewrite. [urllib3/urllib3#5020](https://github.com/urllib3/urllib3/pull/5020) implements the core substitution; [urllib3/urllib3#5177](https://github.com/urllib3/urllib3/pull/5177) hardens it a step further by replacing bare carriage-returns, line-feeds and NUL bytes in values with a space as well. On the client side, [example-org/example-client#42](https://github.com/example-org/example-client/pull/42) unfolds continuation lines before the cookie jar ever sees them, so a folded `Set-Cookie` arrives as one line.

## Decisions made along the way
The most consequential choice was to unfold rather than reject. Rejecting folded headers outright was on the table — [urllib3/urllib3#5036](https://github.com/urllib3/urllib3/pull/5036) proposed exactly that — but the merged direction treats old servers as a fact to normalise, not an error to surface, because strictness here would break reads against servers the library otherwise handles. A second decision was where to normalise: rewriting the parser message in place, once, instead of patching each consumer, which is why the connection path owns the conversion and downstream code stays unchanged.

## User-facing consequences
After these PRs, header values observed by callers never contain a raw fold: multi-line values arrive with one space where the break was, and bare line breaks and NUL bytes in values become spaces too. Cookie handling sees single-line `Set-Cookie` values, so jars and forwarding proxies no longer re-emit raw line breaks. The client library accepts the same legacy servers without changing its public API — unfolding happens before parsing, so existing integrations keep working.

## The arc of the PRs
[urllib3/urllib3#5020](https://github.com/urllib3/urllib3/pull/5020) is the base of the urllib3 stack: it establishes the unfold-into-one-space rule and the shared rewrite. [urllib3/urllib3#5177](https://github.com/urllib3/urllib3/pull/5177) builds directly on top of it, extending the same normalisation to bare line breaks and NUL bytes. The companion stack mirrors the work from the consumer side — [example-org/example-client#41](https://github.com/example-org/example-client/pull/41) first accepts folded lines from legacy servers, then [example-org/example-client#42](https://github.com/example-org/example-client/pull/42) unfolds them before they reach the jar. Together the four PRs close the loop: the server side stops emitting raw folds into values, and the client side stops trusting that it never will.

```json
{"title": "Folded response headers, end to end"}
```
