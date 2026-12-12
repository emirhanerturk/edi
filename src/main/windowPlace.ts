// Where a window goes: the saved place while a display still shows it, and a new window a step down and right
// of the one in front, as macOS cascades windows.

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The saved place, if a display still shows enough of it (the display may have been disconnected). */
export function visiblePlace(saved: Rect | null | undefined, workAreas: Rect[]): Rect | undefined {
  if (!saved) return undefined;
  const visible = workAreas.some((area) => {
    const overlapX = Math.min(saved.x + saved.width, area.x + area.width) - Math.max(saved.x, area.x);
    const overlapY = Math.min(saved.y + saved.height, area.y + area.height) - Math.max(saved.y, area.y);
    return overlapX > 120 && overlapY > 80;
  });
  return visible ? saved : undefined;
}

/** How far a new window steps down and to the right of the one in front. */
export const CASCADE = 28;

/**
 * A new window's place: a step down and right of `from`, the window in front, on the display that shows
 * the middle of it; back to that display's left or top edge where the step would cross its right or bottom.
 */
export function cascadePlace(from: Rect, workAreas: Rect[]): Rect {
  const middleX = from.x + from.width / 2;
  const middleY = from.y + from.height / 2;
  const area =
    workAreas.find((candidate) => middleX >= candidate.x && middleX < candidate.x + candidate.width && middleY >= candidate.y && middleY < candidate.y + candidate.height) ??
    workAreas[0];
  let x = from.x + CASCADE;
  let y = from.y + CASCADE;
  if (area && x + from.width > area.x + area.width) x = area.x;
  if (area && y + from.height > area.y + area.height) y = area.y;
  return { x, y, width: from.width, height: from.height };
}
