/**
 * Live job-count chip (issues #98, #463): the small `running · queued`
 * indicator. One component for the review bar and the start-page row so
 * both render the same class, link and aria-label — accurate by
 * construction, since both count from the same job-queue source.
 * Renders nothing when no job is live, so it reserves no space.
 */
import { Link } from "react-router";
import type { JobCounts } from "@unvibe/shared";

export function Jcount({
  reviewId,
  counts,
}: {
  reviewId: string;
  counts: JobCounts;
}): React.JSX.Element | null {
  if (counts.running + counts.queued === 0) return null;
  const label = `${counts.running} running, ${counts.queued} queued`;
  return (
    <Link
      className={`jcount${counts.running > 0 ? " live" : ""}`}
      to={`/review/${encodeURIComponent(reviewId)}/debug`}
      aria-label={label}
      title={label}
    >
      {counts.running} · {counts.queued}
    </Link>
  );
}
