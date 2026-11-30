/**
 * Moving the sales board sideways, which is wider than any screen: the mouse wheel (turned sideways
 * over the column headers, over the board's background, and over a column too short to scroll
 * itself), a trackpad's sideways swipe and a phone's swipe (the browser's own), the scrollbar,
 * click-and-drag on the board's background (never on a card, so cards still drag between columns),
 * the ◀ ▶ buttons (one column at a time) and the arrow keys once the board has focus.
 */
import { useCallback, useEffect, useState, type RefObject } from "react";

/** What sits under the pointer when the wheel turns, for wheelSideways. */
export interface WheelSpot {
  deltaX: number;
  deltaY: number;
  /** Over a column's header (its name and count). */
  overHead: boolean;
  /** The column under the pointer has more cards than fit, so it scrolls up and down itself; null when over no column. */
  columnScrolls: boolean | null;
  /** The board has more to show sideways. */
  boardScrolls: boolean;
}

/**
 * How far to move the board sideways for a turn of the wheel, or null to leave it to the browser
 * (a sideways swipe already moves the board; a column with more cards scrolls through them; a board
 * that all fits has nowhere to go).
 */
export function wheelSideways(w: WheelSpot): number | null {
  if (!w.boardScrolls || w.deltaY === 0 || Math.abs(w.deltaX) >= Math.abs(w.deltaY)) return null;
  if (w.overHead || w.columnScrolls !== true) return w.deltaY;
  return null;
}

/** Whether a column has more cards than fit. One that does keeps the wheel even at its end, so the board doesn't jump sideways mid-read. */
const scrolls = (el: HTMLElement) => el.scrollHeight > el.clientHeight + 1;

/** What pressing on the board can't start a drag of the board from: cards, links and controls. */
const NOT_BACKGROUND = "a, button, input, select, textarea, label, [draggable='true'], .board-older";

/**
 * Wires a board (`ref`, which scrolls sideways; its columns are `.board-col`, their headers
 * `.ghl-col-head`) for the ways above. Returns whether it's at either end, and `step` for ◀ ▶.
 */
export function useSidewaysScroll(ref: RefObject<HTMLElement | null>, ready: boolean) {
  const [ends, setEnds] = useState({ start: true, end: true });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const start = el.scrollLeft <= 1;
    const end = el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
    setEnds((e) => (e.start === start && e.end === end ? e : { start, end }));
  }, [ref]);

  useEffect(() => {
    const el = ref.current;
    if (!el || !ready) return;
    measure();
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey) return; // pinch to zoom
      const target = e.target as HTMLElement;
      const column = target.closest<HTMLElement>(".board-col");
      const move = wheelSideways({
        deltaX: e.deltaX,
        deltaY: e.deltaY,
        overHead: Boolean(target.closest(".ghl-col-head")),
        columnScrolls: column ? scrolls(column) : null,
        boardScrolls: el.scrollWidth > el.clientWidth + 1,
      });
      if (move === null) return;
      e.preventDefault();
      // Wheels that count lines rather than pixels (some mice on Windows and Linux).
      el.scrollLeft += e.deltaMode === 1 ? move * 32 : e.deltaMode === 2 ? move * el.clientWidth : move;
    };
    // Drag the background to pan, with a mouse; fingers swipe as the browser lets them.
    let pan: { x: number; left: number; id: number; moved: boolean } | null = null;
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0) return;
      if ((e.target as HTMLElement).closest(NOT_BACKGROUND)) return;
      pan = { x: e.clientX, left: el.scrollLeft, id: e.pointerId, moved: false };
    };
    const onMove = (e: PointerEvent) => {
      if (!pan || e.pointerId !== pan.id) return;
      const dx = e.clientX - pan.x;
      if (!pan.moved && Math.abs(dx) < 4) return;
      if (!pan.moved) {
        pan.moved = true;
        el.dataset.panning = "";
        el.setPointerCapture(e.pointerId);
      }
      el.scrollLeft = pan.left - dx;
    };
    const onUp = (e: PointerEvent) => {
      if (!pan || e.pointerId !== pan.id) return;
      if (pan.moved && el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      pan = null;
      delete el.dataset.panning;
    };
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    resize?.observe(el);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("scroll", measure, { passive: true });
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    return () => {
      resize?.disconnect();
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("scroll", measure);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
    };
  }, [ref, ready, measure]);

  /** One column to the left (-1) or right (1). */
  const step = (direction: -1 | 1) => {
    const el = ref.current;
    if (!el) return;
    const column = el.querySelector<HTMLElement>(".board-col");
    const gap = parseFloat(getComputedStyle(el).columnGap) || 12;
    el.scrollBy({ left: direction * ((column?.offsetWidth ?? 280) + gap), behavior: "smooth" });
  };
  return { atStart: ends.start, atEnd: ends.end, step };
}
