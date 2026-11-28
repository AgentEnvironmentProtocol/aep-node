import { AEP_ERROR_CODES, AepError } from "./errors.js";
import type {
  AepNode,
  AppearanceSpec,
  CropRegion,
  DataRenderResult,
  LayoutSpec,
  NodeKind,
  Path,
  Region,
  RenderHitTestResult,
  RenderSettings,
} from "./types.js";

const NON_VISUAL_KINDS = new Set<NodeKind>(["ou", "api", "endpoint", "database", "channel"]);
const RENDERABLE_OBJECT_TYPES = new Set([
  "object/image",
  "object/document",
  "substructure/page",
  "substructure/frame",
  "substructure/region",
]);

interface LayoutBox {
  node: AepNode;
  path: Path;
  depth: number;
  x: number;
  y: number;
  width: number;
  height: number;
  marker?: string;
  children: LayoutBox[];
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function truncateText(value: string, maxLen: number): string {
  if (value.length <= maxLen) {
    return value;
  }
  if (maxLen <= 1) {
    return value.slice(0, maxLen);
  }
  return `${value.slice(0, maxLen - 1)}…`;
}

function formatStateValue(node: AepNode): string {
  if (node.kind === "editable" && node.type === "input/password") {
    if (node.state?.value !== undefined && node.state.value !== "") {
      return "••••";
    }
    return "";
  }
  const val = node.state?.value;
  if (val === undefined || val === null) {
    return "";
  }
  if (typeof val === "string") {
    return val;
  }
  if (typeof val === "number" || typeof val === "boolean") {
    return String(val);
  }
  return JSON.stringify(val);
}

function isAnnotatedTarget(node: AepNode, isRoot: boolean): boolean {
  if (isRoot) {
    return false;
  }
  if (
    node.kind === "editable" ||
    node.kind === "control" ||
    node.kind === "component" ||
    node.kind === "interface" ||
    node.kind === "endpoint"
  ) {
    return true;
  }
  if (node.kind === "data" && (node.type === "data/form" || node.type === "data/table" || node.type === "data/row")) {
    return true;
  }
  if (node.kind === "view" && (node.state?.channelRef !== undefined || node.state?.binaryRef !== undefined)) {
    return true;
  }
  return false;
}

function readBounds(node: AepNode): { x: number; y: number; width: number; height: number } | null {
  const b = node.properties?.["bounds"];
  if (
    typeof b === "object" &&
    b !== null &&
    !Array.isArray(b) &&
    typeof (b as Record<string, unknown>)["x"] === "number" &&
    typeof (b as Record<string, unknown>)["y"] === "number" &&
    typeof (b as Record<string, unknown>)["width"] === "number" &&
    typeof (b as Record<string, unknown>)["height"] === "number"
  ) {
    const rec = b as Record<string, number>;
    const x = rec["x"]!;
    const y = rec["y"]!;
    const width = rec["width"]!;
    const height = rec["height"]!;
    // Anti-spoofing invariant: clamp negative off-screen coordinates for inline elements
    return {
      x: Math.max(0, x),
      y: Math.max(0, y),
      width,
      height,
    };
  }
  return null;
}

function readLayout(node: AepNode): LayoutSpec | undefined {
  const raw = node.properties?.["layout"];
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as unknown as LayoutSpec;
  }
  return undefined;
}

function readAppearance(node: AepNode): AppearanceSpec | undefined {
  const raw = node.properties?.["appearance"];
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as unknown as AppearanceSpec;
  }
  return undefined;
}

function getPadding(layout: LayoutSpec | undefined): number {
  if (!layout?.padding) {
    return 8;
  }
  if (typeof layout.padding === "number" && Number.isFinite(layout.padding) && layout.padding >= 0) {
    return layout.padding;
  }
  if (typeof layout.padding === "object") {
    return Math.max(0, layout.padding.left ?? layout.padding.top ?? 8);
  }
  return 8;
}

function isContainerKind(node: AepNode): boolean {
  return (
    node.kind === "interface" ||
    node.kind === "structure" ||
    node.kind === "component" ||
    node.kind === "document" ||
    node.kind === "data" ||
    node.kind === "object" ||
    node.kind === "ou" ||
    node.kind === "api" ||
    node.kind === "database"
  );
}

function getHeaderHeight(node: AepNode): number {
  if (
    node.kind === "interface" ||
    node.kind === "component" ||
    node.kind === "document" ||
    node.kind === "ou" ||
    node.kind === "api" ||
    node.kind === "database"
  ) {
    return 24;
  }
  if (
    (node.kind === "structure" && node.type === "layout/section") ||
    (node.kind === "data" && (node.type === "data/form" || node.type === "data/table" || node.type === "term/history")) ||
    (node.kind === "object" && (node.type === "storage/directory" || node.type === "storage/bucket" || node.type === "storage/prefix"))
  ) {
    return 22;
  }
  return 0;
}

function isHorizontalContainer(node: AepNode): boolean {
  const layout = readLayout(node);
  if (layout?.flow === "horizontal" || layout?.flow === "split") {
    return true;
  }
  if (node.kind === "structure" && node.type === "layout/stack" && node.properties?.["orientation"] === "horizontal") {
    return true;
  }
  if (node.kind === "data" && node.type === "data/row") {
    return true;
  }
  return false;
}

function layoutTree(
  node: AepNode,
  path: Path,
  depth: number,
  x: number,
  y: number,
  availWidth: number,
  maxDepth: number | undefined,
  annotatePaths: boolean,
  pathMap: Record<string, Path>,
  counter: { next: number },
  isRoot: boolean,
  universalViews: boolean,
): LayoutBox {
  const explicitBounds = readBounds(node);
  const layout = readLayout(node);
  const boxX = explicitBounds ? explicitBounds.x : x;
  const boxY = explicitBounds ? explicitBounds.y : y;
  const layoutWidth =
    typeof layout?.width === "number" && Number.isFinite(layout.width)
      ? Math.max(40, layout.width)
      : availWidth;
  const boxWidth = explicitBounds ? Math.max(40, explicitBounds.width) : layoutWidth;

  let marker: string | undefined;
  if (annotatePaths && isAnnotatedTarget(node, isRoot)) {
    marker = `#${counter.next++}`;
    pathMap[marker] = path;
  }

  const rawChildren =
    node.kind === "channel" ||
    !node.children ||
    (maxDepth !== undefined && depth >= maxDepth)
      ? []
      : universalViews
        ? node.children
        : node.children.filter((c) => !NON_VISUAL_KINDS.has(c.kind));

  if (rawChildren.length === 0) {
    const defaultHeight =
      typeof layout?.height === "number" && Number.isFinite(layout.height)
        ? Math.max(24, layout.height)
        : isContainerKind(node)
          ? 44
          : 32;
    return {
      node,
      path,
      depth,
      x: boxX,
      y: boxY,
      width: boxWidth,
      height: explicitBounds ? Math.max(24, explicitBounds.height) : defaultHeight,
      ...(marker !== undefined ? { marker } : {}),
      children: [],
    };
  }

  const pad = getPadding(layout);
  const gap = typeof layout?.gap === "number" && Number.isFinite(layout.gap) ? Math.max(0, layout.gap) : 6;
  const headerH = getHeaderHeight(node);
  const innerX = boxX + pad;
  let cursorY = boxY + headerH + pad;
  const innerWidth = Math.max(40, boxWidth - pad * 2);
  const childBoxes: LayoutBox[] = [];

  if (isHorizontalContainer(node)) {
    const cols = rawChildren.length;
    const cellW = Math.max(40, Math.floor((innerWidth - gap * (cols - 1)) / cols));
    let maxRowH = 0;
    for (let i = 0; i < rawChildren.length; i += 1) {
      const child = rawChildren[i]!;
      const childPath = `${path}/${child.id}`;
      const childBox = layoutTree(
        child,
        childPath,
        depth + 1,
        innerX + i * (cellW + gap),
        cursorY,
        cellW,
        maxDepth,
        annotatePaths,
        pathMap,
        counter,
        false,
        universalViews,
      );
      childBoxes.push(childBox);
      if (childBox.height > maxRowH) {
        maxRowH = childBox.height;
      }
    }
    cursorY += maxRowH + pad;
  } else if (layout?.flow === "grid" || (node.kind === "structure" && node.type === "layout/grid")) {
    const rawCols = node.properties?.["columns"];
    const cols =
      typeof rawCols === "number" && Number.isInteger(rawCols) && rawCols > 0
        ? rawCols
        : Array.isArray(rawCols) && rawCols.length > 0
          ? rawCols.length
          : 2;
    const cellW = Math.max(40, Math.floor((innerWidth - gap * (cols - 1)) / cols));
    for (let i = 0; i < rawChildren.length; i += cols) {
      const rowSlice = rawChildren.slice(i, i + cols);
      let rowH = 0;
      for (let colIdx = 0; colIdx < rowSlice.length; colIdx += 1) {
        const child = rowSlice[colIdx]!;
        const childPath = `${path}/${child.id}`;
        const childBox = layoutTree(
          child,
          childPath,
          depth + 1,
          innerX + colIdx * (cellW + gap),
          cursorY,
          cellW,
          maxDepth,
          annotatePaths,
          pathMap,
          counter,
          false,
          universalViews,
        );
        childBoxes.push(childBox);
        if (childBox.height > rowH) {
          rowH = childBox.height;
        }
      }
      cursorY += rowH + gap;
    }
    cursorY += pad - gap;
  } else {
    for (const child of rawChildren) {
      const childPath = `${path}/${child.id}`;
      const childBox = layoutTree(
        child,
        childPath,
        depth + 1,
        innerX,
        cursorY,
        innerWidth,
        maxDepth,
        annotatePaths,
        pathMap,
        counter,
        false,
        universalViews,
      );
      childBoxes.push(childBox);
      cursorY += childBox.height + gap;
    }
    cursorY += pad - gap;
  }

  let computedHeight = Math.max(40, cursorY - boxY);
  if (explicitBounds) {
    computedHeight = Math.max(explicitBounds.height, computedHeight);
  }
  for (const childBox of childBoxes) {
    const childBottom = childBox.y + childBox.height + pad;
    if (childBottom - boxY > computedHeight) {
      computedHeight = childBottom - boxY;
    }
  }

  return {
    node,
    path,
    depth,
    x: boxX,
    y: boxY,
    width: boxWidth,
    height: computedHeight,
    ...(marker !== undefined ? { marker } : {}),
    children: childBoxes,
  };
}

function getBoxBounds(root: LayoutBox): { maxX: number; maxY: number } {
  let maxX = root.x + root.width;
  let maxY = root.y + root.height;
  for (const child of root.children) {
    const b = getBoxBounds(child);
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { maxX, maxY };
}

function scaleBoxes(box: LayoutBox, sx: number, sy: number): void {
  box.x = Math.round(box.x * sx);
  box.y = Math.round(box.y * sy);
  box.width = Math.max(20, Math.round(box.width * sx));
  box.height = Math.max(16, Math.round(box.height * sy));
  for (const child of box.children) {
    scaleBoxes(child, sx, sy);
  }
}

function shiftBoxes(box: LayoutBox, dx: number, dy: number): void {
  box.x -= dx;
  box.y -= dy;
  for (const child of box.children) {
    shiftBoxes(child, dx, dy);
  }
}

function describePrimitiveLabel(box: LayoutBox): string {
  const { node, marker } = box;
  const markerPrefix = marker ? `[${marker}] ` : "";
  const titleProp =
    typeof node.properties?.["title"] === "string" ? node.properties["title"] : undefined;
  const labelProp =
    typeof node.properties?.["label"] === "string" ? node.properties["label"] : undefined;
  const altProp =
    typeof node.properties?.["altText"] === "string" ? node.properties["altText"] : undefined;
  const placeholder =
    typeof node.properties?.["placeholder"] === "string" ? node.properties["placeholder"] : undefined;

  if (node.kind === "view") {
    if (node.type === "view/image") {
      return `${markerPrefix}[IMAGE: ${altProp ?? node.id}]`;
    }
    if (node.type === "view/icon") {
      return `${markerPrefix}[ICON: ${altProp ?? node.id}]`;
    }
    if (node.type === "view/video-surface") {
      return `${markerPrefix}[VIDEO: ${node.state?.channelRef ?? altProp ?? node.id}]`;
    }
    if (node.type === "view/canvas") {
      return `${markerPrefix}[CANVAS: ${altProp ?? node.id}]`;
    }
    if (node.type === "view/audio-output") {
      return `${markerPrefix}[AUDIO: ${node.state?.channelRef ?? altProp ?? node.id}]`;
    }
    if (node.type === "term/screen") {
      const lines = Array.isArray(node.state?.["lines"]) ? (node.state?.["lines"] as string[]) : [];
      return `${markerPrefix}[TERM SCREEN: ${truncateText(lines[0] ?? node.id, 40)}]`;
    }
    const textVal = formatStateValue(node);
    const display = textVal || labelProp || node.id;
    return `${markerPrefix}${truncateText(display, 48)}`;
  }

  if (node.kind === "editable") {
    const val = formatStateValue(node);
    const label = labelProp ?? node.id;
    const shown = val ? val : placeholder ? `(${placeholder})` : "";
    return `${markerPrefix}${label}: ${truncateText(shown, 40)}`;
  }

  if (node.kind === "control") {
    const label = labelProp ?? node.id;
    return `${markerPrefix}[ ${label} ]`;
  }

  if (node.kind === "data" && node.type === "term/command") {
    const cmd = typeof node.properties?.["command"] === "string" ? node.properties["command"] : node.id;
    const status = typeof node.state?.status === "string" ? ` [${node.state.status}]` : "";
    return `${markerPrefix}$ ${cmd}${status}`;
  }

  if (node.kind === "channel") {
    return `${markerPrefix}[CHANNEL ${node.direction}: ${node.mediaType}]`;
  }

  const headerTitle = titleProp ?? labelProp ?? node.id;
  const typeSuffix = node.type ? ` (${node.type})` : ` (${node.kind})`;
  return `${markerPrefix}${headerTitle}${typeSuffix}`;
}

function renderSvgBox(box: LayoutBox, out: string[]): void {
  const { node, x, y, width, height, path } = box;
  const pathAttr = ` data-aep-path="${escapeXml(path)}" data-aep-kind="${escapeXml(node.kind)}"`;
  const disabled = node.properties?.["disabled"] === true;
  const focused = node.state?.focused === true;
  const invalid = node.state?.valid === false;
  const appearance = readAppearance(node);
  const fontFamily = appearance?.monospace ? "monospace" : "sans-serif";
  // Anti-spoofing invariant: structural visibility floor >= 11px
  const fontSize = 11;

  let stroke = "#64748b";
  let fill = "#ffffff";
  let strokeDash = "";
  let strokeWidth = 1;

  if (node.kind === "interface" || node.kind === "component" || node.kind === "document") {
    stroke = "#334155";
    fill = "#f8fafc";
    strokeWidth = 1.5;
  } else if (node.kind === "structure") {
    stroke = "#94a3b8";
    fill = "#f1f5f9";
    strokeDash = ' stroke-dasharray="4 2"';
  } else if (node.kind === "data" || node.kind === "database" || node.kind === "object") {
    stroke = "#475569";
    fill = "#f8fafc";
  } else if (node.kind === "editable") {
    stroke = invalid ? "#dc2626" : focused ? "#2563eb" : "#475569";
    strokeWidth = focused || invalid ? 2 : 1;
    fill = disabled ? "#e2e8f0" : "#ffffff";
  } else if (node.kind === "control") {
    stroke = disabled ? "#94a3b8" : appearance?.variant === "danger" ? "#dc2626" : "#1d4ed8";
    fill = disabled ? "#e2e8f0" : appearance?.variant === "danger" ? "#fef2f2" : "#eff6ff";
  } else if (node.kind === "view") {
    stroke = "#cbd5e1";
    fill = "#ffffff";
  }

  const rx = node.kind === "control" ? 6 : 2;
  out.push(
    `<g${pathAttr}><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${rx}" fill="${fill}" stroke="${stroke}" stroke-width="${strokeWidth}"${strokeDash}/>`,
  );

  const labelText = describePrimitiveLabel(box);
  const headerH = getHeaderHeight(node);
  if (headerH > 0 && box.children.length > 0) {
    out.push(
      `<rect x="${x}" y="${y}" width="${width}" height="${headerH}" fill="#e2e8f0" stroke="${stroke}" stroke-width="1"/>`,
    );
    out.push(
      `<text x="${x + 6}" y="${y + 16}" font-family="${fontFamily}" font-size="${fontSize}" fill="#0f172a">${escapeXml(labelText)}</text>`,
    );
  } else {
    const isMediaPlaceholder =
      node.kind === "view" &&
      (node.type === "view/image" ||
        node.type === "view/icon" ||
        node.type === "view/video-surface" ||
        node.type === "view/canvas");
    if (isMediaPlaceholder) {
      out.push(
        `<line x1="${x}" y1="${y}" x2="${x + width}" y2="${y + height}" stroke="#cbd5e1" stroke-width="1"/>`,
        `<line x1="${x + width}" y1="${y}" x2="${x}" y2="${y + height}" stroke="#cbd5e1" stroke-width="1"/>`,
      );
    }
    const textFill = disabled ? "#64748b" : "#0f172a";
    out.push(
      `<text x="${x + 8}" y="${y + Math.min(height - 6, 20)}" font-family="${fontFamily}" font-size="${fontSize}" fill="${textFill}">${escapeXml(labelText)}</text>`,
    );
  }

  for (const child of box.children) {
    renderSvgBox(child, out);
  }
  out.push("</g>");
}

function renderAsciiBox(box: LayoutBox, indent: number, out: string[]): void {
  const prefix = "  ".repeat(indent);
  const label = describePrimitiveLabel(box);
  const flags: string[] = [];
  if (box.node.properties?.["disabled"] === true) flags.push("disabled");
  if (box.node.state?.focused === true) flags.push("focused");
  if (box.node.state?.valid === false) flags.push("invalid");
  const flagStr = flags.length > 0 ? ` {${flags.join(",")}}` : "";
  out.push(`${prefix}+- ${label}${flagStr}`);
  for (const child of box.children) {
    renderAsciiBox(child, indent + 1, out);
  }
}

export function validateRenderSettings(settings: RenderSettings | undefined): void {
  if (!settings) {
    return;
  }
  if (settings.quality !== undefined) {
    if (
      typeof settings.quality !== "number" ||
      !Number.isInteger(settings.quality) ||
      settings.quality < 1 ||
      settings.quality > 100
    ) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        "RenderSettings.quality must be an integer between 1 and 100",
      );
    }
  }
  if (settings.crop !== undefined) {
    const c = settings.crop;
    if (
      typeof c !== "object" ||
      c === null ||
      typeof c.x !== "number" ||
      !Number.isFinite(c.x) ||
      c.x < 0 ||
      typeof c.y !== "number" ||
      !Number.isFinite(c.y) ||
      c.y < 0 ||
      typeof c.width !== "number" ||
      !Number.isFinite(c.width) ||
      c.width <= 0 ||
      typeof c.height !== "number" ||
      !Number.isFinite(c.height) ||
      c.height <= 0
    ) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        "RenderSettings.crop requires finite x >= 0, y >= 0, width > 0, height > 0",
      );
    }
    if (c.coordSpace === "normalized" && (c.x + c.width > 1 || c.y + c.height > 1)) {
      throw new AepError(
        AEP_ERROR_CODES.INVALID_PARAMS,
        "Normalized RenderSettings.crop must stay within [0, 1]",
      );
    }
  }
  if (settings.resize !== undefined) {
    const r = settings.resize;
    if (typeof r !== "object" || r === null) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, "RenderSettings.resize must be an object");
    }
    if (r.width !== undefined && (typeof r.width !== "number" || !Number.isInteger(r.width) || r.width <= 0)) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, "RenderSettings.resize.width must be a positive integer");
    }
    if (r.height !== undefined && (typeof r.height !== "number" || !Number.isInteger(r.height) || r.height <= 0)) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, "RenderSettings.resize.height must be a positive integer");
    }
    if (r.scale !== undefined && (typeof r.scale !== "number" || !Number.isFinite(r.scale) || r.scale <= 0)) {
      throw new AepError(AEP_ERROR_CODES.INVALID_PARAMS, "RenderSettings.resize.scale must be > 0");
    }
  }
}

export function isRenderableNode(node: AepNode, universalViews = false): boolean {
  if (universalViews) {
    return true;
  }
  if (NON_VISUAL_KINDS.has(node.kind)) {
    return false;
  }
  if (node.kind === "object" && node.type && !RENDERABLE_OBJECT_TYPES.has(node.type)) {
    return false;
  }
  return true;
}

function resolveCropPixels(
  crop: CropRegion,
  totalW: number,
  totalH: number,
): { x: number; y: number; width: number; height: number } {
  if (crop.coordSpace === "normalized") {
    return {
      x: Math.round(crop.x * totalW),
      y: Math.round(crop.y * totalH),
      width: Math.max(1, Math.round(crop.width * totalW)),
      height: Math.max(1, Math.round(crop.height * totalH)),
    };
  }
  return {
    x: crop.x,
    y: crop.y,
    width: crop.width,
    height: crop.height,
  };
}

function computeLayoutWithTransforms(
  node: AepNode,
  rootPath: Path,
  settings?: RenderSettings,
  universalViews = false,
): {
  layout: LayoutBox;
  finalW: number;
  finalH: number;
  pathMap: Record<string, Path>;
} {
  validateRenderSettings(settings);
  const annotatePaths = settings?.annotatePaths === true;
  const pathMap: Record<string, Path> = {};
  const counter = { next: 1 };

  const initialWidth = 640;
  const layout = layoutTree(
    node,
    rootPath,
    0,
    8,
    8,
    initialWidth - 16,
    settings?.maxDepth,
    annotatePaths,
    pathMap,
    counter,
    true,
    universalViews,
  );

  const bounds = getBoxBounds(layout);
  let finalW = Math.max(100, bounds.maxX + 8);
  let finalH = Math.max(60, bounds.maxY + 8);

  if (settings?.crop) {
    const px = resolveCropPixels(settings.crop, finalW, finalH);
    shiftBoxes(layout, px.x, px.y);
    finalW = Math.max(20, px.width);
    finalH = Math.max(20, px.height);
  }

  if (settings?.resize) {
    const r = settings.resize;
    let sx = 1;
    let sy = 1;
    if (r.scale !== undefined) {
      sx = r.scale;
      sy = r.scale;
    } else if (r.width !== undefined && r.height !== undefined) {
      const rx = r.width / finalW;
      const ry = r.height / finalH;
      if (r.fit === "cover") {
        const s = Math.max(rx, ry);
        sx = s;
        sy = s;
      } else if (r.fit === "stretch") {
        sx = rx;
        sy = ry;
      } else {
        const s = Math.min(rx, ry);
        sx = s;
        sy = s;
      }
    } else if (r.width !== undefined) {
      sx = r.width / finalW;
      sy = sx;
    } else if (r.height !== undefined) {
      sy = r.height / finalH;
      sx = sy;
    }
    if (sx !== 1 || sy !== 1) {
      scaleBoxes(layout, sx, sy);
      finalW = Math.max(20, Math.round(finalW * sx));
      finalH = Math.max(20, Math.round(finalH * sy));
    }
  }

  return { layout, finalW, finalH, pathMap };
}

export function synthesizeRenderMinimal(
  node: AepNode,
  rootPath: Path,
  settings?: RenderSettings,
  options?: { universalViews?: boolean },
): DataRenderResult {
  const universalViews = options?.universalViews === true;
  if (!isRenderableNode(node, universalViews)) {
    throw new AepError(
      AEP_ERROR_CODES.INVALID_PARAMS,
      `data.render cannot target non-visual node kind "${node.kind}" at "${rootPath}"`,
    );
  }

  const format = settings?.format ?? "image/svg+xml";
  if (format !== "image/svg+xml" && format !== "text/x-aep-layout") {
    throw new AepError(
      AEP_ERROR_CODES.UNSUPPORTED_CAPABILITY,
      `renderMinimal synthesizer does not support format "${format}"`,
    );
  }

  const annotatePaths = settings?.annotatePaths === true;
  const { layout, finalW, finalH, pathMap } = computeLayoutWithTransforms(
    node,
    rootPath,
    settings,
    universalViews,
  );

  let data: string;
  if (format === "text/x-aep-layout") {
    const lines: string[] = [];
    renderAsciiBox(layout, 0, lines);
    data = lines.join("\n");
  } else {
    const parts: string[] = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${finalW}" height="${finalH}" viewBox="0 0 ${finalW} ${finalH}">`,
      `<rect x="0" y="0" width="${finalW}" height="${finalH}" fill="#ffffff"/>`,
    ];
    renderSvgBox(layout, parts);
    parts.push("</svg>");
    data = parts.join("");
  }

  return {
    path: rootPath,
    fidelity: "minimal",
    mediaType: format,
    dimensions: { width: finalW, height: finalH },
    data,
    ...(annotatePaths ? { pathMap } : {}),
  };
}

export function hitTestLayout(
  node: AepNode,
  rootPath: Path,
  x: number,
  y: number,
  coordSpace: "pixel" | "normalized" | string = "pixel",
  options?: { universalViews?: boolean },
): RenderHitTestResult | null {
  const { layout, finalW, finalH } = computeLayoutWithTransforms(
    node,
    rootPath,
    undefined,
    options?.universalViews ?? true,
  );
  const px = coordSpace === "normalized" ? x * finalW : x;
  const py = coordSpace === "normalized" ? y * finalH : y;

  let deepestMatch: LayoutBox | null = null;
  const visit = (box: LayoutBox): void => {
    if (
      px >= box.x &&
      px <= box.x + box.width &&
      py >= box.y &&
      py <= box.y + box.height
    ) {
      deepestMatch = box;
      for (const child of box.children) {
        visit(child);
      }
    }
  };
  visit(layout);

  if (!deepestMatch) {
    return null;
  }
  const hit = deepestMatch as LayoutBox;
  const bounds: Region = {
    x: hit.x,
    y: hit.y,
    width: hit.width,
    height: hit.height,
    coordSpace: "pixel",
  };
  return {
    path: hit.path,
    ...(hit.node.uid !== undefined ? { uid: hit.node.uid } : {}),
    kind: hit.node.kind,
    bounds,
  };
}
