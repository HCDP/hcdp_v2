import { Pipe, PipeTransform } from '@angular/core';

export type ParsedDetailBlock =
  | { type: 'tsv'; headers: string[]; rows: string[][] }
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
      const rows = nonEmptyLines.map(line => line.split('\t'));
      const colCount = rows[0].length;
      const hasConsistentCols = colCount >= 2 && rows.every(row => row.length === colCount);
      const isIndentedProse = colCount === 2 && rows.every(row => row[0].trim() === '');

      if(hasConsistentCols && !isIndentedProse) {
        const cleaned = rows.map(row => row.map(cell => this.cleanCell(cell)));
        return {
          type: 'tsv',
          headers: cleaned[0],
          rows: cleaned.slice(1),
        };
      }
    }

    return {
      type: 'text',
      lines: normalized.split('\n'),
    };
  }

  private cleanCell(cell: string): string {
    const trimmed = cell.trim();
    if(trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
      return trimmed.slice(1, -1).replace(/""/g, '"');
    }
    return trimmed;
  }
}
