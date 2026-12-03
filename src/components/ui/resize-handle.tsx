"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

function clampWidth(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

export function useResizableWidth({
  storageKey,
  defaultWidth,
  minWidth,
  maxWidth,
}: {
  storageKey: string;
  defaultWidth: number;
  minWidth: number;
  maxWidth: number;
}) {
  const [width, setWidthState] = useState<number>(defaultWidth);

  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw !== null) {
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
          // eslint-disable-next-line react-hooks/set-state-in-effect
          setWidthState(clampWidth(parsed, minWidth, maxWidth));
        }
      }
    } catch {
      // ignore storage errors in restricted environments
    }
  }, [storageKey, minWidth, maxWidth]);

  const setWidth = useCallback(
    (next: number) => {
      const clamped = clampWidth(next, minWidth, maxWidth);
      setWidthState(clamped);
      try {
        window.localStorage.setItem(storageKey, String(clamped));
      } catch {
        // ignore storage errors
      }
    },
    [storageKey, minWidth, maxWidth]
  );

  const resetWidth = useCallback(() => {
    setWidth(defaultWidth);
  }, [defaultWidth, setWidth]);

  return { width, setWidth, resetWidth };
}

interface ResizeHandleProps {
  /**
   * "grow-right": handle sits on the right edge of a left-side panel
   * (dragging right increases width).
   * "grow-left": handle sits on the left edge of a right-side panel
   * (dragging left increases width).
   */
  direction: "grow-right" | "grow-left";
  width: number;
  minWidth: number;
  maxWidth: number;
  onResize: (nextWidth: number) => void;
  onReset: () => void;
  label: string;
  className?: string;
}

export function ResizeHandle({
  direction,
  width,
  minWidth,
  maxWidth,
  onResize,
  onReset,
  label,
  className,
}: ResizeHandleProps) {
  const [dragging, setDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
    };
  }, []);

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();

      const startX = e.clientX;
      const startWidth = width;
      const prevCursor = document.body.style.cursor;
      const prevSelect = document.body.style.userSelect;

      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      setDragging(true);

      const onMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const next =
          direction === "grow-right" ? startWidth + dx : startWidth - dx;
        onResize(next);
      };

      const finish = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        document.body.style.cursor = prevCursor;
        document.body.style.userSelect = prevSelect;
        setDragging(false);
        cleanupRef.current = null;
      };

      cleanupRef.current = finish;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    },
    [direction, width, onResize]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      const step = e.shiftKey ? 48 : 16;
      if (e.key === "ArrowRight") {
        e.preventDefault();
        onResize(direction === "grow-right" ? width + step : width - step);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        onResize(direction === "grow-right" ? width - step : width + step);
      } else if (e.key === "Enter") {
        e.preventDefault();
        onReset();
      }
    },
    [direction, width, onResize, onReset]
  );

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      tabIndex={0}
      title="Drag to resize · Double-click to reset"
      onPointerDown={handlePointerDown}
      onDoubleClick={onReset}
      onKeyDown={handleKeyDown}
      className={cn(
        "group relative z-20 hidden w-1.5 shrink-0 cursor-col-resize select-none items-center justify-center transition-colors focus:outline-none lg:flex",
        "-mx-[3px]",
        className
      )}
    >
      {/* Subtle 1px track highlight on hover / active drag */}
      <span
        className={cn(
          "h-full w-px transition-colors",
          dragging
            ? "bg-primary"
            : "bg-transparent group-hover:bg-primary/60 group-focus-visible:bg-primary"
        )}
      />
      {/* Visible center pill while hovering or dragging */}
      <span
        className={cn(
          "pointer-events-none absolute h-8 w-1 rounded-full transition-opacity",
          dragging
            ? "bg-primary opacity-100"
            : "bg-muted-foreground/60 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100"
        )}
      />
    </div>
  );
}

