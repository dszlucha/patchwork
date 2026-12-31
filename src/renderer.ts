export type RenderOptions = {
  color?: boolean;
  width?: number;
};

const ANSI = {
  reset: "\u001b[0m",
  bold: "\u001b[1m",
  dim: "\u001b[2m",
  italic: "\u001b[3m",
  underline: "\u001b[4m",
  strikethrough: "\u001b[9m",
  cyan: "\u001b[36m",
  blue: "\u001b[34m",
  magenta: "\u001b[35m",
  green: "\u001b[32m",
  yellow: "\u001b[33m",
  gray: "\u001b[90m",
};

type Style = keyof typeof ANSI;

function style(text: string, styles: Style[], enabled: boolean): string {
  if (!enabled || styles.length === 0) {
    return text;
  }
  return `${styles.map((name) => ANSI[name]).join("")}${text}${ANSI.reset}`;
}

function findClosingDelimiter(text: string, start: number, delimiter: string): number {
  let index = start;
  while (index < text.length) {
    if (text.startsWith(delimiter, index)) {
      let backslashes = 0;
      for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor--) {
        backslashes++;
      }
      if (backslashes % 2 === 0) {
        return index;
      }
    }
    index++;
  }
  return -1;
}

function renderInline(text: string, color: boolean): string {
  let result = "";
  let index = 0;

  while (index < text.length) {
    if (text.startsWith("`", index)) {
      const end = findClosingDelimiter(text, index + 1, "`");
      if (end !== -1) {
        result += style(text.slice(index + 1, end), ["yellow"], color);
        index = end + 1;
        continue;
      }
    }

    if (text.startsWith("![", index)) {
      const altEnd = text.indexOf("]", index + 2);
      if (altEnd !== -1 && text[altEnd + 1] === "(") {
        const destinationEnd = text.indexOf(")", altEnd + 2);
        if (destinationEnd !== -1) {
          const alt = text.slice(index + 2, altEnd);
          const destination = text.slice(altEnd + 2, destinationEnd).split(/\s+/)[0] ?? "";
          result += style(`[image: ${alt}]`, ["italic", "cyan"], color);
          if (destination) {
            result += style(` (${destination})`, ["dim", "gray"], color);
          }
          index = destinationEnd + 1;
          continue;
        }
      }
    }

    if (text.startsWith("[", index)) {
      const labelEnd = text.indexOf("]", index + 1);
      if (labelEnd !== -1 && text[labelEnd + 1] === "(") {
        const destinationEnd = text.indexOf(")", labelEnd + 2);
        if (destinationEnd !== -1) {
          const label = text.slice(index + 1, labelEnd);
          const destination = text.slice(labelEnd + 2, destinationEnd).split(/\s+/)[0] ?? "";
          result += style(label, ["underline", "blue"], color);
          if (destination) {
            result += style(` (${destination})`, ["dim", "gray"], color);
          }
          index = destinationEnd + 1;
          continue;
        }
      }
    }

    const tripleEnd = text.startsWith("***", index)
      ? findClosingDelimiter(text, index + 3, "***")
      : -1;
    if (tripleEnd !== -1) {
      result += style(text.slice(index + 3, tripleEnd), ["bold", "italic"], color);
      index = tripleEnd + 3;
      continue;
    }

    if (text.startsWith("**", index)) {
      const end = findClosingDelimiter(text, index + 2, "**");
      if (end !== -1) {
        result += style(text.slice(index + 2, end), ["bold"], color);
        index = end + 2;
        continue;
      }
    }

    if (text.startsWith("~~", index)) {
      const end = findClosingDelimiter(text, index + 2, "~~");
      if (end !== -1) {
        result += style(text.slice(index + 2, end), ["strikethrough"], color);
        index = end + 2;
        continue;
      }
    }

    if (text.startsWith("*", index)) {
      const end = findClosingDelimiter(text, index + 1, "*");
      if (end !== -1) {
        result += style(text.slice(index + 1, end), ["italic"], color);
        index = end + 1;
        continue;
      }
    }

    result += text[index];
    index++;
  }

  return result;
}

function splitTableRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|")) row = row.slice(0, -1);
  return row.split("|").map((cell) => cell.trim());
}

function stripAnsi(value: string): string {
  return value.replace(/\u001b\[[0-9;]*m/g, "");
}

function pad(value: string, width: number, align: "left" | "center" | "right"): string {
  const visibleWidth = [...stripAnsi(value)].length;
  const padding = Math.max(0, width - visibleWidth);
  if (align === "right") return " ".repeat(padding) + value;
  if (align === "center") {
    const left = Math.floor(padding / 2);
    return " ".repeat(left) + value + " ".repeat(padding - left);
  }
  return value + " ".repeat(padding);
}

function wrapText(text: string, width: number): string[] {
  if (width <= 0) return [text];

  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];

  const lines: string[] = [];
  let current = "";

  for (const word of words) {
    const pieces = [...word].length > width
      ? [...word].reduce<string[]>((chunks, character) => {
          const last = chunks[chunks.length - 1];
          if (last !== undefined && [...last].length < width) {
            chunks[chunks.length - 1] = last + character;
          } else {
            chunks.push(character);
          }
          return chunks;
        }, [])
      : [word];

    for (const piece of pieces) {
      if (current.length === 0) {
        current = piece;
      } else if ([...current].length + 1 + [...piece].length <= width) {
        current += " " + piece;
      } else {
        lines.push(current);
        current = piece;
      }
    }
  }

  if (current) lines.push(current);
  return lines;
}

function terminalWidth(options: RenderOptions): number {
  if (options.width !== undefined) {
    return Math.max(20, Math.floor(options.width));
  }
  const columns = process.stdout.columns;
  return Math.max(20, columns || 80);
}

function renderTable(lines: string[], color: boolean, width: number): string {
  if (lines.length < 2) return "";

  const headers = splitTableRow(lines[0] ?? "");
  const separator = splitTableRow(lines[1] ?? "");
  const alignments = separator.map((cell): "left" | "center" | "right" => {
    if (cell.startsWith(":") && cell.endsWith(":")) return "center";
    if (cell.endsWith(":")) return "right";
    return "left";
  });

  const renderedRows = [headers, ...lines.slice(2).map(splitTableRow)]
    .map((row) => row.map((cell, index) => renderInline(cell, color)));
  const naturalWidths = headers.map((_, column) =>
    Math.max(...renderedRows.map((row) => [...stripAnsi(row[column] ?? "")].length)),
  );
  const columnCount = Math.max(headers.length, ...renderedRows.map((row) => row.length));
  const overhead = columnCount === 0 ? 0 : columnCount * 3 + 1;
  const available = Math.max(columnCount, width - overhead);
  const widths = [...naturalWidths];

  while (widths.reduce((sum, columnWidth) => sum + columnWidth, 0) > available) {
    const largest = widths.reduce(
      (best, columnWidth, column) =>
        columnWidth > (widths[best] ?? 0) ? column : best,
      0,
    );
    const largestWidth = widths[largest] ?? 0;
    if (largestWidth <= 3) break;
    widths[largest] = largestWidth - 1;
  }

  const border = widths.map((width) => "─".repeat(width)).join("─┬─");
  const top = `┌─${widths.map((width) => "─".repeat(width)).join("─┬─")}─┐`;
  const middle = `├─${border}─┤`;
  const bottom = `└─${widths.map((width) => "─".repeat(width)).join("─┴─")}─┘`;

  const formatRow = (row: string[], header: boolean): string[] => {
    const wrapped = row.map((cell, column) =>
      wrapText(
        stripAnsi(header ? stripAnsi(cell) : stripAnsi(cell)),
        widths[column] ?? 1,
      ).map((line) => header ? style(line, ["bold"], color) : line),
    );
    const lineCount = Math.max(1, ...wrapped.map((lines) => lines.length));

    return Array.from({ length: lineCount }, (_, lineIndex) =>
      "│ " +
      row.map((_, column) =>
        pad(
          wrapped[column]?.[lineIndex] ?? "",
          widths[column] ?? 0,
          alignments[column] ?? "left",
        ),
      ).join(" │ ") +
      " │",
    );
  };

  return [top, ...formatRow(renderedRows[0] ?? [], true), middle]
    .concat(renderedRows.slice(1).flatMap((row) => formatRow(row, false)))
    .concat(bottom)
    .join("\n");
}

function renderBlockquote(lines: string[], color: boolean): string {
  const body: string[] = [];
  for (const line of lines) {
    body.push(line.replace(/^>\s?/,""));
  }

  if (body[0]?.trim().startsWith("[!")) {
    const match = body[0].trim().match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/);
    if (match) {
      const label = match[1] ?? "NOTE";
      const content = body.slice(1).join("\n");
      const heading = style(` ${label} `, ["bold", "cyan"], color);
      return `${heading}\n${renderMarkdown(content, { color })}`;
    }
  }

  const nested = body.some((line) => line.trim().startsWith(">"));
  const rendered = nested
    ? renderMarkdown(body.join("\n"), { color })
    : body.map((line) => renderInline(line, color)).join("\n");
  return rendered
    .split("\n")
    .map((line) => style("│", ["dim", "cyan"], color) + " " + line)
    .join("\n");
}

export function renderMarkdown(markdown: string, options: RenderOptions = {}): string {
  const color = options.color ?? true;
  const width = terminalWidth(options);
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const output: string[] = [];

  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      if (output.length > 0 && output[output.length - 1] !== "") {
        output.push("");
      }
      index++;
      continue;
    }

    if (trimmed.startsWith("```")) {
      const language = trimmed.slice(3).trim();
      const code: string[] = [];
      index++;
      while (index < lines.length && !(lines[index] ?? "").trim().startsWith("```")) {
        code.push(lines[index] ?? "");
        index++;
      }
      if (index < lines.length) index++;
      const label = language ? style(` ${language} `, ["bold", "gray"], color) + "\n" : "";
      const codeLines = code.map((codeLine) => style("  " + codeLine, ["yellow"], color)).join("\n");
      output.push(label + codeLines);
      continue;
    }

    const heading = trimmed.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const level = heading[1]?.length ?? 1;
      const text = renderInline(heading[2] ?? "", color);
      const prefix = level === 1 ? "# " : level === 2 ? "## " : "### ";
      const headingStyles: Style[] = level === 1
        ? ["bold", "cyan"]
        : level === 2
          ? ["bold", "blue"]
          : ["bold", "magenta"];
      output.push(style(prefix + text, headingStyles, color));
      index++;
      continue;
    }

    if (/^ {0,3}((\*\s*){3}|(-\s*){3}|(_\s*){3})$/.test(line)) {
      output.push(style("─".repeat(40), ["dim", "gray"], color));
      index++;
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (index < lines.length && (lines[index] ?? "").trim().startsWith(">")) {
        quoteLines.push(lines[index] ?? "");
        index++;
      }
      output.push(renderBlockquote(quoteLines, color));
      continue;
    }

    if (/^\|.+\|\s*$/.test(trimmed) && index + 1 < lines.length &&
        /^\|\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|\s*$/.test((lines[index + 1] ?? "").trim())) {
      const tableLines = [trimmed];
      index++;
      while (index < lines.length && /^\|.*\|\s*$/.test((lines[index] ?? "").trim())) {
        tableLines.push(lines[index] ?? "");
        index++;
      }
      output.push(renderTable(tableLines, color, width));
      continue;
    }

    const unordered = line.match(/^(\s*)[-+]\s+(.*)$/);
    const ordered = line.match(/^(\s*)(\d+)\.\s+(.*)$/);
    if (unordered || ordered) {
      const listItems: string[] = [];
      while (index < lines.length) {
        const itemLine = lines[index] ?? "";
        const itemOrdered = itemLine.match(/^(\s*)(\d+)\.\s+(.*)$/);
        const itemUnordered = itemLine.match(/^(\s*)[-+]\s+(.*)$/);
        if (!itemOrdered && !itemUnordered) break;
        const indentation = itemOrdered?.[1] ?? itemUnordered?.[1] ?? "";
        const content = itemOrdered?.[3] ?? itemUnordered?.[2] ?? "";
        const marker = itemOrdered
          ? `${itemOrdered[2]}.`
          : indentation.length > 0
            ? "•"
            : "•";
        const task = content.match(/^(\[[ xX]\])\s+(.*)$/);
        let itemText: string;
        if (task) {
          const checked = task[1]?.toLowerCase() === "[x]";
          const checkbox = checked ? "[x]" : "[ ]";
          itemText = style(checkbox, checked ? ["bold", "green"] : ["dim", "gray"], color) +
            " " + renderInline(task[2] ?? "", color);
        } else {
          itemText = renderInline(content, color);
        }
        listItems.push(" ".repeat(indentation.length) + style(marker, ["bold", "cyan"], color) + " " + itemText);
        index++;
      }
      output.push(listItems.join("\n"));
      continue;
    }

    const paragraphLines: string[] = [trimmed];
    index++;
    while (index < lines.length) {
      const next = (lines[index] ?? "").trim();
      if (!next) break;
      if (/^#{1,6}\s/.test(next) || /^```/.test(next) || /^>\s/.test(next) ||
          /^[-+]\s/.test(next) || /^\d+\.\s/.test(next) || /^---+$/.test(next) ||
          /^\|.*\|\s*$/.test(next)) break;
      paragraphLines.push(next);
      index++;
    }
    output.push(renderInline(paragraphLines.join(" "), color));
  }

  return output.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd();
}
