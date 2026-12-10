/**
 * Side-effect-free seed entry (issue #454): e2e seeders reuse the
 * service's own migrate + summary code from the built dist
 * (`dist/seed.cjs`) instead of copying DDL or derivation rules — a
 * second copy is exactly what went stale on the batch B schema change.
 *
 * Only modules without import-time side effects may be re-exported
 * here (no server, no pipeline, no agents): importing this entry must
 * never start anything. The e2e helpers `require()` the built file
 * (plain CJS, no types needed) after `mise run build`.
 */
export { migrate } from "./store/migrate.js";
export { loadVersionFiles, saveVersionFiles } from "./versions/files.js";
export {
  deriveReviewSummary,
  titleFor,
  writeReviewSummary,
} from "./reviews/summary.js";
