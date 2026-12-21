Answering which consumer re-emits the fold — pulling the code to ground the fix.That listing missed — trying the worktree root to locate the context.Found the layout — now fetching the fix hunks to answer precisely.Got the unfolding pattern — now checking where it's wired into the response.I have the fix details — now drafting the answer on the re-emitting consumer.A cookie jar such as Requests reading `HTTPMessage` directly, rather than `HTTPHeaderDict` [[desc:d-p2]].

`HTTPMessage` preserves `obs-fold` verbatim, so without the fix both holders carry the raw break and the jar can copy it onto the next request. The fix does `unfolding` once where the response is built — each `obs-fold` becomes one space via `_OBSOLETE_FOLD_RE.sub(" ", value)` [[diff:src-urllib3-connection.py:80-88]] — then rewrites `HTTPMessage` in place and builds `HTTPHeaderDict` from the same cleaned list [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]. That keeps the invariant that `HTTPMessage` and `HTTPHeaderDict` agree with no raw `obs-fold` left in either for that reader to copy.

```json
{
  "anchor": {"quote": "re-emit the raw CRLF", "block": "card:problem#b2"},
  "degraded": "The Requests cookie-jar extraction and re-emission behavior is claimed from the PR description; this checkout has no Requests source to verify it against."
}
```