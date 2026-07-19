import { motion, AnimatePresence } from 'motion/react';
import type { ReactNode } from 'react';

interface PanelTransitionProps {
  panelKey: string;
  show: boolean;
  children: ReactNode;
}

/**
 * Wraps a full-screen panel overlay (TodoListPanel, PomodoroPanel, etc.)
 * so it fades and scales in/out instead of hard-mounting. The wrapped
 * panel's own internal JSX (its `fixed inset-0 ...` root) is untouched —
 * this only animates the mount/unmount transition around it.
 */
export default function PanelTransition({ panelKey, show, children }: PanelTransitionProps) {
  return (
    <AnimatePresence mode="wait">
      {show && (
        <motion.div
          key={panelKey}
          initial={PANEL_INITIAL}
          animate={PANEL_ANIMATE}
          exit={PANEL_EXIT}
          transition={PANEL_TRANSITION}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}

// Hoisted so a new object isn't allocated on every render.
const PANEL_INITIAL = { opacity: 0, scale: 0.98 };
const PANEL_ANIMATE = { opacity: 1, scale: 1 };
const PANEL_EXIT = { opacity: 0, scale: 0.98 };
const PANEL_TRANSITION = { duration: 0.18, ease: 'easeOut' as const };
