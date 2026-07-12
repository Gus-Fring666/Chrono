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
          initial={{ opacity: 0, scale: 0.98 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.98 }}
          transition={{ duration: 0.18, ease: 'easeOut' }}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
