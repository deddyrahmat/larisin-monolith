import { Injectable } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { toIdrNumber } from '../domain/idr-money.policy.js';

export interface ReportColumnConfig<T = any> {
  key: string;
  header: string;
  width?: number;
  align?: 'left' | 'center' | 'right';
  format?: 'string' | 'number' | 'currency' | 'date' | 'percent';
  render?: (value: any, row: T, index: number) => string | number;
}

export interface ExportReportOptions<T = any> {
  title: string;
  subtitle?: string;
  generatedBy?: string;
  columns: ReportColumnConfig<T>[];
  data: T[];
  format: 'xlsx' | 'csv';
  sheetName?: string;
  filenamePrefix?: string;
}

export interface GeneratedReportResult {
  buffer: Buffer;
  contentType: string;
  filename: string;
}

@Injectable()
export class ReportExporterService {
  /**
   * Helper konversi nomor kolom (1-based) menjadi huruf kolom Excel (e.g. 1 -> A, 27 -> AA)
   */
  private getColumnLetter(columnNumber: number): string {
    let dividend = columnNumber;
    let columnName = '';
    while (dividend > 0) {
      const modulo = (dividend - 1) % 26;
      columnName = String.fromCharCode(65 + modulo) + columnName;
      dividend = Math.floor((dividend - modulo) / 26);
    }
    return columnName;
  }

  /**
   * Escape string untuk format CSV mematuhi standar RFC 4180
   */
  private escapeCsv(value: unknown): string {
    if (value === null || value === undefined) return '';
    const str = String(value);
    return str.replace(/"/g, '""');
  }

  /**
   * Format timestamp cetak ke waktu lokal Indonesia
   */
  private formatPrintTimestamp(date: Date = new Date()): string {
    const d = new Intl.DateTimeFormat('id-ID', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Asia/Jakarta',
    }).format(date);
    return `${d} WIB`;
  }

  /**
   * Generate binary buffer Microsoft Excel (.xlsx) dengan header judul dan styling tabel
   */
  async generateExcelBuffer<T>(options: ExportReportOptions<T>): Promise<Buffer> {
    const workbook = new ExcelJS.Workbook();
    workbook.creator = options.generatedBy || 'Larisin B2B Platform';
    workbook.created = new Date();

    const sheetName = (options.sheetName || 'Laporan').slice(0, 31);
    const worksheet = workbook.addWorksheet(sheetName, {
      views: [{ showGridLines: true }],
    });

    const totalCols = Math.max(options.columns.length, 1);
    const lastColLetter = this.getColumnLetter(totalCols);

    // 1. Title Header (Baris 1)
    worksheet.mergeCells(`A1:${lastColLetter}1`);
    const titleCell = worksheet.getCell('A1');
    titleCell.value = options.title.toUpperCase();
    titleCell.font = {
      name: 'Calibri',
      size: 15,
      bold: true,
      color: { argb: 'FF1E293B' },
    };
    titleCell.alignment = { vertical: 'middle', horizontal: 'center' };
    worksheet.getRow(1).height = 32;

    // 2. Subtitle / Detail Filter (Baris 2)
    worksheet.mergeCells(`A2:${lastColLetter}2`);
    const subtitleCell = worksheet.getCell('A2');
    subtitleCell.value = options.subtitle || 'Semua Data';
    subtitleCell.font = {
      name: 'Calibri',
      size: 10,
      italic: true,
      color: { argb: 'FF64748B' },
    };
    subtitleCell.alignment = { vertical: 'middle', horizontal: 'center' };
    worksheet.getRow(2).height = 20;

    // 3. Metadata / Print Info (Baris 3)
    worksheet.mergeCells(`A3:${lastColLetter}3`);
    const metaCell = worksheet.getCell('A3');
    metaCell.value = `Dicetak pada: ${this.formatPrintTimestamp()} • Total Data: ${options.data.length} baris`;
    metaCell.font = {
      name: 'Calibri',
      size: 9,
      color: { argb: 'FF94A3B8' },
    };
    metaCell.alignment = { vertical: 'middle', horizontal: 'center' };
    worksheet.getRow(3).height = 18;

    // 4. Baris Pemisah (Baris 4)
    worksheet.getRow(4).height = 8;

    // 5. Table Header Row (Baris 5)
    const headerRow = worksheet.getRow(5);
    headerRow.height = 26;

    options.columns.forEach((col, idx) => {
      const cell = headerRow.getCell(idx + 1);
      cell.value = col.header;
      cell.font = {
        name: 'Calibri',
        size: 11,
        bold: true,
        color: { argb: 'FFFFFFFF' },
      };
      cell.fill = {
        type: 'pattern',
        pattern: 'solid',
        fgColor: { argb: 'FFFF5200' }, // Larisin Brand Orange / Tokopedia
      };
      cell.alignment = {
        vertical: 'middle',
        horizontal: col.align || 'center',
        wrapText: true,
      };
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'medium', color: { argb: 'FFCBD5E1' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });

    // 6. Data Rows (Baris 6+)
    const startDataRow = 6;
    options.data.forEach((item, rowIdx) => {
      const rowNum = startDataRow + rowIdx;
      const row = worksheet.getRow(rowNum);
      row.height = 22;

      const isEven = rowIdx % 2 === 1;

      options.columns.forEach((col, colIdx) => {
        const cell = row.getCell(colIdx + 1);
        const rawVal = (item as any)?.[col.key];
        const val = col.render ? col.render(rawVal, item, rowIdx) : rawVal;

        cell.border = {
          top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
          right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        };

        if (isEven) {
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFF8FAFC' },
          };
        }

        cell.font = { name: 'Calibri', size: 10, color: { argb: 'FF1E293B' } };
        cell.alignment = {
          vertical: 'middle',
          horizontal: col.align || (col.format === 'currency' || col.format === 'number' ? 'right' : 'left'),
        };

        // Formatting tipe data
        if (col.format === 'currency') {
          if (val === null || val === undefined || val === '') {
            cell.value = null;
          } else {
            cell.value = toIdrNumber(val as number | string, 'EXACT');
            cell.numFmt = '"Rp"#,##0';
          }
        } else if (col.format === 'number') {
          const num = typeof val === 'number' ? val : parseFloat(String(val) || '0');
          cell.value = isNaN(num) ? 0 : num;
          cell.numFmt = '#,##0';
        } else {
          cell.value = val !== null && val !== undefined ? String(val) : '-';
        }
      });
    });

    // 7. Auto-fit column widths
    options.columns.forEach((col, idx) => {
      let maxLen = col.header.length;
      options.data.forEach((item) => {
        const raw = (item as any)?.[col.key];
        const str = col.render ? String(col.render(raw, item, 0)) : String(raw ?? '');
        if (str.length > maxLen) {
          maxLen = Math.min(str.length, 45);
        }
      });
      worksheet.getColumn(idx + 1).width = Math.max(col.width || 12, maxLen + 4);
    });

    const uint8Array = await workbook.xlsx.writeBuffer();
    return Buffer.from(uint8Array);
  }

  /**
   * Generate binary buffer format CSV dengan UTF-8 BOM dan header metadata
   */
  generateCsvBuffer<T>(options: ExportReportOptions<T>): Buffer {
    const lines: string[] = [];

    // 1. Header Judul
    lines.push(`"${this.escapeCsv(options.title)}"`);

    // 2. Subtitle Filter
    if (options.subtitle) {
      lines.push(`"${this.escapeCsv(options.subtitle)}"`);
    }

    // 3. Metadata Timestamp
    lines.push(`"Dicetak pada: ${this.formatPrintTimestamp()} • Total Data: ${options.data.length} baris"`);

    // 4. Baris Pemisah
    lines.push('');

    // 5. Table Header Row
    const headerRow = options.columns
      .map((c) => `"${this.escapeCsv(c.header)}"`)
      .join(',');
    lines.push(headerRow);

    // 6. Data Rows
    options.data.forEach((item, index) => {
      const row = options.columns
        .map((col) => {
          const raw = (item as any)?.[col.key];
          const val = col.render ? col.render(raw, item, index) : raw;
          if (col.format === 'currency') {
            if (val === null || val === undefined || val === '') {
              return '""';
            }
            return `"${toIdrNumber(val as number | string, 'EXACT')}"`;
          }
          return `"${this.escapeCsv(val ?? '')}"`;
        })
        .join(',');
      lines.push(row);
    });

    // Prefix UTF-8 BOM (\uFEFF) untuk kompatibilitas sempurna Microsoft Excel di Windows
    const csvContent = '\uFEFF' + lines.join('\r\n');
    return Buffer.from(csvContent, 'utf8');
  }

  /**
   * Wrapper builder utama yang menghasilkan buffer, content-type, dan filename
   */
  async buildReportBuffer<T>(options: ExportReportOptions<T>): Promise<GeneratedReportResult> {
    const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
    const cleanPrefix = (options.filenamePrefix || options.title)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '');

    if (options.format === 'csv') {
      const buffer = this.generateCsvBuffer(options);
      return {
        buffer,
        contentType: 'text/csv; charset=utf-8',
        filename: `${cleanPrefix}_${dateStr}.csv`,
      };
    }

    const buffer = await this.generateExcelBuffer(options);
    return {
      buffer,
      contentType:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      filename: `${cleanPrefix}_${dateStr}.xlsx`,
    };
  }
}
