/**
 * Rehype plugin that typesets fenced "algorithm" blocks paper-style, instead of
 * leaving them as a monospace <pre>.
 *
 * A block qualifies when it is a <pre> whose first non-empty line matches
 * `/^(Algorithm|算法)\s*\d+/`. Its lines are classified as:
 *   - `输入|输出: …`      -> precondition rows (italic, merged across columns)
 *   - `N: stmt  ▷ comment` -> numbered step rows
 *   - anything else        -> continuation of the previous row
 *
 * Rows are laid out with CSS grid rather than spaces, because CJK glyphs are
 * not monospaced: space-aligned comment columns always come out ragged.
 *
 * Usage: rehypePlugins: [rehypeTableWrapper, rehypeAlgorithm, rehypeKatex]
 * Options: `{ debug: true }` logs each transformed block.
 */

const TITLE_RE = /^\s*(Algorithm|算法)\s*(\d+)\s*(.*)$/i;
const IO_RE =
  /^\s*(输入|输出|输入\/输出|Input|Output|Data|Result)\s*[：:]\s*(.*)$/i;
const STEP_RE = /^\s*(\d+)\s*[::]\s*(.*)$/;
const COMMENT_RE = /\s*(?:▷|⊳)\s*|\s+(?:#|\/\/)\s+/;

const el = (tagName, properties = {}, children = []) => ({
  type: "element",
  tagName,
  properties,
  children,
});
const txt = value => ({ type: "text", value });
const br = () => el("br", {}, []);

function textOf(node) {
  if (!node) return "";
  if (node.type === "text") return node.value;
  if (!node.children) return "";
  return node.children.map(textOf).join("");
}

/** collect one string per source line, whether or not Shiki split them yet */
function parseLines(pre) {
  const code = (pre.children || []).find(c => c.tagName === "code");
  if (!code) return null;

  const lineSpans = (code.children || []).filter(
    c =>
      c.type === "element" &&
      (c.properties?.className || []).includes("line"),
  );

  if (lineSpans.length) return lineSpans.map(line => textOf(line).replace(/\s+$/, ""));
  return textOf(code).split("\n");
}

function ioRow(label, body) {
  const zh = /^(Input|Data)$/i.test(label)
    ? "输入"
    : /^(Output|Result)$/i.test(label)
      ? "输出"
      : label;
  return el("div", { className: ["algo-row", "algo-io"] }, [
    el("span", { className: ["algo-io-line"] }, [
      el("em", { className: ["algo-role"] }, [txt(zh)]),
      txt("：" + body),
    ]),
  ]);
}

function stepRow(no, statement, comment) {
  const cells = [
    el("span", { className: ["algo-no"] }, [txt(no + ":")]),
    el("span", { className: ["algo-code"] }, [txt(statement)]),
  ];
  if (comment) cells.push(el("span", { className: ["algo-note"] }, [txt(comment)]));
  return el("div", { className: ["algo-row"] }, cells);
}

function build(match, bodyLines, debug) {
  const [, word, num, heading] = match;
  const label = (word[0] === "算" ? "算法 " : "Algorithm ") + num;

  const rows = [];
  let pending = null; // last row that a continuation line should join

  for (const line of bodyLines) {
    if (!line.trim()) {
      pending = null;
      continue;
    }

    const io = line.match(IO_RE);
    if (io) {
      const r = ioRow(io[1], io[2]);
      rows.push(r);
      pending = { row: r, target: r.children[0], keepBr: true };
      continue;
    }

    const step = line.match(STEP_RE);
    if (step) {
      const parts = step[2].split(COMMENT_RE);
      const statement = (parts.shift() || "").trim();
      const comment = parts.join(" ").trim();
      const r = stepRow(step[1], statement, comment);
      rows.push(r);
      pending = { row: r, target: r.children[1], kind: "step" };
      continue;
    }

    const loose = line.match(/^\s*(?:\u25B7|\u22B3)\s*(.*)$/);
    if (loose && pending && pending.kind === "step") {
      let note = pending.row.children[2];
      if (!note) {
        note = el("span", { className: ["algo-note"] }, []);
        pending.row.children.push(note);
      }
      if (note.children.length) note.children.push(txt(" "));
      note.children.push(txt(loose[1].trim()));
      continue;
    }

    if (pending) {
      pending.target.children.push(br(), txt(line.trim()));
    } else {
      const r = stepRow("", line.trim(), "");
      r.children[0] = el("span", { className: ["algo-no"] }, [txt("")]);
      rows.push(r);
      pending = { row: r, target: r.children[1], kind: "step" };
    }
  }

  if (debug) console.log("[rehype-algorithm] typeset:", label);

  return el("div", { className: ["algorithm"], "data-algo": num }, [
    el("div", { className: ["algo-head"] }, [
      el("span", { className: ["algo-label"] }, [txt(label)]),
      heading.trim()
        ? el("span", { className: ["algo-title"] }, [txt(heading.trim())])
        : null,
    ].filter(Boolean)),
    el("div", { className: ["algo-body"] }, rows),
  ]);
}

export const rehypeAlgorithm =
  (opts = {}) =>
  tree => {
    const debug = !!opts.debug;

    const walk = node => {
      if (!node.children) return;
      node.children = node.children.map(child => {
        if (child.type === "element" && child.tagName === "pre") {
          const lines = parseLines(child);
          const first = lines?.find(l => l.trim());
          const m = first && first.match(TITLE_RE);
          if (m) return build(m, lines.slice(lines.indexOf(first) + 1), debug);
        }
        walk(child);
        return child;
      });
    };

    walk(tree);
  };

export default rehypeAlgorithm;
