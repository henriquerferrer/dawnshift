import { Component, createRef, type ReactNode } from "react";

type Place = { element: Element; top: number } | null;

/**
 * Keeps what the reader looks at where it is when something is added above it. Most browsers do
 * that by themselves. For the others, such as Safari, this scrolls by as much as it moved. It goes
 * by the items of lists and by headers.
 */
export class KeepsPlace extends Component<{ children: ReactNode }> {
  readonly #part = createRef<HTMLDivElement>();

  override getSnapshotBeforeUpdate(): Place {
    // At the top the reader wants to see what is new.
    if (window.scrollY <= 0 || CSS.supports("overflow-anchor", "auto")) return null;
    for (const element of this.#part.current?.querySelectorAll("header, li") ?? []) {
      const { top, bottom } = element.getBoundingClientRect();
      if (bottom > 0) return { element, top };
    }
    return null;
  }

  override componentDidUpdate(_: unknown, __: unknown, place: Place): void {
    if (!place?.element.isConnected) return;
    window.scrollBy(0, place.element.getBoundingClientRect().top - place.top);
  }

  override render(): ReactNode {
    return <div ref={this.#part}>{this.props.children}</div>;
  }
}
