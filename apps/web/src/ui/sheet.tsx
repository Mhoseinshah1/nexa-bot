import type { ReactNode } from 'react';
import { Modal } from './overlays';

/**
 * A small centred window for a quick choice (shortcuts, table display, page sections). It is the
 * kit's `Modal`, so the focus trap, Escape and the step-up window above it all behave the same.
 */
export function Sheet({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  return (
    <Modal open onClose={close} title={title}>
      <div className="ws-inner">{children}</div>
    </Modal>
  );
}
