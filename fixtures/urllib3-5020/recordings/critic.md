Critic pass — probing the fold handling for gaps.Confirmed the pattern and sync logic — now stress-testing duplicate handling and bare breaks.## Evidence {#f1-evidence}

The fast path returns early unless the value contains CRLF, so a value with a lone LF or CR never reaches the substitution. [[diff:src-urllib3-connection.py:80-88]]

The pattern itself can only match CRLF, with required trailing SP/HTAB. [[diff:src-urllib3-connection.py:80-88]]

It therefore cannot match an LF-only fold of the form `\n ` / `\n\t`, nor a lone `\r` / `\n` inside the value.

The socket payload exercises only CRLF folds in every SP/HTAB combination. [[diff:test-with_dummyserver-test_socketlevel.py:99-118]]

The socket assertion that no value contains `\r` or `\n` is checked only on that CRLF-only payload. [[diff:test-with_dummyserver-test_socketlevel.py:135-137]]

The unit parametrize likewise covers only CRLF folds and one tab-without-break passthrough. [[diff:test-test_connection.py:214-224]]

## Assessment {#f1-assessment}

If `http.client` preserves an LF-only fold verbatim, the raw `\n` survives in both the `HTTPHeaderDict` and the `HTTPMessage`, re-emitting the exact bug this change claims to fix for CRLF.

I did not execute the parser locally, so this depends on the unchecked behaviour of whether `http.client` accepts single-LF line endings and preserves `\n ` inside a value — RFC 9112 permits recipients to recognize a single LF, and Python's parser is historically tolerant.

Severity is medium: it needs a non-compliant or attacker-controlled origin, but that is precisely the cookie-re-emission threat model. Close it by widening the pattern/fast-path to `\r\n|\n|\r` or by explicitly handling bare breaks, plus one test sending `Set-Cookie: a=1\n two` and asserting no `\n` in either holder.

## Evidence {#f2-evidence}

When any value changes, the code deletes every field and re-adds every field to keep identity. [[diff:src-urllib3-connection.py:102-108]]

Each `del message[name]` scans the message header list, so `n` headers costs `O(n²)` deletes plus rebuild, even if one header folded.

Correctness of the loop with duplicates depends on `__delitem__` deleting exactly one occurrence per call.

The only duplicate coverage is one unit case with two identical-case `Set-Cookie` fields. [[diff:test-test_connection.py:226-249]]

There is no case-variant duplicate case, no many-header case, and no long-value case despite the comment claiming linear-time avoidance of quadratic backtracking. [[diff:src-urllib3-connection.py:80-88]]

The socket fixture has ~8 headers. [[diff:test-with_dummyserver-test_socketlevel.py:99-118]]

## Assessment {#f2-assessment}

If `EmailMessage.__delitem__` on any supported Python deleted all matches instead of one, the second `del Set-Cookie` would raise `KeyError` and break `getresponse`; even with single-delete semantics the path is needlessly quadratic in attacker-controlled header count.

This is medium confidence because it depends on undocumented `HTTPMessage` delete semantics across versions — which version's behaviour is authoritative was not pinned. Severity is low-medium for availability/correctness, not security. Close it by deleting/replacing only changed indices or by snapshotting unique names, plus a test with case-variant duplicates and a many-header/long-value regression.

```json
{"findings": [{"title": "Bare LF / lone CR bypass unfolding", "confidence": "medium", "summary": "Fast-path and regex handle only CRLF, leaving LF-only folds with raw newlines in both header holders.", "suggestedComment": {"text": "This only unfolds `\\r\\n` + WS. Should LF-only (`\\n `) or lone `\\r` also unfold/rejected? The `all(\"\\r\"/\"\\n\" not in v)` assertion only covers CRLF payloads — consider broadening the pattern/fast-path and adding an LF-only folded Set-Cookie case.", "diff": "diff:src-urllib3-connection.py:86"}, "cardIds": ["f1-evidence", "f1-assessment"]}, {"title": "Message resync is quadratic and relies on single-delete semantics", "confidence": "medium", "summary": "Delete-all/re-add-all touches every header and assumes del removes one occurrence; O(n^2) with no many-header/long-value test.", "suggestedComment": {"text": "This deletes + re-adds every field when one folds, relying on `del` removing a single duplicate. Could we replace only changed entries in place? At minimum please add case-variant duplicate and many-header coverage.", "diff": "diff:src-urllib3-connection.py:105"}, "cardIds": ["f2-evidence", "f2-assessment"]}]}
```