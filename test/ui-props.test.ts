import type { ComponentProps, ReactElement } from "react";
import { expectTypeOf, test } from "vitest";
import type { ConfirmDialog } from "../src/app/components/ui/ConfirmDialog.tsx";
import type { ListRow } from "../src/app/components/ui/ListRow.tsx";

// Checked by `just typecheck`: these say nothing when they run.

type Row = ComponentProps<typeof ListRow>;
type Dialog = ComponentProps<typeof ConfirmDialog>;

test("a row that opens in place is a button, never a link or plain text", () => {
  expectTypeOf<{ title: string; onClick: () => void; expanded: boolean }>().toExtend<Row>();
  expectTypeOf<{ title: string; href: string; expanded: boolean }>().not.toExtend<Row>();
  expectTypeOf<{ title: string; expanded: boolean }>().not.toExtend<Row>();
});

test("the text of a ConfirmDialog cannot hold a control, which Tab would never reach", () => {
  expectTypeOf<string>().toExtend<Dialog["children"]>();
  expectTypeOf<ReactElement>().not.toExtend<Dialog["children"]>();
});
