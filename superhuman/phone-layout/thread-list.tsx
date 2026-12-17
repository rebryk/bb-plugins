import type { PluginThreadHeaderActionProps } from "@get-bb/plugin-sdk/app";
import { Icon } from "../components/ui/icon";
import { useColumn } from "./new-thread";

/**
 * On a near-square touch screen, such as a foldable's, the thread's buttons
 * stand in a column at the right, and this one tops it: it shows or hides
 * the thread list with BB's own sidebar button.
 */
export function ThreadListButton(_: PluginThreadHeaderActionProps) {
  if (!useColumn()) return null;
  return (
    <button
      type="button"
      aria-label="Thread list"
      title="Thread list"
      onClick={() =>
        document
          .querySelector<HTMLElement>('button[data-sidebar="trigger"]')
          ?.click()
      }
      className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-[color:var(--subtle-foreground)] transition-colors duration-150 hover:bg-[var(--state-hover)] hover:text-muted-foreground hover:duration-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring max-md:pointer-coarse:size-9"
    >
      {/* BB's own icon for the sidebar button. */}
      <Icon
        name="PanelLeft"
        className="size-4 max-md:pointer-coarse:size-5"
        aria-hidden
      />
    </button>
  );
}
