// How pages belong together. The first page is the home screen when it has doors, on its rail or on its grid; pages that
// share a "group" are one section with tabs. A deck without doors keeps the old way: every page in one row.

import type { PageDef, PanelLayout } from "../../shared/deck.ts";

export function homeOf(layout: Pick<PanelLayout, "pages">): PageDef | null {
  const first = layout.pages[0];
  return first && (first.rail || first.widgets.some((w) => w.type === "door")) ? first : null;
}

/** The pages you can swipe between from `pageId`. */
export function sectionOf(layout: Pick<PanelLayout, "pages">, pageId: string): PageDef[] {
  const home = homeOf(layout);
  if (!home) return layout.pages;
  const page = layout.pages.find((p) => p.id === pageId) ?? home;
  if (page === home || !page.group) return [page];
  return layout.pages.filter((p) => p !== home && p.group === page.group);
}
