### Decisions and questions [[card:decisions]] (revision 2)

Decisions

This card records the choices the change makes, what must stay true afterwards, what is left uncertain, and what other code can now rely on. Each choice is slowed down below so the step from what the code does to why it has to be this way is explicit. [[desc:d-p1]] [[diff:src-urllib3-connection.py:80-88]]

1. One space per obs-fold through unfolding.

Replacing each obs-fold with a single space follows the unfolding rule the description attributes to the current header standard, rather than the two obvious alternatives. [[desc:d-p1]] [[diff:src-urllib3-connection.py:80-88]]

The first alternative that was not chosen would be to delete the break entirely. The inferred reason it was not chosen is that deletion would join two tokens with no separator, for example turning two words into one word. [[desc:d-p1]] [[diff:src-urllib3-connection.py:80-88]]

The second alternative that was not chosen would be to keep the surrounding whitespace verbatim. The inferred reason it was not chosen is that keeping it verbatim would preserve alignment spaces that were never part of the value, for example keeping four indentation spaces as if they were data. [[desc:d-p1]] [[diff:src-urllib3-connection.py:80-88]]

The chosen unfolding — in plain words, unfolding is replacing each folded line break and its surrounding whitespace with one space — keeps one separator and no more. The reason for one space is inferred from the standard cited in the description rather than stated in the code. [[desc:d-p1]] [[diff:src-urllib3-connection.py:80-88]]

2. The pattern shape and its lookbehind.

The code performs unfolding with a pattern that matches an optional run of spaces and tabs before the break plus the required whitespace after the break. The harder-to-read part is a lookbehind — in plain words, a lookbehind is a small check in the pattern that looks at the character just before the current position without consuming it, here used to test that the optional spaces and tabs do not start in the middle of a whitespace run. [[diff:src-urllib3-connection.py:80-88]]

In order, the pattern means: optionally match spaces and tabs before CRLF, but only when that run does not start at the beginning of a whitespace run because the lookbehind forbids starting after a space or tab, then match CRLF, then require one or more spaces or tabs after CRLF. [[diff:src-urllib3-connection.py:80-88]]

The comment on the pattern states that starting the optional match at the beginning of a run avoids quadratic backtracking for long values. That trades a slightly harder-to-read pattern with a lookbehind for linear-time behaviour on adversarial inputs. The reason is stated in the code, and no simpler pattern or existing helper is cited as the alternative. [[diff:src-urllib3-connection.py:80-88]]

That same shape explains what the pattern does not match. The pattern and its fast-path check only CRLF, so a bare LF — in plain words, a bare LF is a line-feed character `\n` appearing alone without a carriage-return `\r` in front of it, unlike CRLF which is `\r\n` together — would not be matched, and a lone `\r` alone would not be matched either. The socket and unit tables only exercise CRLF, so bare LF remains outside the tested unfolding path. [[diff:src-urllib3-connection.py:80-88]] [[diff:test-test_connection.py:214-224]] [[diff:test-with_dummyserver-test_socketlevel.py:99-118]]

3. Where responsibility lives.

Responsibility lives in the connection layer, in two small helpers called just before HTTPHeaderDict is built, rather than inside HTTPHeaderDict itself or in each consumer. [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]

That placement means every response flowing through that `getresponse` path is cleaned once, in one place, through unfolding, rather than in each downstream consumer. The reason for centralizing there is inferred from the placement, not stated: one central unfolding avoids fixing the same value in many readers. The limit is also inferred: any code that reads HTTPMessage through a different path would not be covered. [[diff:src-urllib3-connection.py:91-110]] [[diff:src-urllib3-connection.py:647-651]]

4. How HTTPMessage is brought into agreement.

When a value changes, the code deletes every field from HTTPMessage and re-inserts the cleaned pairs in order, preserving the identity of HTTPMessage while synchronising its contents with HTTPHeaderDict. [[desc:d-p2]] [[diff:src-urllib3-connection.py:91-110]]

This matters because of interleaved duplicates — in plain words, interleaved duplicates are repeated header fields with the same name that have other different headers between them, for example `Set-Cookie`, then `X-Second`, then `Set-Cookie` again. A fix that only patched changed positions would need to handle those interleaved duplicates and ordering explicitly. [[desc:d-p2]] [[diff:src-urllib3-connection.py:91-110]] [[diff:test-test_connection.py:226-249]]

An alternative that only replaced the changed fields in place would avoid rebuilding untouched fields but would need that duplicate-name and ordering handling. The chosen rebuild keeps names, order, duplicates including interleaved duplicates, payload, policy, and defects, at the cost of touching every field when any one field contains obs-fold. [[desc:d-p2]] [[diff:src-urllib3-connection.py:91-110]] [[diff:test-test_connection.py:226-249]]

[Example] Walk through one obs-fold in the order things happen. The wire carries `Set-Cookie: ___utmvbtouVBFmB=gZg` followed by CRLF plus four spaces and then `XbNOjalT: Lte; path=/; Max-Age=900` on the next line. HTTPMessage first stores the two physical lines as one value containing the embedded break plus the surrounding spaces: `___utmvbtouVBFmB=gZg\r\n    XbNOjalT: Lte; path=/; Max-Age=900`. Unfolding then replaces that whole break-and-whitespace run with a single space. HTTPMessage is rewritten in place by delete and re-insert and HTTPHeaderDict is built from the same cleaned list, so both HTTPMessage seen through `_original_response` and HTTPHeaderDict expose `___utmvbtouVBFmB=gZg XbNOjalT: Lte; path=/; Max-Age=900` with one space, not zero and not four spaces. [[diff:test-with_dummyserver-test_socketlevel.py:99-127]] [[diff:test-with_dummyserver-test_socketlevel.py:139-146]] [[diff:src-urllib3-connection.py:80-88]] [[diff:src-urllib3-connection.py:91-110]]

Invariants

After the `getresponse` step, no header value in either HTTPHeaderDict or HTTPMessage contains a raw carriage return or line feed introduced by obs-fold, and the two holders agree on each name-value pair including duplicates and order. [[diff:test-with_dummyserver-test_socketlevel.py:124-146]] [[diff:test-test_connection.py:236-249]]

The socket test enforces the first half by asserting that no value in HTTPHeaderDict contains either `\r` or `\n`, which covers CRLF obs-fold but does not cover bare LF because the payload contains only CRLF obs-fold. Both the socket and unit tests enforce agreement on the cookie pairs between HTTPMessage and HTTPHeaderDict. [[diff:test-with_dummyserver-test_socketlevel.py:124-146]] [[diff:test-test_connection.py:236-249]]

Adjacent obs-fold sequences collapse without losing the separator through unfolding: two back-to-back obs-fold sequences produce two spaces, not zero or one, so `one\r\n \r\n\tthree` becomes `one  three` with one space per obs-fold. Mixed runs of spaces and tabs around each break unfold cleanly through unfolding, for example `before \t\r\n\t  after` becomes `before after`. Ordinary values containing a tab but no line break pass through unchanged, for example `one\t two` stays `one\t two`. The parameter tables in both suites lock in those cases. [[diff:test-test_connection.py:214-224]] [[diff:test-with_dummyserver-test_socketlevel.py:104-133]]

Known uncertainties

The change explicitly leaves validation of whitespace before the colon and header-name checks to separate work, so an obs-fold value undergoes unfolding even when the surrounding field might itself be malformed under stricter rules. [[desc:d-p4]]

What strict handling of such fields should do, and whether unfolding first could mask a field that should be rejected, would be settled by that separate scope. The concern is that after unfolding the original spacing that distinguished a continuation line from a new field is gone. [[desc:d-p4]] [[diff:src-urllib3-connection.py:80-88]]

The rewrite assumes that deleting and re-inserting fields preserves everything downstream code observes about HTTPMessage beyond the tested payload, policy, and defects. Whether ordering of duplicate fields including interleaved duplicates, internal case handling, or other HTTPMessage state survives on every supported Python version would be settled by running the unit preservation test across those versions. [[diff:src-urllib3-connection.py:91-110]] [[diff:test-test_connection.py:226-249]]

Interfaces other code depends on

The wire-visible effect is that folded header values, notably `Set-Cookie`, arrive unfolded with single spaces through unfolding where downstream code previously saw raw line breaks. Consumers that re-emit cookie values, such as cookie jars feeding the next request, now send the unfolded form. The changelog fragment announces that behaviour as a bug fix for the folded-header case. [[desc:d-p2]] [[diff:changelog-1362.bugfix.rst:1-3]]

The in-memory contract that HTTPMessage and HTTPHeaderDict agree is now enforced by rewriting HTTPMessage in place rather than only building a cleaned copy. Code holding a reference to HTTPMessage observes the cleaned values from unfolding without needing to look at HTTPHeaderDict. The socket test pins that aliasing by checking that the response's stored headers object is the HTTPMessage object and that both agree on `Set-Cookie` and on the mixed-whitespace case. [[diff:src-urllib3-connection.py:91-110]] [[diff:test-with_dummyserver-test_socketlevel.py:139-146]]

{"slower": {"cardId": "decisions"}}
