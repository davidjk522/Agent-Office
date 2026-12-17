import type { DragEvent } from "react";
import { useOfficeStore } from "../store/officeStore";

/** What a dragged mail card carries: its mail id. */
export const MAIL_DRAG_TYPE = "application/x-agent-office-mail";

/**
 * Lets a mail card from the mailbox be dropped on a character. The drop only opens the brief
 * for that agent; nothing is sent until the user sends it.
 */
export function mailDropTarget(agentAt: (clientX: number, clientY: number) => string | null) {
  const target = (event: DragEvent) =>
    event.dataTransfer.types.includes(MAIL_DRAG_TYPE) && !useOfficeStore.getState().replay ? agentAt(event.clientX, event.clientY) : null;
  return {
    onDragOver(event: DragEvent) {
      // Only a character accepts mail; everywhere else the cursor says so.
      if (!target(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    },
    onDrop(event: DragEvent) {
      const agentId = target(event);
      const mailId = event.dataTransfer.getData(MAIL_DRAG_TYPE);
      if (!agentId || !mailId) return;
      event.preventDefault();
      useOfficeStore.setState({ mailAssign: { mailId, agentId } });
    },
  };
}
