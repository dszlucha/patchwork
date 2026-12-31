import assert from "node:assert/strict";
import { test } from "node:test";
import { renderMarkdown } from "../src/renderer.ts";

const EXAMPLE_MARKDOWN = `# Headers

## Header Level 2

### Header Level 3

# Bold, Italic, and Strikethrough

**This is bold**

*This is italic*

***This is bold and italic***

~~This is strikethrough~~

# Lists

- Item one
- Item two
- **Item three (bold)**

1. First item
2. Second item
3. Third item

- [ ] Task not complete
- [x] Task complete

# Links and Images

[Google](https://www.google.com)

![An image with alt text](image.png "Optional caption")

# Inline and Block Code

Inline code: \`const answer = 42;\`

\`\`\`javascript
function helloWorld() {
  console.log("Hello, World!");
}
\`\`\`

# Tables

| Header 1 | Header 2 | Header 3 |
| :------- | :------: | -------: |
| Left     | Center   |    Right |
| Cell 3   | Cell 4   |   Cell 5 |

# Blockquote

> This is a block quote.
>
> > This is a nested block quote.

# Horizontal Rule

---

# Callout

> [!NOTE]
> This is a callout-style block quote.
`;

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

test("wraps wide table cells to the configured terminal width", () => {
  const output = renderMarkdown(
    "| Name | Description |\n| --- | --- |\n| Alpha | This is a deliberately long description that should wrap cleanly. |",
    { color: false, width: 44 },
  );

  assert.match(output, /Description/);
  assert.match(output, /should wrap/);
  for (const line of output.split("\n")) {
    assert.ok([...line].length <= 44, `table line exceeds 44 columns: ${line}`);
  }
});
