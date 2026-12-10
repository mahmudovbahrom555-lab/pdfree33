// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 PDFree Contributors

const characterCount = str => str.replace(/\s+/g, '').length;

// Link explicit PDF heading roles to the glyphs PDF.js actually read. The ID
// is a marked-content reference, not a position or a text string. Leave
// missing, conflicting, and textless references to the layout heuristics.
export function markTaggedHeadings(items, tree) {
  if (!tree) return;
  const headings = new Map();
  const pending = [{ node: tree, heading: null }];
  while (pending.length) {
    let { node, heading } = pending.pop();
    const role = /^H([1-6])$/.exec(node.role);
    if (role) heading = { level: Number(role[1]), refs: new Set(), seen: new Set(), characters: 0, conflict: false };
    if (node.type === 'content' && node.id) {
      const previous = headings.get(node.id);
      if (headings.has(node.id) && previous !== heading) {
        if (previous) previous.conflict = true;
        if (heading) heading.conflict = true;
      }
      headings.set(node.id, heading);
      heading?.refs.add(node.id);
    }
    for (const child of node.children ?? []) pending.push({ node: child, heading });
  }
  if (!headings.size) return;

  const frames = [];
  for (const item of items) {
    if (item.type === 'beginMarkedContentProps' || item.type === 'beginMarkedContent') {
      frames.push(item.id || frames.at(-1));
    } else if (item.type === 'endMarkedContent') {
      frames.pop();
    } else if (item.str) {
      const id = frames.at(-1);
      const heading = headings.get(id);
      if (heading) {
        const size = characterCount(item.str);
        if (!size) continue;
        heading.seen.add(id);
        heading.characters += size;
        item.taggedHeading = heading;
      }
    }
  }
}

// A complete single-line heading only. A span across two lines or only part
// of a line (e.g. an accidentally tagged word in a table row) isn't enough
// to change the reconstructed paragraph style.
export function taggedHeadingLevel(items) {
  const heading = items.find(item => item.taggedHeading)?.taggedHeading;
  if (!heading || heading.conflict || heading.seen.size !== heading.refs.size) return 0;
  let characters = 0;
  for (const item of items) {
    const size = characterCount(item.str);
    if (size && item.taggedHeading !== heading) return 0;
    characters += size;
  }
  return characters === heading.characters ? heading.level : 0;
}
