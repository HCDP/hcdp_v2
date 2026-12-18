import { Pipe, PipeTransform } from '@angular/core';

export type ParsedDetailBlock =
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'text'; lines: string[] };

@Pipe({
  name: 'parseDetailBlock',
})
export class ParseDetailBlockPipe implements PipeTransform {
  transform(value: string | undefined): ParsedDetailBlock {
    if(!value) {
      return { type: 'text', lines: [] };
    }

    const normalized = value.replace(/\r\n?/g, '\n');
    const nonEmptyLines = normalized.split('\n').filter(line => line.trim().length > 0);

    if(nonEmptyLines.length >= 2) {
      const parsedTable = this.tryParseTsv(nonEmptyLines) ?? this.tryParseFixedWidth(nonEmptyLines) ?? this.tryParseMultiSpaceOrMixed(nonEmptyLines);

      if(parsedTable) {
        return parsedTable;
      }
    }

    return {
      type: 'text',
      lines: normalized.split('\n'),
    };
  }

  /**
   * 1. Standard tab-separated blocks
   */
  private tryParseTsv(lines: string[]): ParsedDetailBlock | null {
    if (!lines.every(line => line.includes('\t'))) {
      return null;
    }

    const rawRows = lines.map(line => line.split('\t'));
    const colCount = rawRows[0].length;
    if (colCount < 2) {
      return null;
    }

    const hasConsistentCols = rawRows.every(
      row => row.length === colCount || row.length === colCount - 1
    );
    const isIndentedProse =
      colCount === 2 && rawRows.every(row => row[0].trim() === '');

    if (!hasConsistentCols || isIndentedProse) {
      return null;
    }

    const cleaned = rawRows.map(row => {
      const padded =
        row.length < colCount
          ? [...row, ...Array(colCount - row.length).fill('')]
          : row;
      return padded.map(cell => this.cleanCell(cell));
    });

    return {
      type: 'table',
      headers: cleaned[0],
      rows: cleaned.slice(1),
    };
  }

  /**
   * 2. Fixed-width column-aligned blocks (handles zero-gap keys like
   *    "stationCountCounties62, 12, 38, 25" and occasional tab-delimited rows)
   */
  private tryParseFixedWidth(lines: string[]): ParsedDetailBlock | null {
    const colStarts = this.extractFixedColStarts(lines[0]);
    if(!colStarts) {
      return null;
    }

    const headers = this.sliceByColStarts(lines[0].trimEnd(), colStarts);
    const dataLines = lines.slice(1);
    const rows: string[][] = [];

    let strictBoundaryMatches = 0;
    let totalBoundaryChecks = 0;

    for(const line of dataLines) {
      // Support occasional tab-separated lines mixed into a space-aligned file
      if(line.includes('\t')) {
        const tabRow = this.splitTabLine(line, colStarts.length);
        if(!tabRow) {
          return null;
        }
        rows.push(tabRow);
        continue;
      }

      const trimmed = line.trimEnd();

      // Handle an overflowing key that was still padded with 2+ spaces
      if(colStarts.length === 2 && trimmed.length > colStarts[1] && /[a-zA-Z]/.test(trimmed[colStarts[1] - 1]) && /[a-zA-Z]/.test(trimmed[colStarts[1]])) {
        const overflowMatch = /^(\S+)\s{2,}(.+)$/.exec(trimmed);
        if(overflowMatch) {
          rows.push([
            this.cleanCell(overflowMatch[1]),
            this.cleanCell(overflowMatch[2]),
          ]);
          continue;
        }
      }

      for(let i = 1; i < colStarts.length; i++) {
        const prevStart = colStarts[i - 1];
        const colStart = colStarts[i];
        totalBoundaryChecks++;

        // Trailing empty cell(s) on this row
        if(trimmed.length <= colStart) {
          const prevSlice = trimmed.slice(prevStart).trim();
          if(/\s/.test(prevSlice)) {
            return null;
          }
          break;
        }

        const charBefore = trimmed[colStart - 1];
        const charAt = trimmed[colStart];

        if(charBefore === ' ' && charAt !== ' ') {
          strictBoundaryMatches++;
        }
        else {
          // Zero-gap fixed-width collision: previous column must be one unbroken token
          const prevToken = trimmed.slice(prevStart, colStart);
          if(/\s/.test(prevToken) || charAt === ' ') {
            return null;
          }
        }
      }

      rows.push(this.sliceByColStarts(trimmed, colStarts));
    }

    // Require strong left-edge alignment across non-tab rows to avoid prose false positives
    if(totalBoundaryChecks > 0 && (strictBoundaryMatches === 0 || strictBoundaryMatches / totalBoundaryChecks < 0.7)) {
      return null;
    }

    return {
      type: 'table',
      headers, rows
    };
  }

  /**
   * 3. Non-fixed-width blocks using mixed tabs / 2+ spaces
   */
  private tryParseMultiSpaceOrMixed(lines: string[]): ParsedDetailBlock | null {
    const rawHeaders = lines[0].trim().split(/(?:\t+|\s{2,})/);
    if(rawHeaders.length < 2 || !this.looksLikeSpaceHeaders(rawHeaders)) {
      return null;
    }

    const headers = rawHeaders.map(h => this.cleanCell(h));
    const dataLines = lines.slice(1);

    // 2-column key-value blocks: split only on the first gap so double spaces
    // inside long paragraph values don't create extra columns
    if(headers.length === 2 && !/\s/.test(headers[0])) {
      const kvRows: string[][] = [];
      for(const line of dataLines) {
        const match = /^\s*([A-Za-z0-9_.-]+)(?:\t+(.*)|\s{2,}(\S.*))$/.exec(line);
        if(!match) {
          return null;
        }
        kvRows.push([
          this.cleanCell(match[1]),
          this.cleanCell(match[2] ?? match[3] ?? ''),
        ]);
      }
      return {
        type: 'table',
        headers,
        rows: kvRows
      };
    }

    // 3+ column tables (including right-aligned numeric tables)
    if(headers.length >= 3) {
      const multiRows: string[][] = [];
      for (const line of dataLines) {
        const parts = line.trim().split(/(?:\t+|\s{2,})/);
        if (parts.length !== headers.length) {
          return null;
        }
        multiRows.push(parts.map(cell => this.cleanCell(cell)));
      }
      return { type: 'table', headers, rows: multiRows };
    }

    return null;
  }

  private extractFixedColStarts(headerLine: string): number[] | null {
    const trimmed = headerLine.trimEnd();
    if(!trimmed || /^\s/.test(trimmed)) {
      return null;
    }

    const starts: number[] = [0];
    const gapRegex = /\s{2,}/g;
    let match: RegExpExecArray | null;

    while((match = gapRegex.exec(trimmed)) !== null) {
      const nextColStart = match.index + match[0].length;
      if(nextColStart < trimmed.length) {
        starts.push(nextColStart);
      }
    }

    if(starts.length < 2) {
      return null;
    }

    const headerCells = this.sliceByColStarts(trimmed, starts);
    return this.looksLikeSpaceHeaders(headerCells) ? starts : null;
  }

  private sliceByColStarts(line: string, colStarts: number[]): string[] {
    return colStarts.map((start, idx) => {
      const end = idx + 1 < colStarts.length ? colStarts[idx + 1] : undefined;
      return this.cleanCell(line.slice(start, end));
    });
  }

  private splitTabLine(line: string, expectedCols: number): string[] | null {
    if(expectedCols === 2) {
      const match = /^\s*(\S+?)\t+(.*)$/.exec(line);
      return match ? [this.cleanCell(match[1]), this.cleanCell(match[2])] : null;
    }
    const parts = line.trim().split(/\t+/);
    return parts.length === expectedCols ? parts.map(c => this.cleanCell(c)) : null;
  }

  private looksLikeSpaceHeaders(cells: string[]): boolean {
    return cells.every((cell) => {
      const trimmed = cell.trim();
      return trimmed.length > 0 && trimmed.length <= 50 && trimmed.split(/\s+/).length <= 5;
    });
  }

  private cleanCell(cell: string): string {
    const trimmed = cell.trim();
    if(trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed.slice(1, -1).replace(/""/g, '"');
    }
    return trimmed;
  }
}