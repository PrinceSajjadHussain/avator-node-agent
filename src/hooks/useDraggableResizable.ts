import { useCallback, useEffect, useRef } from "react";

const MIN_WIDTH = 160;
const MAX_WIDTH = 520;

export interface UseDraggableResizableResult {
  widgetRef: React.RefObject<HTMLDivElement>;
  dragHandleRef: React.RefObject<HTMLDivElement>;
  resizeHandleRef: React.RefObject<HTMLDivElement>;
  onDragPointerDown: (e: React.PointerEvent) => void;
  onResizePointerDown: (e: React.PointerEvent) => void;
}

/** Drag-to-move + drag-to-resize behavior for the floating avatar widget. */
export function useDraggableResizable(): UseDraggableResizableResult {
  const widgetRef = useRef<HTMLDivElement>(null);
  const dragHandleRef = useRef<HTMLDivElement>(null);
  const resizeHandleRef = useRef<HTMLDivElement>(null);

  const clampToViewport = useCallback(() => {
    const widget = widgetRef.current;
    if (!widget) return;
    const rect = widget.getBoundingClientRect();
    const maxLeft = window.innerWidth - rect.width - 4;
    const maxTop = window.innerHeight - rect.height - 4;
    const left = Math.min(Math.max(parseFloat(widget.style.left) || rect.left, 4), Math.max(maxLeft, 4));
    const top = Math.min(Math.max(parseFloat(widget.style.top) || rect.top, 4), Math.max(maxTop, 4));
    widget.style.left = `${left}px`;
    widget.style.top = `${top}px`;
  }, []);

  const pinToLeftTop = useCallback(() => {
    const widget = widgetRef.current;
    if (!widget) return;
    const rect = widget.getBoundingClientRect();
    widget.style.left = `${rect.left}px`;
    widget.style.top = `${rect.top}px`;
    widget.style.right = "auto";
    widget.style.bottom = "auto";
  }, []);

  useEffect(() => {
    const onResize = () => {
      if (widgetRef.current?.style.left) clampToViewport();
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [clampToViewport]);

  const onDragPointerDown = useCallback(
    (e: React.PointerEvent) => {
      const widget = widgetRef.current;
      const handle = dragHandleRef.current;
      if (!widget || !handle) return;
      if ((e.target as HTMLElement).closest("[data-no-drag]")) return;

      pinToLeftTop();
      const rect = widget.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      const offsetY = e.clientY - rect.top;
      handle.setPointerCapture(e.pointerId);

      const onMove = (ev: PointerEvent) => {
        widget.style.left = `${ev.clientX - offsetX}px`;
        widget.style.top = `${ev.clientY - offsetY}px`;
        clampToViewport();
      };
      const onUp = (ev: PointerEvent) => {
        handle.releasePointerCapture(ev.pointerId);
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
    },
    [clampToViewport, pinToLeftTop]
  );

  const onResizePointerDown = useCallback(
    (e: React.PointerEvent) => {
      e.stopPropagation();
      const widget = widgetRef.current;
      const handle = resizeHandleRef.current;
      if (!widget || !handle) return;

      pinToLeftTop();
      const startX = e.clientX;
      const startWidth = widget.getBoundingClientRect().width;
      handle.setPointerCapture(e.pointerId);

      const onMove = (ev: PointerEvent) => {
        const next = Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, startWidth + (ev.clientX - startX)));
        widget.style.width = `${next}px`;
      };
      const onUp = (ev: PointerEvent) => {
        handle.releasePointerCapture(ev.pointerId);
        handle.removeEventListener("pointermove", onMove);
        handle.removeEventListener("pointerup", onUp);
      };
      handle.addEventListener("pointermove", onMove);
      handle.addEventListener("pointerup", onUp);
    },
    [pinToLeftTop]
  );

  return { widgetRef, dragHandleRef, resizeHandleRef, onDragPointerDown, onResizePointerDown };
}
