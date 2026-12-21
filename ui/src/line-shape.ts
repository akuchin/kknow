import { syntaxTree } from "@codemirror/language";
import {
  RangeSet,
  StateField,
  type EditorState,
  type Extension,
  type Range,
} from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutterLineClass, type DecorationSet } from "@codemirror/view";

type Node = ReturnType<ReturnType<typeof syntaxTree>["resolveInner"]>;

const HEADING = /^ATXHeading([1-6])$/;
const CODE_BLOCKS = new Set(["FencedCode", "CodeBlock", "HTMLBlock", "CommentBlock"]);

class LineClass extends GutterMarker {
  constructor(readonly elementClass: string) {
    super();
  }
}

const headingLine = [1, 2, 3, 4, 5, 6].map((level) =>
  Decoration.line({ class: `cm-heading-${level}` }),
);
const headingGutter = [1, 2, 3, 4, 5, 6].map((level) => new LineClass(`cm-heading-${level}-gutter`));
const blankLine = Decoration.line({ class: "cm-blank-line" });
const blankGutter = new LineClass("cm-blank-gutter");

interface Shape {
  lines: DecorationSet;
  gutter: RangeSet<GutterMarker>;
}

export function isBlankOutsideCode(state: EditorState, lineNumber: number): boolean {
  const line = state.doc.line(lineNumber);
  if (line.text.trim() !== "") return false;
  for (let node: Node | null = syntaxTree(state).resolveInner(line.from, 1); node; node = node.parent) {
    if (CODE_BLOCKS.has(node.name)) return false;
  }
  return true;
}

function headingLevels(state: EditorState): Map<number, number> {
  const levels = new Map<number, number>();
  syntaxTree(state).iterate({
    enter(node) {
      const match = HEADING.exec(node.name);
      if (!match) return;
      levels.set(state.doc.lineAt(node.from).number, Number(match[1]));
      return false;
    },
  });
  return levels;
}

function shapeOf(state: EditorState): Shape {
  const levels = headingLevels(state);
  const lines: Range<Decoration>[] = [];
  const gutter: Range<GutterMarker>[] = [];
  for (let number = 1; number <= state.doc.lines; number++) {
    const from = state.doc.line(number).from;
    const level = levels.get(number);
    if (level) {
      lines.push(headingLine[level - 1].range(from));
      gutter.push(headingGutter[level - 1].range(from));
    } else if (isBlankOutsideCode(state, number)) {
      lines.push(blankLine.range(from));
      gutter.push(blankGutter.range(from));
    }
  }
  return { lines: Decoration.set(lines), gutter: RangeSet.of(gutter) };
}

const shape = StateField.define<Shape>({
  create: shapeOf,
  update(value, tr) {
    if (tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state)) return shapeOf(tr.state);
    return value;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.lines),
    gutterLineClass.from(field, (value) => value.gutter),
  ],
});

export function lineShape(): Extension {
  return shape;
}
