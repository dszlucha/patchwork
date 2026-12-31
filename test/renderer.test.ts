import assert from "node:assert/strict";
import { test } from "node:test";
import { EXAMPLE_MARKDOWN } from "../src/example.ts";
import { renderMarkdown } from "../src/renderer.ts";

test("renders every Markdown construct from the example", () => {
  const output = renderMarkdown(EXAMPLE_MARKDOWN, { color: false });

  assert.match(output, /# Headers/);
  assert.match(output, /## Header Level 2/);
  assert.match(output, /### Header Level 3/);
  assert.match(output, /This is bold/);
  assert.match(output, /This is italic/);
  assert.match(output, /This is bold and italic/);
  assert.match(output, /This is strikethrough/);
  assert.match(output, /• Item one/);
  assert.match(output, /1\. First item/);
  assert.match(output, /\[ \] Task not complete/);
  assert.match(output, /\[x\] Task complete/);
  assert.match(output, /Google \(https:\/\/www\.google\.com\)/);
  assert.match(output, /\[image: An image with alt text\] \(image\.png\)/);
  assert.match(output, /const answer = 42;/);
  assert.match(output, /function helloWorld/);
  assert.match(output, /Header 1/);
  assert.match(output, /Left/);
  assert.match(output, /│ This is a block quote\./);
  assert.match(output, /NOTE/);
  assert.match(output, /This is a callout-style block quote\./);
  assert.match(output, /─{40}/);
});

test("uses ANSI styles when color is enabled", () => {
  const output = renderMarkdown("# Hello\n\n**bold** *italic* ~~gone~~", { color: true });

  assert.match(output, /\u001b\[1m/);
  assert.match(output, /\u001b\[3m/);
  assert.match(output, /\u001b\[9m/);
  assert.match(output, /\u001b\[0m/);
});

test("renders nested blockquotes and fenced code", () => {
  const output = renderMarkdown(
    "> Outer\n>\n> > Inner\n\n```typescript\nconst value: number = 1;\n```",
    { color: false },
  );

  assert.match(output, /│ Outer/);
  assert.match(output, /│ │ Inner/);
  assert.match(output, /typescript/);
  assert.match(output, /const value: number = 1;/);
});
