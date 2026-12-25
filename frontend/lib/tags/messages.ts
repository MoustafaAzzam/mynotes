/** User-facing messages for tag actions (ui-states #19, #20; FR-TAG-01). */
import { ApiError } from "@/lib/api/client";

export function tagErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return "Something went wrong. Try again.";
  if (error.code === "DUPLICATE_TAG") return "You already have a tag with that name.";
  if (error.kind === "notFound") return "That tag no longer exists.";
  if (error.kind === "validation") {
    const field = error.details.fields?.[0];
    return field?.message ?? "That tag name isn't valid.";
  }
  if (error.kind === "rateLimited") return "Too many requests, try again shortly.";
  return "Couldn't reach MyNotes. Try again.";
}
