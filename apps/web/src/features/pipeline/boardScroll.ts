/**
 * Moving the sales board sideways, which is wider than any screen: the mouse wheel (turned sideways
 * over the column headers, and over the board's background or a column too short to scroll itself
 * once the page itself has scrolled as far as it goes that way, so the wheel never traps the page),
 * a trackpad's sideways swipe and a phone's swipe (the browser's own), the scrollbar,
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
  /** The page itself can still scroll the way the wheel turned (down to the board's scrollbar, or back up). */
  pageScrolls: boolean;
}

/**
 * How far to move the board sideways for a turn of the wheel, or null to leave it to the browser
 * (a sideways swipe already moves the board; a column with more cards scrolls through them; a board
 * that all fits has nowhere to go).
 */
export function wheelSideways(w: WheelSpot): number | null {
  if (!w.boardScrolls || w.deltaY === 0 || Math.abs(w.deltaX) >= Math.abs(w.deltaY)) return null;
  if (w.overHead) return w.deltaY;
  // The page comes first, so the bottom of the board and its scrollbar stay in reach.
  if (w.columnScrolls !== true && !w.pageScrolls) return w.deltaY;
  return null;
}

/** Whether a column has more cards than fit. One that does keeps the wheel even at its end, so the board doesn't jump sideways mid-read. */
const scrolls = (el: HTMLElement) => el.scrollHeight > el.clientHeight + 1;

/** Whether the page can still scroll the way the wheel turned (`deltaY` down when positive). */
function pageScrolls(deltaY: number): boolean {
  const page = document.scrollingElement ?? document.documentElement;
  return deltaY > 0 ? page.scrollTop + window.innerHeight < page.scrollHeight - 1 : page.scrollTop > 0;
}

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
    // Where the board starts on the page, so the columns' height (features.css) fits what's below it.
    el.style.setProperty("--board-top", `${Math.round(el.getBoundingClientRect().top + window.scrollY)}px`);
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
        pageScrolls: pageScrolls(e.deltaY),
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
      const target = e.target as HTMLElement;
      if (target.closest(NOT_BACKGROUND)) return;
      // A press on a scrollbar (the board's own along the bottom, or a column's down its side) is the scrollbar's.
      if (e.clientY >= el.getBoundingClientRect().top + el.clientTop + el.clientHeight) return;
      const column = target.closest<HTMLElement>(".board-col");
      if (column && e.clientX >= column.getBoundingClientRect().left + column.clientLeft + column.clientWidth) return;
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
    // Re-measure when the board or its columns change size (cards load, a column's older list
    // opens, the brand or range changes), not only when it scrolls, so ◀ ▶ show the right ends.
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    const watch = () => {
      if (!resize) return;
      resize.disconnect();
      resize.observe(el);
      for (const child of Array.from(el.children)) resize.observe(child);
    };
    watch();
    const columns = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => { watch(); measure(); });
    columns?.observe(el, { childList: true });
    window.addEventListener("resize", measure);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("scroll", measure, { passive: true });
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    return () => {
      resize?.disconnect();
      columns?.disconnect();
      window.removeEventListener("resize", measure);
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
