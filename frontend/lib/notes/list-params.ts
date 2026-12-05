/**
 * The list's URL query (research R21): `q`, `tag`, `sort`, `order`, and `view=pinned`.
 * Unknown or default values are dropped, so `/app` is the default list.
 */
import {
  DEFAULT_LIST_PARAMS,
  type ListParams,
  type NoteSort,
  type SortOrder,
} from "@/lib/api/notes";
import { trimPy } from "@/lib/text";

const SORTS: readonly NoteSort[] = ["updated_at", "created_at", "title"];
const ORDERS: readonly SortOrder[] = ["asc", "desc"];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const QUERY_MAX = 200;

export interface ListView extends ListParams {
  pinnedOnly: boolean;
}

type Readable = { get(name: string): string | null };

export function readListView(search: Readable): ListView {
  const sort = search.get("sort");
  const order = search.get("order");
  const tag = search.get("tag");
  const q = [...(search.get("q") ?? "")].slice(0, QUERY_MAX).join("");
  return {
    q: trimPy(q) ? q : "", // whitespace only is no search (as listHref writes it)
    tagId: tag && UUID.test(tag) ? tag.toLowerCase() : null,
    sort: SORTS.includes(sort as NoteSort) ? (sort as NoteSort) : DEFAULT_LIST_PARAMS.sort,
    order: ORDERS.includes(order as SortOrder) ? (order as SortOrder) : DEFAULT_LIST_PARAMS.order,
    pinnedOnly: search.get("view") === "pinned",
  };
}

export function listHref(view: Partial<ListView>): string {
  const query = new URLSearchParams();
  if (view.q && trimPy(view.q)) query.set("q", view.q);
  if (view.tagId) query.set("tag", view.tagId);
  if (view.sort && view.sort !== DEFAULT_LIST_PARAMS.sort) query.set("sort", view.sort);
  if (view.order && view.order !== DEFAULT_LIST_PARAMS.order) query.set("order", view.order);
  if (view.pinnedOnly) query.set("view", "pinned");
  const text = query.toString();
  return text ? `/app?${text}` : "/app";
}

export function listParamsOf(view: ListView): ListParams {
  return { q: trimPy(view.q), tagId: view.tagId, sort: view.sort, order: view.order };
}
