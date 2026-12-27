import { toPlainText, type MarkmapNode } from "@markmap/core";
import { parse } from "@markmap/parse";
import { combineGestures, defaultGestures, Markmap, SvgDomBackend, type Gestures } from "@markmap/view";
import { select } from "d3-selection";
import type { Root } from "mdast";
import { visit } from "unist-util-visit";

// Opening an old summary must not contact image hosts. The parser resolves
// reference images and HTML <img> tags before this plugin sees the document.
function localImagesOnly() {
  return (doc: Root) => {
    visit(doc, "image", (image, index, parent) => {
      if (!parent || index === undefined || image.url.startsWith("data:image/")) return;
      parent.children[index] = { type: "text", value: image.alt || "图片" };
    });
  };
}

export function parseMindmap(markdown: string): MarkmapNode {
  const { root } = parse(markdown, { plugins: [localImagesOnly] });
  if (root.type !== "root" || root.content.length) return root;

  // Some older summaries start with a list, a level-two heading or a paragraph.
  // Avoid an empty synthetic root taking up an extra level of the initial view.
  if (!root.notes.length && root.children.length === 1) return root.children[0];
  const lead = root.notes[0];
  if (lead?.after === 0 && lead.block.type === "paragraph") {
    root.content = lead.block.children;
    root.notes.shift();
  } else {
    root.content = [{ type: "text", value: "内容导图" }];
  }
  return root;
}

// Match the old macOS gestures: a two-finger scroll pans and a pinch
// (Ctrl + wheel in Chromium) is handled by Markmap's zoom behavior.
const trackpadPan: Gestures = (map) => {
  if (!navigator.userAgent.includes("Macintosh")) return () => {};
  const pan = (event: Event) => {
    if (!(event instanceof WheelEvent) || event.ctrlKey || event.defaultPrevented) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const { k } = map.transform;
    // Pass the source event so a pan interrupts an in-progress fit animation.
    select(map.element).call<[number, number, WheelEvent]>(
      map.zoomBehavior.translateBy, -event.deltaX / k, -event.deltaY / k, event
    );
  };
  map.element.addEventListener("wheel", pan, { capture: true, passive: false });
  return () => map.element.removeEventListener("wheel", pan, true);
};

const labelGestures: Gestures = (map) => {
  const click = (event: Event) => {
    if (!(event instanceof MouseEvent) || event.defaultPrevented) return;
    const hit = map.hitAt(...map.layoutPoint(event.clientX, event.clientY));
    // Links, notes and circles keep their native Markmap actions.
    if (hit?.kind === "node" && map.result?.layout.byId.get(hit.nodeId)?.node.children.length) {
      map.toggle(hit.nodeId);
    }
  };
  const keydown = (event: Event) => {
    if (!(event instanceof KeyboardEvent) || event.repeat || event.defaultPrevented) return;
    if (event.key !== "Enter" && event.key !== " ") return;
    const target = event.target;
    if (!(target instanceof Element) || !target.hasAttribute("aria-expanded")) return;
    const id = target.getAttribute("data-node-id");
    if (id) {
      event.preventDefault();
      map.toggle(id);
    }
  };
  map.element.addEventListener("click", click);
  map.element.addEventListener("keydown", keydown);
  return () => {
    map.element.removeEventListener("click", click);
    map.element.removeEventListener("keydown", keydown);
  };
};

export function mountMindmap(svg: SVGSVGElement, markdown: string) {
  const root = parseMindmap(markdown);
  const backend = new SvgDomBackend(svg);
  const map = new Markmap(backend, {
    duration: 220,
    fitPadding: 16,
    fitMaxScale: 1.5,
    // The root in v1 is level zero. Show the same three levels as v0.18.
    foldLevel: 2,
    wrapWidth: 320,
    levelGap: 84,
    siblingGap: 10,
    gestures: combineGestures(trackpadPan, labelGestures, defaultGestures)
  });
  let frame = 0;
  let size = svg.getBoundingClientRect();
  const resize = new ResizeObserver(() => {
    const next = svg.getBoundingClientRect();
    if (next.width && next.height && (next.width !== size.width || next.height !== size.height)) {
      size = next;
      map.fit();
    }
  });
  const destroy = () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    map.destroy();
  };

  try {
    map.on("render", ({ layout }) => {
      cancelAnimationFrame(frame);
      // During a fold animation the new SVG groups exist from the first frame.
      frame = requestAnimationFrame(() => {
        for (const { node, folded } of layout.nodes) {
          if (!node.children.length) continue;
          const group = backend.get("node:" + node.id);
          if (!group) continue;
          const title = toPlainText(node.content);
          group.setAttribute("tabindex", "0");
          group.setAttribute("role", "button");
          group.setAttribute("aria-label", (folded ? "展开 " : "收起 ") + title);
          group.setAttribute("aria-expanded", String(!folded));
        }
      });
    });
    map.setTree(root);
    map.fit();
    // Fit on canvas resize (including leaving fullscreen), never on folding.
    resize.observe(svg);
    return { fit: () => map.fit(), hasOpenNote: () => map.openNoteId !== undefined, destroy };
  } catch (error) {
    destroy();
    throw error;
  }
}
