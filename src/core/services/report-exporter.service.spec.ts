import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import ExcelJS from 'exceljs';
import { ReportExporterService } from './report-exporter.service.js';

void describe('ReportExporterService Zero-Decimal IDR Enforcement', () => {
  const service = new ReportExporterService();

  void it('writes true integer numbers in XLSX currency cells and leaves null blank', async () => {
    const buffer = await service.generateExcelBuffer({
      title: 'Audit Ledger Test',
      format: 'xlsx',
      columns: [
        { key: 'orderId', header: 'Order ID', format: 'string' },
        { key: 'grossAmount', header: 'Gross', format: 'currency' },
        { key: 'gatewayGrossAmount', header: 'Gateway', format: 'currency' },
        { key: 'roundingAdjustment', header: 'rounding_adjustment', format: 'currency' },
      ],
      data: [
        { orderId: 'ORD-1', grossAmount: 29461, gatewayGrossAmount: null, roundingAdjustment: 0 },
        { orderId: 'ORD-2', grossAmount: 100000, gatewayGrossAmount: 100001, roundingAdjustment: 1 },
      ],
    });

    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const sheet = workbook.worksheets[0];
    assert.ok(sheet);
    assert.equal(sheet.getRow(6).getCell(2).value, 29461);
    assert.equal(Number.isInteger(sheet.getRow(6).getCell(2).value), true);
    assert.equal(sheet.getRow(6).getCell(3).value, null);
    assert.equal(sheet.getRow(7).getCell(4).value, 1);
  });

  void it('writes raw integer strings in CSV currency columns and rejects decimals', () => {
    const csvBuffer = service.generateCsvBuffer({
      title: 'Audit CSV',
      format: 'csv',
      columns: [
        { key: 'orderId', header: 'Order ID', format: 'string' },
        { key: 'grossAmount', header: 'Gross', format: 'currency' },
        { key: 'gatewayGrossAmount', header: 'Gateway', format: 'currency' },
        { key: 'roundingAdjustment', header: 'rounding_adjustment', format: 'currency' },
      ],
      data: [
        { orderId: 'ORD-1', grossAmount: 29461, gatewayGrossAmount: null, roundingAdjustment: -1 },
      ],
    });
    const text = csvBuffer.toString('utf8');
    assert.match(text, /"ORD-1","29461","","-1"/);

    assert.throws(
      () =>
        service.generateCsvBuffer({
          title: 'Invalid Decimal',
          format: 'csv',
          columns: [{ key: 'amount', header: 'Amount', format: 'currency' }],
          data: [{ amount: 100.5 }],
        }),
      RangeError,
    );
  });
});
