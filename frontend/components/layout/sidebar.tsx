"use client";

/**
 * Workspace sidebar (T094; research R21): All notes, Pinned, and the Tags panel. At 1280 px
 * and wider it sits beside the content; narrower screens open the same panel as a drawer from
 * the header's menu button. Profile is linked at the bottom (US6); the responsive three-pane
 * layout is T135.
 */
import { FileText, Menu, Pin, UserRound } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";

import { TagManager } from "@/components/tags/tag-manager";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { listHref, readListView } from "@/lib/notes/list-params";
import { cn } from "@/lib/utils";

function NavLink({
  href,
  current,
  icon: Icon,
  children,
}: {
  href: string;
  current: boolean;
  icon: typeof FileText;
  children: string;
}) {
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={cn(
        "flex min-h-9 items-center gap-2 rounded-md px-2 text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        current && "bg-accent font-medium",
      )}
    >
      <Icon className="size-4" aria-hidden="true" />
      {children}
    </Link>
  );
}

function SidebarContent() {
  const pathname = usePathname();
  const view = readListView(useSearchParams());
  const onList = pathname === "/app";
  const keep = { sort: view.sort, order: view.order };
  return (
    <div className="grid gap-6">
      <nav aria-label="Notes" className="grid gap-0.5">
        <NavLink
          href={listHref(keep)}
          current={onList && !view.pinnedOnly && !view.tagId}
          icon={FileText}
        >
          All notes
        </NavLink>
        <NavLink
          href={listHref({ ...keep, pinnedOnly: true })}
          current={onList && view.pinnedOnly}
          icon={Pin}
        >
          Pinned
        </NavLink>
      </nav>
      <TagManager />
      <nav aria-label="Account" className="grid gap-0.5">
        <NavLink href="/app/profile" current={pathname === "/app/profile"} icon={UserRound}>
          Profile
        </NavLink>
      </nav>
    </div>
  );
}

/** The sidebar beside the content, on wide screens only. */
export function Sidebar() {
  return (
    <aside
      aria-label="Sidebar"
      className="hidden w-64 shrink-0 overflow-y-auto border-e p-3 xl:block"
    >
      <Suspense>
        <SidebarContent />
      </Suspense>
    </aside>
  );
}

/** Header button that opens the sidebar as a drawer below 1280 px. */
export function SidebarDrawer() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  const search = useSearchParams().toString();
  // Close after choosing a view or tag.
  useEffect(() => setOpen(false), [pathname, search]);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button variant="ghost" size="icon" className="xl:hidden" aria-label="Open sidebar">
          <Menu className="size-5" aria-hidden="true" />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-72 overflow-y-auto p-3 pt-12">
        <SheetTitle className="sr-only">Sidebar</SheetTitle>
        <SheetDescription className="sr-only">Notes views and tags</SheetDescription>
        <SidebarContent />
      </SheetContent>
    </Sheet>
  );
}
